use crate::{
    agent::{self, ModelConnectionConfig, ModelConnectionError},
    history, knowledge,
    locale::Locale,
    plugins, read_meeting_notes, read_text_file,
    workflow::{self, NodeRun, NodeStatus, RunIdentity, RunStatus, WorkflowRun},
    workflow_library, write_export, MEETING_NOTES_MAX_BYTES,
};
use axum::{
    extract::{Path as RoutePath, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{mpsc, Notify, Semaphore},
    task::JoinHandle,
    time::timeout,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
struct Requests {
    model: Arc<Mutex<Vec<Value>>>,
    authorization: Arc<Mutex<Vec<Option<String>>>>,
    tools: Arc<Mutex<Vec<(String, Value)>>>,
    arrived: Arc<Notify>,
    release: Arc<Semaphore>,
    release_failure: Arc<Notify>,
}

impl Default for Requests {
    fn default() -> Self {
        Self {
            model: Default::default(),
            authorization: Default::default(),
            tools: Default::default(),
            arrived: Default::default(),
            release: Arc::new(Semaphore::new(0)),
            release_failure: Default::default(),
        }
    }
}

impl Requests {
    async fn wait_for_models(&self, count: usize) {
        timeout(Duration::from_secs(5), async {
            loop {
                let arrived = self.arrived.notified();
                if self.model.lock().unwrap().len() >= count {
                    break;
                }
                arrived.await;
            }
        })
        .await
        .expect("expected model requests");
    }
}

struct MockServices {
    url: String,
    requests: Requests,
    task: tokio::task::JoinHandle<()>,
}

impl MockServices {
    async fn start() -> Self {
        let requests = Requests::default();
        let app = Router::new()
            .route("/v1/chat/completions", post(mock_model))
            .route("/mcp/{server}", post(mock_mcp))
            .with_state(requests.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        Self {
            url,
            requests,
            task,
        }
    }
}

impl Drop for MockServices {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn mock_model(
    headers: axum::http::HeaderMap,
    State(requests): State<Requests>,
    Json(request): Json<Value>,
) -> Response {
    requests.authorization.lock().unwrap().push(
        headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned),
    );
    requests.model.lock().unwrap().push(request.clone());
    requests.arrived.notify_one();
    let model_id = request["model"].as_str().unwrap_or_default();
    match model_id {
        "connection-unauthorized" => {
            return (StatusCode::UNAUTHORIZED, "local-test-key").into_response();
        }
        "connection-forbidden" => return StatusCode::FORBIDDEN.into_response(),
        "connection-not-found" => return StatusCode::NOT_FOUND.into_response(),
        "connection-quota" => return StatusCode::TOO_MANY_REQUESTS.into_response(),
        "connection-server-error" => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        "connection-bad-request" => return StatusCode::BAD_REQUEST.into_response(),
        "connection-other-error" => return StatusCode::CONFLICT.into_response(),
        "connection-invalid-response" => {
            return Json(json!({ "unexpected": true })).into_response();
        }
        "connection-empty-response" => {
            return Json(json!({ "choices": [{ "message": { "content": "  " } }] }))
                .into_response();
        }
        _ => {}
    }
    let messages = request["messages"].as_array().unwrap();
    let last = messages.last().unwrap();
    let message = match model_id {
        "connection-success" => json!({ "role": "assistant", "content": "OK" }),
        "review" if last["role"] == "user" => {
            let tools = request["tools"].as_array().unwrap();
            let invalid_batch = last["content"] == "invalid-batch";
            let calls = tools
                .iter()
                .enumerate()
                .map(|(index, tool)| {
                    let value = if invalid_batch && index == 1 {
                        json!(false)
                    } else {
                        json!("source")
                    };
                    json!({
                        "type": "function",
                        "id": format!("lint-{index}"),
                        "function": {
                            "name": tool["function"]["name"],
                            "arguments": json!({ "source": value }).to_string(),
                        },
                    })
                })
                .collect::<Vec<_>>();
            json!({ "role": "assistant", "content": null, "tool_calls": calls })
        }
        "review" => json!({ "role": "assistant", "content": "代码审查意见" }),
        "revise" => json!({ "role": "assistant", "content": "重构建议" }),
        "echo" => json!({ "role": "assistant", "content": last["content"] }),
        "notes-actions" => {
            let has_actions = last["content"].as_str().unwrap().contains("小林");
            let actions = if has_actions {
                json!([{ "task": "发出邀请", "owner": "小林", "due": "周一" }])
            } else {
                json!([])
            };
            json!({
                "role": "assistant",
                "content": json!({ "has_action_items": has_actions, "action_items": actions }).to_string()
            })
        }
        "hold" => {
            requests.release.acquire().await.unwrap().forget();
            json!({ "role": "assistant", "content": "慢分支结果" })
        }
        "quick" => json!({ "role": "assistant", "content": "快分支结果" }),
        "merge" => json!({ "role": "assistant", "content": "汇总结果" }),
        "fail" => {
            requests.release_failure.notified().await;
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "test failure model-secret-for-test" })),
            )
                .into_response();
        }
        _ => unreachable!("unexpected test model"),
    };
    Json(json!({ "choices": [{ "message": message }] })).into_response()
}

