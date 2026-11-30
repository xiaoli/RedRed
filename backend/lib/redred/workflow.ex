defmodule RedRed.Workflow do
  alias RedRed.{Model, Runs}

  def valid_id?(id), do: is_binary(id) and Regex.match?(~r/\Arun-elixir-[0-9a-f]{32}\z/, id)

  def prepare(%{
        "run" => %{"id" => id, "workflowId" => workflow_id, "workflowName" => name},
        "request" => %{"nodes" => nodes, "edges" => edges, "inputs" => inputs} = request,
        "locale" => locale
      })
      when is_binary(workflow_id) and is_binary(name) and is_list(nodes) and is_list(edges) and
             is_map(inputs) and locale in ["en", "zh-CN"] do
    with true <- valid_id?(id),
         %{"input" => [input], "agent" => [agent], "output" => [output]} <-
           Enum.group_by(nodes, fn
             %{"type" => type} -> type
             _ -> nil
           end),
         true <- length(nodes) == 3 and Enum.all?(nodes, &valid_node?/1),
         true <- MapSet.size(MapSet.new(nodes, & &1["id"])) == 3,
         true <- connected?(edges, input, agent, output),
         true <- request["handoffs"] in [nil, []] and request["priorities"] in [nil, %{}],
         true <- supported_agent?(agent["data"]),
         text when is_binary(text) <-
           Map.get(inputs, input["id"], input["data"]["defaultValue"] || "") do
      run = %{
        "id" => id,
        "workflowId" => workflow_id,
        "workflowName" => name,
        "status" => "running",
        "startedAt" => now(),
        "finishedAt" => nil,
        "trigger" => %{"type" => "manual"},
        "nodes" => Enum.map(nodes, &initial_node/1),
        "error" => nil
      }

      {:ok, run, {input["id"], agent["id"], output["id"], text, agent["data"]}, locale}
    else
      _ -> :error
    end
  end

  def prepare(_), do: :error

  def execute(id, {input, agent, output, text, config}, locale) do
    with :ok <- Runs.update(id, &(&1 |> put_result(input, text) |> start_node(agent))) do
      case Model.run_agent(config, text, locale) do
        {:ok, reply} ->
          Runs.update(
            id,
            &(&1 |> put_result(agent, reply) |> put_result(output, reply) |> finish("completed"))
          )

        {:error, error} ->
          Runs.update(id, &(&1 |> fail_node(agent, error) |> finish("failed", error)))
      end
    end
  end

  def finish(run, status, error \\ nil) do
    time = now()

    nodes =
      Enum.map(run["nodes"], fn node ->
        case {status, node["status"]} do
          {"cancelled", current} when current in ["waiting", "running"] ->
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

  defp valid_node?(%{"id" => id, "data" => %{"label" => label}}),
    do: is_binary(id) and String.trim(id) != "" and is_binary(label)

  defp valid_node?(_), do: false

  defp connected?(edges, input, agent, output) do
    actual =
      Enum.map(edges, fn
        %{"source" => source, "target" => target} -> {source, target}
        _ -> nil
      end)

    expected = [{input["id"], agent["id"]}, {agent["id"], output["id"]}]
    length(edges) == 2 and MapSet.new(actual) == MapSet.new(expected)
  end

  defp supported_agent?(data) do
    data["pluginIds"] in [nil, []] and data["knowledgeIds"] in [nil, []] and
      is_nil(data["outputSchema"])
  end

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

  defp put_result(run, id, text) do
    time = now()
    result = %{"output" => text, "skills" => [], "toolCalls" => []}

    update_node(run, id, fn node ->
      %{
        node
        | "status" => "completed",
          "startedAt" => node["startedAt"] || time,
          "finishedAt" => time,
          "result" => result
      }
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
