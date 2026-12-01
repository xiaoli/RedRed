defmodule RedRed.Schedules do
  use GenServer
  alias RedRed.Runs

  def start_link(path), do: GenServer.start_link(__MODULE__, path, name: __MODULE__)
  def advance(plans), do: GenServer.call(__MODULE__, {:advance, plans})
  def acknowledge(id), do: GenServer.call(__MODULE__, {:acknowledge, id})

  @impl true
  def init(path), do: {:ok, path}

  @impl true
  def handle_call({:advance, plans}, _from, path) do
    result =
      with {:ok, daily_times} <- parse_plans(plans) do
        update_queue(path, &enqueue_due(&1, daily_times, System.system_time(:millisecond)))
      end

    {:reply, result, path}
  end

  def handle_call({:acknowledge, id}, _from, path) do
    result =
      update_queue(path, fn state ->
        Map.update!(state, "pending", &Enum.reject(&1, fn trigger -> trigger["runId"] == id end))
      end)

    {:reply, result, path}
  end

  defp parse_plans(plans) when is_list(plans) do
    Enum.reduce_while(plans, {:ok, %{}}, fn
      %{"projectId" => id, "dailyAt" => <<hour::binary-size(2), ":", minute::binary-size(2)>>},
      {:ok, times}
      when is_binary(id) and id != "" ->
        case Time.from_iso8601(hour <> ":" <> minute <> ":00") do
          {:ok, time} -> {:cont, {:ok, Map.put(times, id, time)}}
          _ -> {:halt, {:error, :invalid_schedules}}
        end

      _, _ ->
        {:halt, {:error, :invalid_schedules}}
    end)
  end

  defp parse_plans(_), do: {:error, :invalid_schedules}

  defp enqueue_due(state, times, now) do
    {local_date, _time} = :calendar.system_time_to_local_time(now, :millisecond)
    date = local_date |> Date.from_erl!() |> Date.to_iso8601()
    pending = Enum.filter(state["pending"], &Map.has_key?(times, &1["projectId"]))

    {dates, new_triggers} =
      times
      |> Enum.sort_by(&elem(&1, 0))
      |> Enum.reduce({state["lastQueuedDate"], []}, fn {id, time}, {dates, new_triggers} ->
        if Map.get(dates, id) == date do
          {dates, new_triggers}
        else
          case due_at(local_date, time, now) do
            {:ok, scheduled_at} ->
              trigger = %{
                "runId" => run_id(id, date),
                "projectId" => id,
                "scheduledDate" => date,
                "scheduledAt" => scheduled_at
              }

              {Map.put(dates, id, date), [trigger | new_triggers]}

            :not_due ->
              {dates, new_triggers}
          end
        end
      end)

    %{"lastQueuedDate" => dates, "pending" => pending ++ Enum.reverse(new_triggers)}
  end

  defp due_at(date, time, now) do
    case resolve_local_time(NaiveDateTime.new!(Date.from_erl!(date), time), 180) do
      nil ->
        :not_due

      universal ->
        scheduled_at = :calendar.datetime_to_gregorian_seconds(universal) - unix_epoch_seconds()
        scheduled_at = scheduled_at * 1_000
        if scheduled_at <= now, do: {:ok, scheduled_at}, else: :not_due
    end
  end

  defp resolve_local_time(time, minutes) do
    case :calendar.local_time_to_universal_time_dst(NaiveDateTime.to_erl(time)) do
      [] when minutes > 0 ->
        resolve_local_time(NaiveDateTime.add(time, 60, :second), minutes - 1)

      [] ->
        nil

      candidates ->
        Enum.min(candidates)
    end
  end

  defp unix_epoch_seconds, do: :calendar.datetime_to_gregorian_seconds({{1970, 1, 1}, {0, 0, 0}})

  # Rust uses the same occurrence ID so either executor can share the daily ledger.
  defp run_id(project_id, date) do
    digest =
      :crypto.hash(:sha256, project_id <> ":" <> date)
      |> binary_part(0, 16)
      |> Base.encode16(case: :lower)

    "run-" <> digest
  end

  defp update_queue(path, update) do
    with {:ok, state} <- read_queue(path),
         next = update.(state),
         :ok <- if(next == state, do: :ok, else: Runs.write_json(path, next)) do
      {:ok, List.first(next["pending"])}
    else
      _ -> {:error, :storage}
    end
  end

  defp read_queue(path) do
    case File.read(path) do
      {:ok, contents} ->
        with {:ok, %{"lastQueuedDate" => dates, "pending" => pending} = state} <-
               JSON.decode(contents),
             true <- is_map(dates) and is_list(pending),
             true <- Enum.all?(pending, &valid_trigger?/1) do
          {:ok, state}
        end

      {:error, :enoent} ->
        {:ok, %{"lastQueuedDate" => %{}, "pending" => []}}

      error ->
        error
    end
  end

  defp valid_trigger?(%{
         "runId" => id,
         "projectId" => project_id,
         "scheduledDate" => date,
         "scheduledAt" => scheduled_at
       })
       when is_binary(id) and is_binary(project_id) and is_binary(date) and
              is_integer(scheduled_at) and scheduled_at >= 0,
       do: id == run_id(project_id, date)

  defp valid_trigger?(_), do: false
end
