use crate::{
    agent,
    knowledge::{Catalog, Reference},
    locale::{message, Locale},
    plugins, workflow_library,
};
use futures_util::{stream::FuturesUnordered, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio_util::sync::CancellationToken;

const MAX_PARALLEL_NODES: usize = 4;

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRequest {
    pub(crate) nodes: Vec<Node>,
    pub(crate) edges: Vec<Edge>,
    #[serde(default)]
    pub(crate) inputs: HashMap<String, String>,
    #[serde(default)]
    pub(crate) handoffs: Vec<Edge>,
    #[serde(default)]
    pub(crate) priorities: HashMap<String, u8>,
    #[serde(skip_serializing)]
    pub(crate) project_id: Option<String>,
}

impl WorkflowRequest {
    fn read_knowledge(&self, directory: &Path, locale: Locale) -> Result<Catalog, String> {
        if self.nodes.iter().any(|node| {
            matches!(&node.kind, NodeKind::Agent { config, .. } if !config.knowledge_ids.is_empty())
        }) {
            workflow_library::read_knowledge(directory, locale)
        } else {
            Ok(Catalog::default())
        }
    }

    pub(crate) fn elixir_request(&self, directory: &Path, locale: Locale) -> Value {
        let mut request = json!(self);
        let result =
            resolve_plugins(self, &directory.join("plugins"), locale).and_then(|plugins| {
                let catalog = self.read_knowledge(directory, locale)?;
                let references = prepare_knowledge(self, &catalog, locale)?;
                let nodes = request["nodes"]
                    .as_array_mut()
                    .expect("serialized workflow nodes");
                for (node, references) in nodes.iter_mut().zip(references) {
                    if !references.is_empty() {
                        node["data"]["knowledgeReferences"] = json!(references);
                    }
                }
                // Older backends reject selections for which they have no skill entry.
                let mut skills = serde_json::Map::new();
                let mut mcp_plugins = serde_json::Map::new();
                for plugin in plugins {
                    if plugin.connections.is_empty() {
                        skills.insert(plugin.name, json!(plugin.skills));
                    } else {
                        mcp_plugins.insert(
                            plugin.name,
                            json!({ "skills": plugin.skills, "connections": plugin.connections }),
                        );
                    }
                }
                if !skills.is_empty() {
                    request["pluginSkills"] = json!(skills);
                }
                if !mcp_plugins.is_empty() {
                    request["mcpPlugins"] = json!(mcp_plugins);
                }
                Ok(())
            });
        if let Err(error) = result {
            request["preparationError"] = json!(error);
        }
        request
    }
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct Node {
    id: String,
    #[serde(flatten)]
    kind: NodeKind,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", content = "data", rename_all = "lowercase")]
pub(crate) enum NodeKind {
    Agent {
        label: String,
        #[serde(flatten)]
        config: agent::AgentConfig,
    },
    Input {
        label: String,
        #[serde(rename = "defaultValue", default)]
        default_value: String,
    },
    Output {
        label: String,
    },
    Condition {
        label: String,
        field: String,
    },
}

impl Node {
    fn label(&self) -> &str {
        match &self.kind {
            NodeKind::Agent { label, .. }
            | NodeKind::Input { label, .. }
            | NodeKind::Output { label }
            | NodeKind::Condition { label, .. } => label,
        }
    }

    fn node_type(&self) -> NodeType {
        match self.kind {
            NodeKind::Agent { .. } => NodeType::Agent,
            NodeKind::Input { .. } => NodeType::Input,
            NodeKind::Output { .. } => NodeType::Output,
            NodeKind::Condition { .. } => NodeType::Condition,
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Edge {
    source: String,
    target: String,
    source_handle: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Branch {
    True,
    False,
}

#[derive(Clone)]
struct IncomingEdge {
    source: usize,
    branch: Option<Branch>,
}

struct Schedule {
    upstream: Vec<Vec<IncomingEdge>>,
    downstream: Vec<Vec<usize>>,
}

impl Schedule {
    fn release_dependents(
        &self,
        index: usize,
        remaining: &mut [usize],
        ready: &mut VecDeque<usize>,
    ) {
        for &target in &self.downstream[index] {
            remaining[target] -= 1;
            if remaining[target] == 0 {
                ready.push_back(target);
            }
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunIdentity {
    pub id: String,
    pub workflow_id: String,
    pub workflow_name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum RunStatus {
    Running,
    Completed,
    Failed,
    Cancelled,
    Interrupted,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum NodeStatus {
    Waiting,
    Running,
    Completed,
    Failed,
    Cancelled,
    Skipped,
    Interrupted,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum NodeType {
    Agent,
    Input,
    Output,
    Condition,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeRun {
    pub id: String,
    pub label: String,
    node_type: NodeType,
    pub status: NodeStatus,
    pub started_at: Option<u64>,
    pub finished_at: Option<u64>,
    pub result: Option<agent::AgentResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selected_branch: Option<Branch>,
    pub error: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSummary {
    pub id: String,
    pub workflow_id: String,
    pub workflow_name: String,
    pub status: RunStatus,
    pub started_at: u64,
    pub finished_at: Option<u64>,
    #[serde(default)]
    pub trigger: RunTrigger,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum RunTrigger {
    #[default]
    Manual,
    Schedule {
        scheduled_at: u64,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkflowRun {
    #[serde(flatten)]
    pub summary: RunSummary,
    pub nodes: Vec<NodeRun>,
    pub error: Option<String>,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl WorkflowRun {
    pub(crate) fn new(identity: RunIdentity, request: Option<&WorkflowRequest>) -> Self {
        Self {
            summary: RunSummary {
                id: identity.id,
                workflow_id: identity.workflow_id,
                workflow_name: identity.workflow_name,
                status: RunStatus::Running,
                started_at: now(),
                finished_at: None,
                trigger: RunTrigger::Manual,
            },
            nodes: request
                .iter()
                .flat_map(|request| &request.nodes)
                .map(|node| NodeRun {
                    id: node.id.clone(),
                    label: node.label().to_owned(),
                    node_type: node.node_type(),
                    status: NodeStatus::Waiting,
                    started_at: None,
                    finished_at: None,
                    result: None,
                    selected_branch: None,
                    error: None,
                })
                .collect(),
            error: None,
        }
    }

    pub fn fail(&mut self, error: String) {
        self.error = Some(error);
        self.finish(RunStatus::Failed);
    }

    fn finish(&mut self, status: RunStatus) {
        self.summary.status = status;
        let finished = now();
        self.summary.finished_at = Some(finished);
        for node in &mut self.nodes {
            node.status = match (node.status, status) {
                (NodeStatus::Waiting | NodeStatus::Running, RunStatus::Cancelled)
                | (NodeStatus::Running, RunStatus::Failed) => NodeStatus::Cancelled,
                (NodeStatus::Waiting, RunStatus::Failed) => NodeStatus::Skipped,
                _ => continue,
            };
            node.finished_at = Some(finished);
        }
    }

    pub fn interrupt(&mut self) {
        if self.summary.status != RunStatus::Running {
            return;
        }
        self.summary.status = RunStatus::Interrupted;
        for node in &mut self.nodes {
            node.status = match node.status {
                NodeStatus::Running => NodeStatus::Interrupted,
                NodeStatus::Waiting => NodeStatus::Skipped,
                status => status,
            };
        }
    }
}

fn schedule(request: &WorkflowRequest, locale: Locale) -> Result<Schedule, String> {
    let nodes = &request.nodes;
    if nodes.is_empty() {
        return Err(locale
            .text(
                "A workflow needs at least one node.",
                "工作流需要至少一个节点",
            )
            .into());
    }

    let mut indices = HashMap::new();
    for (index, node) in nodes.iter().enumerate() {
        if node.id.trim().is_empty() || indices.insert(node.id.as_str(), index).is_some() {
            return Err(message!(
                locale,
                "Empty or duplicate node ID: {}",
                "节点 ID 为空或重复：{}",
                node.id
            ));
        }
    }

    let mut schedule = Schedule {
        upstream: vec![Vec::new(); nodes.len()],
        downstream: vec![Vec::new(); nodes.len()],
    };
    let mut seen = HashSet::new();
    for (edge, handoff) in request
        .edges
        .iter()
        .map(|edge| (edge, false))
        .chain(request.handoffs.iter().map(|edge| (edge, true)))
    {
        let source = *indices.get(edge.source.as_str()).ok_or_else(|| {
            message!(
                locale,
                "A connection refers to missing node “{}”.",
                "连线引用了不存在的节点「{}」",
                edge.source
            )
        })?;
        let target = *indices.get(edge.target.as_str()).ok_or_else(|| {
            message!(
                locale,
                "A connection refers to missing node “{}”.",
                "连线引用了不存在的节点「{}」",
                edge.target
            )
        })?;
        if handoff
            && (!matches!(nodes[source].kind, NodeKind::Output { .. })
                || !matches!(nodes[target].kind, NodeKind::Input { .. })
                || edge.source_handle.is_some()
                || !schedule.upstream[target].is_empty())
        {
            return Err(locale.text(
                "A workflow handoff must connect an output to an input with no other incoming connection.",
                "工作流交接必须从输出接到尚无上游连线的输入。",
            ).into());
        }
        let branch = match (&nodes[source].kind, edge.source_handle.as_deref()) {
            (NodeKind::Condition { .. }, Some("true")) => Some(Branch::True),
            (NodeKind::Condition { .. }, Some("false")) => Some(Branch::False),
            (NodeKind::Condition { label, .. }, _) => {
                return Err(message!(
                    locale,
                    "Connections from condition “{label}” must use the Yes or No branch.",
                    "条件节点「{label}」的连线必须从「是」或「否」出口引出"
                ));
            }
            _ => None,
        };
        if !seen.insert((source, target, branch)) {
            return Err(message!(
                locale,
                "There are duplicate connections from “{}” to “{}”.",
                "「{}」到「{}」存在重复连线",
                nodes[source].label(),
                nodes[target].label()
            ));
        }
        if !handoff && matches!(nodes[source].kind, NodeKind::Output { .. }) {
            return Err(message!(
                locale,
                "Output node “{}” cannot have outgoing connections.",
                "输出节点「{}」不能连接到后续节点",
                nodes[source].label()
            ));
        }
        if !handoff && matches!(nodes[target].kind, NodeKind::Input { .. }) {
            return Err(message!(
                locale,
                "Input node “{}” cannot have incoming connections.",
                "输入节点「{}」不能接收入站连线",
                nodes[target].label()
            ));
        }
        schedule.upstream[target].push(IncomingEdge { source, branch });
        schedule.downstream[source].push(target);
    }

    let mut remaining = schedule.upstream.iter().map(Vec::len).collect::<Vec<_>>();
    let mut ready = VecDeque::new();
    for (index, node) in nodes.iter().enumerate() {
        match &node.kind {
            NodeKind::Output { .. } if remaining[index] == 0 => {
                return Err(message!(
                    locale,
                    "Connect an upstream node to output “{}”.",
                    "输出节点「{}」需要连接上游节点",
                    node.label()
                ));
            }
            NodeKind::Condition { label, .. } if remaining[index] != 1 => {
                return Err(message!(
                    locale,
                    "Condition “{label}” requires one upstream node.",
                    "条件节点「{label}」需要连接一个上游节点"
                ));
            }
            NodeKind::Condition { label, field } if field.trim().is_empty() => {
                return Err(message!(
                    locale,
                    "Enter a boolean field name for condition “{label}”.",
                    "请为条件节点「{label}」填写布尔字段名"
                ));
            }
            _ => {}
        }
        if remaining[index] == 0 {
            ready.push_back(index);
        }
    }

    let mut visited = 0;
    while let Some(index) = ready.pop_front() {
        visited += 1;
        schedule.release_dependents(index, &mut remaining, &mut ready);
    }
    if visited != nodes.len() {
        return Err(locale
            .text(
                "The workflow contains a cycle. Check the node connections.",
                "工作流存在环路，请检查节点连线",
            )
            .into());
    }
    Ok(schedule)
}

fn take_ready(ready: &mut VecDeque<usize>, priorities: &[u8]) -> Option<usize> {
    if priorities.is_empty() {
        return ready.pop_front();
    }
    let first = ready.front()?;
    let mut best = 0;
    let mut priority = priorities[*first];
    for (index, node) in ready.iter().enumerate().skip(1) {
        if priorities[*node] > priority {
            best = index;
            priority = priorities[*node];
        }
    }
    ready.remove(best)
}

fn resolve_plugins(
    request: &WorkflowRequest,
    directory: &Path,
    locale: Locale,
) -> Result<Vec<plugins::Plugin>, String> {
    let names = request
        .nodes
        .iter()
        .filter_map(|node| match &node.kind {
            NodeKind::Agent { config, .. } => Some(config.plugin_ids.iter().cloned()),
            _ => None,
        })
        .flatten()
        .collect::<Vec<_>>();
    plugins::resolve(directory, &names, locale)
}

fn node_input(
    node: &Node,
    input_override: Option<&String>,
    run: &WorkflowRun,
    sources: &[usize],
) -> agent::AgentResult {
    let source_result = |source: usize| {
        let node = &run.nodes[source];
        node.result.as_ref().expect("upstream node has completed")
    };
    let output = match sources {
        [] => input_override.cloned().unwrap_or_else(|| match &node.kind {
            NodeKind::Input { default_value, .. } => default_value.clone(),
            _ => String::new(),
        }),
        [source] => {
            let result = source_result(*source);
            return agent::AgentResult {
                output: result.output.clone(),
                json_output: result.json_output.clone(),
                ..Default::default()
            };
        }
        _ => sources
            .iter()
            .map(|&source| {
                format!(
                    "{}\n{}",
                    run.nodes[source].label,
                    source_result(source).output
                )
            })
            .collect::<Vec<_>>()
            .join("\n\n"),
    };
    agent::AgentResult {
        output,
        ..Default::default()
    }
}

async fn execute_node(
    node: &Node,
    input: agent::AgentResult,
    installed: &HashMap<&str, &plugins::Plugin>,
    references: &[Reference<'_>],
    locale: Locale,
) -> Result<(agent::AgentResult, Option<Branch>), String> {
    match &node.kind {
        NodeKind::Agent { config, .. } => {
            let mut seen = HashSet::new();
            let active = config
                .plugin_ids
                .iter()
                .filter(|name| seen.insert(name.as_str()))
                .map(|name| installed[name.as_str()])
                .collect::<Vec<_>>();
            let result = agent::execute(config, &input.output, &active, references, locale).await?;
            Ok((result, None))
        }
        NodeKind::Condition { field, .. } => {
            let json = input
                .json_output
                .as_ref()
                .ok_or(locale.text("The condition requires validated JSON from upstream. Check the upstream Agent’s output format.", "条件需要上游提供经过校验的 JSON 输出，请检查上游 Agent 的输出格式"))?;
            let field = field.trim();
            let value = json.get(field).ok_or_else(|| {
                message!(
                    locale,
                    "Upstream JSON is missing the field “{field}”.",
                    "上游 JSON 缺少字段「{field}」"
                )
            })?;
            let branch = match value.as_bool() {
                Some(true) => Branch::True,
                Some(false) => Branch::False,
                None => {
                    return Err(message!(
                        locale,
                        "The field “{field}” in the upstream JSON must be a boolean.",
                        "上游 JSON 的字段「{field}」须为布尔值"
                    ))
                }
            };
            Ok((input, Some(branch)))
        }
        NodeKind::Input { .. } | NodeKind::Output { .. } => Ok((input, None)),
    }
}

fn prepare_knowledge<'a>(
    request: &WorkflowRequest,
    catalog: &'a Catalog,
    locale: Locale,
) -> Result<Vec<Vec<Reference<'a>>>, String> {
    request
        .nodes
        .iter()
        .map(|node| {
            let NodeKind::Agent { config, label } = &node.kind else {
                return Ok(Vec::new());
            };
            catalog
                .resolve(request.project_id.as_deref(), &config.knowledge_ids, locale)
                .map_err(|error| {
                    message!(
                        locale,
                        "Agent “{label}”: {error}",
                        "Agent「{label}」：{error}"
                    )
                })
        })
        .collect()
}

pub async fn execute(
    request: &WorkflowRequest,
    directory: &Path,
    run: &mut WorkflowRun,
    cancellation: &CancellationToken,
    locale: Locale,
    mut on_update: impl FnMut(&WorkflowRun, usize),
) {
    if cancellation.is_cancelled() {
        run.finish(RunStatus::Cancelled);
        return;
    }

    let prepared = schedule(request, locale).and_then(|schedule| {
        let catalog = request.read_knowledge(directory, locale)?;
        let plugins = resolve_plugins(request, &directory.join("plugins"), locale)?;
        Ok((schedule, plugins, catalog))
    });
    let (schedule, installed, catalog) = match prepared {
        Ok(prepared) => prepared,
        Err(error) => {
            run.fail(error);
            return;
        }
    };
    let references = match prepare_knowledge(request, &catalog, locale) {
        Ok(references) => references,
        Err(error) => {
            run.fail(error);
            return;
        }
    };
    let installed = installed
        .iter()
        .map(|plugin| (plugin.name.as_str(), plugin))
        .collect::<HashMap<_, _>>();

    let mut remaining = schedule.upstream.iter().map(Vec::len).collect::<Vec<_>>();
    let mut ready = remaining
        .iter()
        .enumerate()
        .filter_map(|(index, &count)| (count == 0).then_some(index))
        .collect::<VecDeque<_>>();
    let mut running = FuturesUnordered::new();
    let priorities = if request.priorities.is_empty() {
        Vec::new()
    } else {
        request
            .nodes
            .iter()
            .map(|node| {
                request
                    .priorities
                    .get(&node.id)
                    .copied()
                    .unwrap_or_default()
            })
            .collect()
    };

    let status = loop {
        while running.len() < MAX_PARALLEL_NODES && !cancellation.is_cancelled() {
            let Some(index) = take_ready(&mut ready, &priorities) else {
                break;
            };
            let incoming = &schedule.upstream[index];
            // Each incoming edge is settled, including edges on branches that were skipped.
            let sources = incoming
                .iter()
                .filter_map(|edge| {
                    let source = &run.nodes[edge.source];
                    (source.status == NodeStatus::Completed
                        && source.selected_branch == edge.branch)
                        .then_some(edge.source)
                })
                .collect::<Vec<_>>();
            if !incoming.is_empty() && sources.is_empty() {
                run.nodes[index].status = NodeStatus::Skipped;
                run.nodes[index].finished_at = Some(now());
                on_update(run, index);
                schedule.release_dependents(index, &mut remaining, &mut ready);
                continue;
            }
            let node = &request.nodes[index];
            let input_override = request.inputs.get(&node.id);
            let input = node_input(node, input_override, run, &sources);
            let installed = &installed;
            let references = &references[index];

            run.nodes[index].status = NodeStatus::Running;
            run.nodes[index].started_at = Some(now());
            on_update(run, index);
            running.push(async move {
                (
                    index,
                    execute_node(node, input, installed, references, locale).await,
                )
            });
        }
        if cancellation.is_cancelled() {
            break RunStatus::Cancelled;
        }
        if running.is_empty() && ready.is_empty() {
            break RunStatus::Completed;
        }

        let (index, result) = tokio::select! {
            biased;
            _ = cancellation.cancelled() => break RunStatus::Cancelled,
            result = running.next() => result.expect("at least one running node"),
        };
        let node = &mut run.nodes[index];
        node.finished_at = Some(now());
        match result {
            Ok((result, branch)) => {
                node.status = NodeStatus::Completed;
                node.result = Some(result);
                node.selected_branch = branch;
                on_update(run, index);
                schedule.release_dependents(index, &mut remaining, &mut ready);
            }
            Err(error) => {
                node.status = NodeStatus::Failed;
                node.error = Some(error);
                on_update(run, index);
                break RunStatus::Failed;
            }
        }
    };

    // Dropping the remaining futures stops local requests before returning the report.
    drop(running);
    run.finish(status);
}
