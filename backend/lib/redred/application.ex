defmodule RedRed.Application do
  use Application

  @impl true
  def start(_type, _args) do
    directory = data_directory()
    File.mkdir_p!(directory)
    File.chmod!(directory, 0o700)

    token = :crypto.strong_rand_bytes(32) |> Base.url_encode64(padding: false)
    port = String.to_integer(System.get_env("REDRED_BACKEND_PORT", "17543"))
    true = port in 1..65_535

    # Bind before opening the history directory so another local instance cannot write to it.
    children = [
      {Bandit, plug: {RedRed.Router, token}, ip: {127, 0, 0, 1}, port: port, startup_log: false},
      {Task.Supervisor, name: RedRed.RunTasks},
      {RedRed.Runs, Path.join(directory, "runs")}
    ]

    case Supervisor.start_link(children, strategy: :one_for_all, name: RedRed.Supervisor) do
      {:ok, supervisor} ->
        :ok =
          RedRed.Runs.write_json(Path.join(directory, "endpoint.json"), %{
            port: port,
            token: token
          })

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

  defp data_directory do
    System.get_env("REDRED_BACKEND_DIR") ||
      Path.join([user_data_directory(), "ai.redred.app", "elixir"])
  end

  defp user_data_directory do
    case :os.type() do
      {:unix, :darwin} -> Path.join(System.user_home!(), "Library/Application Support")
      {:win32, _} -> System.fetch_env!("APPDATA")
      _ -> System.get_env("XDG_DATA_HOME") || Path.join(System.user_home!(), ".local/share")
    end
  end
end
