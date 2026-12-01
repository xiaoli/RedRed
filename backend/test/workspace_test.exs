defmodule RedRed.WorkspaceTest do
  use ExUnit.Case

  @moduletag :tmp_dir
  @fixture Path.expand("../../examples/plugins/code-review", __DIR__)

  setup %{tmp_dir: directory} do
    start_supervised!({RedRed.Workspace, Path.join(directory, "workspace")})
    :ok
  end

  test "the workflow library rejects stale saves and preserves knowledge imports" do
    assert %{status: 200, resp_body: body} = request(:get, "/v1/workspace")
    assert %{"revision" => 0, "workflows" => []} = JSON.decode!(body)

    data = %{
      revision: 0,
      locale: "en",
      contents: %{workflows: [%{id: "first"}], workspace: %{projects: [%{id: "trial"}]}}
    }

    assert %{status: 200, resp_body: "1"} = request(:put, "/v1/workspace", data)

    document = %{projectId: "trial", documentId: "notes", name: "Notes.md"}

    assert %{status: 422} = request(:post, "/v1/knowledge/import", document)

    assert %{status: 200} =
             request(:post, "/v1/knowledge/import", Map.put(document, :content, "Local notes"))

    assert %{status: 422, resp_body: body} = request(:put, "/v1/workspace", data)
    assert JSON.decode!(body)["message"] =~ "Another window"
    assert %{status: 200, resp_body: "2"} = request(:put, "/v1/workspace", %{data | revision: 1})

    assert %{status: 200, resp_body: body} = request(:get, "/v1/workspace")
    assert %{"revision" => 2, "workflows" => [%{"id" => "first"}]} = JSON.decode!(body)
    refute Map.has_key?(JSON.decode!(body), "knowledge")

    assert %{status: 200, resp_body: ~s("Local notes")} =
             request(:post, "/v1/knowledge/read", document)
  end

  test "an installed plugin is loaded from disk with its skill and MCP connection", %{
    tmp_dir: directory
  } do
    source = Path.join(directory, "plugin")
    File.cp_r!(@fixture, source)

    File.write!(
      Path.join(source, "mcp.json"),
      JSON.encode!(%{
        "$schema" => "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
        "mcpServers" => %{
          "local" => %{
            "type" => "streamable-http",
            "url" => "http://127.0.0.1:3101/mcp/",
            "headers" => %{"X-Token" => "fixture-token"}
          }
        }
      })
    )

    payload = %{source: source, locale: "en"}
    assert %{status: 200, resp_body: body} = request(:post, "/v1/plugins", payload)
    plugin = JSON.decode!(body)

    assert %{
             "id" => "code-review",
             "skills" => ["review-checklist"],
             "connections" => [%{"name" => "local", "url" => "http://127.0.0.1:3101/mcp/"}],
             "warnings" => []
           } = plugin

    refute body =~ "fixture-token"
    assert %{status: 422} = request(:post, "/v1/plugins", payload)
    assert %{status: 200, resp_body: listing} = request(:get, "/v1/plugins")
    assert [^plugin] = JSON.decode!(listing)

    assert %{status: 200} =
             request(:post, "/v1/plugins/uninstall", %{id: "code-review", locale: "en"})

    assert %{status: 200, resp_body: "[]"} = request(:get, "/v1/plugins")
  end

  defp request(method, path, body \\ %{}) do
    Plug.Test.conn(method, path, JSON.encode!(body))
    |> Plug.Conn.put_req_header("authorization", "Bearer test-token")
    |> Plug.Conn.put_req_header("content-type", "application/json")
    |> RedRed.Router.call(RedRed.Router.init("test-token"))
  end
end
