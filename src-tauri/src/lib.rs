mod elixir_backend;
mod files;
mod locale;

use elixir_backend::{Error, Service, AGENT_PREVIEW, WORKFLOW_PLAN};
use locale::Locale;
use reqwest::Method;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, RunEvent, State};

#[tauri::command]
async fn list_plugins(backend: State<'_, Service>, locale: Locale) -> Result<Value, String> {
    backend
        .forward(Method::GET, "/v1/plugins", None, locale)
        .await
}

#[tauri::command]
async fn install_plugin(
    app: AppHandle,
    backend: State<'_, Service>,
    locale: Locale,
    title: String,
) -> Result<Option<Value>, String> {
    let Some(path) = files::pick_folder(&app, title)? else {
        return Ok(None);
    };
    install_plugin_at(&backend, path, locale).await.map(Some)
}

#[tauri::command]
async fn install_code_review_example_plugin(
    app: AppHandle,
    backend: State<'_, Service>,
    locale: Locale,
) -> Result<Value, String> {
    let path = app
        .path()
        .resource_dir()
        .map_err(|error| error.to_string())?
        .join("examples/plugins/code-review");
    install_plugin_at(&backend, path, locale).await
}

async fn install_plugin_at(
    backend: &Service,
    path: std::path::PathBuf,
    locale: Locale,
) -> Result<Value, String> {
    let source = path.to_str().ok_or(locale.text(
        "The selected path must use UTF-8.",
        "所选路径必须使用 UTF-8。",
    ))?;
    backend
        .forward(
            Method::POST,
            "/v1/plugins",
            Some(json!({ "source": source, "locale": locale })),
            locale,
        )
        .await
}

#[tauri::command]
async fn uninstall_plugin(
    backend: State<'_, Service>,
    plugin_id: String,
    locale: Locale,
) -> Result<(), String> {
    backend
        .forward(
            Method::POST,
            "/v1/plugins/uninstall",
            Some(json!({ "id": plugin_id, "locale": locale })),
            locale,
        )
        .await
        .map(|_| ())
}

#[tauri::command]
async fn validate_agent_output_schema(
    backend: State<'_, Service>,
    schema: Value,
    locale: Locale,
) -> Result<(), String> {
    backend
        .forward(
            Method::POST,
            "/v1/output-schema",
            Some(json!({ "schema": schema, "locale": locale })),
            locale,
        )
        .await
        .map(|_| ())
}

#[tauri::command]
async fn execute_agent_node(
    backend: State<'_, Service>,
    config: Value,
    user_message: String,
    project_id: Option<String>,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .preview(
            AGENT_PREVIEW,
            json!({
                "config": config, "input": user_message, "projectId": project_id, "locale": locale
            }),
            locale,
        )
        .await
}

#[tauri::command]
async fn plan_workflow(
    backend: State<'_, Service>,
    config: Value,
    goal: String,
    role_candidates: Option<Vec<Value>>,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .preview(
            WORKFLOW_PLAN,
            json!({
                "config": config, "goal": goal, "locale": locale, "roleCandidates": role_candidates
            }),
            locale,
        )
        .await
}

#[tauri::command]
async fn test_model_connection(backend: State<'_, Service>, config: Value) -> Result<(), Value> {
    backend
        .request::<Value>(Method::POST, "/v1/model-connection", Some(config))
        .await
        .map(|_| ())
        .map_err(provider_error)
}

#[tauri::command]
async fn list_provider_models(backend: State<'_, Service>, config: Value) -> Result<Value, Value> {
    backend
        .request(Method::POST, "/v1/model-catalog", Some(config))
        .await
        .map_err(provider_error)
}

fn provider_error(error: Error) -> Value {
    match error {
        Error::Response(body) if body["kind"].is_string() => body,
        _ => json!({ "kind": "backgroundUnavailable" }),
    }
}

#[tauri::command]
async fn start_workflow(
    backend: State<'_, Service>,
    run: Value,
    request: Value,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(
            Method::POST,
            "/v1/runs",
            Some(json!({ "run": run, "request": request, "locale": locale })),
            locale,
        )
        .await
}

// Keep IDs passed through IPC in a single URL path segment.
fn run_path(id: &str, locale: Locale) -> Result<String, String> {
    let suffix = id
        .strip_prefix("run-elixir-")
        .or_else(|| id.strip_prefix("run-"));
    if suffix.is_some_and(|suffix| {
        suffix.len() == 32
            && suffix
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    }) {
        Ok(format!("/v1/runs/{id}"))
    } else {
        Err(locale.text("The run ID is invalid.", "运行 ID 无效").into())
    }
}

#[tauri::command]
async fn resume_workflow(
    backend: State<'_, Service>,
    run_id: String,
    attempt: u64,
    providers: Value,
    tools_confirmed: bool,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(
            Method::POST,
            &format!("{}/resume", run_path(&run_id, locale)?),
            Some(json!({
                "attempt": attempt, "providers": providers, "toolsConfirmed": tools_confirmed,
                "locale": locale
            })),
            locale,
        )
        .await
}

