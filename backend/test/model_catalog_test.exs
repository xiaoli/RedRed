defmodule RedRed.ModelCatalogTest do
  use ExUnit.Case
  import Plug.Conn

  setup do
    defaults = Req.default_options()
    on_exit(fn -> Req.default_options(defaults) end)
    :ok
  end

  test "the catalog uses the configured URL and key and returns text model IDs once" do
    Req.default_options(
      plug: fn conn ->
        assert conn.method == "GET"
        assert conn.request_path == "/gateway/v1/models"
        assert conn.query_string == "tenant=fixture"
        assert get_req_header(conn, "authorization") == ["Bearer fixture-key"]

        json(conn, %{
          data: [
            %{id: "local/plain"},
            %{id: "team/zeta", name: "Zeta"},
            %{id: "team/chat", display_name: "A friendly name"},
            %{id: "team/chat", name: "Duplicate name"},
            %{id: "only-image", architecture: %{output_modalities: ["image"]}},
            %{id: "mixed", name: "Mixed", architecture: %{output_modalities: ["text", "image"]}}
          ]
        })
      end
    )

    config = %{
      "baseUrl" => " http://127.0.0.1:42025/gateway/v1/?tenant=fixture ",
      "apiKey" => " fixture-key "
    }

    denied = catalog_request(config, "incorrect-token")
    assert {401, %{"error" => "unauthorized"}} = denied

    assert {200, models} = catalog_request(config)

    assert models == [
             %{"id" => "team/chat", "name" => "A friendly name"},
             %{"id" => "local/plain", "name" => "local/plain"},
             %{"id" => "mixed", "name" => "Mixed"},
             %{"id" => "team/zeta", "name" => "Zeta"}
           ]
  end

  test "an anonymous local catalog can be empty and provider errors are explicit" do
    Req.default_options(
      plug: fn conn ->
        assert conn.method == "GET"
        assert get_req_header(conn, "authorization") == []

        case conn.request_path do
          "/empty/models" ->
            json(conn, %{data: []})

          "/malformed/models" ->
            json(conn, %{data: [%{name: "Missing model ID"}]})

          "/missing/models" ->
            send_resp(conn, 404, "Provider diagnostic that should stay private")
        end
      end
    )

    assert {200, []} = catalog_request(%{"baseUrl" => "http://localhost:42025/empty"})

    assert {422, %{"kind" => "invalidResponse"}} =
             catalog_request(%{"baseUrl" => "http://localhost:42025/malformed"})

    assert {422, %{"kind" => "notFound"}} =
             catalog_request(%{"baseUrl" => "http://localhost:42025/missing"})
  end

  test "local Magpie is identified before fetching models from its configured port" do
    Req.default_options(
      plug: fn conn ->
        assert conn.method == "GET"
        assert conn.host == "127.0.0.1"
        assert conn.port == 42025

        case conn.request_path do
          "/api/hello" ->
            assert get_req_header(conn, "authorization") == []
            send(self(), :magpie_identified)
            json(conn, %{name: "magpie", version: "fixture"})

          "/v1/models" ->
            assert_received :magpie_identified
            assert get_req_header(conn, "authorization") == ["Bearer magpie-redred"]
            json(conn, %{data: [%{id: "group/workflows", display_name: "Workflows"}]})
        end
      end
    )

    assert {200, [%{"id" => "group/workflows", "name" => "Workflows"}]} =
             catalog_request(%{
               "baseUrl" => "http://127.0.0.1:42025/v1/",
               "apiKey" => "magpie-redred",
               "verifyLocalMagpie" => true
             })
  end

  test "the local Magpie shortcut reports offline, unrelated and remote endpoints" do
    Req.default_options(
      plug: fn conn ->
        assert conn.host == "127.0.0.1"
        assert conn.request_path == "/api/hello"

        case conn.port do
          42025 -> Req.Test.transport_error(conn, :econnrefused)
          42026 -> json(conn, %{name: "another-service"})
        end
      end
    )

    assert {422, %{"kind" => "localMagpieUnavailable"}} =
             catalog_request(%{
               "baseUrl" => "http://127.0.0.1:42025/v1",
               "verifyLocalMagpie" => true
             })

    assert {422, %{"kind" => "localMagpieWrongService"}} =
             catalog_request(%{
               "baseUrl" => "http://127.0.0.1:42026/v1",
               "verifyLocalMagpie" => true
             })

    assert {422, %{"kind" => "invalidLocalMagpieUrl"}} =
             catalog_request(%{
               "baseUrl" => "http://magpie.example:3425/v1",
               "verifyLocalMagpie" => true
             })
  end

  test "the Claude catalog follows authenticated cursor pages" do
    Req.default_options(
      plug: fn conn ->
        assert conn.host == "api.anthropic.com"
        assert conn.request_path == "/v1/models"
        assert get_req_header(conn, "authorization") == ["Bearer fixture-key"]
        assert get_req_header(conn, "anthropic-version") == ["2026-10-21"]

        case fetch_query_params(conn).query_params do
          %{"after_id" => "claude-first"} ->
            json(conn, %{
              data: [%{id: "claude-last", display_name: "Claude Last"}],
              has_more: false
            })

          %{} ->
            json(conn, %{
              data: [%{id: "claude-first", display_name: "Claude First"}],
              has_more: true,
              last_id: "claude-first"
            })
        end
      end
    )

    assert {200,
            [
              %{"id" => "claude-first", "name" => "Claude First"},
              %{"id" => "claude-last", "name" => "Claude Last"}
            ]} =
             catalog_request(%{
               "baseUrl" => "https://api.anthropic.com/v1",
               "apiKey" => "fixture-key"
             })
  end

  test "OpenAI entries for other endpoints are excluded from the Agent catalog" do
    Req.default_options(
      plug: fn conn ->
        assert conn.host == "api.openai.com"

        json(conn, %{
          data:
            Enum.map(
              ~w(gpt-5-mini gpt-5.2-pro gpt-5.3-codex gpt-4o-mini-transcribe text-embedding-3-small gpt-image-1 whisper-1 gpt-realtime),
              &%{id: &1}
            )
        })
      end
    )

    assert {200, [%{"id" => "gpt-5-mini", "name" => "gpt-5-mini"}]} =
             catalog_request(%{"apiKey" => "fixture-key"})
  end

  defp json(conn, payload) do
    conn |> put_resp_content_type("application/json") |> send_resp(200, JSON.encode!(payload))
  end

  defp catalog_request(config, token \\ "test-token") do
    conn =
      :post
      |> Plug.Test.conn("/v1/model-catalog", JSON.encode!(config))
      |> put_req_header("authorization", "Bearer " <> token)
      |> put_req_header("content-type", "application/json")
      |> RedRed.Router.call(RedRed.Router.init("test-token"))

    {conn.status, JSON.decode!(conn.resp_body)}
  end
end
