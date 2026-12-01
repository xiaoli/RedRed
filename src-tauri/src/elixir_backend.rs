use crate::{
    history,
    locale::Locale,
    project_schedule::SCHEDULE_FILE,
    workflow::{RunIdentity, RunTrigger, WorkflowRequest, WorkflowRun},
};
use hmac::{Hmac, Mac};
use reqwest::{redirect::Policy, Client, Method, StatusCode};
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

static CLIENT: LazyLock<Result<Client, reqwest::Error>> = LazyLock::new(|| {
    Client::builder()
        .no_proxy()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(1))
        .timeout(Duration::from_secs(5))
        .build()
});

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
    Response(Value),
}

impl Error {
    pub(crate) fn workflow_rejected(&self) -> bool {
        matches!(self, Self::Response(value) if matches!(
            value["error"].as_str(),
            Some("unsupportedWorkflow" | "invalidWorkflow" | "requestTooLarge")
        ))
    }

    pub(crate) fn message(self, locale: Locale) -> String {
        let name = match &self {
            Self::Response(value) => value.get("error").and_then(Value::as_str),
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
        if response.status().is_success() {
            return response.json().await.map_err(|_| Error::RequestFailed);
        }
        if response.status() == StatusCode::PAYLOAD_TOO_LARGE {
            return Err(Error::Response(json!({ "error": "requestTooLarge" })));
        }
        let value = response.json().await.map_err(|_| Error::RequestFailed)?;
        Err(Error::Response(value))
    }

    pub(crate) async fn start_run(
        &self,
        directory: &Path,
        run: &RunIdentity,
        request: &WorkflowRequest,
        locale: Locale,
        trigger: RunTrigger,
    ) -> Result<WorkflowRun, Error> {
        if !request.supports_elixir() {
            return Err(Error::Response(json!({ "error": "unsupportedWorkflow" })));
        }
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
