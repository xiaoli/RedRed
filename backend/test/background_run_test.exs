defmodule RedRed.BackgroundRunTest do
  use ExUnit.Case

  defmodule ModelFixture do
    import Plug.Conn

    def init(owner), do: owner

    def call(conn, owner) do
      {:ok, request, conn} = read_body(conn)
      send(owner, {:model_request, self(), JSON.decode!(request)})

      receive do
        :reply ->
          send_resp(conn, 200, JSON.encode!(%{choices: [%{message: %{content: "A summary"}}]}))
      after
        1_500 -> send_resp(conn, 503, "")
      end
    end
  end

  @tag :tmp_dir
  test "clients can leave and reconnect to a run before it completes", %{tmp_dir: directory} do
    start_supervised!({Task.Supervisor, name: RedRed.RunTasks})
    start_supervised!({RedRed.Runs, directory})
    model = serve({ModelFixture, self()})
    server = serve({RedRed.Router, "test-token"})

    assert %{status: 401} = Req.get!(server <> "/v1/runs", retry: false)
    payload = workflow(model, "run-elixir-00000000000000000000000000000001")

    assert %{status: 202, body: %{"id" => id}} =
             request(server, :post, "/v1/runs", json: payload)

    assert_receive {:model_request, fixture, %{"messages" => [%{"content" => "Source text"}]}},
                   1_000

    assert %{body: %{"status" => "running"}} = request(server, :get, "/v1/runs/#{id}")

    assert %{status: 202, body: %{"id" => ^id}} =
             request(server, :post, "/v1/runs", json: payload)

    send(fixture, :reply)

    run = terminal_snapshot(server, id)
    assert run["status"] == "completed"
    assert List.last(run["nodes"])["result"]["output"] == "A summary"
    refute File.read!(Path.join(directory, id <> ".json")) =~ "fixture-credential"
    refute_received {:model_request, _, _}
  end

  @tag :tmp_dir
  test "cancel survives reopening and keeps completed nodes", %{tmp_dir: directory} do
    start_supervised!({Task.Supervisor, name: RedRed.RunTasks})
    start_supervised!({RedRed.Runs, directory})
    model = serve({ModelFixture, self()})
    server = serve({RedRed.Router, "test-token"})
    payload = workflow(model, "run-elixir-00000000000000000000000000000002")

    assert %{status: 202, body: %{"id" => id}} =
             request(server, :post, "/v1/runs", json: payload)

    assert_receive {:model_request, fixture, _}, 1_000
    assert %{body: true} = request(server, :post, "/v1/runs/#{id}/cancel")
    send(fixture, :reply)

    assert %{body: %{"status" => "cancelled", "nodes" => nodes}} =
             request(server, :get, "/v1/runs/#{id}")

    assert Enum.map(nodes, & &1["status"]) == ["completed", "cancelled", "cancelled"]
  end

  defp serve(plug) do
    server =
      start_supervised!({Bandit, plug: plug, ip: {127, 0, 0, 1}, port: 0, startup_log: false})

    {:ok, {_, port}} = ThousandIsland.listener_info(server)
    "http://127.0.0.1:#{port}"
  end

  defp request(server, method, path, options \\ []) do
    Req.request!(
      [url: server <> path, method: method, auth: {:bearer, "test-token"}, retry: false] ++
        options
    )
  end

  defp terminal_snapshot(server, id, attempts \\ 30)
  defp terminal_snapshot(_, _, 0), do: flunk("The run did not finish")

  defp terminal_snapshot(server, id, attempts) do
    %{body: snapshot} = request(server, :get, "/v1/runs/#{id}")

    if snapshot["status"] == "running" do
      Process.sleep(20)
      terminal_snapshot(server, id, attempts - 1)
    else
      snapshot
    end
  end

  defp workflow(base, id) do
    %{
      run: %{id: id, workflowId: "quick-summary", workflowName: "Quick Summary"},
      locale: "en",
      request: %{
        nodes: [
          %{id: "in", type: "input", data: %{label: "Input"}},
          %{
            id: "agent",
            type: "agent",
            data: %{
              label: "Agent",
              modelId: "fixture",
              baseUrl: base,
              apiKey: "fixture-credential"
            }
          },
          %{id: "out", type: "output", data: %{label: "Output"}}
        ],
        edges: [%{source: "in", target: "agent"}, %{source: "agent", target: "out"}],
        inputs: %{in: "Source text"}
      }
    }
  end
end
