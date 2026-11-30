defmodule RedRed.Runs do
  use GenServer
  alias RedRed.Workflow

  def start_link(directory), do: GenServer.start_link(__MODULE__, directory, name: __MODULE__)
  def start(run, plan, locale), do: GenServer.call(__MODULE__, {:start, run, plan, locale})
  def get(id), do: GenServer.call(__MODULE__, {:get, id})
  def list, do: GenServer.call(__MODULE__, :list)
  def cancel(id), do: GenServer.call(__MODULE__, {:cancel, id})
  def delete(id), do: GenServer.call(__MODULE__, {:delete, id})
  def update(id, update), do: GenServer.call(__MODULE__, {:update, id, update})

  @impl true
  def init(directory) do
    File.mkdir_p!(directory)
    state = %{directory: directory, active: %{}}

    for id <- ids(state), {:ok, %{"status" => "running"} = run} <- [read(state, id)] do
      save(state, Workflow.finish(run, "interrupted"))
    end

    {:ok, state}
  end

  @impl true
  def handle_call({:start, %{"id" => id} = run, plan, locale}, _from, state) do
    case snapshot(state, id) do
      {:error, :not_found} ->
        with :ok <- save(state, run) do
          case Task.Supervisor.start_child(RedRed.RunTasks, fn ->
                 Workflow.execute(id, plan, locale)
               end) do
            {:ok, pid} ->
              active = Map.put(state.active, id, {pid, Process.monitor(pid)})
              {:reply, {:ok, run}, %{state | active: active}}

            {:error, _} ->
              save(state, Workflow.finish(run, "interrupted"))
              {:reply, {:error, :storage}, state}
          end
        else
          error -> {:reply, error, state}
        end

      existing ->
        {:reply, existing, state}
    end
  end

  def handle_call({:get, id}, _from, state), do: {:reply, snapshot(state, id), state}

  def handle_call(:list, _from, state) do
    {runs, unreadable} =
      Enum.reduce(ids(state), {[], 0}, fn id, {runs, unreadable} ->
        case snapshot(state, id) do
          {:ok, run} -> {[Map.drop(run, ["nodes", "error"]) | runs], unreadable}
          {:error, _} -> {runs, unreadable + 1}
        end
      end)

    ordered = Enum.sort_by(runs, &{&1["startedAt"], &1["id"]}, :desc)
    {:reply, %{runs: ordered, unreadable: unreadable}, state}
  end

  def handle_call({:update, id, update}, {pid, _}, state) do
    with {^pid, _} <- Map.get(state.active, id),
         {:ok, %{"status" => "running"} = run} <- read(state, id) do
      {:reply, save(state, update.(run)), state}
    else
      _ -> {:reply, {:error, :not_found}, state}
    end
  end

  def handle_call({:cancel, id}, _from, state) do
    with {pid, ref} <- Map.get(state.active, id),
         {:ok, %{"status" => "running"} = run} <- read(state, id) do
      case save(state, Workflow.finish(run, "cancelled")) do
        :ok ->
          Process.demonitor(ref, [:flush])
          # A task may be waiting for this GenServer to commit its final result.
          # Kill it without waiting for it to call back into the server.
          Process.exit(pid, :kill)
          {:reply, {:ok, true}, %{state | active: Map.delete(state.active, id)}}

        error ->
          {:reply, error, state}
      end
    else
      _ -> {:reply, {:ok, false}, state}
    end
  end

  def handle_call({:delete, id}, _from, state) do
    result =
      case snapshot(state, id) do
        {:ok, %{"status" => "running"}} ->
          {:error, :running}

        {:ok, _} ->
          if File.rm(path(state, id)) == :ok, do: {:ok, %{}}, else: {:error, :storage}

        error ->
          error
      end

    {:reply, result, state}
  end

  @impl true
  def handle_info({:DOWN, ref, :process, pid, _reason}, state) do
    case Enum.find(state.active, fn {_id, task} -> task == {pid, ref} end) do
      {id, _} ->
        case read(state, id) do
          {:ok, %{"status" => "running"} = run} ->
            save(state, Workflow.finish(run, "interrupted"))

          _ ->
            :ok
        end

        {:noreply, %{state | active: Map.delete(state.active, id)}}

      nil ->
        {:noreply, state}
    end
  end

  defp snapshot(state, id) do
    case read(state, id) do
      {:ok, %{"status" => "running"} = run} ->
        {:ok,
         if(Map.has_key?(state.active, id), do: run, else: Workflow.finish(run, "interrupted"))}

      other ->
        other
    end
  end

  defp ids(state) do
    state.directory
    |> File.ls!()
    |> Enum.filter(&String.ends_with?(&1, ".json"))
    |> Enum.map(&Path.rootname/1)
    |> Enum.filter(&Workflow.valid_id?/1)
  end

  defp read(state, id) do
    with true <- Workflow.valid_id?(id),
         {:ok, contents} <- File.read(path(state, id)),
         {:ok, %{"id" => ^id, "nodes" => nodes, "startedAt" => time} = run} <-
           JSON.decode(contents),
         true <- is_list(nodes) and is_integer(time) do
      {:ok, run}
    else
      false -> {:error, :not_found}
      {:error, :enoent} -> {:error, :not_found}
      _ -> {:error, :storage}
    end
  end

  defp path(state, id), do: Path.join(state.directory, id <> ".json")

  defp save(state, run) do
    if write_json(path(state, run["id"]), run) == :ok, do: :ok, else: {:error, :storage}
  end

  def write_json(path, value) do
    temporary = path <> "." <> Base.url_encode64(:crypto.strong_rand_bytes(12), padding: false)

    try do
      with {:ok, :ok} <-
             File.open(temporary, [:write, :binary, :exclusive], fn file ->
               :ok = File.chmod(temporary, 0o600)
               IO.binwrite(file, JSON.encode_to_iodata!(value))
             end) do
        File.rename(temporary, path)
      end
    after
      File.rm(temporary)
    end
  end
end
