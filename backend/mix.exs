defmodule RedRed.MixProject do
  use Mix.Project

  def project do
    [
      app: :redred,
      version: "0.1.0",
      elixir: "~> 1.18",
      aliases: [
        compile: [&prepare_ex_mcp/1, "compile"],
        run: [&prepare_ex_mcp/1, "run"],
        release: [&prepare_ex_mcp/1, "release"],
        test: [&prepare_ex_mcp/1, "test --no-start"]
      ],
      deps: [
        {:bandit, "~> 1.0"},
        {:ex_mcp, "== 1.8.1"},
        {:jsv, "~> 0.28.1"},
        {:req, "~> 0.7.5"},
        {:yaml_elixir, "~> 2.12.2"}
      ]
    ]
  end

  def application do
    [mod: {RedRed.Application, []}, extra_applications: [:logger, :crypto]]
  end

  defp prepare_ex_mcp(_) do
    directory = Path.join(Mix.Project.deps_path(), "ex_mcp")

    if File.dir?(directory) do
      script = Path.join(__DIR__, "scripts/patch_ex_mcp.exs")
      source = File.read!(script)
      {patch, _} = Code.eval_string(source, [], file: script)
      patch.(directory)

      build = Path.join(Mix.Project.build_path(), "lib/ex_mcp")
      marker = Path.join(build, ".mix/redred-http-target")
      revision = :crypto.hash(:sha256, source)

      # An existing build may still contain pre-patch BEAM files.
      if File.regular?(Path.join(build, "ebin/ex_mcp.app")) and
           File.read(marker) != {:ok, revision} do
        Mix.Task.run("deps.compile", ["ex_mcp", "--force"])
        File.write!(marker, revision)
      end
    end
  end
end
