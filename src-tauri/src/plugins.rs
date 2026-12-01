use crate::locale::{message, Locale};
use reqwest::{header, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    net::IpAddr,
    path::{Path, PathBuf},
};

const PLUGIN_SCHEMA: &str = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";
const MCP_SCHEMA: &str = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";
const COMPONENT_SIZE_LIMIT: usize = 128 * 1024;

#[derive(Deserialize)]
struct Manifest {
    #[serde(rename = "$schema")]
    schema: String,
    name: String,
    version: Option<String>,
    description: Option<String>,
    #[serde(flatten)]
    extra: Map<String, Value>,
}

#[derive(Deserialize)]
struct SkillMetadata {
    name: String,
    description: String,
}

#[derive(Serialize, Deserialize)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub instructions: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct McpConfig {
    #[serde(rename = "$schema")]
    schema: String,
    mcp_servers: BTreeMap<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct HttpConnectionConfig {
    #[serde(rename = "type")]
    transport: String,
    url: String,
    #[serde(default)]
    headers: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
pub struct Connection {
    pub name: String,
    pub url: String,
    pub headers: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
pub struct Plugin {
    pub name: String,
    version: Option<String>,
    description: Option<String>,
    pub skills: Vec<Skill>,
    pub connections: Vec<Connection>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
pub struct PluginSummary {
    id: String,
    version: Option<String>,
    description: Option<String>,
    skills: Vec<String>,
    connections: Vec<ConnectionSummary>,
    warnings: Vec<String>,
}

#[derive(Serialize)]
struct ConnectionSummary {
    name: String,
    url: String,
}

impl From<Plugin> for PluginSummary {
    fn from(plugin: Plugin) -> Self {
        Self {
            id: plugin.name,
            version: plugin.version,
            description: plugin.description,
            skills: plugin.skills.into_iter().map(|skill| skill.name).collect(),
            connections: plugin
                .connections
                .into_iter()
                .map(|connection| ConnectionSummary {
                    name: connection.name,
                    url: connection.url,
                })
                .collect(),
            warnings: plugin.warnings,
        }
    }
}

fn valid_name(name: &str, allow_dots: bool) -> bool {
    let alphanumeric = |character: u8| character.is_ascii_lowercase() || character.is_ascii_digit();
    (1..=64).contains(&name.len())
        && alphanumeric(name.as_bytes()[0])
        && alphanumeric(name.as_bytes()[name.len() - 1])
        && !name.contains("--")
        && !name.contains("..")
        && name.bytes().all(|character| {
            alphanumeric(character) || character == b'-' || (allow_dots && character == b'.')
        })
}

fn read_component(path: &Path, locale: Locale) -> Result<String, String> {
    let filename = path.file_name().unwrap_or_default().to_string_lossy();
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| message!(locale, "{filename}: {error}", "{filename}：{error}"))?;
    if !metadata.is_file() {
        return Err(message!(
            locale,
            "{filename} must be a regular file inside the plugin folder.",
            "{filename} 必须是插件目录内的普通文件"
        ));
    }
    let mut contents = String::new();
    File::open(path)
        .and_then(|file| {
            file.take((COMPONENT_SIZE_LIMIT + 1) as u64)
                .read_to_string(&mut contents)
        })
        .map_err(|error| message!(locale, "{filename}: {error}", "{filename}：{error}"))?;
    if contents.len() > COMPONENT_SIZE_LIMIT {
        return Err(message!(
            locale,
            "{filename} exceeds 128 KiB.",
            "{filename} 超过 128 KiB"
        ));
    }
    Ok(contents)
}

fn read_skill(path: &Path, directory_name: &str, locale: Locale) -> Result<Skill, String> {
    let contents = read_component(&path.join("SKILL.md"), locale)?.replace("\r\n", "\n");
    let (front_matter, instructions) = contents
        .strip_prefix("---\n")
        .and_then(|text| {
            text.split_once("\n---\n")
                .or_else(|| text.strip_suffix("\n---").map(|header| (header, "")))
        })
        .ok_or(locale.text(
            "SKILL.md requires YAML front matter.",
            "SKILL.md 需要 YAML 前置元数据",
        ))?;
    let metadata: SkillMetadata = yaml_serde::from_str(front_matter).map_err(|_| {
        locale.text(
            "Could not read the name or description in SKILL.md.",
            "无法读取 SKILL.md 的名称或说明",
        )
    })?;
    if !valid_name(&metadata.name, false)
        || metadata.name != directory_name
        || metadata.description.trim().is_empty()
        || metadata.description.chars().count() > 1024
    {
        return Err(locale.text("The skill name must match its folder name and its description must contain 1–1024 characters.", "技能名称须与目录名一致，说明须有 1–1024 个字符").into());
    }
    Ok(Skill {
        name: metadata.name,
        description: metadata.description,
        instructions: instructions.trim().to_owned(),
    })
}

fn read_skills(
    root: &Path,
    warnings: &mut Vec<String>,
    locale: Locale,
) -> Result<Vec<Skill>, String> {
    let directory = root.join("skills");
    match fs::symlink_metadata(&directory) {
        Ok(metadata) if metadata.is_dir() => {}
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        _ => {
            return Err(locale
                .text(
                    "skills must be a regular directory inside the plugin folder.",
                    "skills 必须是插件目录内的普通目录",
                )
                .into())
        }
    }
    let mut skills = Vec::new();
    for entry in fs::read_dir(directory).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) || name.starts_with('.') {
            continue;
        }
        match read_skill(&entry.path(), &name, locale) {
            Ok(skill) => skills.push(skill),
            Err(error) => warnings.push(message!(
                locale,
                "Skill {name}: {error}",
                "技能 {name}：{error}"
            )),
        }
    }
    skills.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(skills)
}

