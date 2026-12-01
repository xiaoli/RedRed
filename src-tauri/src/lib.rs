mod agent;
mod elixir_backend;
mod history;
mod knowledge;
mod locale;
mod plugins;
mod project_schedule;
mod workflow;
mod workflow_library;

#[cfg(test)]
mod tests;

use elixir_backend::Service as ElixirService;
use locale::{message, Locale};
use reqwest::Method;
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, Manager, RunEvent, State};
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
pub(crate) struct ActiveWorkflow(Arc<Mutex<Option<Arc<ActiveRun>>>>);

struct ActiveRun {
    id: String,
    cancellation: CancellationToken,
}

pub(crate) struct RunGuard {
    active: ActiveWorkflow,
    run: Arc<ActiveRun>,
}

impl ActiveWorkflow {
    pub(crate) fn try_start(&self, id: &str) -> Option<RunGuard> {
        let mut active = self.0.lock().unwrap();
        if active.is_some() {
            return None;
        }
        let run = Arc::new(ActiveRun {
            id: id.to_owned(),
            cancellation: CancellationToken::new(),
        });
        *active = Some(Arc::clone(&run));
        Some(RunGuard {
            active: self.clone(),
            run,
        })
    }

    fn find(&self, id: &str) -> Option<Arc<ActiveRun>> {
        self.0
            .lock()
            .unwrap()
            .as_ref()
            .filter(|run| run.id == id)
            .cloned()
    }

    fn cancel(&self, id: &str) -> bool {
        let Some(run) = self.find(id) else {
            return false;
        };
        run.cancellation.cancel();
        true
    }

    fn id(&self) -> Option<String> {
        self.0.lock().unwrap().as_ref().map(|run| run.id.clone())
    }

    fn release(&self, run: &Arc<ActiveRun>) {
        let mut active = self.0.lock().unwrap();
        if active
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, run))
        {
            run.cancellation.cancel();
            *active = None;
        }
    }
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        self.active.release(&self.run);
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
    backend: State<'_, ElixirService>,
    config: agent::AgentConfig,
    user_message: String,
    project_id: Option<String>,
    locale: Locale,
) -> Result<agent::AgentResult, String> {
    let directory = app_data_directory(&app)?;
    run_agent_preview(
        &directory,
        &backend,
        &config,
        &user_message,
        project_id.as_deref(),
        locale,
    )
    .await
}

async fn run_agent_preview(
    directory: &Path,
    backend: &ElixirService,
    config: &agent::AgentConfig,
    user_message: &str,
    project_id: Option<&str>,
    locale: Locale,
) -> Result<agent::AgentResult, String> {
    let catalog = if config.knowledge_ids.is_empty() {
        knowledge::Catalog::default()
    } else {
        workflow_library::read_knowledge(directory, locale)?
    };
    let references = catalog.resolve(project_id, &config.knowledge_ids, locale)?;
    let installed = plugins::resolve(&directory.join("plugins"), &config.plugin_ids, locale)?;
    if let Some(result) = backend
        .preview_agent(config, user_message, &installed, &references, locale)
        .await?
    {
        return Ok(result);
    }

    let selected = installed.iter().collect::<Vec<_>>();
    agent::execute(config, user_message, &selected, &references, locale).await
}

#[tauri::command]
async fn test_model_connection(
    backend: State<'_, ElixirService>,
    config: agent::ModelConnectionConfig,
) -> Result<(), Value> {
    let unavailable = || json!({"kind": "backgroundUnavailable"});
    match backend.discover().await.map_err(|_| unavailable())? {
        Some(backend) => backend
            .request::<Value>(Method::POST, "/v1/model-connection", Some(json!(config)))
            .await
            .map(|_| ())
            .map_err(|error| match error {
                elixir_backend::Error::Response { body, .. } if body.get("kind").is_some() => body,
                _ => unavailable(),
            }),
        None => agent::test_model_connection(&config, agent::MODEL_CONNECTION_TIMEOUT)
            .await
            .map_err(|error| json!(error)),
    }
}

#[tauri::command]
async fn start_elixir_run(
    app: AppHandle,
    backend: State<'_, ElixirService>,
    active: State<'_, ActiveWorkflow>,
    run: workflow::RunIdentity,
    request: workflow::WorkflowRequest,
    locale: Locale,
    allow_desktop_fallback: bool,
) -> Result<Option<workflow::WorkflowRun>, String> {
    use elixir_backend::Error;

    if !elixir_backend::is_run_id(&run.id) {
        return Err(locale.text("The run ID is invalid.", "运行 ID 无效").into());
    }
    let guard = active
        .try_start(&run.id)
        .ok_or_else(|| locale.text("A workflow is already running.", "已有工作流正在运行"))?;
    let result = match backend.required().await {
        Ok(backend) => {
            let result = backend
                .start_run(
                    &app_data_directory(&app)?,
                    &run,
                    &request,
                    locale,
                    workflow::RunTrigger::Manual,
                )
                .await;
            // A lost response can leave the workflow running in Elixir.
            if match &result {
                Ok(run) => run.summary.status == workflow::RunStatus::Running,
                Err(Error::RequestFailed) => true,
                _ => false,
            } {
                tokio::spawn(async move {
                    watch_elixir_run(&backend, &guard).await;
                });
            }
            result
        }
        Err(error) => Err(error),
    };
    match result {
        Ok(run) => Ok(Some(run)),
        Err(Error::Unavailable | Error::VerificationFailed) if allow_desktop_fallback => Ok(None),
        // The service rejected the graph before accepting a run.
        Err(error) if allow_desktop_fallback && error.workflow_rejected() => Ok(None),
        Err(error) => Err(error.message(locale)),
    }
}

