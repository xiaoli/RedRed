mod agent;
mod history;
mod locale;
mod plugins;
mod project_schedule;
mod workflow;
mod workflow_library;

#[cfg(test)]
mod tests;

use locale::Locale;
use serde::Serialize;
use std::{
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

fn app_data_directory(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|error| error.to_string())
}

fn plugin_directory(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_directory(app)?.join("plugins"))
}

#[derive(Clone, Default)]
pub(crate) struct ActiveWorkflow(Arc<Mutex<Option<ActiveRun>>>);

struct ActiveRun {
    id: String,
    cancellation: CancellationToken,
}

pub(crate) struct RunGuard {
    active: ActiveWorkflow,
    cancellation: CancellationToken,
}

impl ActiveWorkflow {
    pub(crate) fn try_start(&self, id: &str) -> Option<RunGuard> {
        let mut active = self.0.lock().unwrap();
        if active.is_some() {
            return None;
        }
        let cancellation = CancellationToken::new();
        *active = Some(ActiveRun {
            id: id.to_owned(),
            cancellation: cancellation.clone(),
        });
        Some(RunGuard {
            active: self.clone(),
            cancellation,
        })
    }

    fn cancel(&self, id: &str) -> bool {
        let active = self.0.lock().unwrap();
        let Some(run) = active.as_ref().filter(|run| run.id == id) else {
            return false;
        };
        run.cancellation.cancel();
        true
    }

    fn id(&self) -> Option<String> {
        self.0.lock().unwrap().as_ref().map(|run| run.id.clone())
    }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        *self.active.0.lock().unwrap() = None;
    }
}

