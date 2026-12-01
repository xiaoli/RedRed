defmodule RedRed.PluginStore do
  import RedRed.Locale, only: [text: 3]
  alias RedRed.{Runs, Tools}

  @manifest "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
  @mcp_manifest "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"
  @component_bytes 128 * 1024
  @manifest_fields ~w($schema name version description author homepage repository license keywords extensions)

  def list(directory) do
    case File.ls(directory) do
      {:ok, entries} ->
        entries
        |> Enum.filter(&(String.starts_with?(&1, "plugin-") and String.ends_with?(&1, ".json")))
        |> Enum.sort()
        |> Enum.reduce_while({:ok, []}, fn entry, {:ok, result} ->
          case load(Path.join(directory, entry)) do
            {:ok, plugin} -> {:cont, {:ok, [summary(plugin) | result]}}
            error -> {:halt, error}
          end
        end)
        |> case do
          {:ok, plugins} -> {:ok, Enum.sort_by(plugins, & &1["id"])}
          error -> error
        end

      {:error, :enoent} ->
        {:ok, []}

      _ ->
        {:error, :storage}
    end
  end

  def install(directory, source, locale) do
    with {:ok, plugin} <- read_package(source, locale),
         :ok <- File.mkdir_p(directory),
         path = installed_path(directory, plugin["name"]),
         {:error, :enoent} <- File.lstat(path),
         :ok <- Runs.write_json(path, plugin) do
      {:ok, summary(plugin)}
    else
      {:ok, _} ->
        {:error, text(locale, "This plugin is already installed.", "该插件已安装。")}

      {:error, reason} when is_binary(reason) ->
        {:error, reason}

      _ ->
        {:error, :storage}
    end
  end

  def uninstall(directory, id, locale) do
    if valid_name?(id, :plugin) do
      case File.rm(installed_path(directory, id)) do
        :ok -> {:ok, %{}}
        {:error, :enoent} -> {:ok, %{}}
        _ -> {:error, :storage}
      end
    else
      {:error, text(locale, "Invalid plugin ID.", "插件 ID 无效")}
    end
  end

  def resolve(directory, ids, selected, locale) when is_list(ids) do
    Enum.reduce_while(ids, {:ok, selected}, fn id, {:ok, selected} ->
      cond do
        Map.has_key?(selected, id) ->
          {:cont, {:ok, selected}}

        valid_name?(id, :plugin) ->
          case load(installed_path(directory, id)) do
            {:ok, %{"name" => ^id, "skills" => skills, "connections" => connections}} ->
              {:cont, {:ok, Map.put(selected, id, %{skills: skills, connections: connections})}}

            _ ->
              {:halt, {:error, text(locale, "Could not load plugin “#{id}”.", "无法加载插件「#{id}」。")}}
          end

        true ->
          {:halt, {:error, text(locale, "Invalid plugin ID.", "插件 ID 无效")}}
      end
    end)
  end

  def resolve(_directory, _ids, _selected, locale) do
    {:error, text(locale, "Invalid plugin selection.", "插件选择无效。")}
  end

  defp summary(plugin) do
    plugin
    |> Map.take(~w(version description warnings))
    |> Map.put("id", plugin["name"])
    |> Map.put("skills", Enum.map(plugin["skills"], & &1["name"]))
    |> Map.put("connections", Enum.map(plugin["connections"], &Map.take(&1, ~w(name url))))
  end

  defp load(path) do
    with {:ok, bytes} <- File.read(path),
         {:ok,
          %{
            "name" => name,
            "skills" => skills,
            "connections" => connections,
            "warnings" => warnings
          } = plugin}
         when is_binary(name) and is_list(warnings) <- JSON.decode(bytes),
         true <- RedRed.Plugins.valid_skills?(skills),
         true <- is_list(connections) and Enum.all?(connections, &Tools.valid_connection?/1) do
      {:ok, plugin}
    else
      _ -> {:error, :storage}
    end
  end

  defp installed_path(directory, id), do: Path.join(directory, "plugin-#{id}.json")

  defp read_package(root, locale) do
    with {:ok, manifest} <- read_json(root, "plugin.json", locale),
         :ok <- validate_manifest(manifest, locale) do
      warnings =
        for key <- Enum.sort(Map.keys(manifest)), key not in @manifest_fields do
          text(locale, "Ignored manifest field “#{key}”.", "忽略清单字段「#{key}」")
        end

      {skills, skill_warnings} = read_skills(root, locale)
      {connections, connection_warnings} = read_connections(root, locale)
      warnings = warnings ++ skill_warnings ++ connection_warnings

      case {skills, connections, warnings} do
        {[], [], []} ->
          {:error,
           text(
             locale,
             "The plugin requires at least one skill or MCP connection.",
             "插件需要至少一个技能或 MCP 连接"
           )}

        {[], [], warnings} ->
          {:error, Enum.join(warnings, text(locale, " ", "，"))}

        _ ->
          {:ok,
           Map.merge(Map.take(manifest, ~w(name description version)), %{
             "skills" => skills,
             "connections" => connections,
             "warnings" => warnings
           })}
      end
    end
  end

  defp validate_manifest(%{"$schema" => @manifest, "name" => name} = manifest, locale) do
    if valid_name?(name, :plugin) and
         Enum.all?(~w(version description), fn key ->
           is_nil(manifest[key]) or is_binary(manifest[key])
         end) do
      :ok
    else
      {:error, text(locale, "Check the plugin name, version, and description.", "请检查插件名称、版本和说明。")}
    end
  end

  defp validate_manifest(_, locale) do
    {:error,
     text(
       locale,
       "plugin.json requires an Agent Plugins 1.0.0 manifest.",
       "plugin.json 需要 Agent Plugins 1.0.0 清单"
     )}
  end

  defp read_skills(root, locale) do
    directory = Path.join(root, "skills")

    case File.lstat(directory) do
      {:error, :enoent} ->
        {[], []}

      {:ok, %{type: :directory}} ->
        case File.ls(directory) do
          {:ok, names} ->
            directories =
              for name <- Enum.sort(names),
                  not String.starts_with?(name, "."),
                  path = Path.join(directory, name),
                  {:ok, %{type: :directory}} <- [File.lstat(path)],
                  do: {name, path}

            collect(directories, fn {name, path} ->
              case read_skill(name, path, locale) do
                {:error, error} ->
                  {:error, text(locale, "Skill #{name}: #{error}", "技能 #{name}：#{error}")}

                success ->
                  success
              end
            end)

          {:error, reason} ->
            {[], [file_error("skills", reason, locale)]}
        end

      _ ->
        {[],
         [
           text(
             locale,
             "skills must be a regular directory inside the plugin folder.",
             "skills 必须是插件目录内的普通目录"
           )
         ]}
    end
  end

  defp read_skill(name, path, locale) do
    with {:ok, contents} <- read_component(path, "SKILL.md", locale),
         [_, header, instructions] <-
           Regex.run(~r/\A---\n(.*?)\n---(?:\n(.*)|\z)/s, String.replace(contents, "\r\n", "\n"),
             capture: [0, 1, 2]
           ),
         {:ok, %{"name" => ^name, "description" => description}} when is_binary(description) <-
           YamlElixir.read_from_string(header),
         true <-
           valid_name?(name, :skill) and String.trim(description) != "" and
             String.length(description) <= 1024 do
      {:ok,
       %{
         "name" => name,
         "description" => description,
         "instructions" => String.trim(instructions)
       }}
    else
      {:error, error} when is_binary(error) ->
        {:error, error}

      _ ->
        {:error,
         text(
           locale,
           "SKILL.md requires a YAML name matching its folder and a description of 1–1024 characters.",
           "SKILL.md 需要 YAML 元数据，名称须与目录名一致，说明须有 1–1024 个字符。"
         )}
    end
  end

  defp read_connections(root, locale) do
    case File.lstat(Path.join(root, "mcp.json")) do
      {:error, :enoent} ->
        {[], []}

      _ ->
        case read_json(root, "mcp.json", locale) do
          {:ok, %{"$schema" => @mcp_manifest, "mcpServers" => servers} = manifest}
          when is_map(servers) and map_size(manifest) == 2 ->
            collect(Enum.sort(servers), fn {name, config} ->
              case connection(name, config, locale) do
                {:error, error} ->
                  {:error, text(locale, "MCP “#{name}”: #{error}", "MCP「#{name}」：#{error}")}

                success ->
                  success
              end
            end)

          {:ok, _} ->
            {[],
             [
               text(
                 locale,
                 "mcp.json requires an Agent Plugins 1.0.0 manifest.",
                 "mcp.json 需要 Agent Plugins 1.0.0 清单"
               )
             ]}

          {:error, reason} ->
            {[], [reason]}
        end
    end
  end

  defp connection(name, %{"type" => "streamable-http", "url" => url} = config, locale) do
    connection = %{"name" => name, "url" => url, "headers" => Map.get(config, "headers", %{})}

    if Map.keys(config) -- ~w(type url headers) == [] and Tools.valid_connection?(connection) do
      {:ok, connection}
    else
      {:error,
       text(
         locale,
         "Invalid Streamable HTTP URL, headers, or configuration.",
         "Streamable HTTP 地址、请求头或配置无效。"
       )}
    end
  end

  defp connection(_name, _config, locale) do
    {:error, text(locale, "Use the Streamable HTTP transport.", "当前支持 Streamable HTTP。")}
  end

  defp collect(entries, read) do
    {values, warnings} =
      Enum.reduce(entries, {[], []}, fn entry, {values, warnings} ->
        case read.(entry) do
          {:ok, value} -> {[value | values], warnings}
          {:error, warning} -> {values, [warning | warnings]}
        end
      end)

    {Enum.reverse(values), Enum.reverse(warnings)}
  end

  defp read_json(directory, name, locale) do
    with {:ok, contents} <- read_component(directory, name, locale) do
      case JSON.decode(contents) do
        {:ok, value} -> {:ok, value}
        _ -> {:error, text(locale, "Could not read #{name} as JSON.", "无法读取 #{name} 的 JSON 内容。")}
      end
    end
  end

  defp read_component(directory, name, locale) do
    path = Path.join(directory, name)

    with {:ok, %{type: :regular}} <- File.lstat(path),
         {:ok, value} <- File.open(path, [:read, :binary], &IO.binread(&1, @component_bytes + 1)) do
      case value do
        :eof ->
          {:ok, ""}

        bytes when is_binary(bytes) and byte_size(bytes) > @component_bytes ->
          {:error, text(locale, "#{name} exceeds 128 KiB.", "#{name} 超过 128 KiB")}

        bytes when is_binary(bytes) ->
          if String.valid?(bytes),
            do: {:ok, bytes},
            else: {:error, text(locale, "#{name} must use UTF-8.", "#{name} 必须使用 UTF-8。")}

        {:error, reason} ->
          {:error, file_error(name, reason, locale)}
      end
    else
      {:error, reason} ->
        {:error, file_error(name, reason, locale)}

      _ ->
        {:error,
         text(
           locale,
           "#{name} must be a regular file inside the plugin folder.",
           "#{name} 必须是插件目录内的普通文件"
         )}
    end
  end

  defp file_error(name, reason, locale),
    do:
      text(
        locale,
        "#{name}: #{:file.format_error(reason)}",
        "#{name}：#{:file.format_error(reason)}"
      )

  defp valid_name?(name, kind) when is_binary(name) do
    pattern =
      if kind == :plugin,
        do: ~r/\A[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?\z/,
        else: ~r/\A[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\z/

    Regex.match?(pattern, name) and not String.contains?(name, ["..", "--"])
  end

  defp valid_name?(_, _), do: false
end
