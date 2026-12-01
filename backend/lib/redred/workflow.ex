defmodule RedRed.Workflow do
  alias RedRed.{Model, Runs}
  alias RedRed.Workflow.Graph

  @max_parallel_nodes 4
  @max_reference_bytes 16 * 1024
  @max_agent_knowledge_bytes 32 * 1024

  def valid_id?(id), do: is_binary(id) and Regex.match?(~r/\Arun-elixir-[0-9a-f]{32}\z/, id)

  def prepare(
        %{
          "run" => %{"id" => id, "workflowId" => workflow_id, "workflowName" => name},
          "request" => %{"nodes" => nodes, "edges" => edges, "inputs" => inputs} = request,
          "locale" => locale
        },
        trigger
      )
      when is_binary(workflow_id) and is_binary(name) and is_list(nodes) and is_list(edges) and
             is_map(inputs) and locale in ["en", "zh-CN"] do
    with true <- valid_id?(id),
         error when is_nil(error) or is_binary(error) <-
           Map.get(request, "preparationError", request["knowledgeError"]),
         plugin_skills = Map.get(request, "pluginSkills", %{}),
         true <- valid_plugin_skills?(plugin_skills),
         true <- nodes != [] and Enum.all?(nodes, &valid_node?/1),
         true <- Enum.all?(nodes, &valid_agent_resources?(&1, plugin_skills, error)),
         handoffs when is_nil(handoffs) or is_list(handoffs) <- request["handoffs"],
         priorities when is_nil(priorities) or is_map(priorities) <- request["priorities"],
         priorities = priorities || %{},
         true <- Enum.all?(inputs, fn {_, text} -> is_binary(text) end),
         {:ok, graph} <- Graph.build(nodes, edges, handoffs || []),
         true <- Enum.all?(priorities, &valid_priority?(&1, graph.nodes)) do
      run = %{
        "id" => id,
        "workflowId" => workflow_id,
        "workflowName" => name,
        "status" => "running",
        "startedAt" => now(),
        "finishedAt" => nil,
        "trigger" => trigger,
        "nodes" => Enum.map(nodes, &initial_node/1),
        "error" => nil
      }

      plan =
        Map.merge(graph, %{
          inputs: inputs,
          priorities: priorities,
          plugin_skills: plugin_skills,
          preparation_error: error
        })

      {:ok, run, plan, locale}
    else
      _ -> :error
    end
  end

  def prepare(_, _), do: :error

  def execute(id, %{preparation_error: error}, _locale) when is_binary(error) do
    persist(id, &finish(&1, "failed", error))
  end

  def execute(id, graph, locale) do
    state = %{
      ready: :queue.from_list(graph.ready),
      remaining: graph.remaining,
      settled: %{},
      running: %{}
    }

    dispatch(id, graph, locale, state)
  end

  def finish(run, status, error \\ nil) do
    time = now()

    nodes =
      Enum.map(run["nodes"], fn node ->
        case {status, node["status"]} do
          {"cancelled", current} when current in ["waiting", "running"] ->
            %{node | "status" => "cancelled", "finishedAt" => time}

          {"failed", "running"} ->
            %{node | "status" => "cancelled", "finishedAt" => time}

          {"interrupted", "running"} ->
            %{node | "status" => "interrupted", "finishedAt" => time}

          {terminal, "waiting"} when terminal in ["failed", "interrupted"] ->
            %{node | "status" => "skipped", "finishedAt" => time}

          _ ->
            node
        end
      end)

    %{run | "nodes" => nodes, "status" => status, "finishedAt" => time, "error" => error}
  end

  defp valid_node?(%{"id" => id, "type" => type, "data" => %{"label" => label} = data})
       when is_binary(id) and is_binary(label) do
    String.trim(id) != "" and valid_data?(type, data)
  end

  defp valid_node?(_), do: false

  defp valid_data?("agent", data),
    do: is_nil(data["outputSchema"]) or is_map(data["outputSchema"])

  defp valid_data?("input", data),
    do: is_nil(data["defaultValue"]) or is_binary(data["defaultValue"])

  defp valid_data?("output", _), do: true

  defp valid_data?("condition", %{"field" => field}) when is_binary(field),
    do: String.trim(field) != ""

  defp valid_data?(_, _), do: false

  defp valid_agent_resources?(%{"type" => "agent", "data" => data}, plugin_skills, error) do
    valid_plugin_selection?(data["pluginIds"], plugin_skills, error) and
      valid_knowledge?(data["knowledgeIds"], data["knowledgeReferences"], error)
  end

  defp valid_agent_resources?(_node, _plugin_skills, _error), do: true

  defp valid_plugin_skills?(plugins) when is_map(plugins) do
    Enum.all?(plugins, fn {_id, skills} ->
      is_list(skills) and Enum.all?(skills, &valid_skill?/1)
    end)
  end

  defp valid_plugin_skills?(_), do: false

  defp valid_skill?(%{
         "name" => name,
         "description" => description,
         "instructions" => instructions
       }),
       do: is_binary(name) and name != "" and is_binary(description) and is_binary(instructions)

  defp valid_skill?(_), do: false

  defp valid_plugin_selection?(nil, _plugins, _error), do: true

  defp valid_plugin_selection?(ids, plugins, error) when is_list(ids) do
    Enum.all?(ids, fn id -> is_binary(id) and (is_binary(error) or Map.has_key?(plugins, id)) end)
  end

  defp valid_plugin_selection?(_, _, _), do: false

  defp valid_knowledge?(ids, references, _) when ids in [nil, []],
    do: references in [nil, []]

  defp valid_knowledge?(ids, references, error) when is_list(ids) and is_binary(error),
    do: Enum.all?(ids, &is_binary/1) and references in [nil, []]

  defp valid_knowledge?(ids, references, nil) when is_list(ids) and is_list(references) do
    Enum.all?(ids, &is_binary/1) and length(Enum.uniq(ids)) == length(references) and
      valid_references?(references)
  end

  defp valid_knowledge?(_, _, _), do: false

  defp valid_references?(references) do
    Enum.reduce_while(references, 0, fn
      %{"name" => name, "content" => content} = reference, bytes
      when map_size(reference) == 2 and is_binary(name) and is_binary(content) and
             byte_size(content) <= @max_reference_bytes and
             bytes + byte_size(content) <= @max_agent_knowledge_bytes ->
        {:cont, bytes + byte_size(content)}

      _, _ ->
        {:halt, :error}
    end) != :error
  end

  defp valid_priority?({id, priority}, nodes),
    do: priority in [0, 1, 2] and is_map_key(nodes, id)

  defp dispatch(id, graph, locale, state) when map_size(state.running) < @max_parallel_nodes do
    case take_ready(state.ready, graph.priorities) do
      {node_id, ready} when is_binary(node_id) ->
        state = start_ready_node(id, graph, locale, %{state | ready: ready}, node_id)
        dispatch(id, graph, locale, state)

      {nil, _} ->
        await_node(id, graph, locale, state)
    end
  end

  defp dispatch(id, graph, locale, state), do: await_node(id, graph, locale, state)

  defp take_ready(queue, priorities) when map_size(priorities) == 0 do
    case :queue.out(queue) do
      {{:value, node_id}, rest} -> {node_id, rest}
      {:empty, _} -> {nil, queue}
    end
  end

  defp take_ready(queue, priorities) do
    ready = :queue.to_list(queue)

    best =
      Enum.with_index(ready)
      |> Enum.reduce(nil, fn {node_id, index}, best ->
        priority = Map.get(priorities, node_id, 0)

        case best do
          nil -> {index, priority}
          {_best_index, best_priority} when priority > best_priority -> {index, priority}
          _ -> best
        end
      end)

    case best do
      nil ->
        {nil, queue}

      {index, _priority} ->
        {node_id, remaining} = List.pop_at(ready, index)
        {node_id, :queue.from_list(remaining)}
    end
  end

  defp start_ready_node(id, graph, locale, state, node_id) do
    incoming = Map.get(graph.upstream, node_id, [])

    # A skipped branch settles its edges without providing a result.
    sources =
      for {source, branch} <- incoming,
          {result, ^branch} <- [Map.fetch!(state.settled, source)],
          do: {source, result}

    if incoming != [] and sources == [] do
      persist(
        id,
        &update_node(&1, node_id, fn node ->
          %{node | "status" => "skipped", "finishedAt" => now()}
        end)
      )

      settle(state, graph, node_id, :skipped)
    else
      node = Map.fetch!(graph.nodes, node_id)
      input = node_input(graph, node, sources)
      skills = agent_skills(node, graph.plugin_skills)
      persist(id, &start_node(&1, node_id))
      # Linked tasks stop with the workflow coordinator when the run is cancelled.
      task = Task.async(fn -> run_node(node, input, skills, locale) end)
      %{state | running: Map.put(state.running, task.ref, {node_id, task})}
    end
  end

  defp await_node(id, _graph, _locale, %{running: running}) when map_size(running) == 0 do
    persist(id, &finish(&1, "completed"))
  end

  defp await_node(id, graph, locale, %{running: running} = state) do
    receive do
      {ref, outcome} when is_map_key(running, ref) ->
        Process.demonitor(ref, [:flush])
        {{node_id, _task}, running} = Map.pop!(running, ref)

        case outcome do
          {:ok, result, branch} ->
            persist(id, &put_result(&1, node_id, result, branch))
            state = settle(%{state | running: running}, graph, node_id, {result, branch})
            dispatch(id, graph, locale, state)

          {:error, error} ->
            Enum.each(running, fn {_, {_, task}} -> Task.shutdown(task, :brutal_kill) end)
            persist(id, &(&1 |> fail_node(node_id, error) |> finish("failed", error)))
        end
    end
  end

  defp settle(state, graph, node_id, outcome) do
    {remaining, ready} =
      Enum.reduce(Map.get(graph.downstream, node_id, []), {state.remaining, state.ready}, fn
        target, {remaining, ready} ->
          count = Map.fetch!(remaining, target) - 1
          ready = if count == 0, do: :queue.in(target, ready), else: ready
          {Map.put(remaining, target, count), ready}
      end)

    %{
      state
      | remaining: remaining,
        ready: ready,
        settled: Map.put(state.settled, node_id, outcome)
    }
  end

  defp node_input(graph, %{"id" => id, "data" => data}, []) do
    text_result(Map.get(graph.inputs, id, data["defaultValue"] || ""))
  end

  defp node_input(_graph, _node, [{_source, result}]), do: result

  defp node_input(graph, _node, sources) do
    sources
    |> Enum.map_join("\n\n", fn {source, result} ->
      graph.nodes[source]["data"]["label"] <> "\n" <> result["output"]
    end)
    |> text_result()
  end

  defp agent_skills(%{"type" => "agent", "data" => config}, plugin_skills) do
    for plugin_id <- Enum.uniq(config["pluginIds"] || []),
        skill <- Map.fetch!(plugin_skills, plugin_id),
        do: {plugin_id <> "/" <> skill["name"], skill}
  end

  defp agent_skills(_node, _plugin_skills), do: []

  defp run_node(%{"type" => "agent", "data" => config}, input, skills, locale) do
    with {:ok, result} <- Model.run_agent(config, input["output"], skills, locale) do
      {:ok, result, nil}
    end
  end

  defp run_node(%{"type" => "condition", "data" => %{"field" => field}}, input, _skills, locale) do
    field = String.trim(field)

    case input do
      %{"jsonOutput" => %{^field => value}} when is_boolean(value) ->
        {:ok, input, to_string(value)}

      %{"jsonOutput" => json} ->
        if Map.has_key?(json, field) do
          {:error,
           localized(
             locale,
             "The field “#{field}” in the upstream JSON must be a boolean.",
             "上游 JSON 的字段「#{field}」须为布尔值"
           )}
        else
          {:error,
           localized(
             locale,
             "Upstream JSON is missing the field “#{field}”.",
             "上游 JSON 缺少字段「#{field}」"
           )}
        end

      _ ->
        {:error,
         localized(
           locale,
           "The condition requires validated JSON from upstream. Check the upstream Agent’s output format.",
           "条件需要上游提供经过校验的 JSON 输出，请检查上游 Agent 的输出格式"
         )}
    end
  end

  defp run_node(_node, input, _skills, _locale), do: {:ok, input, nil}

  defp text_result(text), do: %{"output" => text, "skills" => [], "toolCalls" => []}

  defp persist(id, update) do
    case Runs.update(id, update) do
      :ok -> :ok
      {:error, reason} -> exit({:shutdown, reason})
    end
  end

  defp localized("zh-CN", _en, zh), do: zh
  defp localized(_locale, en, _zh), do: en

  defp initial_node(%{"id" => id, "type" => type, "data" => %{"label" => label}}) do
    %{
      "id" => id,
      "label" => label,
      "nodeType" => type,
      "status" => "waiting",
      "startedAt" => nil,
      "finishedAt" => nil,
      "result" => nil,
      "error" => nil
    }
  end

  defp start_node(run, id),
    do: update_node(run, id, &%{&1 | "status" => "running", "startedAt" => now()})

  defp put_result(run, id, result, branch) do
    time = now()

    update_node(run, id, fn node ->
      %{
        node
        | "status" => "completed",
          "finishedAt" => time,
          "result" => result
      }
      |> Map.put("selectedBranch", branch)
    end)
  end

  defp fail_node(run, id, error),
    do:
      update_node(run, id, &%{&1 | "status" => "failed", "finishedAt" => now(), "error" => error})

  defp update_node(run, id, update) do
    update_in(
      run["nodes"],
      &Enum.map(&1, fn node -> if node["id"] == id, do: update.(node), else: node end)
    )
  end

  defp now, do: System.system_time(:millisecond)
end
