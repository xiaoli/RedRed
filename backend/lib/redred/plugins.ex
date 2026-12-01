defmodule RedRed.Plugins do
  alias RedRed.Tools

  def prepare(request) do
    with skills when is_map(skills) <- Map.get(request, "pluginSkills", %{}),
         mcp when is_map(mcp) <- Map.get(request, "mcpPlugins", %{}),
         true <- Enum.all?(skills, fn {_id, entries} -> valid_skills?(entries) end),
         true <- Enum.all?(mcp, &valid_mcp_plugin?(&1, skills)) do
      skill_plugins =
        Map.new(skills, fn {id, entries} -> {id, %{skills: entries, connections: []}} end)

      mcp_plugins =
        Map.new(mcp, fn {id, plugin} ->
          {id, %{skills: plugin["skills"], connections: plugin["connections"]}}
        end)

      {:ok, Map.merge(skill_plugins, mcp_plugins)}
    else
      _ -> :error
    end
  end

  def valid_selection?(nil, _plugins, _error), do: true

  def valid_selection?(ids, plugins, error) when is_list(ids) do
    Enum.all?(ids, fn id -> is_binary(id) and (is_binary(error) or Map.has_key?(plugins, id)) end)
  end

  def valid_selection?(_, _, _), do: false

  def for_node(%{"type" => "agent", "data" => config}, plugins), do: for_agent(config, plugins)
  def for_node(_node, _plugins), do: {[], []}

  def for_agent(config, plugins) do
    selected = Enum.map(Enum.uniq(config["pluginIds"] || []), &{&1, Map.fetch!(plugins, &1)})

    skills =
      for {id, plugin} <- selected,
          skill <- plugin.skills,
          do: {id <> "/" <> skill["name"], skill}

    connections =
      for {id, plugin} <- selected,
          connection <- plugin.connections,
          do: {id <> "/" <> connection["name"], connection}

    {skills, connections}
  end

  defp valid_mcp_plugin?(
         {id, %{"skills" => skills, "connections" => [_ | _] = connections}},
         skill_plugins
       ) do
    not Map.has_key?(skill_plugins, id) and valid_skills?(skills) and
      Enum.all?(connections, &Tools.valid_connection?/1)
  end

  defp valid_mcp_plugin?(_, _), do: false

  defp valid_skills?(skills), do: is_list(skills) and Enum.all?(skills, &valid_skill?/1)

  defp valid_skill?(%{
         "name" => name,
         "description" => description,
         "instructions" => instructions
       }),
       do: is_binary(name) and name != "" and is_binary(description) and is_binary(instructions)

  defp valid_skill?(_), do: false
end