#[tauri::command]
async fn cancel_workflow(
    backend: State<'_, Service>,
    run_id: String,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(
            Method::POST,
            &format!("{}/cancel", run_path(&run_id, locale)?),
            None,
            locale,
        )
        .await
}

#[tauri::command]
async fn list_workflow_runs(backend: State<'_, Service>, locale: Locale) -> Result<Value, String> {
    backend.forward(Method::GET, "/v1/runs", None, locale).await
}

#[tauri::command]
async fn get_workflow_run(
    backend: State<'_, Service>,
    run_id: String,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(Method::GET, &run_path(&run_id, locale)?, None, locale)
        .await
}

#[tauri::command]
async fn delete_workflow_run(
    backend: State<'_, Service>,
    run_id: String,
    locale: Locale,
) -> Result<(), String> {
    backend
        .forward(Method::DELETE, &run_path(&run_id, locale)?, None, locale)
        .await
        .map(|_| ())
}

#[tauri::command]
async fn sync_project_schedules(
    backend: State<'_, Service>,
    schedules: Value,
    session_id: String,
    revision: u64,
    locale: Locale,
) -> Result<(), String> {
    backend
        .forward(
            Method::PUT,
            "/v1/schedules",
            Some(json!({
                "schedules": schedules, "sessionId": session_id, "revision": revision
            })),
            locale,
        )
        .await
        .map(|_| ())
}

#[tauri::command]
async fn load_workflow_library(
    backend: State<'_, Service>,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(Method::GET, "/v1/workspace", None, locale)
        .await
}

#[tauri::command]
async fn save_workflow_library(
    backend: State<'_, Service>,
    revision: u32,
    contents: Value,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(
            Method::PUT,
            "/v1/workspace",
            Some(json!({
                "revision": revision, "contents": contents, "locale": locale
            })),
            locale,
        )
        .await
}

#[tauri::command]
async fn list_knowledge_documents(
    backend: State<'_, Service>,
    project_id: String,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(
            Method::POST,
            "/v1/knowledge/list",
            Some(json!({ "projectId": project_id, "locale": locale })),
            locale,
        )
        .await
}

#[tauri::command]
async fn read_knowledge_document(
    backend: State<'_, Service>,
    project_id: String,
    document_id: String,
    locale: Locale,
) -> Result<Value, String> {
    backend
        .forward(
            Method::POST,
            "/v1/knowledge/read",
            Some(json!({
                "projectId": project_id, "documentId": document_id, "locale": locale
            })),
            locale,
        )
        .await
}

#[tauri::command]
async fn import_knowledge_document(
    app: AppHandle,
    backend: State<'_, Service>,
    project_id: String,
    document_id: String,
    title: String,
    locale: Locale,
) -> Result<bool, String> {
    let Some(path) = files::pick_text_file(&app, title)? else {
        return Ok(false);
    };
    let file = files::read_text_file(path, files::MAX_KNOWLEDGE_FILE_BYTES, locale).await?;
    backend
        .forward(
            Method::POST,
            "/v1/knowledge/import",
            Some(json!({
                "projectId": project_id, "documentId": document_id, "name": file.name,
                "content": file.content, "locale": locale
            })),
            locale,
        )
        .await
        .map(|_| true)
}

#[tauri::command]
async fn share_knowledge_document(
    backend: State<'_, Service>,
    project_id: String,
    document_id: String,
    target_project_id: String,
    enabled: bool,
    locale: Locale,
) -> Result<(), String> {
    backend.forward(Method::POST, "/v1/knowledge/share", Some(json!({
        "projectId": project_id, "documentId": document_id, "targetProjectId": target_project_id,
        "enabled": enabled, "locale": locale
    })), locale).await.map(|_| ())
}

#[tauri::command]
async fn delete_knowledge_document(
    backend: State<'_, Service>,
    project_id: String,
    document_id: String,
    locale: Locale,
) -> Result<(), String> {
    backend
        .forward(
            Method::POST,
            "/v1/knowledge/delete",
            Some(json!({
                "projectId": project_id, "documentId": document_id, "locale": locale
            })),
            locale,
        )
        .await
        .map(|_| ())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let launcher = app
                .path()
                .resource_dir()
                .ok()
                .map(|resources| resources.join("elixir/bin/redred"))
                .filter(|path| path.is_file());
            app.manage(Service::start(
                &app.path().app_data_dir()?,
                launcher.as_deref(),
            ));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_plugins,
            install_plugin,
            install_code_review_example_plugin,
            uninstall_plugin,
            validate_agent_output_schema,
            execute_agent_node,
            plan_workflow,
            test_model_connection,
            list_provider_models,
            start_workflow,
            resume_workflow,
            cancel_workflow,
            list_workflow_runs,
            get_workflow_run,
            delete_workflow_run,
            sync_project_schedules,
            load_workflow_library,
            save_workflow_library,
            files::import_workflow,
            files::export_workflow,
            files::import_workflow_input,
            files::export_text_file,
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
                app.state::<Service>().shutdown();
            }
        });
}
