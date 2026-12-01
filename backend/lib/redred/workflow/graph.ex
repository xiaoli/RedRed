defmodule RedRed.Workflow.Graph do
  def build(nodes, edges, handoffs) do
    by_id = Map.new(nodes, &{&1["id"], &1})

    with true <- map_size(by_id) == length(nodes),
         {:ok, connections} <- connections(edges, by_id, :edge),
         {:ok, handoff_connections} <- connections(handoffs, by_id, :handoff),
         connections = connections ++ handoff_connections,
         true <- unique_connections?(connections),
         true <- acyclic?(by_id, connections) do
      upstream =
        Enum.group_by(connections, &elem(&1, 1), fn {source, _, branch} -> {source, branch} end)

      downstream = Enum.group_by(connections, &elem(&1, 0), &elem(&1, 1))
      remaining = Map.new(nodes, &{&1["id"], length(Map.get(upstream, &1["id"], []))})

      if Enum.all?(nodes, &valid_incoming?(&1, Map.fetch!(remaining, &1["id"]))) do
        ready = for %{"id" => id} <- nodes, remaining[id] == 0, do: id

        {:ok,
         %{
           nodes: by_id,
           upstream: upstream,
           downstream: downstream,
           remaining: remaining,
           ready: ready
         }}
      else
        :error
      end
    else
      _ -> :error
    end
  end

  defp connections(edges, nodes, kind) do
    edges
    |> Enum.reduce_while({:ok, []}, fn edge, {:ok, connections} ->
      case connection(edge, nodes, kind) do
        {:ok, connection} -> {:cont, {:ok, [connection | connections]}}
        :error -> {:halt, :error}
      end
    end)
    |> case do
      {:ok, reverse} -> {:ok, Enum.reverse(reverse)}
      :error -> :error
    end
  end

  defp connection(%{"source" => source, "target" => target} = edge, nodes, :edge) do
    with %{"type" => source_type} when source_type != "output" <- nodes[source],
         %{"type" => target_type} when target_type != "input" <- nodes[target],
         {:ok, branch} <- branch(source_type, edge["sourceHandle"]) do
      {:ok, {source, target, branch}}
    else
      _ -> :error
    end
  end

  defp connection(%{"source" => source, "target" => target} = edge, nodes, :handoff) do
    with %{"type" => "output"} <- nodes[source],
         %{"type" => "input"} <- nodes[target],
         true <- is_nil(edge["sourceHandle"]) do
      {:ok, {source, target, nil}}
    else
      _ -> :error
    end
  end

  defp connection(_, _, _), do: :error

  defp unique_connections?(connections) do
    MapSet.size(MapSet.new(connections)) == length(connections)
  end

  defp branch("condition", branch) when branch in ["true", "false"], do: {:ok, branch}
  defp branch("condition", _), do: :error
  defp branch(_, _), do: {:ok, nil}

  defp valid_incoming?(%{"type" => "condition"}, count), do: count == 1
  defp valid_incoming?(%{"type" => "output"}, count), do: count > 0
  defp valid_incoming?(%{"type" => "input"}, count), do: count <= 1
  defp valid_incoming?(_, _), do: true

  defp acyclic?(nodes, connections) do
    graph = :digraph.new([:private])

    try do
      Enum.each(Map.keys(nodes), &:digraph.add_vertex(graph, &1))

      Enum.each(connections, fn {source, target, _branch} ->
        :digraph.add_edge(graph, source, target)
      end)

      :digraph_utils.is_acyclic(graph)
    after
      :digraph.delete(graph)
    end
  end
end
