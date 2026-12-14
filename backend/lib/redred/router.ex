defmodule RedRed.Router do
  use Plug.Router, copy_opts_to_assign: :redred_endpoint_token

  alias RedRed.{Model, Plugins, Runs, Schedules, Workflow, Workspace}
  alias RedRed.Workflow.Planner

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

  post "/v1/model-catalog" do
    case Model.list_models(conn.body_params) do
      {:ok, models} -> reply(conn, 200, models)
      {:error, reason} -> reply(conn, 422, reason)
    end
  end

  post "/v1/agent-preview" do
    preview_agent(conn, conn.body_params)
  end

  post "/v1/workflow-plan" do
    case conn.body_params do
      %{"config" => config, "goal" => goal, "locale" => locale} = params
      when is_map(config) and is_binary(goal) and locale in ["en", "zh-CN"] ->
        failure =
          RedRed.Locale.text(locale, "Workflow planning stopped unexpectedly.", "工作流规划意外停止。")

        with_preview(conn, failure, fn ->
          Planner.generate(config, goal, locale, params["roleCandidates"])
        end)

      _ ->
        reply(conn, 422, %{error: "invalidWorkflowPlan"})
    end
  end

  post "/v1/output-schema" do
    respond(
      conn,
      Model.validate_output_schema(conn.body_params["schema"], conn.body_params["locale"])
    )
  end

  get "/v1/workspace" do
    respond(conn, Workspace.call(:load))
  end

  put "/v1/workspace" do
    case conn.body_params do
      %{"revision" => revision, "contents" => contents, "locale" => locale} ->
        respond(conn, Workspace.call({:save, revision, contents, locale}))

      _ ->
        respond(conn, {:error, :invalid_workspace})
    end
  end

  post "/v1/knowledge/:action" do
    operation =
      case action do
        "list" -> :list
        "read" -> :read
        "import" -> :import
        "share" -> :share
        "delete" -> :delete
        _ -> nil
      end

    result =
      case conn.body_params do
        %{"projectId" => project} = params when is_binary(project) and not is_nil(operation) ->
          if valid_knowledge_action?(operation, params) do
            Workspace.call({:knowledge, operation, params, params["locale"]})
          else
            {:error, :invalid_workspace}
          end

        _ ->
          {:error, :invalid_workspace}
      end

    respond(conn, result)
  end

  get "/v1/plugins" do
    respond(conn, Workspace.call({:plugins, :list, nil, nil}))
  end

  post "/v1/plugins" do
    case conn.body_params do
      %{"source" => source, "locale" => locale} when is_binary(source) and source != "" ->
        respond(conn, Workspace.call({:plugins, :install, source, locale}))

      _ ->
        respond(conn, {:error, :invalid_workspace})
    end
  end

  post "/v1/plugins/uninstall" do
    respond(
      conn,
      Workspace.call({:plugins, :uninstall, conn.body_params["id"], conn.body_params["locale"]})
    )
  end

  post "/v1/runs" do
    case Workflow.prepare(conn.body_params, %{"type" => "manual"}) do
      {:ok, snapshot, plan, locale} ->
        respond(conn, Runs.start(snapshot, plan, locale), 202)

      :error ->
        respond(conn, {:error, :invalid_workflow})

      {:error, :storage} = error ->
        respond(conn, error)
    end
  end

  put "/v1/schedules" do
    case conn.body_params do
      %{"schedules" => schedules, "sessionId" => session_id, "revision" => revision} ->
        respond(conn, Schedules.sync(schedules, session_id, revision))

      _ ->
        respond(conn, {:error, :invalid_schedules})
    end
  end

  get "/v1/runs" do
    reply(conn, 200, Runs.list())
  end

  get "/v1/runs/:id" do
    respond(conn, Runs.get(id))
  end

  post "/v1/runs/:id/resume" do
    case conn.body_params do
      %{
        "attempt" => attempt,
        "providers" => providers,
        "toolsConfirmed" => confirmed,
        "locale" => locale
      }
      when is_integer(attempt) and attempt >= 0 and is_map(providers) and is_boolean(confirmed) and
             locale in ["en", "zh-CN"] ->
        respond(conn, Runs.resume(id, attempt, providers, confirmed, locale), 202)

      _ ->
        respond(conn, {:error, :invalid_workflow})
    end
  end

  post "/v1/runs/:id/cancel" do
    respond(conn, Runs.cancel(id))
  end

  delete "/v1/runs/:id" do
    respond(conn, Schedules.delete_run(id))
  end

  match _ do
    respond(conn, {:error, :not_found})
  end

  defp valid_knowledge_action?(:list, _), do: true

  defp valid_knowledge_action?(:share, %{
         "documentId" => id,
         "targetProjectId" => target,
         "enabled" => enabled
       }),
       do: is_binary(id) and is_binary(target) and is_boolean(enabled)

  defp valid_knowledge_action?(:import, %{
         "documentId" => id,
         "name" => name,
         "content" => content
       }),
       do: is_binary(id) and is_binary(name) and is_binary(content)

  defp valid_knowledge_action?(action, %{"documentId" => id}) when action in [:read, :delete],
    do: is_binary(id)

  defp valid_knowledge_action?(_, _), do: false

  defp preview_agent(conn, %{"config" => config, "input" => input, "locale" => locale} = payload)
       when is_map(config) and is_binary(input) and locale in ["en", "zh-CN"] do
    with {:ok, config, plugins} <-
           Workspace.call({:agent_resources, config, payload["projectId"], locale}),
         true <- Model.valid_agent_config?(config, plugins, nil) do
      selected = Plugins.for_agent(config, plugins)

      with_preview(conn, preview_failed(locale), fn ->
        Model.run_agent(config, input, selected, locale)
      end)
    else
      {:error, _} = error -> respond(conn, error)
      _ -> invalid_preview(conn)
    end
  end

  defp preview_agent(conn, _payload), do: invalid_preview(conn)

  defp invalid_preview(conn), do: reply(conn, 422, %{error: "invalidAgentPreview"})

  defp with_preview(conn, failure, work) do
    conn = conn |> json_headers() |> send_chunked(200)
    task = Task.async(work)

    try do
      await_preview(conn, task, failure)
    after
      Task.shutdown(task, :brutal_kill)
    end
  end

  defp await_preview(conn, task, failure) do
    case Task.yield(task, @preview_heartbeat_ms) do
      {:ok, {:ok, result}} -> preview_result(conn, %{result: result})
      {:ok, {:error, reason}} -> preview_result(conn, %{error: reason})
      {:exit, _} -> preview_result(conn, %{error: failure})
      nil -> keep_preview_open(conn, task, failure)
    end
  end

  defp keep_preview_open(conn, task, failure) do
    # JSON permits leading whitespace. A closed client stops the preview task.
    case chunk(conn, " ") do
      {:ok, conn} -> await_preview(conn, task, failure)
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

  defp respond(conn, result, success_status \\ 200)
  defp respond(conn, {:ok, body}, status), do: reply(conn, status, body)
  defp respond(conn, {:error, :not_found}, _status), do: reply(conn, 404, %{error: "notFound"})
  defp respond(conn, {:error, :running}, _status), do: reply(conn, 409, %{error: "running"})
  defp respond(conn, {:error, :busy}, _status), do: reply(conn, 409, %{error: "busy"})

  defp respond(conn, {:error, :not_resumable}, _status),
    do: reply(conn, 409, %{error: "notResumable"})

  defp respond(conn, {:error, :stale_run}, _status), do: reply(conn, 409, %{error: "staleRun"})

  defp respond(conn, {:error, :confirm_tools}, _status),
    do: reply(conn, 409, %{error: "confirmTools"})

  defp respond(conn, {:error, :invalid_workspace}, _status),
    do: reply(conn, 422, %{error: "invalidWorkspace"})

  defp respond(conn, {:error, :invalid_workflow}, _status),
    do: reply(conn, 422, %{error: "invalidWorkflow"})

  defp respond(conn, {:error, :invalid_schedules}, _status),
    do: reply(conn, 422, %{error: "invalidSchedules"})

  defp respond(conn, {:error, :storage}, _status), do: reply(conn, 500, %{error: "storage"})

  defp respond(conn, {:error, message}, _status) when is_binary(message),
    do: reply(conn, 422, %{message: message})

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
