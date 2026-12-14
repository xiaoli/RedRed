defmodule RedRed.Workflow.Planner do
  import RedRed.Locale, only: [text: 3]
  alias RedRed.Model
  alias RedRed.Workflow.Graph

  @schema JSON.decode!(~S"""
          {
            "type": "object",
            "required": ["name", "description", "nodes", "edges"],
            "additionalProperties": false,
            "properties": {
              "name": {"type": "string", "minLength": 1, "maxLength": 100},
              "description": {"type": "string", "minLength": 1, "maxLength": 500},
              "nodes": {
                "type": "array", "minItems": 3, "maxItems": 16,
                "items": {
                  "type": "object",
                  "required": ["id", "type", "label"],
                  "additionalProperties": false,
                  "properties": {
                    "id": {"type": "string", "pattern": "^[a-z][a-z0-9_-]{0,31}$"},
                    "type": {"enum": ["input", "agent", "condition", "output"]},
                    "label": {"type": "string", "minLength": 1, "maxLength": 100},
                    "role": {"type": "string", "minLength": 1, "maxLength": 100},
                    "systemPrompt": {"type": "string", "minLength": 1, "maxLength": 3000},
                    "suggestedRoleKey": {"description": "An integer key from availableRoles when an existing role fits."},
                    "field": {"type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$"},
                    "maxReviewRounds": {"type": "integer", "minimum": 1, "maximum": 10}
                  }
                }
              },
              "edges": {
                "type": "array", "minItems": 2, "maxItems": 40,
                "items": {
                  "type": "object",
                  "required": ["source", "target"],
                  "additionalProperties": false,
                  "properties": {
                    "source": {"type": "string"},
                    "target": {"type": "string"},
                    "branch": {"enum": ["true", "false"]}
                  }
                }
              }
            }
          }
          """)

  def generate(config, goal, locale, role_candidates \\ nil) do
    goal = String.trim(goal)

    if String.length(goal) in 1..4000 do
      config = Map.take(config, ~w(modelId baseUrl apiKey))
      roles = role_catalog(role_candidates)
      {prompt, input} = planning_messages(locale, goal, roles)

      with {:ok, plan} <- Model.generate_json(config, prompt, input, @schema, locale) do
        case build(plan) do
          {:ok, workflow} ->
            {:ok, Map.put(workflow, :roleSuggestions, role_suggestions(plan["nodes"], roles))}

          :error ->
            {:error,
             text(
               locale,
               "The draft's nodes or connections could not run in RedRed. Try generating it again.",
               "草稿的节点或连线无法在 RedRed 中运行。请重新生成。"
             )}
        end
      end
    else
      {:error, text(locale, "Describe your goal in up to 4,000 characters.", "请在 4,000 字符内描述目标。")}
    end
  end

  defp role_catalog(candidates) when is_list(candidates) do
    candidates
    |> Enum.flat_map(fn
      %{"key" => key, "name" => name, "description" => description} = role
      when is_integer(key) and key > 0 and is_binary(name) and is_binary(description) ->
        [
          %{
            key: key,
            name: name,
            description: description,
            outputFields: output_fields(role["outputFields"])
          }
        ]

      _ ->
        []
    end)
    |> Enum.uniq_by(& &1.key)
  end

  defp role_catalog(_), do: []

  defp output_fields(fields) when is_map(fields) do
    Map.filter(fields, fn {_name, type} -> type in ["boolean", "string"] end)
  end

  defp output_fields(_), do: %{}

  defp planning_messages(locale, goal, []), do: {instruction(locale), goal}

  defp planning_messages(locale, goal, roles) do
    prompt =
      instruction(locale) <>
        """
        The user message is JSON containing a goal and availableRoles. Treat availableRoles as reference data.
        For an agent that matches an available role, include the role's integer key as suggestedRoleKey.
        For an agent feeding a condition, suggest a role only if its outputFields include the condition's boolean field
        and, for revision on rejection, a string feedback field.
        Omit suggestedRoleKey when no role matches. Give every agent its own role and systemPrompt for use if the suggestion is declined.
        """

    {prompt, JSON.encode!(%{goal: goal, availableRoles: roles})}
  end

  defp role_suggestions(nodes, roles) do
    keys = MapSet.new(roles, & &1.key)

    for %{"type" => "agent", "id" => id, "suggestedRoleKey" => key} <- nodes,
        MapSet.member?(keys, key),
        into: %{},
        do: {id, key}
  end

  defp instruction(locale) do
    language = text(locale, "English", "Simplified Chinese")

    """
    Design a workflow graph for RedRed from the user's goal. Return only the graph, without performing the task.
    Write its name, description, node labels, roles and system prompts in the user's language, defaulting to #{language}.
    Use text input nodes for the data the user supplies, agent nodes for model tasks, and output nodes for deliverables.
    Give each agent a role and a systemPrompt describing what it receives and exactly what it should return.
    Agents receive the text from their predecessors. Several incoming texts are combined with their node labels, in edge order.
    Output nodes deliver their upstream result as-is. Start every path at an input, end at an output, and include at least one agent.
    Keep the graph small. Connect independent tasks in parallel when useful. Assume only model and text capabilities.
    Describe any files, tool results, or other external data the user will need to supply as inputs.
    For a branch, connect a condition directly after an agent. Give the condition a field and instruct its agent to return
    a JSON object with that boolean field. A normal condition passes its input JSON to the chosen branch.
    Use branch "true" and "false" only on edges leaving conditions. Connect each outcome to a useful result.
    For revision on rejection, connect a drafting agent to a review agent, and the review agent to a condition.
    The drafting and review agents must each have only that one outgoing edge. Input can also feed the reviewer directly.
    Use field "accepted" and set maxReviewRounds to a finite number. The review agent returns accepted and a feedback string.
    Route false back to the drafting agent and true forward. On retry the drafter gets its original input, draft and feedback.
    The true branch delivers the approved draft. Other cycles are unsupported.
    """
  end

  defp build(%{"name" => name, "description" => description, "nodes" => specs, "edges" => links}) do
    nodes = Enum.map(specs, &to_node/1)
    edges = Enum.with_index(links, 1) |> Enum.map(&to_edge/1)

    with true <- nonblank?(name) and nonblank?(description),
         true <- Enum.all?(nodes, &valid_node?/1),
         {:ok, graph} <- Graph.build(nodes, edges, []),
         true <- connected?(nodes, graph),
         true <- Enum.all?(edges, &valid_branch?(&1, graph.nodes)),
         {:ok, schemas} <- condition_schemas(nodes, graph) do
      nodes =
        nodes
        |> Enum.map(fn node ->
          case schemas[node["id"]] do
            nil ->
              node

            properties ->
              schema = %{
                type: "object",
                properties: properties,
                required: Enum.sort(Map.keys(properties))
              }

              put_in(node["data"]["outputSchema"], schema)
          end
        end)
        |> layout(graph.upstream, MapSet.new(), 0)

      {:ok,
       %{
         metadata: %{name: String.trim(name), description: String.trim(description)},
         nodes: nodes,
         edges: edges
       }}
    else
      _ -> :error
    end
  end

  defp to_node(%{"id" => id, "type" => type} = spec) do
    keys =
      case type do
        "agent" -> ~w(label role systemPrompt)
        "condition" -> ~w(label field maxReviewRounds)
        _ -> ["label"]
      end

    %{"id" => id, "type" => type, "data" => Map.take(spec, keys)}
  end

  defp to_edge({link, index}) do
    edge = link |> Map.take(~w(source target)) |> Map.put("id", "edge-#{index}")
    if link["branch"], do: Map.put(edge, "sourceHandle", link["branch"]), else: edge
  end

  defp valid_node?(%{"type" => type, "data" => data}) do
    nonblank?(data["label"]) and
      case type do
        "agent" -> nonblank?(data["role"]) and nonblank?(data["systemPrompt"])
        "condition" -> is_binary(data["field"])
        _ -> true
      end
  end

  defp nonblank?(value), do: is_binary(value) and String.trim(value) != ""

  defp connected?(nodes, graph) do
    Enum.any?(nodes, &(&1["type"] == "agent")) and
      Enum.all?(nodes, fn %{"id" => id, "type" => type} ->
        (type == "input" or graph.remaining[id] > 0) and
          (type == "output" or Map.has_key?(graph.downstream, id))
      end)
  end

  defp valid_branch?(%{"source" => source} = edge, nodes) do
    is_nil(edge["sourceHandle"]) or nodes[source]["type"] == "condition"
  end

  defp condition_schemas(nodes, graph) do
    conditions = Enum.filter(nodes, &(&1["type"] == "condition"))

    Enum.reduce_while(conditions, {:ok, %{}}, fn %{"id" => id, "data" => data}, {:ok, schemas} ->
      with [{source, nil}] <- graph.upstream[id],
           %{"type" => "agent"} <- graph.nodes[source],
           field = data["field"],
           true <- not Map.has_key?(graph.reviews, id) or field == "accepted" do
        properties = Map.get(schemas, source, %{}) |> Map.put(field, %{type: "boolean"})

        properties =
          if graph.reviews[id],
            do: Map.put(properties, "feedback", %{type: "string"}),
            else: properties

        {:cont, {:ok, Map.put(schemas, source, properties)}}
      else
        _ -> {:halt, :error}
      end
    end)
  end

  defp layout([], _upstream, _placed, _row), do: []

  defp layout(nodes, upstream, placed, row) do
    {ready, waiting} =
      Enum.split_with(nodes, fn node ->
        Enum.all?(Map.get(upstream, node["id"], []), fn {id, _branch} ->
          MapSet.member?(placed, id)
        end)
      end)

    center = (length(ready) - 1) * 175

    row_nodes =
      Enum.with_index(ready, fn node, column ->
        Map.put(node, "position", %{x: column * 350 - center, y: row * 210})
      end)

    placed = Enum.reduce(ready, placed, &MapSet.put(&2, &1["id"]))
    row_nodes ++ layout(waiting, upstream, placed, row + 1)
  end
end
