use crate::locale::Locale;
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

const STARTUP_TIMEOUT: Duration = Duration::from_secs(10);
const SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
pub(crate) const AGENT_PREVIEW: &str = "/v1/agent-preview";
pub(crate) const WORKFLOW_PLAN: &str = "/v1/workflow-plan";

fn local_client() -> ClientBuilder {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(1))
}

static CLIENT: LazyLock<Result<Client, reqwest::Error>> =
    LazyLock::new(|| local_client().timeout(Duration::from_secs(35)).build());

// Planning and previews may wait on model requests. The backend sends
// heartbeat chunks while it works, so only time out if the connection stalls.
static PREVIEW_CLIENT: LazyLock<Result<Client, reqwest::Error>> =
    LazyLock::new(|| local_client().read_timeout(Duration::from_secs(10)).build());

#[derive(Deserialize)]
struct Endpoint {
    port: u16,
    token: String,
    pid: Option<u32>,
}

pub(crate) enum Error {
    Unavailable,
    RequestFailed,
    Response(Value),
}

impl Error {
    pub(crate) fn message(self, locale: Locale) -> String {
        let name = match &self {
            Self::Response(body) => {
                if let Some(message) = body["message"].as_str() {
                    return message.to_owned();
                }
                body["error"].as_str()
            }
            _ => None,
        };
        let (english, chinese) = match name {
            Some("notFound") => ("The run record could not be found.", "找不到运行记录。"),
            Some("running") => (
                "Wait for the run to finish before deleting it.",
                "运行结束后才能删除记录。",
            ),
            Some("busy") => ("A workflow is already running.", "已有工作流正在运行。"),
            Some("notResumable") => ("This run cannot be resumed.", "这次运行无法续跑。"),
            Some("staleRun") => (
                "The run has changed. Refresh the run record and try again.",
                "运行记录已更新。请刷新后重试。",
            ),
            Some("confirmTools") => (
                "Confirm that the unfinished Agent nodes may call their tools again.",
                "请确认允许未完成的 Agent 节点再次调用工具。",
            ),
            Some("invalidWorkflow") => (
                "Check the workflow’s nodes, connections, and inputs.",
                "请检查工作流的节点、连线和输入。",
            ),
            Some("invalidAgentPreview") => (
                "Check the Agent’s model and resource settings.",
                "请检查 Agent 的模型和资源设置。",
            ),
            Some("invalidWorkflowPlan") => (
                "Check the model and goal for this workflow plan.",
                "请检查工作流规划使用的模型和目标。",
            ),
            Some("invalidWorkspace") => ("The workspace data is invalid.", "工作区数据无效。"),
            Some("invalidSchedules") => (
                "Check the project schedule settings.",
                "请检查项目定时设置。",
            ),
            Some("requestTooLarge") => (
                "The request is too large for the RedRed backend.",
                "请求内容超过 RedRed 后台的大小上限。",
            ),
            Some("storage") => (
                "The RedRed backend could not read or save the data.",
                "RedRed 后台无法读取或保存数据。",
            ),
            _ => (
                "The RedRed backend is unavailable. Check that it is running, then try again.",
                "RedRed 后台暂不可用。请确认后台已启动后重试。",
            ),
        };
        locale.text(english, chinese).into()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum PreviewResponse {
    Result(Value),
    Error(String),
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
        let child = match launch(launcher, &directory, app_data) {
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

    async fn endpoint(&self) -> Result<Endpoint, Error> {
        let Some(managed) = &self.managed else {
            return Endpoint::discover(&self.directory)?.ok_or(Error::Unavailable);
        };
        while let Some(pid) = managed.running_pid() {
            if let Ok(Some(endpoint)) = Endpoint::discover(&self.directory) {
                if endpoint.pid == Some(pid) {
                    return Ok(endpoint);
                }
            }
            if Instant::now() >= managed.startup_deadline {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        Err(Error::Unavailable)
    }

    pub(crate) async fn request<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<T, Error> {
        self.endpoint().await?.request(method, path, body).await
    }

    pub(crate) async fn forward(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
        locale: Locale,
    ) -> Result<Value, String> {
        self.request(method, path, body)
            .await
            .map_err(|error| error.message(locale))
    }

    pub(crate) async fn preview(
        &self,
        path: &str,
        payload: Value,
        locale: Locale,
    ) -> Result<Value, String> {
        match self.request(Method::POST, path, Some(payload)).await {
            Ok(PreviewResponse::Result(result)) => Ok(result),
            Ok(PreviewResponse::Error(error)) => Err(error),
            Err(Error::RequestFailed) if path == AGENT_PREVIEW => Err(locale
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

fn launch(launcher: &Path, directory: &Path, workspace: &Path) -> io::Result<Child> {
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
        .env("REDRED_WORKSPACE_DIR", workspace)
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

impl Endpoint {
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
        let client = if matches!(path, AGENT_PREVIEW | WORKFLOW_PLAN) {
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
        Err(Error::Response(body))
    }

    async fn verify(&self, client: &Client, origin: &str) -> Result<(), Error> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| Error::Unavailable)?;
        let challenge = format!("{:032x}", u128::from_be_bytes(random));
        let signature = client
            .get(format!("{origin}/v1/identity/{challenge}"))
            .timeout(Duration::from_secs(2))
            .send()
            .await
            .map_err(|_| Error::Unavailable)?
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