async fn mock_mcp(
    State(requests): State<Requests>,
    RoutePath(server): RoutePath<String>,
    Json(request): Json<Value>,
) -> Response {
    let id = &request["id"];
    let result = match request["method"].as_str() {
        Some("server/discover") => {
            return Json(json!({
                "jsonrpc": "2.0", "id": id,
                "error": { "code": -32601, "message": "Method not found" },
            }))
            .into_response();
        }
        Some("initialize") => json!({
            "protocolVersion": "2025-11-25",
            "capabilities": { "tools": {} },
            "serverInfo": { "name": server, "version": "1.0.0" },
        }),
        Some("notifications/initialized") => return StatusCode::ACCEPTED.into_response(),
        Some("tools/list") => json!({
            "tools": [{
                "name": "lint",
                "description": "检查输入源码",
                "inputSchema": {
                    "type": "object",
                    "properties": { "source": { "type": "string" } },
                    "required": ["source"],
                },
            }],
        }),
        Some("tools/call") => {
            requests
                .tools
                .lock()
                .unwrap()
                .push((server.clone(), request["params"].clone()));
            json!({ "content": [{ "type": "text", "text": server }] })
        }
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    Json(json!({ "jsonrpc": "2.0", "id": id, "result": result })).into_response()
}

#[tokio::test]
async fn model_connection_checks_chat_completions_and_reports_actionable_errors() {
    let services = MockServices::start().await;
    let base_url = format!(" {}/v1/?tenant=local ", services.url);
    let request_timeout = Duration::from_secs(5);

    let mut config = ModelConnectionConfig {
        model_id: "connection-success".into(),
        api_key: " local-test-key ".into(),
        base_url: Some(base_url.clone()),
    };
    agent::test_model_connection(&config, request_timeout)
        .await
        .unwrap();
    config.api_key.clear();
    agent::test_model_connection(&config, request_timeout)
        .await
        .unwrap();
    config.base_url = Some(format!(
        "{}/v1#local",
        services.url.replacen("://", "://local:dev@", 1)
    ));
    agent::test_model_connection(&config, request_timeout)
        .await
        .unwrap();

    assert_eq!(
        services.requests.model.lock().unwrap()[0],
        json!({
            "model": "connection-success",
            "messages": [{"role": "user", "content": "Reply with the single word OK."}],
        }),
    );
    assert_eq!(
        *services.requests.authorization.lock().unwrap(),
        vec![
            Some("Bearer local-test-key".into()),
            None,
            Some("Basic bG9jYWw6ZGV2".into())
        ]
    );

    config.base_url = Some(base_url);
    config.api_key = "local-test-key".into();
    let errors = [
        (
            "connection-unauthorized",
            ModelConnectionError::Unauthorized,
        ),
        ("connection-forbidden", ModelConnectionError::Forbidden),
        ("connection-not-found", ModelConnectionError::NotFound),
        ("connection-quota", ModelConnectionError::RateLimited),
        ("connection-bad-request", ModelConnectionError::BadRequest),
        ("connection-server-error", ModelConnectionError::ServerError),
        ("connection-other-error", ModelConnectionError::Http(409)),
        (
            "connection-invalid-response",
            ModelConnectionError::InvalidResponse,
        ),
        (
            "connection-empty-response",
            ModelConnectionError::EmptyResponse,
        ),
    ];
    for (model_id, expected) in errors {
        config.model_id = model_id.into();
        assert_eq!(
            agent::test_model_connection(&config, request_timeout).await,
            Err(expected)
        );
    }
    assert_eq!(
        serde_json::to_value(ModelConnectionError::Http(409)).unwrap(),
        json!({ "kind": "http", "status": 409 })
    );
    assert_eq!(
        serde_json::to_value(ModelConnectionError::Unauthorized).unwrap(),
        json!({ "kind": "unauthorized" })
    );

    config.model_id = "  ".into();
    assert_eq!(
        agent::test_model_connection(&config, request_timeout).await,
        Err(ModelConnectionError::MissingModel)
    );
    config.model_id = "connection-success".into();
    config.api_key = "local\ntest".into();
    assert_eq!(
        agent::test_model_connection(&config, request_timeout).await,
        Err(ModelConnectionError::InvalidApiKey)
    );
    config.api_key.clear();
    config.model_id = "hold".into();
    assert_eq!(
        agent::test_model_connection(&config, Duration::from_millis(100)).await,
        Err(ModelConnectionError::Timeout)
    );
    config.base_url = Some("ftp://example.test/v1".into());
    assert_eq!(
        agent::test_model_connection(&config, request_timeout).await,
        Err(ModelConnectionError::InvalidBaseUrl)
    );
}

fn test_plugins(directory: &Path, url: &str) {
    let directory = directory.join("plugins");
    let skill_package =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/plugins/code-review");
    plugins::install(&directory, &skill_package, Locale::En).unwrap();
    for server in ["left", "right"] {
        let package = tempfile::tempdir().unwrap();
        fs::write(
            package.path().join("plugin.json"),
            json!({
                "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
                "name": format!("{server}-tools"),
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            package.path().join("mcp.json"),
            json!({
                "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
                "mcpServers": { "linter": {
                    "type": "streamable-http",
                    "url": format!("{url}/mcp/{server}"),
                }},
            })
            .to_string(),
        )
        .unwrap();
        plugins::install(&directory, package.path(), Locale::En).unwrap();
    }
}

fn example_request(url: &str, input: &str) -> Value {
    let mut request: Value =
        serde_json::from_str(include_str!("../../examples/code-review.workflow.json")).unwrap();
    request["inputs"] = json!({ "input-1": input });
    for node in request["nodes"].as_array_mut().unwrap() {
        match node["id"].as_str() {
            Some("agent-1") => {
                node["data"]["modelId"] = json!("review");
                node["data"]["apiKey"] = json!("");
                node["data"]["baseUrl"] = json!(format!("{url}/v1"));
                node["data"]["pluginIds"] = json!(["code-review", "left-tools", "right-tools"]);
            }
            Some("agent-2") => {
                node["data"]["modelId"] = json!("revise");
                node["data"]["apiKey"] = json!("");
                node["data"]["baseUrl"] = json!(format!("{url}/v1"));
                node["data"].as_object_mut().unwrap().remove("pluginIds");
            }
            _ => {}
        }
    }
    request
}

const RUN_ID: &str = "run-00000000000000000000000000000001";

fn test_run(request: &workflow::WorkflowRequest) -> WorkflowRun {
    WorkflowRun::new(
        RunIdentity {
            id: RUN_ID.into(),
            workflow_id: "test-workflow".into(),
            workflow_name: "测试工作流".into(),
        },
        Some(request),
    )
}

async fn run_request(value: Value, directory: &Path) -> WorkflowRun {
    run_request_in_locale(value, directory, Locale::ZhCn).await
}

async fn run_request_in_locale(value: Value, directory: &Path, locale: Locale) -> WorkflowRun {
    let request = serde_json::from_value(value).unwrap();
    let mut run = test_run(&request);
    workflow::execute(
        &request,
        directory,
        &mut run,
        &CancellationToken::new(),
        locale,
        |_, _| {},
    )
    .await;
    run
}

#[tokio::test]
async fn workflow_routes_same_named_tools_and_keeps_plugins_per_agent() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    test_plugins(directory.path(), &services.url);
    assert_eq!(
        plugins::list(&directory.path().join("plugins"))
            .unwrap()
            .len(),
        3
    );
    let report = run_request(example_request(&services.url, "source"), directory.path()).await;
    let report = serde_json::to_value(report).unwrap();
    assert_eq!(report["status"], "completed", "{report}");
    assert_eq!(
        report["nodes"][1]["result"]["skills"],
        json!(["code-review/review-checklist"])
    );
    assert_eq!(
        report["nodes"][1]["result"]["toolCalls"],
        json!(["left-tools/linter/lint", "right-tools/linter/lint"])
    );
    assert_eq!(report["nodes"][2]["result"]["skills"], json!([]));
    assert_eq!(report["nodes"][3]["result"]["output"], "重构建议");

    let models = services.requests.model.lock().unwrap();
    assert_eq!(models.len(), 3);
    assert!(models[0]["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("review-checklist"));
    assert_ne!(
        models[0]["tools"][0]["function"]["name"],
        models[0]["tools"][1]["function"]["name"]
    );
    let replies = &models[1]["messages"];
    assert_eq!(replies[3]["tool_call_id"], "lint-0");
    assert_eq!(replies[4]["tool_call_id"], "lint-1");
    for (index, endpoint) in ["left", "right"].into_iter().enumerate() {
        let content: Value =
            serde_json::from_str(replies[3 + index]["content"].as_str().unwrap()).unwrap();
        assert_eq!(content["content"][0]["text"], endpoint);
    }
    assert!(models[2].get("tools").is_none());
    assert!(!models[2]["messages"][0]["content"]
        .as_str()
        .unwrap()
        .contains("review-checklist"));
    assert_eq!(
        models[2]["messages"][1]["content"],
        "代码输入\nsource\n\n代码审查员\n代码审查意见"
    );
    let tools = services.requests.tools.lock().unwrap();
    assert_eq!(tools.len(), 2);
    for ((server, params), expected) in tools.iter().zip(["left", "right"]) {
        assert_eq!(server, expected);
        assert_eq!(params["name"], "lint");
        assert_eq!(params["arguments"], json!({ "source": "source" }));
    }
}

#[tokio::test]
async fn workflow_sends_only_selected_project_knowledge_to_the_agent_model() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    workflow_library::edit_knowledge(directory.path(), Locale::En, |catalog, projects| {
        assert!(projects.contains("personal"));
        catalog.import(
            "personal".into(),
            "doc-1".into(),
            "Research notes".into(),
            "Project-only context".into(),
            Locale::En,
        )
    })
    .unwrap();

    let mut request = json!({
        "projectId": "personal",
        "nodes": [agent_node("reader", "echo", &services.url)],
        "edges": [],
    });
    request["nodes"][0]["data"]["knowledgeIds"] = json!(["doc-1"]);
    let report = run_request_in_locale(request, directory.path(), Locale::En).await;
    assert_eq!(
        report.summary.status,
        RunStatus::Completed,
        "{}",
        serde_json::to_string(&report).unwrap()
    );
    let model_requests = services.requests.model.lock().unwrap();
    let content = model_requests[0]["messages"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()["content"]
        .as_str()
        .unwrap();
    let payload: Value = serde_json::from_str(content).unwrap();
    assert_eq!(payload["references"][0]["name"], "Research notes");
    assert_eq!(payload["references"][0]["content"], "Project-only context");
}

#[tokio::test]
async fn workflow_rejects_unshared_project_knowledge_before_model_requests() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    workflow_library::edit_knowledge(directory.path(), Locale::En, |catalog, _| {
        catalog.import(
            "personal".into(),
            "doc-1".into(),
            "Research notes".into(),
            "Project-only context".into(),
            Locale::En,
        )
    })
    .unwrap();

    let mut request = json!({
        "projectId": "project-b",
        "nodes": [agent_node("reader", "echo", &services.url)],
        "edges": [],
    });
    request["nodes"][0]["data"]["knowledgeIds"] = json!(["doc-1"]);
    let report = run_request_in_locale(request, directory.path(), Locale::En).await;
    assert_eq!(report.summary.status, RunStatus::Failed);
    assert!(report
        .error
        .unwrap()
        .contains("unavailable in this project"));
    assert!(services.requests.model.lock().unwrap().is_empty());
}

#[test]
fn elixir_requests_use_current_project_knowledge_and_ignore_renderer_references() {
    let directory = tempfile::tempdir().unwrap();
    let update_share = |enabled| {
        workflow_library::edit_knowledge(directory.path(), Locale::En, |catalog, _| {
            catalog.share(
                "personal",
                "shared",
                "target-project".into(),
                enabled,
                Locale::En,
            )
        })
        .unwrap();
    };
    workflow_library::edit_knowledge(directory.path(), Locale::En, |catalog, _| {
        catalog.import(
            "personal".into(),
            "shared".into(),
            "Shared notes".into(),
            "Shared project context".into(),
            Locale::En,
        )?;
        catalog.import(
            "target-project".into(),
            "owned".into(),
            "Local notes".into(),
            "Local project context".into(),
            Locale::En,
        )
    })
    .unwrap();
    update_share(true);

    let mut request = json!({
        "projectId": "target-project",
        "nodes": [
            agent_node("reader", "echo", "http://127.0.0.1"),
            agent_node("other", "echo", "http://127.0.0.1"),
        ],
        "edges": [],
    });
    request["nodes"][0]["data"]["knowledgeIds"] = json!(["owned", "shared", "shared"]);
    request["nodes"][1]["data"]["knowledgeReferences"] = json!([
        {"name": "Forged notes", "content": "Injected reference"},
    ]);
    let request: workflow::WorkflowRequest = serde_json::from_value(request).unwrap();

    let payload = request.elixir_request(directory.path(), Locale::En);
    assert_eq!(
        payload["nodes"][0]["data"]["knowledgeReferences"],
        json!([
            {"name": "Local notes", "content": "Local project context"},
            {"name": "Shared notes", "content": "Shared project context"},
        ])
    );
    assert!(payload["nodes"][1]["data"]
        .get("knowledgeReferences")
        .is_none());
    assert!(payload.get("projectId").is_none());

    update_share(false);
    let revoked = request.elixir_request(directory.path(), Locale::ZhCn);
    assert!(revoked["preparationError"]
        .as_str()
        .unwrap()
        .contains("所选知识资料在本项目不可用"));
    assert!(revoked["nodes"][0]["data"]
        .get("knowledgeReferences")
        .is_none());
}

#[test]
fn elixir_requests_load_only_the_installed_plugins_selected_by_agents() {
    let directory = tempfile::tempdir().unwrap();
    let url = "http://127.0.0.1";
    test_plugins(directory.path(), url);

    let mut request = json!({
        "nodes": [agent_node("reader", "echo", url), agent_node("writer", "echo", url)],
        "edges": [],
        "pluginSkills": { "code-review": [{ "instructions": "Forged instructions" }] },
        "mcpPlugins": { "forged": { "connections": [{ "url": "http://127.0.0.1/forged" }] } },
    });
    request["nodes"][0]["data"]["pluginIds"] = json!(["code-review", "code-review"]);
    let workflow = serde_json::from_value::<workflow::WorkflowRequest>(request.clone()).unwrap();
    let payload = workflow.elixir_request(directory.path(), Locale::En);
    let installed = payload["pluginSkills"].as_object().unwrap();
    assert_eq!(installed.len(), 1);
    let skill = &installed["code-review"][0];
    assert_eq!(skill["name"], "review-checklist");
    assert!(skill["instructions"]
        .as_str()
        .unwrap()
        .contains("Check the result for typical inputs."));
    assert_eq!(payload["nodes"][1]["data"]["pluginIds"], json!([]));
    assert!(payload.get("mcpPlugins").is_none());

    request["nodes"][0]["data"]["pluginIds"] = json!(["code-review", "left-tools"]);
    let with_mcp = serde_json::from_value::<workflow::WorkflowRequest>(request).unwrap();
    let payload = with_mcp.elixir_request(directory.path(), Locale::En);
    assert_eq!(
        payload["mcpPlugins"],
        json!({
            "left-tools": {
                "skills": [],
                "connections": [{"name": "linter", "url": "http://127.0.0.1/mcp/left", "headers": {}}],
            },
        })
    );
    assert!(payload["pluginSkills"].get("left-tools").is_none());

    plugins::uninstall(&directory.path().join("plugins"), "code-review", Locale::En).unwrap();
    let missing = workflow.elixir_request(directory.path(), Locale::En);
    assert!(missing["preparationError"]
        .as_str()
        .unwrap()
        .contains("Could not load plugin “code-review”"));
    assert!(missing.get("pluginSkills").is_none());
}

#[tokio::test]
async fn invalid_tool_arguments_stop_the_batch_before_any_call() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    test_plugins(directory.path(), &services.url);
    let report = run_request(
        example_request(&services.url, "invalid-batch"),
        directory.path(),
    )
    .await;
    assert_eq!(report.summary.status, RunStatus::Failed);
    assert_eq!(report.nodes[0].status, NodeStatus::Completed);
    assert_eq!(report.nodes[1].status, NodeStatus::Failed);
    assert!(report.nodes[1]
        .error
        .as_deref()
        .unwrap()
        .contains("参数无效"));
    assert_eq!(report.nodes[2].status, NodeStatus::Skipped);
    assert_eq!(report.nodes[3].status, NodeStatus::Skipped);
    assert!(services.requests.tools.lock().unwrap().is_empty());
    assert_eq!(services.requests.model.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn workflow_rejects_cycles_and_uninstalled_plugins_before_model_requests() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let mut request = example_request(&services.url, "source");
    request["edges"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "source": "agent-2", "target": "agent-1" }));
    for (locale, diagnostic) in [(Locale::En, "contains a cycle"), (Locale::ZhCn, "环路")] {
        let result = run_request_in_locale(request.clone(), directory.path(), locale).await;
        assert_eq!(result.summary.status, RunStatus::Failed);
        assert!(result.error.unwrap().contains(diagnostic));
        assert!(result
            .nodes
            .iter()
            .all(|node| node.status == NodeStatus::Skipped));
    }

    request["edges"].as_array_mut().unwrap().pop();
    test_plugins(directory.path(), &services.url);
    plugins::uninstall(&directory.path().join("plugins"), "code-review", Locale::En).unwrap();
    let result = run_request(request, directory.path()).await;
    assert_eq!(result.summary.status, RunStatus::Failed);
    assert!(result.error.unwrap().contains("code-review"));
    assert!(services.requests.model.lock().unwrap().is_empty());
}

fn agent_node(id: &str, model: &str, url: &str) -> Value {
    json!({
        "id": id,
        "type": "agent",
        "data": {
            "label": id, "modelId": model, "role": "", "systemPrompt": "",
            "apiKey": "model-secret-for-test", "baseUrl": format!("{url}/v1"),
        }
    })
}

fn branching_request(url: &str, merge_model: &str) -> Value {
    json!({
        "nodes": [
            {"id": "source", "type": "input", "data": {"label": "来源", "defaultValue": "内容"}},
            agent_node("slow", "hold", url),
            agent_node("fast", "quick", url),
            agent_node("merge", merge_model, url),
            {"id": "output", "type": "output", "data": {"label": "输出"}},
        ],
        "edges": [
            {"source": "source", "target": "slow"},
            {"source": "source", "target": "fast"},
            {"source": "slow", "target": "merge"},
            {"source": "fast", "target": "merge"},
            {"source": "merge", "target": "output"},
        ],
    })
}

fn start_run(
    value: Value,
    directory: PathBuf,
    cancellation: CancellationToken,
    checkpoint: bool,
) -> (JoinHandle<WorkflowRun>, mpsc::UnboundedReceiver<NodeRun>) {
    let (updates, receiver) = mpsc::unbounded_channel();
    let task = tokio::spawn(async move {
        let request = serde_json::from_value(value).unwrap();
        let mut run = test_run(&request);
        let runs = directory.join("runs");
        if checkpoint {
            history::save(&runs, &run, false).unwrap();
        }
        workflow::execute(
            &request,
            &directory,
            &mut run,
            &cancellation,
            Locale::En,
            |run, index| {
                assert!(
                    run.nodes
                        .iter()
                        .filter(|node| node.status == NodeStatus::Running)
                        .count()
                        <= 4
                );
                if checkpoint {
                    history::save(&runs, run, true).unwrap();
                }
                updates.send(run.nodes[index].clone()).unwrap();
            },
        )
        .await;
        if checkpoint {
            history::save(&runs, &run, true).unwrap();
        }
        run
    });
    (task, receiver)
}

async fn wait_for_node(
    updates: &mut mpsc::UnboundedReceiver<NodeRun>,
    id: &str,
    status: NodeStatus,
) {
    timeout(Duration::from_secs(5), async {
        loop {
            let update = updates.recv().await.expect("node update");
            if update.id == id && update.status == status {
                break;
            }
        }
    })
    .await
    .expect("expected node status");
}

async fn finish(task: JoinHandle<WorkflowRun>) -> WorkflowRun {
    timeout(Duration::from_secs(5), task)
        .await
        .expect("workflow finished")
        .unwrap()
}

#[tokio::test]
async fn independent_branches_overlap_and_merge_in_edge_order() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let (task, mut updates) = start_run(
        branching_request(&services.url, "merge"),
        directory.path().to_owned(),
        CancellationToken::new(),
        false,
    );
    // Both branch models must receive a request while the slow one remains blocked.
    services.requests.wait_for_models(2).await;
    wait_for_node(&mut updates, "fast", NodeStatus::Completed).await;
    assert_eq!(services.requests.model.lock().unwrap().len(), 2);
    services.requests.release.add_permits(1);

    let run = finish(task).await;
    assert_eq!(run.summary.status, RunStatus::Completed);
    assert!(run
        .nodes
        .iter()
        .all(|node| node.status == NodeStatus::Completed));
    assert_eq!(run.nodes[4].result.as_ref().unwrap().output, "汇总结果");
    let models = services.requests.model.lock().unwrap();
    assert_eq!(models.len(), 3);
    assert_eq!(models[2]["model"], "merge");
    assert_eq!(
        models[2]["messages"][0]["content"],
        "slow\n慢分支结果\n\nfast\n快分支结果"
    );
}

