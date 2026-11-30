use crate::{history, locale::Locale};
use hmac::{Hmac, Mac};
use reqwest::{redirect::Policy, Client, Method};
use serde::{de::DeserializeOwned, Deserialize};
use serde_json::Value;
use sha2::Sha256;
use std::{
    path::{Path, PathBuf},
    sync::LazyLock,
    time::Duration,
};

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
}

pub(crate) enum Error {
    Unavailable,
    RequestFailed,
    Response(Value),
}

impl Error {
    pub(crate) fn message(self, locale: Locale) -> String {
        let name = match &self {
            Self::Response(value) => value.get("error").and_then(Value::as_str),
            Self::Unavailable | Self::RequestFailed => None,
        };
        locale
            .text(
                match name {
                    Some("notFound") => "The run record could not be found.",
                    Some("running") => "Wait for the run to finish before deleting it.",
                    Some("unsupportedWorkflow" | "invalidWorkflow") => "The background service could not run this workflow. Check the node connections and that the service is up to date.",
                    Some("storage") => "The background service could not read or save the run.",
                    _ => "Start the RedRed Elixir service and try again.",
                },
                match name {
                    Some("notFound") => "找不到运行记录。",
                    Some("running") => "运行结束后才能删除记录。",
                    Some("unsupportedWorkflow" | "invalidWorkflow") => "后台服务无法执行这个工作流。请检查节点连线，并确认后台服务版本已更新。",
                    Some("storage") => "后台服务无法读取或保存运行记录。",
                    _ => "请启动 RedRed 的 Elixir 后台服务后重试。",
                },
            )
            .into()
    }
}

pub(crate) fn is_run_id(id: &str) -> bool {
    id.starts_with("run-elixir-") && history::validate_id(id, Locale::En).is_ok()
}

impl Backend {
    pub(crate) fn directory(app_data: &Path) -> PathBuf {
        std::env::var_os("REDRED_BACKEND_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| app_data.join("elixir"))
    }

    pub(crate) fn discover(directory: &Path) -> Result<Option<Self>, Error> {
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

    pub(crate) fn required(directory: &Path) -> Result<Self, Error> {
        Self::discover(directory)?.ok_or(Error::Unavailable)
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
        let value = response.json().await.map_err(|_| Error::RequestFailed)?;
        Err(Error::Response(value))
    }

    async fn verify(&self, client: &Client, origin: &str) -> Result<(), Error> {
        let mut random = [0u8; 16];
        getrandom::fill(&mut random).map_err(|_| Error::Unavailable)?;
        let challenge = format!("{:032x}", u128::from_be_bytes(random));
        let signature = client
            .get(format!("{origin}/v1/identity/{challenge}"))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status)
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
