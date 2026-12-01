defmodule RedRed.Schedules do
  use GenServer
  alias RedRed.{Runs, Workflow}

  @interval_ms 15_000

  def start_link(path), do: GenServer.start_link(__MODULE__, path, name: __MODULE__)
  def delete_run(id), do: GenServer.call(__MODULE__, {:delete_run, id}, 35_000)

  def sync(plans, session, revision),
    do: GenServer.call(__MODULE__, {:sync, plans, session, revision}, 35_000)

  @impl true
  def init(path) do
    {:ok, %{path: path, plans: %{}, session: nil, revision: nil, timer: nil}}
  end

  @impl true
  def handle_call({:delete_run, id}, _from, state) do
    # Keep the run record available for deduplication until the queue acknowledges it.
    result =
      case Runs.get(id) do
        {:ok, %{"trigger" => %{"type" => "schedule"}, "status" => status}}
        when status != "running" ->
          with :ok <- ack(state.path, occurrence_id(id)), do: Runs.delete(id)

        {:ok, _} ->
          Runs.delete(id)

        error ->
          error
      end

    {:reply, result, state}
  end

  def handle_call({:sync, plans, session, revision}, _from, state)
      when is_binary(session) and is_integer(revision) and revision >= 0 do
    cond do
      session == state.session and revision <= state.revision ->
        {:reply, {:ok, %{}}, state}

      true ->
        with {:ok, times} <- parse_plans(plans),
             true <- Enum.all?(plans, &valid_plan?/1),
             {:ok, _} <- read_queue(state.path) do
          plans =
            Map.new(
              plans,
              &{&1["projectId"], Map.put(&1, "time", Map.fetch!(times, &1["projectId"]))}
            )

          state = %{state | plans: plans, session: session, revision: revision}
          {:reply, {:ok, %{}}, schedule_tick(state, 0)}
        else
          false -> {:reply, {:error, :invalid_schedules}, state}
          error -> {:reply, error, state}
        end
    end
  end

  def handle_call({:sync, _, _, _}, _from, state),
    do: {:reply, {:error, :invalid_schedules}, state}

  @impl true
  def handle_info({:timeout, timer, :schedule_tick}, %{timer: timer} = state) do
    process_due(state)
    {:noreply, schedule_tick(%{state | timer: nil}, @interval_ms)}
  end

  def handle_info({:timeout, _, :schedule_tick}, state), do: {:noreply, state}

  defp schedule_tick(state, delay) do
    if state.timer, do: Process.cancel_timer(state.timer)
    %{state | timer: :erlang.start_timer(delay, self(), :schedule_tick)}
  end

  defp valid_plan?(%{"projectName" => name, "request" => request, "locale" => locale}),
    do: is_binary(name) and is_map(request) and locale in ["en", "zh-CN"]

  defp valid_plan?(_), do: false

  defp process_due(state) do
    times = Map.new(state.plans, fn {id, plan} -> {id, plan["time"]} end)

    with {:ok, %{"pending" => pending}} <- advance_queue(state.path, times) do
      Enum.reduce_while(pending, :ok, fn trigger, :ok ->
        plan = Map.fetch!(state.plans, trigger["projectId"])

        case dispatch(state.path, trigger, plan) do
          :skip -> {:cont, :ok}
          _ -> {:halt, :ok}
        end
      end)
    end
  end

  defp dispatch(
         path,
         %{
           "runId" => "run-" <> suffix = occurrence,
           "projectId" => project_id,
           "scheduledAt" => time
         },
         plan
       ) do
    id = "run-elixir-" <> suffix

    payload = %{
      "run" => %{
        "id" => id,
        "workflowId" => "project:" <> project_id,
        "workflowName" => plan["projectName"]
      },
      "request" => Map.put(plan["request"], "projectId", project_id),
      "locale" => plan["locale"]
    }

    with {:error, :not_found} <- Runs.get(occurrence),
         {:error, :not_found} <- Runs.get(id) do
      case Workflow.prepare(payload, %{"type" => "schedule", "scheduledAt" => time}) do
        {:ok, snapshot, execution, locale} ->
          with {:ok, _} <- Runs.start(snapshot, execution, locale), do: ack(path, occurrence)

        :error ->
          with :ok <- ack(path, occurrence), do: :skip

        {:error, :storage} = error ->
          error
      end
    else
      {:ok, _} -> with :ok <- ack(path, occurrence), do: :skip
      error -> error
    end
  end

  defp occurrence_id("run-elixir-" <> suffix), do: "run-" <> suffix
  defp occurrence_id(id), do: id

  defp advance_queue(path, times),
    do: update_queue(path, &enqueue_due(&1, times, System.system_time(:millisecond)))

  defp ack(path, id) do
    with {:ok, _} <-
           update_queue(path, fn state ->
             Map.update!(state, "pending", &Enum.reject(&1, fn item -> item["runId"] == id end))
           end),
         do: :ok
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

  # Keep occurrence IDs stable across restarts and match existing run records.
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
      {:ok, next}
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
        else
          _ -> {:error, :storage}
        end

      {:error, :enoent} ->
        {:ok, %{"lastQueuedDate" => %{}, "pending" => []}}

      {:error, _} ->
        {:error, :storage}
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
