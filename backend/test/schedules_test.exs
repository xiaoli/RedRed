defmodule RedRed.SchedulesTest do
  use ExUnit.Case

  @tag :tmp_dir
  test "daily triggers persist, deduplicate and acknowledge", %{tmp_dir: directory} do
    start_supervised!({RedRed.Schedules, Path.join(directory, "project-schedules.json")})
    server = serve({RedRed.Router, "test-token"})

    plans = [%{projectId: "project-a", dailyAt: "00:00"}]

    assert %{status: 200, body: trigger} =
             request(server, :post, "/v1/schedules/advance", json: %{schedules: plans})

    assert String.starts_with?(trigger["runId"], "run-")
    assert trigger["projectId"] == "project-a"
    assert trigger["scheduledAt"] <= System.system_time(:millisecond)

    saved = File.read!(Path.join(directory, "project-schedules.json"))
    assert saved =~ "lastQueuedDate"
    refute saved =~ "apiKey"

    assert %{body: ^trigger} =
             request(server, :post, "/v1/schedules/advance", json: %{schedules: plans})

    assert %{status: 200} =
             request(server, :post, "/v1/schedules/#{trigger["runId"]}/ack")

    assert %{body: nil} =
             request(server, :post, "/v1/schedules/advance", json: %{schedules: plans})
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
end
