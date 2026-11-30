defmodule RedRed.BackgroundRunTest do
  use ExUnit.Case

  @meeting_example Path.expand("../../examples/parallel-notes.workflow.json", __DIR__)

  defmodule ModelFixture do
    import Plug.Conn

    def init(owner), do: owner

    def call(conn, owner) do
      {:ok, request, conn} = read_body(conn)
      send(owner, {:model_request, self(), JSON.decode!(request)})

      receive do
        :reply ->
          completion(conn, "A summary")

        {:reply, text} ->
          completion(conn, text)
      after
        5_000 -> send_resp(conn, 503, "")
      end
    end

    defp completion(conn, text) do
      send_resp(conn, 200, JSON.encode!(%{choices: [%{message: %{content: text}}]}))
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

  for has_actions <- [true, false] do
    @tag :tmp_dir
    test "meeting example completes with has_action_items=#{has_actions}", %{tmp_dir: directory} do
      {server, payload, id} = start_meeting(directory)

      assert_receive {:model_request, decisions, %{"model" => "decisions"} = decisions_request},
                     1_000

      assert_receive {:model_request, actions, %{"model" => "actions"} = actions_request}, 1_000
      assert user_input(decisions_request) == user_input(actions_request)
      assert hd(actions_request["messages"])["content"] =~ "JSON Schema"

      has_actions = unquote(has_actions)
      items = if has_actions, do: [%{task: "Send invites", owner: "Lin", due: "Monday"}], else: []
      extraction = JSON.encode!(%{has_action_items: has_actions, action_items: items})
      send(actions, {:reply, extraction})

      branch_result =
        if has_actions do
          assert_receive {:model_request, checklist, %{"model" => "checklist"} = request}, 1_000
          assert user_input(request) == extraction
          send(checklist, {:reply, "Send invites on Monday"})
          "生成行动清单\nSend invites on Monday"
        else
          "有待办？\n" <> extraction
        end

      # Reopen the same running snapshot before the last parallel result arrives.
      assert %{body: %{"runs" => [%{"id" => ^id, "status" => "running"}]}} =
               request(server, :get, "/v1/runs")

      assert %{status: 202, body: %{"id" => ^id}} =
               request(server, :post, "/v1/runs", json: payload)

      send(decisions, {:reply, "Launch next Wednesday"})
      assert_receive {:model_request, compile, %{"model" => "combine"} = request}, 1_000
      assert user_input(request) == "提取决策\nLaunch next Wednesday\n\n" <> branch_result
      send(compile, {:reply, "# Completed minutes"})

      run = terminal_snapshot(server, id)
      assert run["status"] == "completed"
      assert node(run, "summary")["result"]["output"] == "# Completed minutes"
      assert node(run, "has-actions")["selectedBranch"] == to_string(has_actions)
      assert node(run, "has-actions")["result"]["jsonOutput"] == JSON.decode!(extraction)
      assert node(run, "checklist")["status"] == if(has_actions, do: "completed", else: "skipped")
      refute_received {:model_request, _, _}
    end
  end

  @tag :tmp_dir
  test "an invalid action result fails before a condition can advance", %{tmp_dir: directory} do
    {server, _payload, id} = start_meeting(directory)

    assert_receive {:model_request, decisions, %{"model" => "decisions"}}, 1_000
    assert_receive {:model_request, actions, %{"model" => "actions"}}, 1_000
    send(actions, {:reply, ~s({"has_action_items":true,"action_items":[]})})

    run = terminal_snapshot(server, id)
    assert run["status"] == "failed"
    assert node(run, "actions")["status"] == "failed"
    assert node(run, "actions")["error"] =~ "JSON Schema"
    assert node(run, "decisions")["status"] == "cancelled"
    assert node(run, "has-actions")["status"] == "skipped"
    assert node(run, "combine")["status"] == "skipped"
    send(decisions, :reply)
    refute_received {:model_request, _, _}
  end

  @tag :tmp_dir
  test "a reopened meeting run can cancel both active branches", %{tmp_dir: directory} do
    {server, _payload, id} = start_meeting(directory)

    assert_receive {:model_request, decisions, %{"model" => "decisions"}}, 1_000
    assert_receive {:model_request, actions, %{"model" => "actions"}}, 1_000
    assert %{body: %{"status" => "running"}} = request(server, :get, "/v1/runs/#{id}")
    assert %{body: true} = request(server, :post, "/v1/runs/#{id}/cancel")

    assert %{body: %{"status" => "cancelled"} = run} = request(server, :get, "/v1/runs/#{id}")
    assert node(run, "notes")["status"] == "completed"

    for node_id <- ["decisions", "actions", "has-actions", "checklist", "combine", "summary"] do
      assert node(run, node_id)["status"] == "cancelled"
    end

    send(decisions, :reply)
    send(actions, :reply)
    assert %{body: false} = request(server, :post, "/v1/runs/#{id}/cancel")
    refute_received {:model_request, _, _}
  end

  defp start_meeting(directory) do
    start_supervised!({Task.Supervisor, name: RedRed.RunTasks})
    start_supervised!({RedRed.Runs, directory})
    model = serve({ModelFixture, self()})
    server = serve({RedRed.Router, "test-token"})
    id = "run-elixir-00000000000000000000000000000003"
    example = File.read!(@meeting_example) |> JSON.decode!()

    nodes =
      Enum.map(example["nodes"], fn
        %{"type" => "agent", "id" => node_id, "data" => data} = node ->
          %{node | "data" => Map.merge(data, %{"baseUrl" => model, "modelId" => node_id})}

        node ->
          node
      end)

    payload = %{
      run: %{id: id, workflowId: example["id"], workflowName: example["metadata"]["name"]},
      locale: "en",
      request: %{nodes: nodes, edges: example["edges"], inputs: %{}}
    }

    assert %{status: 202, body: %{"id" => ^id}} =
             request(server, :post, "/v1/runs", json: payload)

    {server, payload, id}
  end

  defp user_input(request), do: List.last(request["messages"])["content"]
  defp node(run, id), do: Enum.find(run["nodes"], &(&1["id"] == id))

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