#[tokio::test]
async fn scheduler_limits_parallel_work_and_runs_remaining_nodes() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let nodes: Vec<_> = (0..6)
        .map(|i| agent_node(&format!("node-{i}"), "hold", &services.url))
        .collect();
    let (task, _updates) = start_run(
        json!({ "nodes": nodes, "edges": [] }),
        directory.path().to_owned(),
        CancellationToken::new(),
        false,
    );
    services.requests.wait_for_models(4).await;
    assert_eq!(services.requests.model.lock().unwrap().len(), 4);
    services.requests.release.add_permits(1);
    services.requests.wait_for_models(5).await;
    assert_eq!(services.requests.model.lock().unwrap().len(), 5);
    services.requests.release.add_permits(5);
    let run = finish(task).await;
    assert_eq!(run.summary.status, RunStatus::Completed);
    assert_eq!(services.requests.model.lock().unwrap().len(), 6);
}

#[tokio::test]
async fn project_handoff_supplies_downstream_input() {
    let directory = tempfile::tempdir().unwrap();
    let mut request = json!({
        "nodes": [
            { "id": "source-input", "type": "input", "data": { "label": "Source" } },
            { "id": "source-output", "type": "output", "data": { "label": "Draft" } },
            { "id": "target-input", "type": "input", "data": { "label": "Review input", "defaultValue": "default" } },
            { "id": "target-output", "type": "output", "data": { "label": "Review result" } }
        ],
        "edges": [
            { "source": "source-input", "target": "source-output" },
            { "source": "target-input", "target": "target-output" }
        ],
        "handoffs": [{ "source": "source-output", "target": "target-input" }],
        "inputs": { "source-input": "draft text", "target-input": "ignored override" }
    });
    let report = run_request_in_locale(request.clone(), directory.path(), Locale::En).await;
    assert_eq!(report.summary.status, RunStatus::Completed);
    assert_eq!(
        report.nodes[3].result.as_ref().unwrap().output,
        "draft text"
    );

    request["handoffs"][0]["target"] = json!("target-output");
    let report = run_request_in_locale(request, directory.path(), Locale::En).await;
    assert_eq!(report.summary.status, RunStatus::Failed);
    assert!(report
        .error
        .unwrap()
        .contains("must connect an output to an input"));
}

