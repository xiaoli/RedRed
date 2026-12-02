defmodule RedRed.Workflow do
  alias RedRed.{Model, Plugins, Runs, Workspace}
  alias RedRed.Workflow.{Checkpoint, Graph}

  @max_parallel_nodes 4
  @max_review_rounds 10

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
         {:ok, nodes, plan} <- build_plan(request, locale) do
      run = %{
        "id" => id,
        "workflowId" => workflow_id,
        "workflowName" => name,
        "status" => "running",
        "startedAt" => now(),
        "finishedAt" => nil,
        "trigger" => trigger,
        "nodes" => Enum.map(nodes, &initial_node/1),
        "error" => nil,
        "checkpoint" => Checkpoint.capture(request, locale, plan.reviews)
      }

      {:ok, run, plan, locale}
    else
      {:error, :storage} = error -> error
      _ -> :error
    end
  end

  def prepare(_, _), do: :error

  def resume(run, providers, locale) do
    with {:ok, request, original_locale} <- Checkpoint.restore_request(run, providers, locale),
         {:ok, _nodes, %{preparation_error: nil} = plan} <- build_plan(request, locale) do
      state = Checkpoint.restore_state(run, plan)
      {:ok, Checkpoint.reopen(run), Map.put(plan, :restored, state), original_locale}
    else
      {:ok, _nodes, %{preparation_error: error}} -> {:error, error}
      :error -> {:error, :invalid_workflow}
      {:error, _} = error -> error
    end
  end

  defp build_plan(%{"edges" => edges, "inputs" => inputs} = request, locale) do
    with {:ok, request, plugins} <- Workspace.call({:workflow_resources, request, locale}),
         nodes = request["nodes"],
         error = request["preparationError"],
         true <- nodes != [] and Enum.all?(nodes, &valid_node?/1),
         true <- Enum.all?(nodes, &valid_agent_resources?(&1, plugins, error)),
         handoffs when is_nil(handoffs) or is_list(handoffs) <- request["handoffs"],
         priorities when is_nil(priorities) or is_map(priorities) <- request["priorities"],
         priorities = priorities || %{},
         true <- Enum.all?(inputs, fn {_, text} -> is_binary(text) end),
         {:ok, graph} <- Graph.build(nodes, edges, handoffs || []),
         true <- Enum.all?(priorities, &valid_priority?(&1, graph.nodes)) do
      plan =
        Map.merge(graph, %{
          inputs: inputs,
          priorities: priorities,
          plugins: plugins,
          preparation_error: error
        })

      {:ok, nodes, plan}
    else
      {:error, :storage} = error -> error
      _ -> :error
    end
  end

  def execute(id, %{preparation_error: error}, _locale) when is_binary(error) do
    persist(id, &finish(&1, "failed", error))
  end

  def execute(id, graph, locale) do
    state = %{
      ready: :queue.from_list(graph.ready),
      remaining: graph.remaining,
      settled: %{},
      running: %{},
      feedback: %{}
    }

    dispatch(id, graph, locale, Map.merge(state, Map.get(graph, :restored, %{})))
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
            Map.merge(node, %{
              "status" => "skipped",
              "finishedAt" => time,
              "branchSkipped" => false
            })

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

  defp valid_data?("agent", _), do: true

  defp valid_data?("input", data),
    do: is_nil(data["defaultValue"]) or is_binary(data["defaultValue"])

  defp valid_data?("output", _), do: true

  defp valid_data?("condition", %{"field" => field} = data) when is_binary(field),
    do:
      String.trim(field) != "" and
        data["maxReviewRounds"] in [nil | Enum.to_list(1..@max_review_rounds)]

  defp valid_data?(_, _), do: false

  defp valid_agent_resources?(%{"type" => "agent", "data" => data}, plugins, error),
    do: Model.valid_agent_config?(data, plugins, error)

  defp valid_agent_resources?(_node, _plugins, _error), do: true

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

    gate = graph.review_nodes[node_id]
    review = graph.reviews[gate]

    if (incoming != [] and sources == []) or missing_draft?(review, node_id, sources) do
      persist(
        id,
        &update_node(&1, node_id, fn node ->
          Map.merge(node, %{"status" => "skipped", "finishedAt" => now(), "branchSkipped" => true})
        end)
      )

      settle(state, graph, node_id, :skipped)
    else
      node = Map.fetch!(graph.nodes, node_id)
      input = node_input(graph, node, sources)
      input = review_input(input, state.feedback[node_id], locale)
      plugins = Plugins.for_node(node, graph.plugins)
      round = if review, do: review_round(state, review)
      persist(id, &start_node(&1, node_id, round))
      coordinator = self()
      # Linked tasks stop with the workflow coordinator when the run is cancelled.
      task =
        Task.async(fn ->
          run_node(node, input, plugins, locale, fn ->
            mark_tools_started(coordinator, node_id)
          end)
        end)

      %{state | running: Map.put(state.running, task.ref, {node_id, task})}
    end
  end

  defp missing_draft?(%{reviewer: id, writer: writer}, id, sources),
    do: not List.keymember?(sources, writer, 0)

  defp missing_draft?(_, _, _), do: false

  defp review_round(state, %{writer: writer}) do
    case state.feedback[writer] do
      %{round: round} -> round
      nil -> 1
    end
  end

  defp review_input(input, nil, _locale), do: input

  defp review_input(input, %{draft: draft, feedback: feedback}, locale) do
    original = localized(locale, "Original input", "原始输入")
    previous = localized(locale, "Previous draft", "上一版草稿")
    comments = localized(locale, "Latest review feedback", "本轮验收意见")

    text_result(
      "#{original}\n#{input["output"]}\n\n#{previous}\n#{draft["output"]}\n\n#{comments}\n#{feedback["output"]}"
    )
  end

  defp await_node(id, _graph, _locale, %{running: running}) when map_size(running) == 0 do
    persist(id, &finish(&1, "completed"))
  end

  defp await_node(id, graph, locale, %{running: running} = state) do
    receive do
      {:tools_starting, node_id, pid, ref} ->
        persist(
          id,
          &update_node(&1, node_id, fn node -> Map.put(node, "toolsMayHaveRun", true) end)
        )

        send(pid, {:tools_saved, ref})
        await_node(id, graph, locale, state)

      {ref, outcome} when is_map_key(running, ref) ->
        Process.demonitor(ref, [:flush])
        {{node_id, _task}, running} = Map.pop!(running, ref)
        state = %{state | running: running}

        case outcome do
          {:ok, result, branch} ->
            complete_node(id, graph, locale, state, node_id, result, branch)

          {:error, error} ->
            fail_run(id, state, node_id, error)
        end
    end
  end

  defp complete_node(id, graph, locale, state, node_id, result, branch) do
    case graph.reviews[node_id] do
      nil ->
        persist(id, &put_result(&1, node_id, result, branch))
        dispatch(id, graph, locale, settle(state, graph, node_id, {result, branch}))

      %{writer: writer} when branch == "true" ->
        {draft, nil} = Map.fetch!(state.settled, writer)
        persist(id, &put_result(&1, node_id, result, branch))
        state = %{state | feedback: Map.delete(state.feedback, writer)}
        dispatch(id, graph, locale, settle(state, graph, node_id, {draft, branch}))

      review ->
        retry_review(id, graph, locale, state, node_id, review, result)
    end
  end

  defp retry_review(id, graph, locale, state, gate, review, result) do
    %{writer: writer, reviewer: reviewer, max_rounds: limit} = review
    round = review_round(state, review)

    if round < limit do
      members = [writer, reviewer, gate]

      persist(id, fn run ->
        run |> put_result(gate, result, "false") |> next_review_round(members, round + 1)
      end)

      {draft, nil} = Map.fetch!(state.settled, writer)

      state = %{
        state
        | ready: :queue.in(writer, state.ready),
          # The external predecessors are settled. Wait only for the new draft and review.
          remaining: %{state.remaining | reviewer => 1, gate => 1},
          settled: Map.drop(state.settled, members),
          feedback:
            Map.put(state.feedback, writer, %{round: round + 1, draft: draft, feedback: result})
      }

      dispatch(id, graph, locale, state)
    else
      error =
        localized(
          locale,
          "The draft did not pass review after #{limit} rounds. See the last draft and feedback below.",
          "已验收 #{limit} 轮，末稿仍未通过。可在下方查看末稿和验收意见。"
        )

      fail_run(id, state, gate, error, &put_result(&1, gate, result, "false"))
    end
  end

  defp fail_run(id, state, node_id, error, save_result \\ &Function.identity/1) do
    Enum.each(state.running, fn {_, {_, task}} -> Task.shutdown(task, :brutal_kill) end)
    persist(id, &(&1 |> save_result.() |> fail_node(node_id, error) |> finish("failed", error)))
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

  defp mark_tools_started(coordinator, node_id) do
    ref = make_ref()
    send(coordinator, {:tools_starting, node_id, self(), ref})

    receive do
      {:tools_saved, ^ref} -> :ok
    end
  end

  defp run_node(%{"type" => "agent", "data" => config}, input, plugins, locale, before_tools) do
    with {:ok, result} <- Model.run_agent(config, input["output"], plugins, locale, before_tools) do
      {:ok, result, nil}
    end
  end

  defp run_node(
         %{"type" => "condition", "data" => %{"field" => field}},
         input,
         _plugins,
         locale,
         _before_tools
       ) do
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

  defp run_node(_node, input, _plugins, _locale, _before_tools), do: {:ok, input, nil}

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

  defp start_node(run, id, round) do
    update_node(run, id, fn node ->
      node = %{node | "status" => "running", "startedAt" => now()}
      if round, do: Map.put(node, "reviewRound", round), else: node
    end)
  end

  defp next_review_round(run, members, round) do
    update_in(run["nodes"], fn nodes ->
      Enum.map(nodes, fn node ->
        if node["id"] in members do
          attempts = Map.get(node, "previousAttempts", []) ++ [Checkpoint.attempt(node)]

          node
          |> Map.merge(%{
            "status" => "waiting",
            "startedAt" => nil,
            "finishedAt" => nil,
            "result" => nil,
            "error" => nil,
            "reviewRound" => round,
            "previousAttempts" => attempts
          })
          |> Map.drop(~w(selectedBranch toolsMayHaveRun reused))
        else
          node
        end
      end)
    end)
  end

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
