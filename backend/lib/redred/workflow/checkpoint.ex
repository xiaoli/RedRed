defmodule RedRed.Workflow.Checkpoint do
  import RedRed.Locale, only: [text: 3]

  @version 1
  @attempt_fields ~w(status startedAt finishedAt result error selectedBranch reviewRound)
  @agent_fields ~w(label modelId providerId role systemPrompt outputSchema pluginIds knowledgeIds temperature reasoningEffort)

  def capture(request, locale, reviews) do
    nodes = Enum.map(request["nodes"], &capture_node/1)

    # Desktop requests can look up the original provider in the client's settings.
    if Enum.all?(nodes, &has_provider?/1) do
      request =
        request
        |> Map.take(~w(inputs priorities projectId))
        |> Map.put("edges", capture_edges(request["edges"]))
        |> Map.put("handoffs", capture_edges(request["handoffs"] || []))
        |> Map.put("nodes", nodes)

      review_agents =
        Map.new(reviews, fn {gate, %{writer: writer, reviewer: reviewer}} ->
          {gate, [writer, reviewer]}
        end)

      %{
        "version" => @version,
        "request" => request,
        "locale" => locale,
        "reviewAgents" => review_agents
      }
    end
  end

  def resume_info(
        %{
          "status" => status,
          "checkpoint" => %{
            "version" => @version,
            "request" => %{"nodes" => saved_nodes},
            "reviewAgents" => review_agents
          },
          "nodes" => nodes
        } = run
      )
      when status in ["failed", "interrupted"] and is_list(saved_nodes) and is_map(review_agents) do
    # A condition failure or an exhausted review has already consumed its input.
    # Continuing with the same input would yield the same result.
    unless Enum.any?(nodes, &match?(%{"nodeType" => "condition", "status" => "failed"}, &1)) do
      pending = pending_ids(nodes)
      runnable = runnable_ids(pending, review_agents)

      providers =
        for %{"type" => "agent", "id" => id, "data" => %{"providerId" => provider}} <-
              saved_nodes,
            MapSet.member?(runnable, id),
            uniq: true,
            do: provider

      tools =
        for %{"id" => id, "toolsMayHaveRun" => true, "label" => label} <- nodes,
            MapSet.member?(pending, id),
            do: label

      %{
        "attempt" => Map.get(run, "resumeCount", 0),
        "providerIds" => providers,
        "toolNodes" => tools
      }
    end
  end

  def resume_info(_), do: nil

  def restore_request(run, providers, locale) do
    %{"request" => request, "locale" => original_locale, "reviewAgents" => review_agents} =
      run["checkpoint"]

    runnable = run["nodes"] |> pending_ids() |> runnable_ids(review_agents)

    request["nodes"]
    |> Enum.reduce_while([], fn
      %{"type" => "agent", "id" => id, "data" => data} = node, nodes ->
        if MapSet.member?(runnable, id) do
          case providers[data["providerId"]] do
            %{"apiKey" => key} = provider when is_binary(key) ->
              config = Map.merge(data, Map.take(provider, ~w(apiKey baseUrl)))
              {:cont, [%{node | "data" => config} | nodes]}

            _ ->
              {:halt,
               {:error,
                text(
                  locale,
                  "Configure the original model provider for “#{data["label"]}” to continue.",
                  "请为「#{data["label"]}」配置原模型提供商后继续。"
                )}}
          end
        else
          {:cont, [node | nodes]}
        end

      node, nodes ->
        {:cont, [node | nodes]}
    end)
    |> case do
      {:error, _} = error -> error
      nodes -> {:ok, %{request | "nodes" => Enum.reverse(nodes)}, original_locale}
    end
  end

  def restore_state(run, graph) do
    by_id = Map.new(run["nodes"], &{&1["id"], &1})

    settled =
      for node <- run["nodes"], settled?(node), into: %{} do
        id = node["id"]
        {id, outcome(node, graph.reviews[id], by_id)}
      end

    remaining =
      Map.new(graph.remaining, fn {id, _} ->
        incoming = Map.get(graph.upstream, id, [])
        {id, Enum.count(incoming, fn {source, _} -> not is_map_key(settled, source) end)}
      end)

    ready =
      for %{"id" => id} <- run["nodes"],
          remaining[id] == 0 and not is_map_key(settled, id),
          do: id

    feedback =
      for {gate, %{writer: writer}} <- graph.reviews,
          not is_map_key(settled, gate),
          feedback = review_feedback(by_id[gate], by_id[writer]),
          into: %{},
          do: {writer, feedback}

    %{ready: :queue.from_list(ready), remaining: remaining, settled: settled, feedback: feedback}
  end

  def reopen(run) do
    run
    |> Map.merge(%{"status" => "running", "finishedAt" => nil, "error" => nil})
    |> Map.update("resumeCount", 1, &(&1 + 1))
    |> Map.update!(
      "nodes",
      &Enum.map(&1, fn node ->
        case node do
          %{"status" => "completed"} -> Map.put(node, "reused", true)
          %{"status" => "skipped", "branchSkipped" => true} -> node
          _ -> reset_node(node)
        end
      end)
    )
  end

  def attempt(node), do: Map.take(node, @attempt_fields)

  defp capture_node(%{"type" => "agent", "data" => data} = node),
    do: %{Map.take(node, ~w(id type data)) | "data" => Map.take(data, @agent_fields)}

  defp capture_node(%{"data" => data} = node),
    do: %{
      Map.take(node, ~w(id type data))
      | "data" => Map.take(data, ~w(label defaultValue field maxReviewRounds))
    }

  defp capture_edges(edges), do: Enum.map(edges, &Map.take(&1, ~w(source target sourceHandle)))

  defp has_provider?(%{"type" => "agent", "data" => data}),
    do: is_binary(data["providerId"]) and data["providerId"] != ""

  defp has_provider?(_), do: true

  defp pending_ids(nodes),
    do: MapSet.new(for node <- nodes, not settled?(node), do: node["id"])

  # A reviewer can still send a completed draft back for another round.
  defp runnable_ids(pending, review_agents) do
    Enum.reduce(review_agents, pending, fn {gate, agents}, runnable ->
      if MapSet.member?(pending, gate), do: Enum.into(agents, runnable), else: runnable
    end)
  end

  defp settled?(%{"status" => "completed"}), do: true
  defp settled?(%{"status" => "skipped", "branchSkipped" => true}), do: true
  defp settled?(_), do: false

  defp outcome(%{"status" => "skipped"}, _, _), do: :skipped

  # A successful review sends the approved draft downstream, while its result
  # in the run history contains the reviewer's verdict.
  defp outcome(%{"selectedBranch" => "true"}, %{writer: writer}, nodes),
    do: {nodes[writer]["result"], "true"}

  defp outcome(node, _, _), do: {node["result"], node["selectedBranch"]}

  defp review_feedback(gate, writer) do
    with %{"reviewRound" => round, "result" => feedback} <-
           Enum.find(gate["previousAttempts"] || [], fn attempt ->
             attempt["selectedBranch"] == "false" and
               attempt["reviewRound"] == gate["reviewRound"] - 1
           end),
         %{"result" => draft} <-
           Enum.find(writer["previousAttempts"] || [], fn attempt ->
             attempt["status"] == "completed" and attempt["reviewRound"] == round
           end) do
      %{round: round + 1, draft: draft, feedback: feedback}
    else
      _ -> nil
    end
  end

  defp reset_node(node) do
    node =
      if node["startedAt"] do
        Map.update(node, "previousAttempts", [attempt(node)], &(&1 ++ [attempt(node)]))
      else
        node
      end

    node
    |> Map.merge(%{
      "status" => "waiting",
      "startedAt" => nil,
      "finishedAt" => nil,
      "result" => nil,
      "error" => nil
    })
    |> Map.drop(~w(selectedBranch branchSkipped reused))
  end
end
