defmodule RedRed.Runs do
  use GenServer
  alias RedRed.Workflow
  alias RedRed.Workflow.Checkpoint

  def start_link(directory), do: GenServer.start_link(__MODULE__, directory, name: __MODULE__)
  def start(run, plan, locale), do: GenServer.call(__MODULE__, {:start, run, plan, locale})

  def resume(id, attempt, providers, tools_confirmed, locale),
    do:
      GenServer.call(
        __MODULE__,
        {:resume, id, attempt, providers, tools_confirmed, locale},
        35_000
      )

  def get(id), do: GenServer.call(__MODULE__, {:get, id})
  def list, do: GenServer.call(__MODULE__, :list)
  def cancel(id), do: GenServer.call(__MODULE__, {:cancel, id})
  def delete(id), do: GenServer.call(__MODULE__, {:delete, id})
  def update(id, update), do: GenServer.call(__MODULE__, {:update, id, update})

  @impl true
  def init(directory) when is_binary(directory), do: init({directory, nil})

  def init({directory, legacy_directory}) do
    File.mkdir_p!(directory)
    state = %{directory: directory, legacy_directory: legacy_directory, active: %{}}

    for id <- directory_ids(directory, &Workflow.valid_id?/1),
        {:ok, %{"status" => "running"} = run} <- [read(state, id)] do
      save(state, Workflow.finish(run, "interrupted"))
    end

    {:ok, state}
  end

  @impl true
  def handle_call({:start, %{"id" => id} = run, plan, locale}, _from, state) do
    case snapshot(state, id) do
      {:error, :not_found} when map_size(state.active) > 0 ->
        {:reply, {:error, :busy}, state}

      {:error, :not_found} ->
        launch(state, run, plan, locale)

      {:ok, existing} ->
        {:reply, {:ok, public_run(existing)}, state}

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:resume, id, attempt, providers, tools_confirmed, locale}, _from, state) do
    with {:ok, run} <- snapshot(state, id),
         :ok <- check_resume(run, attempt, tools_confirmed),
         :ok <- if(map_size(state.active) == 0, do: :ok, else: {:error, :busy}),
         {:ok, reopened, plan, original_locale} <- Workflow.resume(run, providers, locale) do
      launch(state, reopened, plan, original_locale)
    else
      error -> {:reply, error, state}
    end
  end

  def handle_call({:get, id}, _from, state) do
    result = with {:ok, run} <- snapshot(state, id), do: {:ok, public_run(run)}
    {:reply, result, state}
  end

  def handle_call(:list, _from, state) do
    {runs, unreadable} =
      Enum.reduce(ids(state), {[], 0}, fn id, {runs, unreadable} ->
        case snapshot(state, id) do
          {:ok, run} -> {[Map.drop(run, ~w(nodes error checkpoint)) | runs], unreadable}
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

  defp check_resume(run, attempt, tools_confirmed) do
    case Checkpoint.resume_info(run) do
      %{"attempt" => ^attempt, "toolNodes" => tools} when tools == [] or tools_confirmed ->
        :ok

      %{"attempt" => ^attempt} ->
        {:error, :confirm_tools}

      %{} ->
        {:error, :stale_run}

      nil ->
        {:error, :not_resumable}
    end
  end

  defp launch(state, %{"id" => id} = run, plan, locale) do
    with :ok <- save(state, run) do
      case Task.Supervisor.start_child(RedRed.RunTasks, fn ->
             Workflow.execute(id, plan, locale)
           end) do
        {:ok, pid} ->
          active = Map.put(state.active, id, {pid, Process.monitor(pid)})
          {:reply, {:ok, public_run(run)}, %{state | active: active}}

        {:error, _} ->
          save(state, Workflow.finish(run, "interrupted"))
          {:reply, {:error, :storage}, state}
      end
    else
      error -> {:reply, error, state}
    end
  end

  defp public_run(run) do
    inputs = get_in(run, ["checkpoint", "request", "inputs"])
    inputs = if is_map(inputs), do: inputs, else: %{}

    run
    |> Map.put("inputs", inputs)
    |> Map.put("resume", Checkpoint.resume_info(run))
    |> Map.delete("checkpoint")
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
    directory_ids(state.directory, &Workflow.valid_id?/1) ++
      directory_ids(state.legacy_directory, &legacy_id?/1)
  end

  defp directory_ids(nil, _valid), do: []

  defp directory_ids(directory, valid) do
    case File.ls(directory) do
      {:ok, entries} ->
        for entry <- entries,
            String.ends_with?(entry, ".json"),
            id = Path.rootname(entry),
            valid.(id),
            do: id

      _ ->
        []
    end
  end

  defp legacy_id?(id), do: is_binary(id) and Regex.match?(~r/\Arun-[0-9a-f]{32}\z/, id)

  defp read(state, id) do
    with path when is_binary(path) <- path(state, id),
         {:ok, contents} <- File.read(path),
         {:ok, %{"id" => ^id, "nodes" => nodes, "startedAt" => time} = run} <-
           JSON.decode(contents),
         true <- is_list(nodes) and is_integer(time) do
      {:ok, Map.put_new(run, "trigger", %{"type" => "manual"})}
    else
      nil -> {:error, :not_found}
      {:error, :enoent} -> {:error, :not_found}
      _ -> {:error, :storage}
    end
  end

  defp path(state, id) do
    cond do
      Workflow.valid_id?(id) -> Path.join(state.directory, id <> ".json")
      state.legacy_directory && legacy_id?(id) -> Path.join(state.legacy_directory, id <> ".json")
      true -> nil
    end
  end

  defp save(state, run) do
    if write_json(path(state, run["id"]), run) == :ok, do: :ok, else: {:error, :storage}
  end

  def write_json(path, value) do
    temporary = path <> "." <> Base.url_encode64(:crypto.strong_rand_bytes(12), padding: false)

    try do
      with {:ok, :ok} <-
             File.open(temporary, [:write, :binary, :exclusive], fn file ->
               with :ok <- restrict_permissions(temporary),
                    :ok <- IO.binwrite(file, JSON.encode_to_iodata!(value)) do
                 :file.sync(file)
               end
             end) do
        File.rename(temporary, path)
      end
    after
      File.rm(temporary)
    end
  end

  defp restrict_permissions(path) do
    if match?({:unix, _}, :os.type()), do: File.chmod(path, 0o600), else: :ok
  end
end
