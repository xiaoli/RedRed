use crate::{
    agent::{AgentConfig, AgentResult},
    history,
    knowledge::Reference,
    locale::Locale,
    plugins::{self, Plugin},
    project_schedule::SCHEDULE_FILE,
    workflow::{RunIdentity, RunTrigger, WorkflowRequest, WorkflowRun},
};
use hmac::{Hmac, Mac};
use reqwest::{redirect::Policy, Client, ClientBuilder, Method, StatusCode};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::{json, Value};
use sha2::Sha256;
use std::{
    fs::{self, OpenOptions},
    io,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{LazyLock, Mutex},
    thread,
    time::{Duration, Instant},
};

const STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
const AGENT_PREVIEW: &str = "/v1/agent-preview";

fn local_client() -> ClientBuilder {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(1))
}

static CLIENT: LazyLock<Result<Client, reqwest::Error>> =
    LazyLock::new(|| local_client().timeout(Duration::from_secs(5)).build());

// A preview may perform several model and MCP requests. The backend sends
// heartbeat chunks while it works, so only time out if the connection stalls.
static PREVIEW_CLIENT: LazyLock<Result<Client, reqwest::Error>> =
    LazyLock::new(|| local_client().read_timeout(Duration::from_secs(10)).build());

#[derive(Deserialize)]
pub(crate) struct Backend {
    port: u16,
    token: String,
    pid: Option<u32>,
}

pub(crate) enum Error {
    Unavailable,
    VerificationFailed,
    RequestFailed,
    Response { status: StatusCode, body: Value },
}

impl Error {
    pub(crate) fn workflow_rejected(&self) -> bool {
        matches!(self, Self::Response { body, .. } if matches!(
            body["error"].as_str(),
            Some("unsupportedWorkflow" | "invalidWorkflow" | "requestTooLarge")
        ))
    }

    fn preview_not_started(&self) -> bool {
        match self {
            Self::Unavailable | Self::VerificationFailed => true,
            Self::Response { status, body } => matches!(
                (*status, body["error"].as_str()),
                (StatusCode::NOT_FOUND, Some("notFound"))
                    | (
                        StatusCode::UNPROCESSABLE_ENTITY,
                        Some("invalidAgentPreview")
                    )
                    | (StatusCode::PAYLOAD_TOO_LARGE, Some("requestTooLarge"))
            ),
            Self::RequestFailed => false,
        }
    }