#[tokio::test]
async fn project_priority_orders_ready_nodes_and_keeps_ties_in_order() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let nodes: Vec<_> = (0..6)
        .map(|i| agent_node(&format!("node-{i}"), "hold", &services.url))
        .collect();
    let (task, mut updates) = start_run(
        json!({ "nodes": nodes, "edges": [], "priorities": { "node-4": 2, "node-5": 2, "node-3": 1 } }),
        directory.path().to_owned(),
        CancellationToken::new(),
        false,
    );
    timeout(Duration::from_secs(5), async {
        for id in ["node-4", "node-5", "node-3", "node-0"] {
            let node = updates.recv().await.unwrap();
            assert_eq!(node.id, id);
            assert_eq!(node.status, NodeStatus::Running);
        }
    })
    .await
    .unwrap();
    services.requests.release.add_permits(6);
    assert_eq!(finish(task).await.summary.status, RunStatus::Completed);
}

#[tokio::test]
async fn cancellation_keeps_completed_nodes_and_history() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let cancellation = CancellationToken::new();
    let (task, mut updates) = start_run(
        branching_request(&services.url, "merge"),
        directory.path().to_owned(),
        cancellation.clone(),
        true,
    );
    services.requests.wait_for_models(2).await;
    wait_for_node(&mut updates, "fast", NodeStatus::Completed).await;
    cancellation.cancel();
    let run = finish(task).await;
    assert_eq!(run.summary.status, RunStatus::Cancelled);
    assert_eq!(run.nodes[0].status, NodeStatus::Completed);
    assert_eq!(run.nodes[1].status, NodeStatus::Cancelled);
    assert_eq!(run.nodes[2].status, NodeStatus::Completed);
    assert_eq!(run.nodes[3].status, NodeStatus::Cancelled);
    assert_eq!(run.nodes[4].status, NodeStatus::Cancelled);
    assert!(run.summary.finished_at.is_some());
    assert_eq!(services.requests.model.lock().unwrap().len(), 2);

    let runs = directory.path().join("runs");
    let saved = history::read(&runs, RUN_ID, None, Locale::En).unwrap();
    assert_eq!(saved.summary.status, RunStatus::Cancelled);
    assert_eq!(saved.nodes[2].result.as_ref().unwrap().output, "快分支结果");
    let contents = fs::read_to_string(runs.join(format!("{RUN_ID}.json"))).unwrap();
    assert!(!contents.contains("model-secret-for-test"));
    assert!(!contents.contains(&services.url));
    assert!(!contents.contains("apiKey"));
    let history = history::list(&runs, None).unwrap();
    assert_eq!(history.runs.len(), 1);
    assert_eq!(history.runs[0].status, RunStatus::Cancelled);
    assert_eq!(history.unreadable, 0);
    assert_eq!(
        history::save(&runs, &saved, false).unwrap_err().kind(),
        std::io::ErrorKind::AlreadyExists
    );
    assert!(history::delete(&runs, "../escape", Locale::En).is_err());
    history::delete(&runs, RUN_ID, Locale::En).unwrap();
    assert!(history::list(&runs, None).unwrap().runs.is_empty());
}