#[derive(Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum WorkflowProgress {
    Started {
        run_id: String,
        started_at: u64,
    },
    Node {
        run_id: String,
        node: workflow::NodeRun,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkflowExecution {
    run: workflow::WorkflowRun,
    history_error: Option<String>,
}

#[tauri::command]
fn list_plugins(app: AppHandle) -> Result<Vec<plugins::PluginSummary>, String> {
    plugins::list(&plugin_directory(&app)?)
}

#[tauri::command]
async fn install_plugin(
    app: AppHandle,
    locale: Locale,
    title: String,
) -> Result<Option<plugins::PluginSummary>, String> {
    let Some(source) = app.dialog().file().set_title(title).blocking_pick_folder() else {
        return Ok(None);
    };
    let source = source.into_path().map_err(|error| error.to_string())?;
    plugins::install(&plugin_directory(&app)?, &source, locale).map(Some)
}

#[tauri::command]
fn install_code_review_example_plugin(
    app: AppHandle,
    locale: Locale,
) -> Result<plugins::PluginSummary, String> {
    let source = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("examples/plugins/code-review");
    plugins::install(&plugin_directory(&app)?, &source, locale)
}

#[tauri::command]
fn uninstall_plugin(app: AppHandle, plugin_id: String, locale: Locale) -> Result<(), String> {
    plugins::uninstall(&plugin_directory(&app)?, &plugin_id, locale)
}

#[tauri::command]
fn validate_agent_output_schema(schema: serde_json::Value, locale: Locale) -> Result<(), String> {
    agent::output_validator(&schema, locale).map(|_| ())
}

#[tauri::command]
async fn execute_agent_node(
    app: AppHandle,
    config: agent::AgentConfig,
    user_message: String,
    locale: Locale,
) -> Result<agent::AgentResult, String> {
    let installed = plugins::resolve(&plugin_directory(&app)?, &config.plugin_ids, locale)?;
    let selected = installed.iter().collect::<Vec<_>>();
    agent::execute(&config, &user_message, &selected, locale).await
}

#[tauri::command]
async fn test_model_connection(
    config: agent::ModelConnectionConfig,
) -> Result<(), agent::ModelConnectionError> {
    agent::test_model_connection(&config, agent::MODEL_CONNECTION_TIMEOUT).await
}

#[tauri::command]
async fn execute_workflow(
    app: AppHandle,
    active: State<'_, ActiveWorkflow>,
    run: workflow::RunIdentity,
    request: workflow::WorkflowRequest,
    locale: Locale,
    progress: Channel<WorkflowProgress>,
) -> Result<WorkflowExecution, String> {
    history::validate_id(&run.id, locale)?;
    let directory = app_data_directory(&app)?;
    let guard = active
        .try_start(&run.id)
        .ok_or_else(|| locale.text("A workflow is already running.", "已有工作流正在运行"))?;
    execute_run(
        &directory,
        &guard,
        workflow::WorkflowRun::new(run, Some(&request)),
        Ok(&request),
        locale,
        |run, node| {
            let update = match node {
                Some(index) => WorkflowProgress::Node {
                    run_id: run.summary.id.clone(),
                    node: run.nodes[index].clone(),
                },
                None => WorkflowProgress::Started {
                    run_id: run.summary.id.clone(),
                    started_at: run.summary.started_at,
                },
            };
            let _ = progress.send(update);
        },
    )
    .await
}

pub(crate) async fn execute_run(
    directory: &Path,
    guard: &RunGuard,
    mut run: workflow::WorkflowRun,
    request: Result<&workflow::WorkflowRequest, &str>,
    locale: Locale,
    mut progress: impl FnMut(&workflow::WorkflowRun, Option<usize>),
) -> Result<WorkflowExecution, String> {
    let history_directory = directory.join("runs");
    let mut has_checkpoint = match history::save(&history_directory, &run, false) {
        Ok(()) => true,
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {
            return Err(locale
                .text("This run ID already exists.", "此运行 ID 已存在")
                .into());
        }
        Err(_) => false,
    };

    progress(&run, None);
    match request {
        Ok(request) => {
            workflow::execute(
                request,
                &directory.join("plugins"),
                &mut run,
                &guard.cancellation,
                locale,
                |run, index| {
                    has_checkpoint |=
                        history::save(&history_directory, run, has_checkpoint).is_ok();
                    progress(run, Some(index));
                },
            )
            .await;
        }
        Err(error) => run.fail(error.to_owned()),
    }
    let history_error = history::save(&history_directory, &run, has_checkpoint)
        .err()
        .map(|error| error.to_string());
    Ok(WorkflowExecution { run, history_error })
}

#[tauri::command]
fn cancel_workflow(active: State<'_, ActiveWorkflow>, run_id: String) -> bool {
    active.cancel(&run_id)
}

#[tauri::command]
async fn list_workflow_runs(
    app: AppHandle,
    active: State<'_, ActiveWorkflow>,
) -> Result<history::RunHistory, String> {
    let directory = app_data_directory(&app)?.join("runs");
    let active_id = active.id();
    tokio::task::spawn_blocking(move || history::list(&directory, active_id.as_deref()))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn get_workflow_run(
    app: AppHandle,
    active: State<'_, ActiveWorkflow>,
    run_id: String,
    locale: Locale,
) -> Result<workflow::WorkflowRun, String> {
    let directory = app_data_directory(&app)?.join("runs");
    let active_id = active.id();
    tokio::task::spawn_blocking(move || {
        history::read(&directory, &run_id, active_id.as_deref(), locale)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
fn delete_workflow_run(
    app: AppHandle,
    active: State<'_, ActiveWorkflow>,
    run_id: String,
    locale: Locale,
) -> Result<(), String> {
    let current = active.0.lock().unwrap();
    if current.as_ref().is_some_and(|run| run.id == run_id) {
        return Err(locale
            .text(
                "Wait for the run to finish before deleting it.",
                "运行结束后才能删除记录",
            )
            .into());
    }
    history::delete(&app_data_directory(&app)?.join("runs"), &run_id, locale)
}

#[tauri::command]
async fn load_workflow_library(app: AppHandle) -> Result<workflow_library::Library, String> {
    let directory = app_data_directory(&app)?;
    tokio::task::spawn_blocking(move || workflow_library::read(&directory))
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())
}

#[tauri::command]
async fn save_workflow_library(
    app: AppHandle,
    revision: u32,
    contents: workflow_library::Contents,
    locale: Locale,
) -> Result<u32, String> {
    let directory = app_data_directory(&app)?;
    tokio::task::spawn_blocking(move || {
        workflow_library::save(&directory, revision, contents, locale)
    })
    .await
    .map_err(|error| error.to_string())?
    .map_err(|error| error.to_string())
}

#[tauri::command]
async fn import_workflow(app: AppHandle, title: String) -> Result<Option<String>, String> {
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
async fn export_workflow(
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
struct MeetingNotes {
    name: String,
    content: String,
}

const MEETING_NOTES_MAX_BYTES: u64 = 1024 * 1024;

async fn read_meeting_notes(path: PathBuf, locale: Locale) -> Result<MeetingNotes, String> {
    let extension = path.extension().and_then(|extension| extension.to_str());
    if !extension.is_some_and(|extension| {
        extension.eq_ignore_ascii_case("txt") || extension.eq_ignore_ascii_case("md")
    }) {
        return Err(locale
            .text("Choose a .txt or .md file.", "请选择 .txt 或 .md 文件。")
            .into());
    }
    let read_error = locale.text("Could not read the selected file.", "无法读取所选文件。");
    let metadata = tokio::fs::metadata(&path).await.map_err(|_| read_error)?;
    if !metadata.is_file() {
        return Err(read_error.into());
    }
    let too_large = locale.text(
        "Choose a file no larger than 1 MiB.",
        "请选择不超过 1 MiB 的文件。",
    );
    if metadata.len() > MEETING_NOTES_MAX_BYTES {
        return Err(too_large.into());
    }

    let mut bytes = Vec::new();
    tokio::fs::File::open(&path)
        .await
        .map_err(|_| read_error)?
        .take(MEETING_NOTES_MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| read_error)?;
    if bytes.len() as u64 > MEETING_NOTES_MAX_BYTES {
        return Err(too_large.into());
    }
    let content = String::from_utf8(bytes).map_err(|_| {
        locale.text(
            "Save the notes as UTF-8 text and try again.",
            "请将会议记录另存为 UTF-8 文本后重试。",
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
    Ok(MeetingNotes {
        name,
        content: content.to_owned(),
    })
}

#[tauri::command]
async fn import_meeting_notes(
    app: AppHandle,
    title: String,
    locale: Locale,
) -> Result<Option<MeetingNotes>, String> {
    let Some(file) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("Text / Markdown", &["txt", "md"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    read_meeting_notes(path, locale).await.map(Some)
}

#[tauri::command]
async fn export_meeting_minutes(
    app: AppHandle,
    content: String,
    title: String,
    locale: Locale,
) -> Result<bool, String> {
    let Some(file) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("Markdown", &["md"])
        .set_file_name("meeting-minutes.md")
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    write_export(path, content, locale).await?;
    Ok(true)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(ActiveWorkflow::default())
        .manage(project_schedule::ProjectSchedules::default())
        .setup(|app| {
            let handle = app.handle().clone();
            if let Err(error) = project_schedule::initialize(&handle) {
                eprintln!("Could not initialize project schedules: {error}");
            }
            tauri::async_runtime::spawn(project_schedule::run_scheduler(handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_plugins,
            install_plugin,
            install_code_review_example_plugin,
            uninstall_plugin,
            validate_agent_output_schema,
            execute_agent_node,
            test_model_connection,
            execute_workflow,
            cancel_workflow,
            list_workflow_runs,
            get_workflow_run,
            delete_workflow_run,
            project_schedule::sync_project_schedules,
            load_workflow_library,
            save_workflow_library,
            import_workflow,
            export_workflow,
            import_meeting_notes,
            export_meeting_minutes,
        ])
        .run(tauri::generate_context!())
        .expect("error while running RedRed");
}