pub fn connection_headers(
    headers: &BTreeMap<String, String>,
    locale: Locale,
) -> Result<std::collections::HashMap<header::HeaderName, header::HeaderValue>, String> {
    let mut parsed = std::collections::HashMap::new();
    for (name, value) in headers {
        let name = header::HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| locale.text("Invalid HTTP header name.", "HTTP 请求头名称无效"))?;
        let lower_case = name.as_str();
        if matches!(
            lower_case,
            "authorization"
                | "proxy-authorization"
                | "cookie"
                | "host"
                | "accept"
                | "accept-encoding"
                | "content-type"
                | "content-length"
                | "transfer-encoding"
                | "connection"
                | "last-event-id"
        ) || lower_case.starts_with("mcp-")
        {
            return Err(message!(
                locale,
                "The {name} header is managed by RedRed.",
                "请求头 {name} 由 RedRed 管理"
            ));
        }
        let value = header::HeaderValue::from_str(value)
            .map_err(|_| locale.text("Invalid HTTP header value.", "HTTP 请求头的值无效"))?;
        if parsed.insert(name, value).is_some() {
            return Err(locale
                .text("Duplicate HTTP header names.", "HTTP 请求头名称重复")
                .into());
        }
    }
    Ok(parsed)
}

fn parse_connection(name: String, value: Value, locale: Locale) -> Result<Connection, String> {
    let transport = value.get("type").and_then(Value::as_str);
    if transport != Some("streamable-http") {
        return Err(locale
            .text(
                "Use the Streamable HTTP transport.",
                "当前支持 Streamable HTTP",
            )
            .into());
    }
    let config: HttpConnectionConfig = serde_json::from_value(value).map_err(|_| {
        locale.text(
            "Invalid Streamable HTTP configuration.",
            "Streamable HTTP 配置无效",
        )
    })?;
    let url =
        Url::parse(&config.url).map_err(|_| locale.text("Invalid MCP URL.", "MCP 地址无效"))?;
    let host = url
        .host_str()
        .ok_or(locale.text("The MCP URL needs a hostname.", "MCP 地址需要主机名"))?;
    let loopback = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || (url.scheme() == "http" && loopback))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err(locale.text("Use HTTPS for remote MCP URLs. Loopback URLs may use HTTP. Enter a URL without credentials or a fragment.", "MCP 地址需要 HTTPS，本机地址允许 HTTP。请使用无凭据及片段的地址").into());
    }
    debug_assert_eq!(config.transport, "streamable-http");
    connection_headers(&config.headers, locale)?;
    Ok(Connection {
        name,
        url: url.into(),
        headers: config.headers,
    })
}

fn read_connections(
    root: &Path,
    warnings: &mut Vec<String>,
    locale: Locale,
) -> Result<Vec<Connection>, String> {
    let path = root.join("mcp.json");
    if fs::symlink_metadata(&path).is_err_and(|error| error.kind() == ErrorKind::NotFound) {
        return Ok(Vec::new());
    }
    let config: McpConfig = serde_json::from_str(&read_component(&path, locale)?)
        .map_err(|error| message!(locale, "mcp.json: {error}", "mcp.json：{error}"))?;
    if config.schema != MCP_SCHEMA {
        return Err(locale
            .text(
                "mcp.json requires an Agent Plugins 1.0.0 manifest.",
                "mcp.json 需要 Agent Plugins 1.0.0 清单",
            )
            .into());
    }
    let mut connections = Vec::new();
    for (name, value) in config.mcp_servers {
        match parse_connection(name.clone(), value, locale) {
            Ok(connection) => connections.push(connection),
            Err(error) => warnings.push(message!(
                locale,
                "MCP “{name}”: {error}",
                "MCP「{name}」：{error}"
            )),
        }
    }
    Ok(connections)
}

