use crate::locale::{message, Locale};
use serde::Serialize;
use std::{io::Write, path::PathBuf};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncReadExt;

pub(crate) fn pick_folder(app: &AppHandle, title: String) -> Result<Option<PathBuf>, String> {
    app.dialog()
        .file()
        .set_title(title)
        .blocking_pick_folder()
        .map(|file| file.into_path().map_err(|error| error.to_string()))
        .transpose()
}

pub(crate) fn pick_text_file(app: &AppHandle, title: String) -> Result<Option<PathBuf>, String> {
    app.dialog()
        .file()
        .set_title(title)
        .add_filter("Text / Markdown", &["txt", "md"])
        .blocking_pick_file()
        .map(|file| file.into_path().map_err(|error| error.to_string()))
        .transpose()
}

fn pick_workflow_input_file(app: &AppHandle, title: String) -> Result<Option<PathBuf>, String> {
    app.dialog()
        .file()
        .set_title(title)
        .add_filter("Text, Markdown, CSV, JSON", &["txt", "md", "csv", "json"])
        .blocking_pick_file()
        .map(|file| file.into_path().map_err(|error| error.to_string()))
        .transpose()
}

#[tauri::command]
pub(crate) async fn import_workflow(
    app: AppHandle,
    title: String,
) -> Result<Option<String>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("JSON", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    tokio::fs::read_to_string(path)
        .await
        .map(Some)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) async fn export_workflow(
    app: AppHandle,
    workflow_json: String,
    locale: Locale,
    title: String,
) -> Result<bool, String> {
    let Some(file) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("JSON", &["json"])
        .set_file_name("workflow.json")
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    write_export(path, workflow_json, locale).await?;
    Ok(true)
}

async fn write_export(path: PathBuf, text: String, locale: Locale) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let parent = path.parent().ok_or(locale.text(
            "Could not determine the destination folder.",
            "无法确定保存目录",
        ))?;
        let mut temporary =
            tempfile::NamedTempFile::new_in(parent).map_err(|error| error.to_string())?;
        temporary
            .write_all(text.as_bytes())
            .map_err(|error| error.to_string())?;
        temporary
            .persist(path)
            .map_err(|error| error.error.to_string())?;
        Ok(())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[derive(Serialize)]
pub(crate) struct TextFile {
    pub name: String,
    pub content: String,
}

const WORKFLOW_INPUT_MAX_BYTES: u64 = 1024 * 1024;
pub(crate) const MAX_KNOWLEDGE_FILE_BYTES: u64 = 16 * 1024;

pub(crate) async fn read_text_file(
    path: PathBuf,
    max_bytes: u64,
    locale: Locale,
) -> Result<TextFile, String> {
    read_text_file_with_extensions(
        path,
        max_bytes,
        &["txt", "md"],
        locale.text("Choose a .txt or .md file.", "请选择 .txt 或 .md 文件。"),
        locale,
    )
    .await
}

async fn read_text_file_with_extensions(
    path: PathBuf,
    max_bytes: u64,
    allowed_extensions: &[&str],
    extension_error: &str,
    locale: Locale,
) -> Result<TextFile, String> {
    let extension = path.extension().and_then(|extension| extension.to_str());
    if !extension.is_some_and(|extension| {
        allowed_extensions
            .iter()
            .any(|allowed| extension.eq_ignore_ascii_case(allowed))
    }) {
        return Err(extension_error.into());
    }
    let read_error = locale.text("Could not read the selected file.", "无法读取所选文件。");
    let metadata = tokio::fs::metadata(&path).await.map_err(|_| read_error)?;
    if !metadata.is_file() {
        return Err(read_error.into());
    }
    let too_large = || {
        let size = match max_bytes {
            bytes if bytes % (1024 * 1024) == 0 => {
                format!("{} MiB", bytes / (1024 * 1024))
            }
            bytes if bytes % 1024 == 0 => format!("{} KiB", bytes / 1024),
            bytes => format!("{bytes} bytes"),
        };
        message!(
            locale,
            "Choose a file no larger than {size}.",
            "请选择不超过 {size} 的文件。"
        )
    };
    if metadata.len() > max_bytes {
        return Err(too_large());
    }

    let mut bytes = Vec::new();
    tokio::fs::File::open(&path)
        .await
        .map_err(|_| read_error)?
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| read_error)?;
    if bytes.len() as u64 > max_bytes {
        return Err(too_large());
    }
    let content = String::from_utf8(bytes).map_err(|_| {
        locale.text(
            "Save the file as UTF-8 text and try again.",
            "请将文件另存为 UTF-8 文本后重试。",
        )
    })?;
    let content = content.strip_prefix('\u{feff}').unwrap_or(&content);
    if content.trim().is_empty() {
        return Err(locale
            .text("The selected file is empty.", "所选文件没有文字内容。")
            .into());
    }

    let name = path
        .file_name()
        .ok_or(read_error)?
        .to_string_lossy()
        .into_owned();
    Ok(TextFile {
        name,
        content: content.to_owned(),
    })
}

