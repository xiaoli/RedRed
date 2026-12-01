defmodule RedRed.Workflow.Graph do
  def build(nodes, edges, handoffs) do
    by_id = Map.new(nodes, &{&1["id"], &1})

    with true <- map_size(by_id) == length(nodes),
         {:ok, connections} <- connections(edges, by_id, :edge),
         {:ok, handoff_connections} <- connections(handoffs, by_id, :handoff),
         connections = connections ++ handoff_connections,
         true <- unique_connections?(connections),
         {:ok, reviews, review_nodes} <- review_loops(nodes, by_id, connections),
         connections = Enum.reject(connections, &feedback_edge?(&1, reviews)),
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
           ready: ready,
           reviews: reviews,
           review_nodes: review_nodes
         }}
      else
        :error
      end
    else
      _ -> :error
    end
  end

  defp review_loops(nodes, by_id, connections) do
    incoming = Enum.group_by(connections, &elem(&1, 1))
    outgoing = Enum.group_by(connections, &elem(&1, 0))

    conditions =
      for %{"id" => id, "type" => "condition", "data" => %{"maxReviewRounds" => rounds}} <-
            nodes,
          rounds != nil,
          do: {id, rounds}

    Enum.reduce_while(conditions, {:ok, %{}, %{}}, fn {gate, rounds}, {:ok, reviews, members} ->
      with [{reviewer, ^gate, nil}] <- incoming[gate],
           [{^gate, writer, "false"}] <-
             Enum.filter(outgoing[gate] || [], &(elem(&1, 2) == "false")),
           true <- Enum.any?(outgoing[gate], &(elem(&1, 2) == "true")),
           true <- writer != reviewer,
           %{"type" => "agent"} <- by_id[writer],
           %{"type" => "agent"} <- by_id[reviewer],
           [{^writer, ^reviewer, nil}] <- outgoing[writer],
           [{^reviewer, ^gate, nil}] <- outgoing[reviewer],
           true <- Enum.all?([writer, reviewer, gate], &(not is_map_key(members, &1))) do
        review = %{writer: writer, reviewer: reviewer, max_rounds: rounds}
        members = Map.merge(members, %{writer => gate, reviewer => gate, gate => gate})
        {:cont, {:ok, Map.put(reviews, gate, review), members}}
      else
        _ -> {:halt, :error}
      end
    end)
  end

  defp feedback_edge?({source, target, "false"}, reviews),
    do: match?(%{writer: ^target}, reviews[source])

  defp feedback_edge?(_, _), do: false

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