#[tokio::test]
async fn failure_stops_pending_branches_and_redacts_connection_details() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let mut request = branching_request(&services.url, "fail");
    // The failure depends on the fast branch alone, so it can occur while the other is running.
    request["edges"].as_array_mut().unwrap().remove(2);
    let (task, _updates) = start_run(
        request,
        directory.path().to_owned(),
        CancellationToken::new(),
        true,
    );
    services.requests.wait_for_models(3).await;
    services.requests.release_failure.notify_one();
    let run = finish(task).await;
    assert_eq!(run.summary.status, RunStatus::Failed);
    assert_eq!(run.nodes[0].status, NodeStatus::Completed);
    assert_eq!(run.nodes[1].status, NodeStatus::Cancelled);
    assert_eq!(run.nodes[2].status, NodeStatus::Completed);
    assert_eq!(run.nodes[3].status, NodeStatus::Failed);
    assert_eq!(run.nodes[4].status, NodeStatus::Skipped);
    let error = run.nodes[3].error.as_deref().unwrap();
    assert!(error.contains("test failure"));
    assert!(!error.contains("model-secret-for-test"));
    assert_eq!(services.requests.model.lock().unwrap().len(), 3);
    let saved = history::read(&directory.path().join("runs"), RUN_ID, None, Locale::En).unwrap();
    assert_eq!(saved.nodes[3].error.as_deref(), Some(error));
}

