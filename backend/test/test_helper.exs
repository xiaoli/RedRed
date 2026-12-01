ExUnit.start()
{:ok, _} = Application.ensure_all_started(:bandit)
{:ok, _} = Application.ensure_all_started(:ex_mcp)
{:ok, _} = Application.ensure_all_started(:req)
