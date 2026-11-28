import { Channel, invoke } from '@tauri-apps/api/core';
import { useSystemStore } from '../stores/useSystemStore';
import type { AgentNodeData, AgentResult, PluginSummary, Workflow, WorkflowExecution, WorkflowProgress, WorkflowRun, WorkflowRunHistory } from '../types';
import { parseWorkflow, serializeWorkflow } from './workflowFile';

function agentConfig(data: AgentNodeData) {
  const modelInfo = useSystemStore.getState().getModelById(data.modelId);
  if (!modelInfo) {
    throw new Error(data.modelId
      ? '「' + data.label + '」找不到模型 ' + data.modelId
      : '请为「' + data.label + '」选择模型');
  }
  const { provider, model } = modelInfo;
  const reasoning = data.reasoningParams;
  return {
    modelId: model.id,
    role: data.role,
    systemPrompt: data.systemPrompt,
    outputSchema: data.outputSchema,
    pluginIds: data.pluginIds ?? [],
    apiKey: provider.apiKey.trim(),
    baseUrl: provider.baseURL?.trim() || undefined,
    temperature: reasoning?.type === 'temperature' ? reasoning.value : reasoning ? undefined : data.temperature,
    reasoningEffort: reasoning?.type === 'openai-reasoning' || reasoning?.type === 'claude-effort'
      ? reasoning.effort
      : undefined,
  };
}

export function validateAgentOutputSchema(schema: Record<string, unknown>) {
  return invoke<void>('validate_agent_output_schema', { schema });
}

export function executeAgent(data: AgentNodeData, userMessage: string) {
  return invoke<AgentResult>('execute_agent_node', { config: agentConfig(data), userMessage });
}

export function executeWorkflow(
  runId: string,
  workflow: Workflow,
  inputs: Record<string, string>,
  onProgress: (progress: WorkflowProgress) => void,
) {
  const nodes = workflow.nodes.map((node) => node.type === 'agent'
    ? { id: node.id, type: node.type, data: { label: node.data.label, ...agentConfig(node.data) } }
    : node);
  return invoke<WorkflowExecution>('execute_workflow', {
    run: { id: runId, workflowId: workflow.id, workflowName: workflow.metadata.name },
    request: { nodes, edges: workflow.edges, inputs },
    progress: new Channel(onProgress),
  });
}

export function cancelWorkflow(runId: string) {
  return invoke<boolean>('cancel_workflow', { runId });
}

export function listWorkflowRuns() {
  return invoke<WorkflowRunHistory>('list_workflow_runs');
}

export function getWorkflowRun(runId: string) {
  return invoke<WorkflowRun>('get_workflow_run', { runId });
}

export function deleteWorkflowRun(runId: string) {
  return invoke<void>('delete_workflow_run', { runId });
}

export function listPlugins() {
  return invoke<PluginSummary[]>('list_plugins');
}

export function installPlugin() {
  return invoke<PluginSummary | null>('install_plugin');
}

export function installCodeReviewExamplePlugin() {
  return invoke<PluginSummary>('install_code_review_example_plugin');
}

export function uninstallPlugin(pluginId: string) {
  return invoke<void>('uninstall_plugin', { pluginId });
}

export async function importWorkflow() {
  const text = await invoke<string | null>('import_workflow');
  return text === null ? null : parseWorkflow(text);
}

export function exportWorkflow(workflow: Workflow) {
  return invoke<boolean>('export_workflow', { workflowJson: serializeWorkflow(workflow) });
}