#[tokio::test]
async fn unfinished_history_is_reopened_as_interrupted() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let (task, mut updates) = start_run(
        branching_request(&services.url, "merge"),
        directory.path().to_owned(),
        CancellationToken::new(),
        true,
    );
    services.requests.wait_for_models(2).await;
    wait_for_node(&mut updates, "fast", NodeStatus::Completed).await;
    let runs = directory.path().join("runs");
    assert_eq!(
        history::list(&runs, Some(RUN_ID)).unwrap().runs[0].status,
        RunStatus::Running
    );
    task.abort();
    assert!(matches!(task.await, Err(error) if error.is_cancelled()));
    let restored = history::read(&runs, RUN_ID, None, Locale::En).unwrap();
    assert_eq!(restored.summary.status, RunStatus::Interrupted);
    assert_eq!(restored.nodes[0].status, NodeStatus::Completed);
    assert_eq!(restored.nodes[1].status, NodeStatus::Interrupted);
    assert_eq!(restored.nodes[2].status, NodeStatus::Completed);
    assert_eq!(restored.nodes[3].status, NodeStatus::Skipped);
    assert_eq!(
        restored.nodes[2].result.as_ref().unwrap().output,
        "快分支结果"
    );
    assert_eq!(
        history::list(&runs, None).unwrap().runs[0].status,
        RunStatus::Interrupted
    );
    fs::write(
        runs.join("run-00000000000000000000000000000002.json"),
        "invalid json",
    )
    .unwrap();
    let listed = history::list(&runs, None).unwrap();
    assert_eq!(listed.runs.len(), 1);
    assert_eq!(listed.unreadable, 1);
}

