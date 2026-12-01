defmodule RedRed.Router do
  use Plug.Router, copy_opts_to_assign: :redred_endpoint_token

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
    case RedRed.Model.test_connection(conn.body_params) do
      :ok -> reply(conn, 200, %{})
      {:error, reason} -> reply(conn, 422, reason)
    end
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
    |> put_resp_content_type("application/json")
    |> put_resp_header("cache-control", "no-store")
    |> send_resp(status, JSON.encode!(body))
  end
end
