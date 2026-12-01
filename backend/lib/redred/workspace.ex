defmodule RedRed.Workspace do
  use GenServer
  import RedRed.Locale, only: [text: 3]
  alias RedRed.{Knowledge, PluginStore, Runs}

  @library_fields ~w(revision selection workflows workspace)
  @empty %{
    "revision" => 0,
    "selection" => nil,
    "workflows" => [],
    "workspace" => %{},
    "knowledge" => []
  }

  def start_link(directory), do: GenServer.start_link(__MODULE__, directory, name: __MODULE__)
  def call(operation), do: GenServer.call(__MODULE__, operation, 30_000)

  @impl true
  def init(directory) do
    File.mkdir_p!(directory)
    {:ok, directory}
  end

  @impl true
  def handle_call(:load, _from, directory) do
    result =
      with {:ok, contents} <- read(directory), do: {:ok, Map.take(contents, @library_fields)}

    {:reply, result, directory}
  end

  def handle_call({:save, revision, contents, locale}, _from, directory) do
    result =
      with {:ok, previous} <- read(directory),
           :ok <- check_revision(revision, previous["revision"], locale),
           true <- valid_library?(contents) do
        next =
          contents
          |> Map.take(@library_fields)
          |> Map.put("revision", revision + 1)
          |> Map.put(
            "knowledge",
            Knowledge.retain_projects(previous["knowledge"], projects(contents))
          )

        with :ok <- write(directory, next), do: {:ok, revision + 1}
      else
        false -> {:error, :invalid_workspace}
        error -> error
      end

    {:reply, result, directory}
  end

  def handle_call({:knowledge, operation, params, locale}, _from, directory) do
    result =
      with {:ok, contents} <- read(directory) do
        knowledge(directory, contents, operation, params, locale)
      end

    {:reply, result, directory}
  end

  def handle_call({:plugins, operation, params, locale}, _from, directory) do
    store = Path.join(directory, "plugins")

    result =
      case operation do
        :list -> PluginStore.list(store)
        :install -> PluginStore.install(store, params, locale)
        :uninstall -> PluginStore.uninstall(store, params, locale)
      end

    {:reply, result, directory}
  end

  def handle_call({:agent_resources, config, project, locale}, _from, directory) do
    result =
      with {:ok, documents} <- selected_documents(directory, [config]),
           {:ok, config} <- resolve_knowledge(config, documents, project, locale),
           {:ok, plugins} <- load_plugins(directory, [config], locale) do
        {:ok, config, plugins}
      end

    {:reply, result, directory}
  end

  def handle_call({:workflow_resources, request, locale}, _from, directory) do
    project = request["projectId"]

    nodes =
      Enum.map(request["nodes"], fn
        %{"type" => "agent", "data" => data} = node when is_map(data) ->
          %{node | "data" => Map.delete(data, "knowledgeReferences")}

        node ->
          node
      end)

    configs = for %{"type" => "agent", "data" => data} <- nodes, is_map(data), do: data

    request =
      request
      |> Map.take(~w(nodes edges inputs handoffs priorities))
      |> Map.put("nodes", nodes)

    result =
      with {:ok, plugins} <- load_plugins(directory, configs, locale),
           {:ok, documents} <- selected_documents(directory, configs),
           {:ok, updated} <- resolve_nodes(nodes, documents, project, locale) do
        {:ok, %{request | "nodes" => updated}, plugins}
      else
        {:error, error} when is_binary(error) ->
          {:ok, Map.put(request, "preparationError", error), %{}}

        error ->
          error
      end

    {:reply, result, directory}
  end

  defp knowledge(directory, contents, operation, params, locale) do
    documents = contents["knowledge"]
    project = params["projectId"]
    id = params["documentId"]

    case operation do
      :list ->
        {:ok, Knowledge.list(documents, project)}

      :read ->
        Knowledge.read(documents, project, id, locale)

      :import ->
        save_documents(
          directory,
          contents,
          Knowledge.import(documents, projects(contents), params, locale)
        )

      :share ->
        save_documents(
          directory,
          contents,
          Knowledge.share(documents, projects(contents), params, locale)
        )

      :delete ->
        save_documents(directory, contents, Knowledge.delete(documents, project, id, locale))
    end
  end

  defp save_documents(directory, contents, {:ok, docs}) do
    with :ok <- write(directory, %{contents | "knowledge" => docs}), do: {:ok, %{}}
  end

  defp save_documents(_directory, _contents, error), do: error

  defp selected_documents(directory, configs) do
    if Enum.any?(configs, &(Map.get(&1, "knowledgeIds", []) not in [nil, []])) do
      with {:ok, contents} <- read(directory), do: {:ok, contents["knowledge"]}
    else
      {:ok, []}
    end
  end

  defp resolve_nodes(nodes, documents, project, locale) do
    Enum.reduce_while(nodes, {:ok, []}, fn
      %{"type" => "agent", "data" => config} = node, {:ok, collected} when is_map(config) ->
        case resolve_knowledge(config, documents, project, locale) do
          {:ok, data} ->
            {:cont, {:ok, [%{node | "data" => data} | collected]}}

          {:error, reason} ->
            label = config["label"]

            {:halt,
             {:error, text(locale, "Agent “#{label}”: #{reason}", "Agent「#{label}」：#{reason}")}}
        end

      node, {:ok, collected} ->
        {:cont, {:ok, [node | collected]}}
    end)
    |> case do
      {:ok, collected} -> {:ok, Enum.reverse(collected)}
      error -> error
    end
  end

  defp resolve_knowledge(config, documents, project, locale) do
    with {:ok, refs} <-
           Knowledge.resolve(documents, project, config["knowledgeIds"] || [], locale) do
      {:ok, Map.put(config, "knowledgeReferences", refs)}
    end
  end

  defp load_plugins(directory, configs, locale) do
    Enum.reduce_while(configs, {:ok, %{}}, fn config, {:ok, selected} ->
      case PluginStore.resolve(
             Path.join(directory, "plugins"),
             config["pluginIds"] || [],
             selected,
             locale
           ) do
        {:ok, selected} -> {:cont, {:ok, selected}}
        error -> {:halt, error}
      end
    end)
  end

  defp check_revision(value, value, _) when is_integer(value) and value < 4_294_967_295, do: :ok

  defp check_revision(value, value, locale) do
    {:error,
     text(locale, "The workflow library has reached its revision limit.", "工作流列表的保存次数已达上限。")}
  end

  defp check_revision(_, _, locale) do
    {:error,
     text(
       locale,
       "Another window updated the workflow library. Export any unsaved workflows, then reopen RedRed.",
       "另一个窗口已更新工作流列表。请导出未保存的工作流，再重新打开 RedRed。"
     )}
  end

  defp projects(contents) do
    ids =
      case contents["workspace"]["projects"] do
        projects when is_list(projects) -> for %{"id" => id} <- projects, is_binary(id), do: id
        _ -> []
      end

    ["personal" | ids] |> MapSet.new() |> MapSet.delete("examples")
  end

  defp valid_library?(%{"workflows" => workflows, "workspace" => workspace} = contents) do
    is_list(workflows) and is_map(workspace) and valid_selection?(contents["selection"])
  end

  defp valid_library?(_), do: false

  defp valid_selection?(nil), do: true

  defp valid_selection?(%{"kind" => kind, "id" => id}),
    do: kind in ~w(workflow example project) and is_binary(id)

  defp valid_selection?(_), do: false

  defp read(directory) do
    case File.read(Path.join(directory, "workflows.json")) do
      {:ok, bytes} ->
        with {:ok, contents} when is_map(contents) <- JSON.decode(bytes),
             revision when is_integer(revision) and revision in 0..4_294_967_295 <-
               contents["revision"],
             true <- valid_library?(contents),
             documents when is_list(documents) <- Map.get(contents, "knowledge", []),
             true <- Enum.all?(documents, &Knowledge.valid_document?/1) do
          {:ok, Map.merge(@empty, contents)}
        else
          _ -> {:error, :storage}
        end

      {:error, :enoent} ->
        {:ok, @empty}

      _ ->
        {:error, :storage}
    end
  end

  defp write(directory, contents) do
    case Runs.write_json(Path.join(directory, "workflows.json"), contents) do
      :ok -> :ok
      _ -> {:error, :storage}
    end
  end
end