#[tokio::test]
async fn meeting_notes_accept_utf8_text_and_reject_unusable_files() {
    let directory = tempfile::tempdir().unwrap();
    let notes = directory.path().join("Notes.TXT");
    fs::write(&notes, "\u{feff}试用版\n").unwrap();
    let imported = read_meeting_notes(notes.clone(), Locale::En).await.unwrap();
    assert_eq!(imported.name, "Notes.TXT");
    assert_eq!(imported.content, "试用版\n");

    for (content, message) in [
        (&b" \n\t"[..], "The selected file is empty."),
        (&[0xff][..], "Save the file as UTF-8 text and try again."),
    ] {
        fs::write(&notes, content).unwrap();
        assert_eq!(
            read_meeting_notes(notes.clone(), Locale::En)
                .await
                .err()
                .as_deref(),
            Some(message)
        );
    }

    fs::File::create(&notes)
        .unwrap()
        .set_len(MEETING_NOTES_MAX_BYTES + 1)
        .unwrap();
    assert_eq!(
        read_meeting_notes(notes.clone(), Locale::ZhCn)
            .await
            .err()
            .as_deref(),
        Some("请选择不超过 1 MiB 的文件。")
    );

    let wrong_extension = directory.path().join("Notes.json");
    fs::write(&wrong_extension, "{}").unwrap();
    assert_eq!(
        read_meeting_notes(wrong_extension, Locale::En)
            .await
            .err()
            .as_deref(),
        Some("Choose a .txt or .md file.")
    );

    fs::File::create(&notes)
        .unwrap()
        .set_len(knowledge::MAX_FILE_BYTES + 1)
        .unwrap();
    assert_eq!(
        read_text_file(notes, knowledge::MAX_FILE_BYTES, Locale::En)
            .await
            .err()
            .as_deref(),
        Some("Choose a file no larger than 16 KiB.")
    );
}

#[tokio::test]
async fn meeting_example_runs_both_routes_and_reopens_the_selected_branch() {
    let services = MockServices::start().await;
    let example: Value =
        serde_json::from_str(include_str!("../../examples/parallel-notes.workflow.json")).unwrap();
    let sample_path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../examples/meeting-notes-sample.md");
    let sample = read_meeting_notes(sample_path, Locale::En).await.unwrap();
    for selected in [true, false] {
        let directory = tempfile::tempdir().unwrap();
        let mut request = example.clone();
        let notes = if selected {
            &sample.content
        } else {
            "本次会议没有待办。"
        };
        request["inputs"] = json!({ "notes": notes });
        for node in request["nodes"].as_array_mut().unwrap() {
            let model = match node["id"].as_str() {
                Some("decisions") => "hold",
                Some("actions") => "notes-actions",
                Some("checklist") => "quick",
                Some("combine") => "merge",
                _ => continue,
            };
            node["data"]["modelId"] = json!(model);
            node["data"]["apiKey"] = json!("");
            node["data"]["baseUrl"] = json!(format!("{}/v1", services.url));
        }
        let (task, mut updates) = start_run(
            request,
            directory.path().to_owned(),
            CancellationToken::new(),
            true,
        );
        let checklist_status = if selected {
            NodeStatus::Completed
        } else {
            NodeStatus::Skipped
        };
        wait_for_node(&mut updates, "checklist", checklist_status).await;
        assert!(!services
            .requests
            .model
            .lock()
            .unwrap()
            .iter()
            .any(|entry| entry["model"] == "merge"));
        services.requests.release.add_permits(1);
        let run = finish(task).await;
        assert_eq!(run.summary.status, RunStatus::Completed);
        assert_eq!(run.nodes[4].status, checklist_status);
        assert_eq!(run.nodes[4].started_at.is_some(), selected);
        let result = run.nodes[3].result.as_ref().unwrap();
        assert_eq!(
            result.json_output.as_ref().unwrap()["has_action_items"],
            selected
        );
        let expected = if selected {
            "提取决策\n慢分支结果\n\n生成行动清单\n快分支结果".to_owned()
        } else {
            format!("提取决策\n慢分支结果\n\n有待办？\n{}", result.output)
        };
        let model_requests = std::mem::take(&mut *services.requests.model.lock().unwrap());
        assert_eq!(model_requests.len(), if selected { 4 } else { 3 });
        assert_eq!(
            model_requests.last().unwrap()["messages"][1]["content"],
            expected
        );
        let extractor = model_requests
            .iter()
            .find(|entry| entry["model"] == "notes-actions")
            .unwrap();
        assert_eq!(extractor["messages"][1]["content"], notes);
        assert!(extractor["messages"][0]["content"]
            .as_str()
            .unwrap()
            .contains("JSON Schema"));
        let saved =
            history::read(&directory.path().join("runs"), RUN_ID, None, Locale::En).unwrap();
        assert_eq!(
            saved.nodes[3].selected_branch,
            Some(if selected {
                workflow::Branch::True
            } else {
                workflow::Branch::False
            })
        );
        assert_eq!(saved.nodes[4].status, checklist_status);
        let minutes = &saved.nodes[6].result.as_ref().unwrap().output;
        assert_eq!(minutes, "汇总结果");
        let export = directory.path().join("meeting-minutes.md");
        write_export(export.clone(), minutes.clone(), Locale::En)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(export).unwrap(), *minutes);
    }
}

