# ExMCP 1.8.1 strips trailing slashes from configured HTTP request targets.
# Retain the full endpoint in both outbound URLs and protocol cache keys.
changes = [
  {"lib/ex_mcp/transport/http.ex",
   [
     {"# Normalize endpoint - ensure it starts with / and doesn't end with /",
      "# Keep the configured endpoint suffix, including slashes in paths or queries."},
     {"    endpoint\n    |> ensure_leading_slash()\n    |> String.trim_trailing(\"/\")",
      "    ensure_leading_slash(endpoint)"}
   ]},
  {"lib/ex_mcp/client/era_cache.ex",
   [
     {~s|"/" <> _ = endpoint -> String.trim_trailing(endpoint, "/")|,
      ~s|"/" <> _ = endpoint -> endpoint|},
     {~s|endpoint -> "/" <> String.trim_trailing(endpoint, "/")|, ~s|endpoint -> "/" <> endpoint|}
   ]}
]

fn directory ->
  for {path, replacements} <- changes do
    file = Path.join(directory, path)
    source = File.read!(file)

    patched =
      Enum.reduce(replacements, source, fn {before, after_patch}, contents ->
        cond do
          String.contains?(contents, before) -> String.replace(contents, before, after_patch)
          String.contains?(contents, after_patch) -> contents
          true -> raise "Cannot apply RedRed's ExMCP 1.8.1 patch to #{path}"
        end
      end)

    if patched != source do
      temporary = file <> ".redred-" <> System.pid()

      try do
        File.write!(temporary, patched, [:exclusive])
        File.rename!(temporary, file)
      after
        File.rm(temporary)
      end
    end
  end
end
