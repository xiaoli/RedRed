defmodule RedRed.Knowledge do
  import RedRed.Locale, only: [text: 3]

  @max_file_bytes 16 * 1024
  @max_agent_bytes 32 * 1024

  def valid_document?(%{
        "id" => id,
        "name" => name,
        "ownerProjectId" => owner,
        "sharedWith" => shares,
        "content" => content
      }) do
    Enum.all?([id, name, owner, content], &is_binary/1) and
      is_list(shares) and Enum.all?(shares, &is_binary/1)
  end

  def valid_document?(_), do: false

  def retain_projects(documents, projects) do
    for %{"ownerProjectId" => owner} = doc <- documents, MapSet.member?(projects, owner) do
      Map.update!(doc, "sharedWith", &Enum.filter(&1, fn id -> MapSet.member?(projects, id) end))
    end
  end

  def list(documents, project) do
    for doc <- Enum.reverse(documents), accessible?(doc, project) do
      doc
      |> Map.take(["id", "name", "ownerProjectId", "sharedWith"])
      |> Map.put("bytes", byte_size(doc["content"]))
      |> Map.update!("sharedWith", &if(doc["ownerProjectId"] == project, do: &1, else: []))
    end
  end

  def read(documents, project, id, locale) do
    with {:ok, doc} <- find(documents, project, id, locale), do: {:ok, doc["content"]}
  end

  def import(
        documents,
        projects,
        %{
          "projectId" => project,
          "documentId" => id,
          "name" => name,
          "content" => content
        },
        locale
      )
      when is_binary(id) and is_binary(name) and is_binary(content) do
    cond do
      not MapSet.member?(projects, project) ->
        {:error, text(locale, "This project is unavailable.", "此项目不可用。")}

      id == "" or Enum.any?(documents, &(&1["id"] == id)) ->
        {:error, text(locale, "Could not assign a document ID.", "无法分配资料 ID。")}

      byte_size(content) > @max_file_bytes or String.trim(content) == "" ->
        {:error,
         text(locale, "Choose a nonempty text file up to 16 KiB.", "请选择不超过 16 KiB 的非空文本文件。")}

      true ->
        document = %{
          "id" => id,
          "name" => name,
          "ownerProjectId" => project,
          "content" => content,
          "sharedWith" => []
        }

        {:ok, documents ++ [document]}
    end
  end

  def import(_, _, _, _), do: {:error, :invalid_workspace}

  def share(documents, projects, params, locale) do
    %{
      "projectId" => project,
      "documentId" => id,
      "targetProjectId" => target,
      "enabled" => enabled
    } =
      params

    if target != project and MapSet.member?(projects, target) do
      update_owned(documents, project, id, locale, fn doc ->
        shares = List.delete(doc["sharedWith"], target)
        Map.put(doc, "sharedWith", if(enabled, do: shares ++ [target], else: shares))
      end)
    else
      {:error, text(locale, "The receiving project is unavailable.", "接收资料的项目不可用。")}
    end
  end

  def delete(documents, project, id, locale) do
    update_owned(documents, project, id, locale, fn _doc -> nil end)
  end

  defp update_owned(documents, project, id, locale, update) do
    case Enum.split_while(documents, &(&1["id"] != id or &1["ownerProjectId"] != project)) do
      {before, [doc | after_doc]} -> {:ok, before ++ List.wrap(update.(doc)) ++ after_doc}
      {_, []} -> unavailable(locale)
    end
  end

  def resolve(_documents, _project, [], _locale), do: {:ok, []}

  def resolve(documents, project, ids, locale) when is_binary(project) and is_list(ids) do
    ids
    |> Enum.uniq()
    |> Enum.reduce_while({:ok, [], 0}, fn id, {:ok, refs, bytes} ->
      with {:ok, doc} <- find(documents, project, id, locale),
           true <- bytes + byte_size(doc["content"]) <= @max_agent_bytes do
        {:cont,
         {:ok, [Map.take(doc, ["name", "content"]) | refs], bytes + byte_size(doc["content"])}}
      else
        false ->
          {:halt,
           {:error,
            text(
              locale,
              "Select at most 32 KiB of knowledge documents per Agent.",
              "每个 Agent 最多可选择 32 KiB 的知识资料。"
            )}}

        error ->
          {:halt, error}
      end
    end)
    |> case do
      {:ok, refs, _bytes} -> {:ok, Enum.reverse(refs)}
      error -> error
    end
  end

  def resolve(_documents, _project, _ids, locale), do: unavailable(locale)

  defp find(documents, project, id, locale) do
    case Enum.find(documents, &(&1["id"] == id and accessible?(&1, project))) do
      nil -> unavailable(locale)
      doc -> {:ok, doc}
    end
  end

  defp accessible?(doc, project),
    do: doc["ownerProjectId"] == project or project in doc["sharedWith"]

  defp unavailable(locale) do
    {:error,
     text(
       locale,
       "A selected knowledge document is unavailable in this project. Review the Agent’s document selection.",
       "所选知识资料在本项目不可用。请检查 Agent 的资料选择。"
     )}
  end
end