fn condition_request(url: &str, input: &str, schema: Option<Value>) -> Value {
    let mut source = agent_node("source", "echo", url);
    if let Some(schema) = schema {
        source["data"]["outputSchema"] = schema;
    }
    json!({
        "nodes": [
            source,
            {"id": "condition", "type": "condition", "data": {"label": "有待办？", "field": "go"}},
            {"id": "output", "type": "output", "data": {"label": "结果"}},
        ],
        "edges": [
            {"source": "source", "target": "condition"},
            {"source": "condition", "target": "output", "sourceHandle": "true"},
            {"source": "condition", "target": "output", "sourceHandle": "false"},
        ],
        "inputs": {"source": input},
    })
}

#[tokio::test]
async fn inactive_branches_skip_descendants_and_forward_json_once_to_shared_target() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let input = r#"{ "go": true }"#;
    let mut request = condition_request(&services.url, input, Some(json!({"type": "object"})));
    request["nodes"].as_array_mut().unwrap().extend([
        json!({"id": "nested", "type": "condition", "data": {"label": "二级条件", "field": "go"}}),
        agent_node("skipped", "quick", &services.url),
    ]);
    request["edges"].as_array_mut().unwrap().extend([
        json!({"source": "condition", "target": "nested", "sourceHandle": "false"}),
        json!({"source": "nested", "target": "skipped", "sourceHandle": "true"}),
    ]);
    let run = run_request(request, directory.path()).await;
    assert_eq!(run.summary.status, RunStatus::Completed);
    let output = run.nodes[2].result.as_ref().unwrap();
    assert_eq!(output.output, input);
    assert_eq!(output.json_output.as_ref().unwrap()["go"], true);
    for node in &run.nodes[3..] {
        assert_eq!(node.status, NodeStatus::Skipped);
        assert!(node.started_at.is_none() && node.finished_at.is_some() && node.result.is_none());
    }
    assert_eq!(services.requests.model.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn condition_reports_missing_field_wrong_type_and_text_input() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let object_schema = json!({ "type": "object" });
    for (input, schema, error) in [
        ("{}", Some(object_schema.clone()), "缺少字段「go」"),
        (
            r#"{ "go": "false" }"#,
            Some(object_schema),
            "字段「go」须为布尔值",
        ),
        (
            r#"{ "go": true }"#,
            None,
            "需要上游提供经过校验的 JSON 输出",
        ),
    ] {
        let request = condition_request(&services.url, input, schema);
        let run = run_request(request, directory.path()).await;
        assert_eq!(run.summary.status, RunStatus::Failed);
        assert_eq!(run.nodes[0].status, NodeStatus::Completed);
        assert_eq!(run.nodes[1].status, NodeStatus::Failed);
        assert!(run.nodes[1].error.as_ref().unwrap().contains(error));
        assert_eq!(run.nodes[2].status, NodeStatus::Skipped);
    }
}

#[tokio::test]
async fn structured_agent_rejects_invalid_schema_and_output() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let schema = json!({
        "type": "object",
        "properties": { "go": { "type": "boolean" } },
        "required": ["go"],
    });
    let invalid = condition_request(&services.url, "{}", Some(json!({"type": "unknown-type"})));
    let run = run_request(invalid, directory.path()).await;
    assert_eq!(run.nodes[0].status, NodeStatus::Failed);
    assert!(run.nodes[0]
        .error
        .as_ref()
        .unwrap()
        .contains("输出 Schema 无效"));
    assert!(services.requests.model.lock().unwrap().is_empty());

    for (input, output_schema, error) in [
        ("not JSON", schema.clone(), "JSON 无效"),
        ("[]", json!({}), "须为 JSON 对象"),
        ("{}", schema.clone(), "不符合 JSON Schema（根对象）"),
        (r#"{ "go": 1 }"#, schema, "不符合 JSON Schema（/go）"),
    ] {
        let request = condition_request(&services.url, input, Some(output_schema));
        let run = run_request(request, directory.path()).await;
        assert_eq!(run.summary.status, RunStatus::Failed);
        assert_eq!(run.nodes[0].status, NodeStatus::Failed);
        assert!(run.nodes[0].error.as_ref().unwrap().contains(error));
        assert_eq!(run.nodes[1].status, NodeStatus::Skipped);
    }
}

#[tokio::test]
async fn workflow_rejects_invalid_condition_wiring_before_model_requests() {
    let services = MockServices::start().await;
    let directory = tempfile::tempdir().unwrap();
    let request = condition_request(&services.url, "{}", Some(json!({})));
    let mut missing_upstream = request.clone();
    missing_upstream["edges"].as_array_mut().unwrap().remove(0);
    let mut invalid_exit = request.clone();
    invalid_exit["edges"][1]["sourceHandle"] = json!("maybe");
    let mut duplicate = request;
    duplicate["edges"][2]["sourceHandle"] = json!("true");
    for (request, error) in [
        (missing_upstream, "需要连接一个上游节点"),
        (invalid_exit, "必须从「是」或「否」出口引出"),
        (duplicate, "存在重复连线"),
    ] {
        let run = run_request(request, directory.path()).await;
        assert_eq!(run.summary.status, RunStatus::Failed);
        assert!(run.error.as_ref().unwrap().contains(error));
    }
    assert!(services.requests.model.lock().unwrap().is_empty());
}