    pub(crate) fn message(self, locale: Locale) -> String {
        let name = match &self {
            Self::Response { body, .. } => body.get("error").and_then(Value::as_str),
            Self::Unavailable | Self::VerificationFailed | Self::RequestFailed => None,
        };
        locale
            .text(
                match name {
                    Some("notFound") => "The run record could not be found.",
                    Some("running") => "Wait for the run to finish before deleting it.",
                    Some("unsupportedWorkflow" | "invalidWorkflow") => "The background service could not run this workflow. Check the node connections and that the service is up to date.",
                    Some("requestTooLarge") => "This workflow exceeds the background service’s request size limit.",
                    Some("storage") => "The background service could not read or save the run.",
                    _ => "The RedRed backend is unavailable. Reopen RedRed and try again.",
                },
                match name {
                    Some("notFound") => "找不到运行记录。",
                    Some("running") => "运行结束后才能删除记录。",
                    Some("unsupportedWorkflow" | "invalidWorkflow") => "后台服务无法执行这个工作流。请检查节点连线，并确认后台服务版本已更新。",
                    Some("requestTooLarge") => "此工作流超过后台服务的请求大小上限。",
                    Some("storage") => "后台服务无法读取或保存运行记录。",
                    _ => "RedRed 后台暂不可用。请重新打开 RedRed 后重试。",
                },
            )
            .into()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum AgentPreviewResponse {
    Result(AgentResult),
    Error(String),
}

pub(crate) fn is_run_id(id: &str) -> bool {
    id.starts_with("run-elixir-") && history::validate_id(id, Locale::En).is_ok()
}

pub(crate) struct Service {
    directory: PathBuf,
    managed: Option<Managed>,
}

struct Managed {
    child: Mutex<Option<Child>>,
    startup_deadline: Instant,
}

impl Service {
    pub(crate) fn start(app_data: &Path, launcher: Option<&Path>) -> Self {
        let Some(launcher) = launcher else {
            return Self {
                directory: std::env::var_os("REDRED_BACKEND_DIR")
                    .map(PathBuf::from)
                    .unwrap_or_else(|| app_data.join("elixir")),
                managed: None,
            };
        };

        let directory = app_data.join("elixir-desktop");
        let child = match launch(launcher, &directory, &app_data.join(SCHEDULE_FILE)) {
            Ok(child) => Some(child),
            Err(error) => {
                eprintln!("Could not start the RedRed backend: {error}");
                None
            }
        };
        Self {
            directory,
            managed: Some(Managed {
                child: Mutex::new(child),
                startup_deadline: Instant::now() + STARTUP_TIMEOUT,
            }),
        }
    }

    pub(crate) fn history_directory(&self) -> PathBuf {
        self.directory.join("runs")
    }

    pub(crate) async fn schedule_backend(&self) -> Result<Option<Backend>, Error> {
        let Some(managed) = &self.managed else {
            return Ok(None);
        };
        if let Some(backend) = self.discover().await? {
            return Ok(Some(backend));
        }
        if managed.running_pid().is_some() {
            return Err(Error::Unavailable);
        }

        // A backend from a previous desktop process can still be handling its last request.
        match OpenOptions::new()
            .read(true)
            .write(true)
            .open(self.directory.join("backend.log"))
        {
            Ok(log) => log.try_lock().map(|_| None).map_err(|_| Error::Unavailable),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(Error::Unavailable),
        }
    }

    pub(crate) async fn discover(&self) -> Result<Option<Backend>, Error> {
        let Some(managed) = &self.managed else {
            return Backend::discover(&self.directory);
        };
        while let Some(pid) = managed.running_pid() {
            if let Ok(Some(backend)) = Backend::discover(&self.directory) {
                if backend.pid == Some(pid) {
                    return Ok(Some(backend));
                }
            }
            if Instant::now() >= managed.startup_deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        Ok(None)
    }

    pub(crate) async fn required(&self) -> Result<Backend, Error> {
        self.discover().await?.ok_or(Error::Unavailable)
    }

    pub(crate) async fn preview_agent(
        &self,
        config: &AgentConfig,
        input: &str,
        installed: &[Plugin],
        references: &[Reference<'_>],
        locale: Locale,
    ) -> Result<Option<AgentResult>, String> {
        let result = async {
            let backend = self.required().await?;
            let mut payload = json!({ "config": config, "input": input, "locale": locale });
            if !references.is_empty() {
                payload["config"]["knowledgeReferences"] = json!(references);
            }
            plugins::attach_for_elixir(&mut payload, installed);
            backend
                .request(Method::POST, AGENT_PREVIEW, Some(payload))
                .await
        }
        .await;

        match result {
            Ok(AgentPreviewResponse::Result(agent)) => Ok(Some(agent)),
            Ok(AgentPreviewResponse::Error(error)) => Err(error),
            Err(error) if error.preview_not_started() => Ok(None),
            // The model may have already called a tool when a reply is lost.
            Err(Error::RequestFailed) => Err(locale
                .text(
                    "The Agent test connection was interrupted. Check whether any tools ran before trying again.",
                    "Agent 试跑连接中断。再次试跑前，请确认相关工具是否已经执行。",
                )
                .into()),
            Err(error) => Err(error.message(locale)),
        }
    }

    pub(crate) fn shutdown(&self) {
        if let Some(managed) = &self.managed {
            managed.shutdown();
        }
    }
}

impl Managed {
    fn running_pid(&self) -> Option<u32> {
        let mut child = self.child.lock().unwrap();
        let process = child.as_mut()?;
        match process.try_wait() {
            Ok(None) => Some(process.id()),
            Ok(Some(_)) => {
                *child = None;
                None
            }
            Err(_) => None,
        }
    }

    fn shutdown(&self) {
        let Some(mut child) = self.child.lock().unwrap().take() else {
            return;
        };
        drop(child.stdin.take());

        let deadline = Instant::now() + SHUTDOWN_TIMEOUT;
        while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(20));
        }
        if !matches!(child.try_wait(), Ok(Some(_))) {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn launch(launcher: &Path, directory: &Path, schedule_file: &Path) -> io::Result<Child> {
    fs::create_dir_all(directory)?;
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let log = options.open(directory.join("backend.log"))?;
    log.try_lock()?;
    log.set_len(0)?;

    // The child inherits the locked file as stderr. The lock stays held
    // across a desktop crash until the backend observes EOF and exits.
    Command::new(launcher)
        .arg("start")
        .current_dir(directory)
        .env("REDRED_BACKEND_DIR", directory)
        .env("REDRED_SCHEDULE_FILE", schedule_file)
        .env("REDRED_BACKEND_MANAGED", "1")
        .env("REDRED_BACKEND_PORT", "0")
        .env("RELEASE_DISTRIBUTION", "none")
        .env("RELEASE_TMP", directory)
        .env("ERL_CRASH_DUMP_SECONDS", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::from(log.try_clone()?))
        .stderr(Stdio::from(log))
        .spawn()
}

impl Backend {
    fn discover(directory: &Path) -> Result<Option<Self>, Error> {
        match std::fs::read(directory.join("endpoint.json")) {
            Ok(contents) => {
                let endpoint: Self =
                    serde_json::from_slice(&contents).map_err(|_| Error::Unavailable)?;
                if endpoint.port == 0
                    || endpoint.token.len() != 43
                    || !endpoint
                        .token
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
                {
                    return Err(Error::Unavailable);
                }
                Ok(Some(endpoint))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err(Error::Unavailable),
        }
    }

    pub(crate) async fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T, Error> {
        let client = CLIENT.as_ref().map_err(|_| Error::Unavailable)?;
        let origin = format!("http://127.0.0.1:{}", self.port);
        self.verify(client, &origin).await?;
        let client = if path == AGENT_PREVIEW {
            PREVIEW_CLIENT.as_ref().map_err(|_| Error::Unavailable)?
        } else {
            client
        };
        let mut request = client
            .request(method, format!("{origin}{path}"))
            .bearer_auth(&self.token);
        if path == "/v1/model-connection" {
            request = request.timeout(Duration::from_secs(40));
        }
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|_| Error::RequestFailed)?;
        let status = response.status();
        if status.is_success() {
            return response.json().await.map_err(|_| Error::RequestFailed);
        }
        let body = if status == StatusCode::PAYLOAD_TOO_LARGE {
            json!({ "error": "requestTooLarge" })
        } else {
            response.json().await.map_err(|_| Error::RequestFailed)?
        };
        Err(Error::Response { status, body })
    }

    pub(crate) async fn start_run(
        &self,
        directory: &Path,
        run: &RunIdentity,
        request: &WorkflowRequest,
        locale: Locale,
        trigger: RunTrigger,
    ) -> Result<WorkflowRun, Error> {
        let request = request.elixir_request(directory, locale);
        let mut payload = json!({ "run": run, "request": request, "locale": locale });
        let path = match trigger {
            RunTrigger::Manual => "/v1/runs",
            RunTrigger::Schedule { scheduled_at } => {
                payload["scheduledAt"] = json!(scheduled_at);
                "/v1/scheduled-runs"
            }
        };
        self.request(Method::POST, path, Some(payload)).await
    }

    async fn verify(&self, client: &Client, origin: &str) -> Result<(), Error> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| Error::Unavailable)?;
        let challenge = format!("{:032x}", u128::from_be_bytes(random));
        let signature = client
            .get(format!("{origin}/v1/identity/{challenge}"))
            .send()
            .await
            .map_err(|error| {
                if error.is_connect() && !error.is_timeout() {
                    Error::Unavailable
                } else {
                    Error::VerificationFailed
                }
            })?
            .error_for_status()
            .map_err(|_| Error::Unavailable)?
            .json::<[u8; 32]>()
            .await
            .map_err(|_| Error::Unavailable)?;

        // Confirm the listener still owns the endpoint before sending model credentials.
        let mut mac = Hmac::<Sha256>::new_from_slice(self.token.as_bytes())
            .map_err(|_| Error::Unavailable)?;
        mac.update(challenge.as_bytes());
        mac.verify_slice(&signature).map_err(|_| Error::Unavailable)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        extract::Path as RoutePath,
        response::IntoResponse,
        routing::{get, post},
        Json, Router,
    };

    const TOKEN: &str = "local-agent-preview-fixture-token-000000000";

    #[tokio::test]
    async fn agent_preview_uses_rust_only_when_the_backend_did_not_start_it() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let router = Router::new()
            .route(
                "/v1/identity/{challenge}",
                get(|RoutePath(challenge): RoutePath<String>| async move {
                    let mut mac = Hmac::<Sha256>::new_from_slice(TOKEN.as_bytes()).unwrap();
                    mac.update(challenge.as_bytes());
                    Json(<[u8; 32]>::from(mac.finalize().into_bytes()))
                }),
            )
            .route(
                AGENT_PREVIEW,
                post(|Json(request): Json<Value>| async move {
                    match request["input"].as_str().unwrap() {
                        "older backend" => {
                            (StatusCode::NOT_FOUND, Json(json!({ "error": "notFound" })))
                                .into_response()
                        }
                        "unsupported configuration" => (
                            StatusCode::UNPROCESSABLE_ENTITY,
                            Json(json!({ "error": "invalidAgentPreview" })),
                        )
                            .into_response(),
                        "failed preview" => Json(json!({ "error": "notFound" })).into_response(),
                        "lost result" => " ".into_response(),
                        _ => unreachable!(),
                    }
                }),
            )
            .route(
                "/v1/chat/completions",
                post(|| async {
                    Json(json!({ "choices": [{ "message": { "content": "Desktop fallback" } }] }))
                }),
            );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let directory = tempfile::tempdir().unwrap();
        let backend = Service {
            directory: directory.path().to_owned(),
            managed: None,
        };
        fs::write(
            directory.path().join("endpoint.json"),
            json!({ "port": port, "token": TOKEN }).to_string(),
        )
        .unwrap();
        let config = serde_json::from_value(json!({
            "modelId": "fixture",
            "baseUrl": format!("http://127.0.0.1:{port}/v1"),
            "apiKey": "",
            "systemPrompt": "",
        }))
        .unwrap();

        let run = |input| {
            crate::run_agent_preview(directory.path(), &backend, &config, input, None, Locale::En)
        };
        for input in ["older backend", "unsupported configuration"] {
            assert_eq!(run(input).await.unwrap().output, "Desktop fallback");
        }
        assert_eq!(
            run("failed preview").await.err().as_deref(),
            Some("notFound")
        );
        assert!(run("lost result")
            .await
            .err()
            .is_some_and(|error| error.contains("test connection was interrupted")));
        server.abort();
    }
}