fn read_package(root: &Path, locale: Locale) -> Result<Plugin, String> {
    let manifest: Manifest =
        serde_json::from_str(&read_component(&root.join("plugin.json"), locale)?)
            .map_err(|error| message!(locale, "plugin.json: {error}", "plugin.json：{error}"))?;
    if manifest.schema != PLUGIN_SCHEMA {
        return Err(locale
            .text(
                "plugin.json requires an Agent Plugins 1.0.0 manifest.",
                "plugin.json 需要 Agent Plugins 1.0.0 清单",
            )
            .into());
    }
    if !valid_name(&manifest.name, true) {
        return Err(locale
            .text(
                "The plugin name must contain 1–64 lowercase letters, digits, dots, or hyphens.",
                "插件名称须为 1–64 个小写字母、数字、点或连字符",
            )
            .into());
    }

    let mut warnings: Vec<_> = manifest
        .extra
        .keys()
        .filter(|key| {
            !matches!(
                key.as_str(),
                "author" | "homepage" | "repository" | "license" | "keywords" | "extensions"
            )
        })
        .map(|key| {
            message!(
                locale,
                "Ignored manifest field “{key}”.",
                "忽略清单字段「{key}」"
            )
        })
        .collect();
    let skills = read_skills(root, &mut warnings, locale).unwrap_or_else(|error| {
        warnings.push(error);
        Vec::new()
    });
    let connections = read_connections(root, &mut warnings, locale).unwrap_or_else(|error| {
        warnings.push(error);
        Vec::new()
    });
    if skills.is_empty() && connections.is_empty() {
        let details = warnings.join(locale.text(" ", "，"));
        return Err(if details.is_empty() {
            locale
                .text(
                    "The plugin requires at least one skill or MCP connection.",
                    "插件需要至少一个技能或 MCP 连接",
                )
                .into()
        } else {
            details
        });
    }
    Ok(Plugin {
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        skills,
        connections,
        warnings,
    })
}

fn installed_path(directory: &Path, name: &str, locale: Locale) -> Result<PathBuf, String> {
    if !valid_name(name, true) {
        return Err(locale.text("Invalid plugin ID.", "插件 ID 无效").into());
    }
    Ok(directory.join(format!("plugin-{name}.json")))
}

pub fn install(directory: &Path, source: &Path, locale: Locale) -> Result<PluginSummary, String> {
    let plugin = read_package(source, locale)?;
    fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    let path = installed_path(directory, &plugin.name, locale)?;
    let mut file = tempfile::NamedTempFile::new_in(directory).map_err(|error| error.to_string())?;
    serde_json::to_writer(file.as_file_mut(), &plugin).map_err(|error| error.to_string())?;
    file.flush().map_err(|error| error.to_string())?;
    file.persist_noclobber(path)
        .map_err(|error| match error.error.kind() {
            ErrorKind::AlreadyExists => message!(
                locale,
                "Plugin “{}” is already installed.",
                "插件「{}」已安装",
                plugin.name
            ),
            _ => error.error.to_string(),
        })?;
    Ok(plugin.into())
}

pub fn uninstall(directory: &Path, name: &str, locale: Locale) -> Result<(), String> {
    match fs::remove_file(installed_path(directory, name, locale)?) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.to_string()),
    }
}

fn load(path: &Path) -> Result<Plugin, String> {
    let file = File::open(path).map_err(|error| error.to_string())?;
    serde_json::from_reader(std::io::BufReader::new(file)).map_err(|error| error.to_string())
}

pub fn list(directory: &Path) -> Result<Vec<PluginSummary>, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let mut summaries = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| error.to_string())?;
        let filename = entry.file_name();
        let filename = filename.to_string_lossy();
        if filename.starts_with("plugin-") && filename.ends_with(".json") {
            summaries.push(PluginSummary::from(load(&entry.path())?));
        }
    }
    summaries.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(summaries)
}

pub fn resolve(directory: &Path, names: &[String], locale: Locale) -> Result<Vec<Plugin>, String> {
    let mut selected = HashSet::new();
    names
        .iter()
        .filter(|name| selected.insert(name.as_str()))
        .map(|name| {
            let plugin = load(&installed_path(directory, name, locale)?).map_err(|error| {
                message!(
                    locale,
                    "Could not load plugin “{name}”: {error}",
                    "无法加载插件「{name}」：{error}"
                )
            })?;
            if plugin.name != *name {
                return Err(message!(
                    locale,
                    "The manifest for plugin “{name}” does not match its installation record.",
                    "插件「{name}」的清单与安装记录不一致"
                ));
            }
            Ok(plugin)
        })
        .collect()
}

pub(crate) fn attach_for_elixir(request: &mut Value, plugins: &[Plugin]) {
    let mut skills = Map::new();
    let mut mcp = Map::new();
    for plugin in plugins {
        if plugin.connections.is_empty() {
            skills.insert(plugin.name.clone(), json!(plugin.skills));
        } else {
            // Older backends reject a selection whose skill entry is absent.
            mcp.insert(
                plugin.name.clone(),
                json!({ "skills": plugin.skills, "connections": plugin.connections }),
            );
        }
    }
    if !skills.is_empty() {
        request["pluginSkills"] = Value::Object(skills);
    }
    if !mcp.is_empty() {
        request["mcpPlugins"] = Value::Object(mcp);
    }
}