#[tauri::command]
pub(crate) async fn import_workflow_input(
    app: AppHandle,
    title: String,
    locale: Locale,
) -> Result<Option<TextFile>, String> {
    let Some(path) = pick_workflow_input_file(&app, title)? else {
        return Ok(None);
    };
    read_text_file_with_extensions(
        path,
        WORKFLOW_INPUT_MAX_BYTES,
        &["txt", "md", "csv", "json"],
        locale.text(
            "Choose a .txt, .md, .csv or .json file.",
            "请选择 .txt、.md、.csv 或 .json 文件。",
        ),
        locale,
    )
    .await
    .map(Some)
}

#[tauri::command]
pub(crate) async fn export_text_file(
    app: AppHandle,
    content: String,
    extension: String,
    file_name: String,
    title: String,
    locale: Locale,
) -> Result<bool, String> {
    let label = match extension.as_str() {
        "txt" => "Text",
        "md" => "Markdown",
        "csv" => "CSV",
        "json" => "JSON",
        _ => {
            return Err(locale
                .text("Choose a supported file format.", "请选择支持的文件格式。")
                .into());
        }
    };
    let Some(file) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter(label, &[extension.as_str()])
        .set_file_name(file_name)
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    write_export(path, content, locale).await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[tokio::test]
    async fn workflow_files_accept_supported_utf8_and_reject_unusable_files() {
        let directory = tempfile::tempdir().unwrap();
        let notes = directory.path().join("Notes.TXT");
        fs::write(&notes, "\u{feff}试用版\n").unwrap();
        let imported = read_text_file(notes.clone(), WORKFLOW_INPUT_MAX_BYTES, Locale::En)
            .await
            .unwrap();
        assert_eq!(imported.name, "Notes.TXT");
        assert_eq!(imported.content, "试用版\n");

        for (content, message) in [
            (&b" \n\t"[..], "The selected file is empty."),
            (&[0xff][..], "Save the file as UTF-8 text and try again."),
        ] {
            fs::write(&notes, content).unwrap();
            assert_eq!(
                read_text_file(notes.clone(), WORKFLOW_INPUT_MAX_BYTES, Locale::En)
                    .await
                    .err()
                    .as_deref(),
                Some(message)
            );
        }

        fs::File::create(&notes)
            .unwrap()
            .set_len(WORKFLOW_INPUT_MAX_BYTES + 1)
            .unwrap();
        assert_eq!(
            read_text_file(notes.clone(), WORKFLOW_INPUT_MAX_BYTES, Locale::ZhCn)
                .await
                .err()
                .as_deref(),
            Some("请选择不超过 1 MiB 的文件。")
        );

        let wrong_extension = directory.path().join("Notes.json");
        fs::write(&wrong_extension, "{}").unwrap();
        assert_eq!(
            read_text_file(wrong_extension, WORKFLOW_INPUT_MAX_BYTES, Locale::En)
                .await
                .err()
                .as_deref(),
            Some("Choose a .txt or .md file.")
        );

        for extension in ["csv", "json"] {
            let file = directory.path().join(format!("table.{extension}"));
            fs::write(&file, "id,name\n1,example\n").unwrap();
            let imported = read_text_file_with_extensions(
                file,
                WORKFLOW_INPUT_MAX_BYTES,
                &["txt", "md", "csv", "json"],
                "Choose a .txt, .md, .csv or .json file.",
                Locale::En,
            )
            .await
            .unwrap();
            assert_eq!(imported.content, "id,name\n1,example\n");
        }

        fs::File::create(&notes)
            .unwrap()
            .set_len(MAX_KNOWLEDGE_FILE_BYTES + 1)
            .unwrap();
        assert_eq!(
            read_text_file(notes, MAX_KNOWLEDGE_FILE_BYTES, Locale::En)
                .await
                .err()
                .as_deref(),
            Some("Choose a file no larger than 16 KiB.")
        );
    }

    #[tokio::test]
    async fn text_exports_preserve_content_and_reject_unsupported_extensions() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("result.md");
        let markdown = "# Result\n\nA local export.";
        write_export(path.clone(), markdown.to_owned(), Locale::En)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), markdown);

        let unsupported = directory.path().join("result.pdf");
        assert_eq!(
            read_text_file_with_extensions(
                unsupported,
                WORKFLOW_INPUT_MAX_BYTES,
                &["txt", "md", "csv", "json"],
                "Choose a .txt, .md, .csv or .json file.",
                Locale::En,
            )
            .await
            .err()
            .as_deref(),
            Some("Choose a .txt, .md, .csv or .json file.")
        );
    }
}
