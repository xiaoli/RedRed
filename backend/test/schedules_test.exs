defmodule RedRed.SchedulesTest do
  use ExUnit.Case

  @moduletag :tmp_dir
  @run_id "run-elixir-00000000000000000000000000000001"

  setup %{tmp_dir: directory} do
    queue = Path.join(directory, "project-schedules.json")
    start_supervised!({Task.Supervisor, name: RedRed.RunTasks})
    start_supervised!({RedRed.Workspace, directory})
    start_supervised!({RedRed.Runs, Path.join(directory, "runs")})
    start_supervised!({RedRed.Schedules, queue})
    {:ok, queue: queue, router: RedRed.Router.init("test-token")}
  end

  test "daily plans wait for the active run and proceed past an invalid graph", %{
    queue: queue,
    router: router
  } do
    model = serve_model()
    request = %{"nodes" => [agent(model)], "edges" => [], "inputs" => %{}}

    assert %{status: 202} =
             send_request(router, :post, "/v1/runs", %{
               "run" => %{"id" => @run_id, "workflowId" => "manual", "workflowName" => "Manual"},
               "request" => request,
               "locale" => "en"
             })

    assert_receive {:model_request, manual}, 2_000
    invalid = plan("a-invalid", %{request | "nodes" => []})
    valid = plan("b-valid", request)
    assert %{status: 200} = sync(router, [invalid, valid], 1)

    pending =
      eventually(fn ->
        case read_queue(queue) do
          %{"pending" => [%{"projectId" => "b-valid"} = occurrence]} -> occurrence
          _ -> nil
        end
      end)

    assert pending["scheduledAt"] <= System.system_time(:millisecond)
    refute File.read!(queue) =~ "apiKey"
    refute_received {:model_request, _}

    send(manual, :reply)
    eventually(fn -> status(@run_id) == "completed" end)
    assert %{status: 200} = sync(router, [invalid, valid], 2)
    assert_receive {:model_request, scheduled}, 2_000
    send(scheduled, :reply)

    id = occurrence_run(pending)
    eventually(fn -> status(id) == "completed" end)

    assert {:ok,
            %{
              "workflowId" => "project:b-valid",
              "trigger" => %{
                "type" => "schedule",
                "scheduledAt" => time
              }
            }} = RedRed.Runs.get(id)

    assert time == pending["scheduledAt"]

    assert %{"pending" => [], "lastQueuedDate" => %{"a-invalid" => date, "b-valid" => date}} =
             read_queue(queue)

    assert date == today()

    assert %{status: 200} = sync(router, [invalid, valid], 2)
    refute_receive {:model_request, _}, 100
  end

  test "a recorded occurrence is acknowledged after a retry without dispatching it again", %{
    queue: queue,
    router: router
  } do
    model = serve_model()
    request = %{"nodes" => [agent(model)], "edges" => [], "inputs" => %{}}
    valid = plan("trial", request)
    date = today()
    digest = :crypto.hash(:sha256, "trial:" <> date) |> binary_part(0, 16)

    occurrence = %{
      "runId" => "run-" <> Base.encode16(digest, case: :lower),
      "projectId" => "trial",
      "scheduledDate" => date,
      "scheduledAt" => System.system_time(:millisecond) - 1_000
    }

    id = occurrence_run(occurrence)
    pending = %{"lastQueuedDate" => %{"trial" => date}, "pending" => [occurrence]}
    assert :ok = RedRed.Runs.write_json(queue, pending)

    assert :ok =
             RedRed.Runs.write_json(Path.join([Path.dirname(queue), "runs", id <> ".json"]), %{
               id: id,
               workflowId: "project:trial",
               nodes: [],
               startedAt: occurrence["scheduledAt"],
               status: "completed",
               trigger: %{type: "schedule", scheduledAt: occurrence["scheduledAt"]}
             })

    assert %{status: 200} = sync(router, [valid], 1)
    eventually(fn -> match?(%{"pending" => []}, read_queue(queue)) end)
    refute_received {:model_request, _}

    # Deleting a run before its queue acknowledgement must also retire that occurrence.
    assert :ok = RedRed.Runs.write_json(queue, pending)
    assert %{status: 200} = send_request(router, :delete, "/v1/runs/#{id}", %{})
    assert %{status: 200} = sync(router, [valid], 2)
    assert %{"pending" => []} = read_queue(queue)
    assert {:error, :not_found} = RedRed.Runs.get(id)
    refute_receive {:model_request, _}, 100
  end

  defmodule Fixture do
    import Plug.Conn

    def init(owner), do: owner

    def call(conn, owner) do
      send(owner, {:model_request, self()})

      receive do
        :reply -> send_resp(conn, 200, ~s({"choices":[{"message":{"content":"ok"}}]}))
      after
        2_000 -> send_resp(conn, 503, "")
      end
    end
  end

  defp serve_model do
    server =
      start_supervised!(
        {Bandit, plug: {Fixture, self()}, ip: {127, 0, 0, 1}, port: 0, startup_log: false}
      )

    {:ok, {_, port}} = ThousandIsland.listener_info(server)
    "http://127.0.0.1:#{port}"
  end

  defp agent(model) do
    %{
      "id" => "agent",
      "type" => "agent",
      "data" => %{
        "label" => "Agent",
        "modelId" => "fixture",
        "baseUrl" => model,
        "apiKey" => "secret"
      }
    }
  end

  defp plan(id, request) do
    %{
      "projectId" => id,
      "projectName" => id,
      "dailyAt" => "00:00",
      "locale" => "en",
      "request" => request
    }
  end

  defp today do
    {date, _} = :calendar.local_time()
    date |> Date.from_erl!() |> Date.to_iso8601()
  end

  defp sync(router, plans, revision) do
    send_request(router, :put, "/v1/schedules", %{
      "schedules" => plans,
      "sessionId" => "test",
      "revision" => revision
    })
  end

  defp send_request(router, method, path, body) do
    Plug.Test.conn(method, path, JSON.encode!(body))
    |> Plug.Conn.put_req_header("authorization", "Bearer test-token")
    |> Plug.Conn.put_req_header("content-type", "application/json")
    |> RedRed.Router.call(router)
  end

  defp read_queue(path) do
    with {:ok, bytes} <- File.read(path), {:ok, queue} <- JSON.decode(bytes), do: queue
  end

  defp occurrence_run(%{"runId" => "run-" <> suffix}), do: "run-elixir-" <> suffix

  defp status(id) do
    with {:ok, run} <- RedRed.Runs.get(id), do: run["status"]
  end

  defp eventually(check, attempts \\ 60)
  defp eventually(_, 0), do: flunk("The expected schedule state was not reached")

  defp eventually(check, attempts) do
    case check.() do
      value when value in [nil, false] ->
        Process.sleep(25)
        eventually(check, attempts - 1)

      value ->
        value
    end
  end
end
