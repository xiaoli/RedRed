defmodule RedRed.MixProject do
  use Mix.Project

  def project do
    [
      app: :redred,
      version: "0.1.0",
      elixir: "~> 1.18",
      aliases: [test: "test --no-start"],
      deps: [
        {:bandit, "~> 1.0"},
        {:ex_mcp, "~> 1.8.1"},
        {:jsv, "~> 0.28.1"},
        {:req, "~> 0.7.5"}
      ]
    ]
  end

  def application do
    [mod: {RedRed.Application, []}, extra_applications: [:logger, :crypto]]
  end
end
