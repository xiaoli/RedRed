defmodule RedRed.Model do
  @default_url "https://api.openai.com/v1"
  @connection_message %{"role" => "user", "content" => "Reply with the single word OK."}
  @http_errors %{
    400 => "badRequest",
    401 => "unauthorized",
    403 => "forbidden",
    404 => "notFound",
    429 => "rateLimited"
  }

  def test_connection(config) do
    with {:ok, message} <- complete(config, [@connection_message], 30_000),
         {:ok, _} <- reply_text([message["content"], message["refusal"]]) do
      :ok
    end
  end

  def run_agent(config, input, locale) do
    system =
      [config["role"], config["systemPrompt"]]
      |> Enum.filter(&(is_binary(&1) and String.trim(&1) != ""))
      |> Enum.join("\n\n")

    user = %{"role" => "user", "content" => input}

    messages =
      if system == "", do: [user], else: [%{"role" => "system", "content" => system}, user]

    with {:ok, message} <- complete(config, messages, 90_000),
         {:ok, output} <- reply_text([message["content"]]) do
      {:ok, output}
    else
      {:error, reason} -> {:error, explain(reason, locale)}
    end
  end

  defp reply_text(texts) do
    case Enum.find(texts, &(is_binary(&1) and String.trim(&1) != "")) do
      nil -> {:error, %{kind: "emptyResponse"}}
      text -> {:ok, text}
    end
  end

  defp complete(config, messages, timeout) do
    with {:ok, model} <- model_id(config["modelId"]),
         {:ok, url} <- endpoint(config["baseUrl"]),
         {:ok, headers} <- headers(config["apiKey"]) do
      body =
        %{"model" => model, "messages" => messages}
        |> Map.merge(Map.take(config, ["temperature"]))
        |> then(fn body ->
          case config["reasoningEffort"] do
            effort when is_binary(effort) -> Map.put(body, "reasoning_effort", effort)
            _ -> body
          end
        end)

      Req.post(url,
        json: body,
        headers: headers,
        compressed: false,
        raw: true,
        retry: false,
        redirect: false,
        receive_timeout: timeout,
        connect_options: [timeout: 10_000]
      )
      |> response()
    end
  end

  defp model_id(id) when is_binary(id) do
    case String.trim(id) do
      "" -> model_id(nil)
      model -> {:ok, model}
    end
  end

  defp model_id(_), do: {:error, %{kind: "missingModel"}}

  defp endpoint(base) when base in [nil, ""], do: endpoint(@default_url)

  defp endpoint(base) when is_binary(base) do
    case String.trim(base) do
      "" ->
        endpoint(@default_url)

      base ->
        case URI.new(base) do
          {:ok, %URI{scheme: scheme, host: host, userinfo: nil} = uri}
          when scheme in ["http", "https"] and is_binary(host) and host != "" ->
            path = String.trim_trailing(uri.path || "", "/") <> "/chat/completions"
            {:ok, %URI{uri | path: path, fragment: nil}}

          _ ->
            {:error, %{kind: "invalidBaseUrl"}}
        end
    end
  end

  defp endpoint(_), do: {:error, %{kind: "invalidBaseUrl"}}

  defp headers(nil), do: {:ok, []}

  defp headers(key) when is_binary(key) do
    key = String.trim(key)

    cond do
      key == "" -> {:ok, []}
      Regex.match?(~r/\A[\x20-\x7e]+\z/, key) -> {:ok, [{"authorization", "Bearer " <> key}]}
      true -> {:error, %{kind: "invalidApiKey"}}
    end
  end

  defp headers(_), do: {:error, %{kind: "invalidApiKey"}}

  defp response({:ok, %{status: status, body: body}}) when status in 200..299 do
    case JSON.decode(body) do
      {:ok, %{"choices" => [%{"message" => message} | _]}} when is_map(message) ->
        {:ok, message}

      {:ok, %{"choices" => []}} ->
        {:error, %{kind: "emptyResponse"}}

      _ ->
        {:error, %{kind: "invalidResponse"}}
    end
  end

  defp response({:ok, %{status: status}}) when status in 500..599,
    do: {:error, %{kind: "serverError"}}

  defp response({:ok, %{status: status}}) do
    case Map.fetch(@http_errors, status) do
      {:ok, kind} -> {:error, %{kind: kind}}
      :error -> {:error, %{kind: "http", status: status}}
    end
  end

  defp response({:error, %Req.TransportError{reason: :timeout}}), do: {:error, %{kind: "timeout"}}
  defp response({:error, _}), do: {:error, %{kind: "network"}}

  defp explain(%{kind: kind}, locale) do
    {en, zh} =
      case kind do
        "missingModel" ->
          {"Choose a model for this Agent.", "请为此 Agent 选择模型。"}

        "invalidBaseUrl" ->
          {"Enter a valid HTTP or HTTPS Base URL.", "请输入有效的 HTTP 或 HTTPS 基础 URL。"}

        "invalidApiKey" ->
          {"The API key contains invalid characters.", "API 密钥包含无效字符。"}

        "unauthorized" ->
          {"Authentication failed. Check the API key.", "身份验证失败，请检查 API 密钥。"}

        "rateLimited" ->
          {"The model provider reported a rate limit.", "模型提供商报告请求频率超限。"}

        "timeout" ->
          {"The model request timed out.", "模型请求超时。"}

        "emptyResponse" ->
          {"The provider returned no model text.", "提供商未返回模型文本。"}

        _ ->
          {"The model request failed. Check the provider settings.", "模型请求失败，请检查提供商配置。"}
      end

    if locale == "zh-CN", do: zh, else: en
  end
end
