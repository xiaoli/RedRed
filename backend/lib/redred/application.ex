defmodule RedRed.Application do
  use Application

  @impl true
  def start(_type, _args) do
    managed = System.get_env("REDRED_BACKEND_MANAGED") == "1"
    directory = data_directory(managed)
    File.mkdir_p!(directory)
    if match?({:unix, _}, :os.type()), do: File.chmod!(directory, 0o700)
    workspace = System.get_env("REDRED_WORKSPACE_DIR") || Path.dirname(directory)

    token = :crypto.strong_rand_bytes(32) |> Base.url_encode64(padding: false)
    default_port = if managed, do: "0", else: "17543"
    port = String.to_integer(System.get_env("REDRED_BACKEND_PORT", default_port))
    true = port in 1..65_535 or (managed and port == 0)

    http =
      Supervisor.child_spec(
        {Bandit,
         plug: {RedRed.Router, token},
         ip: {127, 0, 0, 1},
         port: port,
         startup_log: false,
         thousand_island_options: [shutdown_timeout: 500]},
        id: :http
      )

    children = [
      http,
      {Task.Supervisor, name: RedRed.RunTasks},
      {RedRed.Workspace, workspace},
      {RedRed.Runs, {Path.join(directory, "runs"), Path.join(workspace, "runs")}},
      {RedRed.Schedules, Path.join(workspace, "project-schedules.json")}
    ]

    # A new listener may get a different port. Exit on failure so the published
    # endpoint always describes the runtime that opened it.
    max_restarts = if port == 0, do: 0, else: 3

    case Supervisor.start_link(children, strategy: :one_for_all, max_restarts: max_restarts) do
      {:ok, supervisor} ->
        {:http, server, _, _} = List.keyfind(Supervisor.which_children(supervisor), :http, 0)
        {:ok, {_address, port}} = ThousandIsland.listener_info(server)

        :ok =
          RedRed.Runs.write_json(Path.join(directory, "endpoint.json"), %{
            port: port,
            token: token,
            pid: String.to_integer(System.pid())
          })

        if managed do
          # The desktop owns the only writer to this pipe, even if it crashes.
          Task.start(fn ->
            IO.binread(:stdio, 1)
            System.stop(0)
          end)
        end

        {:ok, supervisor, {directory, token}}

      error ->
        error
    end
  end

  @impl true
  def stop({directory, token}) do
    path = Path.join(directory, "endpoint.json")

    with {:ok, contents} <- File.read(path),
         {:ok, %{"token" => ^token}} <- JSON.decode(contents) do
      File.rm(path)
    end

    :ok
  end

  defp data_directory(managed) do
    subdirectory = if managed, do: "elixir-desktop", else: "elixir"

    System.get_env("REDRED_BACKEND_DIR") ||
      Path.join([user_data_directory(), "ai.redred.app", subdirectory])
  end

  defp user_data_directory do
    case :os.type() do
      {:unix, :darwin} -> Path.join(System.user_home!(), "Library/Application Support")
      {:win32, _} -> System.fetch_env!("APPDATA")
      _ -> System.get_env("XDG_DATA_HOME") || Path.join(System.user_home!(), ".local/share")
    end
  end
end
