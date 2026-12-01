defmodule RedRed.Tools do
  alias ExMCP.Client

  @request_timeout 30_000
  @close_timeout 1_500
  @max_pages 8
  @max_response_bytes 1024 * 1024
  @managed_headers ~w(authorization proxy-authorization cookie host accept accept-encoding
                      content-type content-length transfer-encoding connection last-event-id)

  # Installed plugins use their configured headers. An authentication challenge
  # must not open a browser or replay a tool request during an unattended run.
  defmodule ConfiguredHeaders do
    @behaviour ExMCP.Authorization.Provider

    @impl true
    def init(_config), do: {:ok, nil}

    @impl true
    def get_token(state), do: {:ok, nil, state}

    @impl true
    def handle_unauthorized(_challenge, _scopes, state), do: {:error, :unauthorized, state}

    @impl true
    def handle_forbidden(_challenge, _scopes, state), do: {:error, :forbidden, state}
  end

  def valid_connection?(%{"name" => name, "url" => url, "headers" => headers})
      when is_binary(name) and is_binary(url) and is_map(headers) do
    with true <- name != "",
         {:ok, %URI{scheme: scheme, host: host, port: port, userinfo: nil, fragment: nil} = uri} <-
           URI.new(url),
         true <- is_binary(host) and host != "" and port in 1..65_535,
         true <- scheme == "https" or (scheme == "http" and loopback?(host)),
         true <- exact_endpoint?(uri),
         true <- Enum.all?(headers, &valid_header?/1) do
      names = Enum.map(Map.keys(headers), &String.downcase/1)
      length(Enum.uniq(names)) == length(names)
    else
      _ -> false
    end
  end

  def valid_connection?(_), do: false

  def with_discovered(connections, locale, run) do
    with_connections(connections, [], locale, run)
  end

  def definitions(tools), do: Enum.map(tools, & &1.definition)

  def prepare_batch(calls, tools, call_ids, locale) do
    Enum.reduce_while(calls, {:ok, [], call_ids}, fn call, {:ok, prepared, ids} ->
      with {:ok, id} <- validate_id(call["id"], ids, locale),
           {:ok, tool, arguments} <- prepare_call(call, tools, locale) do
        {:cont, {:ok, [{id, tool, arguments} | prepared], MapSet.put(ids, id)}}
      else
        {:error, _} = error -> {:halt, error}
      end
    end)
    |> case do
      {:ok, prepared, ids} -> {:ok, Enum.reverse(prepared), ids}
      error -> error
    end
  end

  def call_batch(calls, locale) do
    Enum.reduce_while(calls, {:ok, []}, fn {id, tool, arguments}, {:ok, results} ->
      params = %{
        "name" => tool.name,
        "arguments" => arguments,
        # In modern Streamable HTTP this keeps the request on a cancellable response stream.
        "_meta" => %{"progressToken" => System.unique_integer([:positive])}
      }

      # Use the request API to avoid the SDK's automatic tools/call retry on a header mismatch.
      result =
        request(fn ->
          Client.make_request(
            tool.client,
            "tools/call",
            params,
            [
              timeout: @request_timeout,
              format: :map,
              retry_policy: false,
              http_stream_retry: :safe_only,
              max_mrtr_rounds: 0
            ],
            @request_timeout
          )
        end)

      case result do
        {:ok, response} when is_map(response) ->
          message = %{"role" => "tool", "tool_call_id" => id, "content" => JSON.encode!(response)}
          {:cont, {:ok, [{message, tool.label} | results]}}

        _ ->
          error = localized(locale, "Tool “#{tool.label}” failed.", "工具「#{tool.label}」执行失败。")
          {:halt, {:error, error}}
      end
    end)
    |> case do
      {:ok, results} -> {:ok, Enum.reverse(results)}
      error -> error
    end
  end

  defp with_connections([], tools, _locale, run), do: run.(tools)

  defp with_connections([{source, connection} | rest], tools, locale, run) do
    owner = self()
    ref = make_ref()
    {session, monitor} = spawn_monitor(fn -> own_session(owner, ref, connection) end)

    receive do
      {^ref, client} ->
        try do
          with {:ok, entries} <- discover(client, source, locale),
               {:ok, discovered} <- register(entries, client, source, length(tools), locale) do
            with_connections(rest, tools ++ discovered, locale, run)
          end
        after
          send(session, {ref, :close})

          receive do
            {:DOWN, ^monitor, :process, ^session, _reason} -> :ok
          after
            @close_timeout + 500 -> Process.demonitor(monitor, [:flush])
          end
        end

      {:DOWN, ^monitor, :process, ^session, _reason} ->
        {:error,
         localized(locale, "Could not connect to MCP server “#{source}”.", "连接 MCP「#{source}」失败。")}
    end
  end

  # Keep SDK exits separate from workflow tasks and close the session when its Agent stops.
  defp own_session(owner, ref, connection) do
    Process.flag(:trap_exit, true)
    owner_ref = Process.monitor(owner)

    with {:ok, client} <- open(connection) do
      send(owner, {ref, client})

      receive do
        {^ref, :close} -> :ok
        {:DOWN, ^owner_ref, :process, ^owner, _reason} -> :ok
      end

      close(client)
    end
  end

  defp open(%{"url" => url, "headers" => headers}) do
    uri = URI.new!(url)
    origin = URI.to_string(%{uri | path: nil, query: nil})

    Client.start_link(
      transport: :http,
      url: origin,
      endpoint: endpoint(uri),
      headers: Enum.map(headers, fn {key, value} -> {String.downcase(key), value} end),
      security: %{trusted_origins: [origin]},
      auth_provider: {ConfiguredHeaders, nil},
      allowed_private_hosts: [uri.host],
      protocol_mode: :prefer_modern,
      use_sse: true,
      stream_handshake_timeout: 1_000,
      reconnect: false,
      health_check_interval: nil,
      establish_timeout: @request_timeout,
      request_timeout: @request_timeout,
      max_response_bytes: @max_response_bytes,
      max_stream_buffer_bytes: @max_response_bytes
    )
  end

  # ExMCP strips trailing slashes from its endpoint option. Keep those URLs on
  # the desktop executor so the request still reaches the configured endpoint.
  defp exact_endpoint?(uri) do
    target = endpoint(uri)
    target == "/" or not String.ends_with?(target, "/")
  end

  defp endpoint(uri), do: URI.to_string(%URI{path: uri.path || "/", query: uri.query})

  defp close(client) do
    cleanup =
      Task.async(fn ->
        request(fn ->
          for id <- Client.get_pending_requests(client) do
            Client.send_cancelled(client, id, "RedRed run stopped")
          end

          Client.stop(client)
        end)
      end)

    case Task.yield(cleanup, @close_timeout) do
      {:ok, :ok} ->
        :ok

      _ ->
        Task.shutdown(cleanup, :brutal_kill)
        Process.exit(client, :kill)
    end
  end

  defp discover(client, source, locale) do
    deadline = System.monotonic_time(:millisecond) + @request_timeout

    with {:ok, capabilities} when is_map(capabilities) <-
           request(fn -> Client.server_capabilities(client) end),
         {:ok, tools} <- discover_tools(client, capabilities, deadline) do
      {:ok, tools}
    else
      _ ->
        {:error,
         localized(
           locale,
           "Could not list tools from MCP server “#{source}”.",
           "读取 MCP「#{source}」的工具失败。"
         )}
    end
  end

  defp discover_tools(client, %{"tools" => tools}, deadline) when is_map(tools) do
    list_pages(client, nil, deadline, @max_pages)
  end

  defp discover_tools(_client, _capabilities, _deadline), do: {:ok, []}

  defp list_pages(_client, _cursor, _deadline, 0), do: :error

  defp list_pages(client, cursor, deadline, remaining) do
    timeout = deadline - System.monotonic_time(:millisecond)

    with true <- timeout > 0,
         {:ok, %{"tools" => tools} = page} when is_list(tools) <-
           request(fn ->
             Client.list_tools(client,
               cursor: cursor,
               timeout: timeout,
               format: :map,
               retry_policy: false
             )
           end) do
      case page["nextCursor"] do
        nil ->
          {:ok, tools}

        next when is_binary(next) and next != "" and next != cursor ->
          with {:ok, rest} <- list_pages(client, next, deadline, remaining - 1) do
            {:ok, tools ++ rest}
          end

        _ ->
          :error
      end
    else
      _ -> :error
    end
  end

  defp register(entries, client, source, offset, locale) do
    entries
    |> Enum.with_index(offset + 1)
    |> Enum.reduce_while({:ok, [], MapSet.new()}, fn {entry, index}, {:ok, tools, names} ->
      with %{"name" => name, "inputSchema" => schema}
           when is_binary(name) and name != "" and
                  is_map(schema) <- entry,
           false <- MapSet.member?(names, name),
           {:ok, validator} <- JSV.build(schema, atoms: false, warnings: :silence) do
        label = source <> "/" <> name
        alias_name = "tool_#{index}"
        description = if is_binary(entry["description"]), do: entry["description"], else: ""

        tool = %{
          client: client,
          name: name,
          alias: alias_name,
          label: label,
          validator: validator,
          definition: %{
            "type" => "function",
            "function" => %{
              "name" => alias_name,
              "description" => label <> "\n" <> description,
              "parameters" => schema
            }
          }
        }

        {:cont, {:ok, [tool | tools], MapSet.put(names, name)}}
      else
        _ ->
          error =
            localized(
              locale,
              "MCP server “#{source}” returned an invalid or duplicate tool definition.",
              "MCP「#{source}」返回了无效或重复的工具定义。"
            )

          {:halt, {:error, error}}
      end
    end)
    |> case do
      {:ok, tools, _names} -> {:ok, Enum.reverse(tools)}
      error -> error
    end
  end

  defp validate_id(id, ids, locale) do
    if is_binary(id) and String.trim(id) != "" and not MapSet.member?(ids, id) do
      {:ok, id}
    else
      {:error,
       localized(
         locale,
         "The model returned an empty or duplicate tool call ID.",
         "模型返回了空白或重复的工具调用 ID。"
       )}
    end
  end

  defp prepare_call(
         %{"type" => "function", "function" => %{"name" => name, "arguments" => encoded}},
         tools,
         locale
       ) do
    case Enum.find(tools, &(&1.alias == name)) do
      nil ->
        {:error,
         localized(
           locale,
           "The model requested a tool this Agent cannot use.",
           "模型请求了当前 Agent 无法使用的工具。"
         )}

      tool ->
        with true <- is_binary(encoded),
             {:ok, arguments} when is_map(arguments) <- JSON.decode(encoded),
             true <- JSV.valid?(arguments, tool.validator, cast: false) do
          {:ok, tool, arguments}
        else
          _ ->
            {:error,
             localized(
               locale,
               "Invalid arguments for tool “#{tool.label}”.",
               "工具「#{tool.label}」的参数无效。"
             )}
        end
    end
  end

  defp prepare_call(_call, _tools, locale) do
    {:error, localized(locale, "The model requested an unsupported tool type.", "模型请求了不支持的工具类型。")}
  end

  defp request(send_request) do
    send_request.()
  catch
    :exit, _ -> :error
  end

  defp loopback?("localhost"), do: true

  defp loopback?(host) do
    case :inet.parse_address(String.to_charlist(host)) do
      {:ok, {127, _, _, _}} -> true
      {:ok, {0, 0, 0, 0, 0, 0, 0, 1}} -> true
      _ -> false
    end
  end

  defp valid_header?({name, value}) when is_binary(name) and is_binary(value) do
    lower = String.downcase(name)

    Regex.match?(~r/\A[!#$%&'*+\-.^_`|~0-9A-Za-z]+\z/, name) and
      Regex.match?(~r/\A[\x09\x20-\x7e]*\z/, value) and
      lower not in @managed_headers and not String.starts_with?(lower, "mcp-")
  end

  defp valid_header?(_), do: false

  defp localized("zh-CN", _en, zh), do: zh
  defp localized(_locale, en, _zh), do: en
end