async fn watch_elixir_run(backend: &elixir_backend::Backend, guard: &RunGuard) {
    use elixir_backend::Error;

    let path = format!("/v1/runs/{}", guard.run.id);
    while !guard.run.cancellation.is_cancelled() {
        match backend
            .request::<workflow::WorkflowRun>(Method::GET, &path, None)
            .await
        {
            Ok(run) if run.summary.status != workflow::RunStatus::Running => return,
            Err(Error::Unavailable) => return,
            Err(Error::Response { body, .. }) if body["error"] == "notFound" => return,
            _ => tokio::time::sleep(Duration::from_millis(750)).await,
        }
    }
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
    if elixir_backend::is_run_id(&run.id) {
        return Err(locale.text("The run ID is invalid.", "运行 ID 无效").into());
    }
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
        Err(error) if matches!(&run.summary.trigger, workflow::RunTrigger::Schedule { .. }) => {
            return Err(message!(
                locale,
                "Could not save the scheduled run: {error}",
                "无法保存定时运行：{error}"
            ));
        }
        Err(_) => false,
    };

    progress(&run, None);
    match request {
        Ok(request) => {
            workflow::execute(
                request,
                directory,
                &mut run,
                &guard.run.cancellation,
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
async fn cancel_workflow(
    backend: State<'_, ElixirService>,
    active: State<'_, ActiveWorkflow>,
    run_id: String,
    locale: Locale,
) -> Result<bool, String> {
    if elixir_backend::is_run_id(&run_id) {
        let backend = backend
            .required()
            .await
            .map_err(|error| error.message(locale))?;
        return backend
            .request(Method::POST, &format!("/v1/runs/{run_id}/cancel"), None)
            .await
            .map_err(|error| error.message(locale));
    }
    Ok(active.cancel(&run_id))
}

#[tauri::command]
async fn list_workflow_runs(
    app: AppHandle,
    active: State<'_, ActiveWorkflow>,
    backend: State<'_, ElixirService>,
) -> Result<history::RunHistory, String> {
    let directory = app_data_directory(&app)?;
    let active_id = active.id();
    let mut history = tokio::task::spawn_blocking(move || {
        history::list(&directory.join("runs"), active_id.as_deref())
    })
    .await
    .map_err(|error| error.to_string())??;
    let background = match backend.discover().await {
        Ok(Some(backend)) => backend
            .request::<history::RunHistory>(Method::GET, "/v1/runs", None)
            .await
            .ok(),
        Ok(None) => history::list(&backend.history_directory(), None).ok(),
        Err(_) => None,
    };
    if let Some(background) = background {
        history.runs.extend(background.runs);
        history.unreadable += background.unreadable;
        history.runs.sort_unstable_by(|left, right| {
            right
                .started_at
                .cmp(&left.started_at)
                .then_with(|| right.id.cmp(&left.id))
        });
    } else {
        history.background_unavailable = true;
    }
    Ok(history)
}

#[tauri::command]
async fn get_workflow_run(
    app: AppHandle,
    active: State<'_, ActiveWorkflow>,
    backend: State<'_, ElixirService>,
    run_id: String,
    locale: Locale,
) -> Result<workflow::WorkflowRun, String> {
    let (directory, active_id) = if elixir_backend::is_run_id(&run_id) {
        let tracked = active.find(&run_id);
        if let Some(backend) = backend
            .discover()
            .await
            .map_err(|error| error.message(locale))?
        {
            let run = backend
                .request::<workflow::WorkflowRun>(Method::GET, &format!("/v1/runs/{run_id}"), None)
                .await
                .map_err(|error| error.message(locale))?;
            if let Some(tracked) =
                tracked.filter(|_| run.summary.status != workflow::RunStatus::Running)
            {
                active.release(&tracked);
            }
            return Ok(run);
        }
        (backend.history_directory(), None)
    } else {
        (app_data_directory(&app)?.join("runs"), active.id())
    };
    tokio::task::spawn_blocking(move || {
        history::read(&directory, &run_id, active_id.as_deref(), locale)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn delete_workflow_run(
    app: AppHandle,
    active: State<'_, ActiveWorkflow>,
    backend: State<'_, ElixirService>,
    run_id: String,
    locale: Locale,
) -> Result<(), String> {
    let directory = app_data_directory(&app)?;
    if project_schedule::has_pending_run(&directory, &run_id) {
        return Err(locale
            .text(
                "Wait for the scheduled run to be saved before deleting it.",
                "请等定时运行完成保存，再删除记录。",
            )
            .into());
    }
    if elixir_backend::is_run_id(&run_id) {
        let backend = backend
            .required()
            .await
            .map_err(|error| error.message(locale))?;
        return backend
            .request::<Value>(Method::DELETE, &format!("/v1/runs/{run_id}"), None)
            .await
            .map(|_| ())
            .map_err(|error| error.message(locale));
    }
    let current = active.0.lock().unwrap();
    if current.as_ref().is_some_and(|run| run.id == run_id) {
        return Err(locale
            .text(
                "Wait for the run to finish before deleting it.",
                "运行结束后才能删除记录",
            )
            .into());
    }
    history::delete(&directory.join("runs"), &run_id, locale)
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
struct TextFile {
    name: String,
    content: String,
}

const MEETING_NOTES_MAX_BYTES: u64 = 1024 * 1024;

async fn read_meeting_notes(path: PathBuf, locale: Locale) -> Result<TextFile, String> {
    read_text_file(path, MEETING_NOTES_MAX_BYTES, locale).await
}

async fn read_text_file(path: PathBuf, max_bytes: u64, locale: Locale) -> Result<TextFile, String> {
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
    let too_large = || {
        let size = if max_bytes == MEETING_NOTES_MAX_BYTES {
            "1 MiB".to_owned()
        } else {
            format!("{} KiB", max_bytes / 1024)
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
async fn import_meeting_notes(
    app: AppHandle,
    title: String,
    locale: Locale,
) -> Result<Option<TextFile>, String> {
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
async fn list_knowledge_documents(
    app: AppHandle,
    project_id: String,
    locale: Locale,
) -> Result<Vec<knowledge::DocumentSummary>, String> {
    let directory = app_data_directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        Ok(workflow_library::read_knowledge(&directory, locale)?.list(&project_id))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn read_knowledge_document(
    app: AppHandle,
    project_id: String,
    document_id: String,
    locale: Locale,
) -> Result<String, String> {
    let directory = app_data_directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        workflow_library::read_knowledge(&directory, locale)?.read(
            &project_id,
            &document_id,
            locale,
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn import_knowledge_document(
    app: AppHandle,
    project_id: String,
    document_id: String,
    title: String,
    locale: Locale,
) -> Result<bool, String> {
    let directory = app_data_directory(&app)?;
    let Some(file) = app
        .dialog()
        .file()
        .set_title(title)
        .add_filter("Text / Markdown", &["txt", "md"])
        .blocking_pick_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|error| error.to_string())?;
    let file = read_text_file(path, knowledge::MAX_FILE_BYTES, locale).await?;
    tauri::async_runtime::spawn_blocking(move || {
        workflow_library::edit_knowledge(&directory, locale, |catalog, projects| {
            if !projects.contains(project_id.as_str()) {
                return Err(locale
                    .text("This project is unavailable.", "此项目不可用。")
                    .into());
            }
            catalog.import(project_id, document_id, file.name, file.content, locale)
        })?;
        Ok(true)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn share_knowledge_document(
    app: AppHandle,
    project_id: String,
    document_id: String,
    target_project_id: String,
    enabled: bool,
    locale: Locale,
) -> Result<(), String> {
    let directory = app_data_directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        workflow_library::edit_knowledge(&directory, locale, |catalog, projects| {
            if target_project_id == project_id || !projects.contains(target_project_id.as_str()) {
                return Err(locale
                    .text(
                        "The receiving project is unavailable.",
                        "接收资料的项目不可用。",
                    )
                    .into());
            }
            catalog.share(
                &project_id,
                &document_id,
                target_project_id,
                enabled,
                locale,
            )
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
async fn delete_knowledge_document(
    app: AppHandle,
    project_id: String,
    document_id: String,
    locale: Locale,
) -> Result<(), String> {
    let directory = app_data_directory(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        workflow_library::edit_knowledge(&directory, locale, |catalog, _| {
            catalog.delete(&project_id, &document_id, locale)
        })
    })
    .await
    .map_err(|error| error.to_string())?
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
            let launcher = app
                .path()
                .resource_dir()
                .ok()
                .map(|resources| resources.join("elixir/bin/redred"))
                .filter(|launcher| launcher.is_file());
            app.manage(ElixirService::start(
                &app.path().app_data_dir()?,
                launcher.as_deref(),
            ));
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
            start_elixir_run,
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
            list_knowledge_documents,
            read_knowledge_document,
            import_knowledge_document,
            share_knowledge_document,
            delete_knowledge_document,
        ])
        .build(tauri::generate_context!())
        .expect("error while building RedRed")
        .run(|app, event| {
            if matches!(event, RunEvent::Exit) {
                app.state::<project_schedule::ProjectSchedules>().shutdown();
                app.state::<ElixirService>().shutdown();
            }
        });
}
