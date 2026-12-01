defmodule RedRed.Router do
  use Plug.Router, copy_opts_to_assign: :redred_endpoint_token

  alias RedRed.{Model, Plugins}

  @preview_heartbeat_ms 1_000

  plug(:authenticate)

  plug(Plug.Parsers,
    parsers: [:json],
    json_decoder: JSON,
    length: 2 * 1024 * 1024
  )

  plug(:match)
  plug(:dispatch)

  defp authenticate(%{method: "GET", path_info: ["v1", "identity", challenge]} = conn, _opts)
       when byte_size(challenge) == 32 do
    {token, assigns} = Map.pop!(conn.assigns, :redred_endpoint_token)
    signature = :crypto.mac(:hmac, :sha256, token, challenge)
    %{conn | assigns: assigns} |> reply(200, :binary.bin_to_list(signature)) |> halt()
  end

  defp authenticate(conn, _opts) do
    {token, assigns} = Map.pop!(conn.assigns, :redred_endpoint_token)
    conn = %{conn | assigns: assigns}

    case get_req_header(conn, "authorization") do
      ["Bearer " <> candidate] ->
        if Plug.Crypto.secure_compare(candidate, token), do: conn, else: unauthorized(conn)

      _ ->
        unauthorized(conn)
    end
  end

  defp unauthorized(conn), do: conn |> reply(401, %{error: "unauthorized"}) |> halt()

  post "/v1/model-connection" do
    case Model.test_connection(conn.body_params) do
      :ok -> reply(conn, 200, %{})
      {:error, reason} -> reply(conn, 422, reason)
    end
  end

  post "/v1/agent-preview" do
    preview_agent(conn, conn.body_params)
  end

  post "/v1/runs" do
    start_run(conn)
  end

  post "/v1/scheduled-runs" do
    case conn.body_params do
      %{"scheduledAt" => time} when is_integer(time) and time >= 0 ->
        start_run(conn, %{"type" => "schedule", "scheduledAt" => time})

      _ ->
        respond(conn, {:error, :invalid_schedules})
    end
  end

  post "/v1/schedules/advance" do
    respond(conn, RedRed.Schedules.advance(conn.body_params["schedules"]))
  end

  post "/v1/schedules/:id/ack" do
    respond(conn, RedRed.Schedules.acknowledge(id))
  end

  get "/v1/runs" do
    reply(conn, 200, RedRed.Runs.list())
  end

  get "/v1/runs/:id" do
    respond(conn, RedRed.Runs.get(id))
  end

  post "/v1/runs/:id/cancel" do
    respond(conn, RedRed.Runs.cancel(id))
  end

  delete "/v1/runs/:id" do
    respond(conn, RedRed.Runs.delete(id))
  end

  match _ do
    respond(conn, {:error, :not_found})
  end

  defp preview_agent(conn, %{"config" => config, "input" => input, "locale" => locale} = payload)
       when is_map(config) and is_binary(input) and locale in ["en", "zh-CN"] do
    with {:ok, plugins} <- Plugins.prepare(payload),
         true <- Model.valid_agent_config?(config, plugins, nil) do
      selected = Plugins.for_agent(config, plugins)
      conn = conn |> json_headers() |> send_chunked(200)
      task = Task.async(fn -> Model.run_agent(config, input, selected, locale) end)

      try do
        await_preview(conn, task, locale)
      after
        Task.shutdown(task, :brutal_kill)
      end
    else
      _ -> invalid_preview(conn)
    end
  end

  defp preview_agent(conn, _payload), do: invalid_preview(conn)

  defp invalid_preview(conn), do: reply(conn, 422, %{error: "invalidAgentPreview"})

  defp await_preview(conn, task, locale) do
    case Task.yield(task, @preview_heartbeat_ms) do
      {:ok, {:ok, result}} -> preview_result(conn, %{result: result})
      {:ok, {:error, reason}} -> preview_result(conn, %{error: reason})
      {:exit, _} -> preview_result(conn, %{error: preview_failed(locale)})
      nil -> keep_preview_open(conn, task, locale)
    end
  end

  defp keep_preview_open(conn, task, locale) do
    # JSON permits leading whitespace. A closed client stops the preview task.
    case chunk(conn, " ") do
      {:ok, conn} -> await_preview(conn, task, locale)
      {:error, _} -> conn
    end
  end

  defp preview_result(conn, result) do
    case chunk(conn, JSON.encode!(result)) do
      {:ok, conn} -> conn
      {:error, _} -> conn
    end
  end

  defp preview_failed("zh-CN"), do: "Agent 试跑意外停止。"
  defp preview_failed("en"), do: "The Agent preview stopped unexpectedly."

  defp start_run(conn, trigger \\ %{"type" => "manual"}) do
    case RedRed.Workflow.prepare(conn.body_params, trigger) do
      {:ok, snapshot, plan, locale} ->
        respond(conn, RedRed.Runs.start(snapshot, plan, locale), 202)

      :error ->
        respond(conn, {:error, :invalid_workflow})
    end
  end

  defp respond(conn, result, success_status \\ 200)
  defp respond(conn, {:ok, body}, status), do: reply(conn, status, body)
  defp respond(conn, {:error, :not_found}, _status), do: reply(conn, 404, %{error: "notFound"})
  defp respond(conn, {:error, :running}, _status), do: reply(conn, 409, %{error: "running"})

  defp respond(conn, {:error, :invalid_workflow}, _status),
    do: reply(conn, 422, %{error: "invalidWorkflow"})

  defp respond(conn, {:error, :invalid_schedules}, _status),
    do: reply(conn, 422, %{error: "invalidSchedules"})

  defp respond(conn, {:error, :storage}, _status), do: reply(conn, 500, %{error: "storage"})

  defp reply(conn, status, body) do
    conn
    |> json_headers()
    |> send_resp(status, JSON.encode!(body))
  end

  defp json_headers(conn) do
    conn
    |> put_resp_content_type("application/json")
    |> put_resp_header("cache-control", "no-store")
  end
end
