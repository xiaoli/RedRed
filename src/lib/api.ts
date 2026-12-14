import { invoke, isTauri } from '@tauri-apps/api/core';
import { useSystemStore } from '../stores/useSystemStore';
import type { AgentNodeData, AgentResult, AgentRole, ModelInfo, PluginSummary, Workflow, WorkflowRun, WorkflowRunHistory } from '../types';
import { resolveAgent } from './agentRoles';
import { LocalizedError, getLocale, getMessages } from './i18n';
import { createId, normalizeWorkflow, parseWorkflow, serializeWorkflow } from './workflowFile';
import type { WorkflowRunOptions } from './workflowLinks';
import { fitsPlannedOutput, requiredOutputFields } from './workflowPlan';

function agentConfig(data: AgentNodeData, allowUnavailableModel = false) {
  const modelInfo = useSystemStore.getState().getModelById(data.modelId);
  if (!modelInfo && !allowUnavailableModel) {
    throw new LocalizedError(({ node }) => data.modelId
      ? node.unknownModel(data.label, data.modelId)
      : node.missingModel(data.label));
  }
  const provider = modelInfo?.provider;
  const model = modelInfo?.model;
  const reasoning = data.reasoningParams;
  return {
    modelId: model?.id ?? '',
    providerId: provider?.id,
    role: data.role,
    systemPrompt: data.systemPrompt,
    outputSchema: data.outputSchema,
    pluginIds: data.pluginIds ?? [],
    knowledgeIds: data.knowledgeIds ?? [],
    apiKey: provider?.apiKey.trim() ?? '',
    baseUrl: provider?.baseURL?.trim() || undefined,
    temperature: reasoning?.type === 'temperature' ? reasoning.value : reasoning ? undefined : data.temperature,
    reasoningEffort: reasoning?.type === 'openai-reasoning' || reasoning?.type === 'claude-effort'
      ? reasoning.effort
      : undefined,
  };
}

export function createWorkflowRunRequest(
  workflow: Workflow,
  inputs: Record<string, string>,
  options?: WorkflowRunOptions,
  allowUnavailableModel = false,
  roles: readonly AgentRole[] = [],
) {
  const nodes = workflow.nodes.map((node) => node.type === 'agent'
    ? { id: node.id, type: node.type, data: { label: node.data.label, ...agentConfig(resolveAgent(node.data, roles), allowUnavailableModel) } }
    : node);
  return { nodes, edges: workflow.edges, inputs, ...options };
}

export interface ProjectSchedulePlan {
  projectId: string;
  projectName: string;
  dailyAt: string;
  request: ReturnType<typeof createWorkflowRunRequest>;
}

const scheduleSyncSession = createId('schedule-session');
let scheduleSyncRevision = 0;

export function syncProjectSchedules(schedules: ProjectSchedulePlan[]) {
  if (!isTauri()) return Promise.resolve();
  const locale = getLocale();
  return invoke<void>('sync_project_schedules', {
    schedules: schedules.map((schedule) => ({ ...schedule, locale })),
    sessionId: scheduleSyncSession,
    revision: ++scheduleSyncRevision,
    locale,
  });
}

export function validateAgentOutputSchema(schema: Record<string, unknown>) {
  return invoke<void>('validate_agent_output_schema', { schema, locale: getLocale() });
}

export function executeAgent(data: AgentNodeData, userMessage: string, projectId: string) {
  return invoke<AgentResult>('execute_agent_node', { config: agentConfig(data), userMessage, projectId, locale: getLocale() });
}

export async function planWorkflow(modelId: string, goal: string, roles: readonly AgentRole[]) {
  const selected = useSystemStore.getState().getModelById(modelId);
  if (!selected) throw new LocalizedError(({ workflowPlanner }) => workflowPlanner.modelUnavailable);

  const config = {
    modelId: selected.model.id,
    apiKey: selected.provider.apiKey.trim(),
    baseUrl: selected.provider.baseURL?.trim() || undefined,
  };
  const roleCandidates = roles.map(({ name, data }, index) => ({
    key: index + 1,
    name,
    description: data.role,
    outputFields: Object.fromEntries(requiredOutputFields(data.outputSchema)),
  }));
  const response = await invoke<{ roleSuggestions?: Record<string, unknown> }>('plan_workflow', {
    config, goal, roleCandidates, locale: getLocale(),
  });
  const workflow = normalizeWorkflow(response);
  const roleSuggestions = new Map<string, string>();
  const nodes = workflow.nodes.map((node) => {
    if (node.type !== 'agent') return node;
    if ('roleId' in node.data) throw new LocalizedError(({ workflowPlanner }) => workflowPlanner.invalidDraft);

    const key = response.roleSuggestions?.[node.id];
    const role = typeof key === 'number' && Number.isInteger(key) && key > 0 ? roles[key - 1] : undefined;
    if (role && fitsPlannedOutput(role, node.data.outputSchema)) roleSuggestions.set(node.id, role.id);
    return { ...node, data: { ...node.data, modelId } };
  });
  return { workflow: { ...workflow, nodes }, roleSuggestions };
}

type ProviderConnection = { apiKey: string; baseUrl?: string };

function providerError(problem: unknown, catalog = false): LocalizedError {
  return new LocalizedError(({ settings: { connectionErrors, catalogErrors } }) => {
    if (typeof problem === 'object' && problem !== null && 'kind' in problem) {
      const { kind } = problem;
      if (kind === 'http' && 'status' in problem && typeof problem.status === 'number') {
        return connectionErrors.http(problem.status);
      }
      if (catalog && typeof kind === 'string' && Object.prototype.hasOwnProperty.call(catalogErrors, kind)) {
        return catalogErrors[kind as keyof typeof catalogErrors];
      }
      if (typeof kind === 'string' && Object.prototype.hasOwnProperty.call(connectionErrors, kind)) {
        const text = connectionErrors[kind as keyof typeof connectionErrors];
        if (typeof text === 'string') return text;
      }
    }
    return catalog ? catalogErrors.unavailable : connectionErrors.unavailable;
  });
}

export function testModelConnection(config: ProviderConnection & { modelId: string }) {
  return invoke<void>('test_model_connection', { config }).catch((problem: unknown) => {
    throw providerError(problem);
  });
}

export function listProviderModels(config: ProviderConnection & { verifyLocalMagpie?: boolean }) {
  return invoke<Pick<ModelInfo, 'id' | 'name'>[]>('list_provider_models', { config }).catch((problem: unknown) => {
    throw providerError(problem, true);
  });
}

export function cancelWorkflow(runId: string) {
  return invoke<boolean>('cancel_workflow', { runId, locale: getLocale() });
}

export function startWorkflow(
  runId: string,
  workflow: Workflow,
  inputs: Record<string, string>,
  options?: WorkflowRunOptions,
  projectId?: string,
  roles: readonly AgentRole[] = [],
) {
  const body = {
    run: { id: runId, workflowId: workflow.id, workflowName: workflow.metadata.name },
    request: { ...createWorkflowRunRequest(workflow, inputs, options, false, roles), projectId },
    locale: getLocale(),
  };
  if (new TextEncoder().encode(JSON.stringify(body)).byteLength > 2 * 1024 * 1024) {
    throw new LocalizedError(({ run }) => run.requestTooLarge);
  }
  return invoke<WorkflowRun>('start_workflow', body);
}

export function resumeWorkflow(runId: string, resume: NonNullable<WorkflowRun['resume']>, toolsConfirmed: boolean) {
  const configuredProviders = useSystemStore.getState().config.providers;
  const providers = Object.fromEntries(configuredProviders
    .filter((provider) => resume.providerIds.includes(provider.id))
    .map((provider) => [provider.id, { apiKey: provider.apiKey.trim(), baseUrl: provider.baseURL?.trim() || undefined }]));
  return invoke<WorkflowRun>('resume_workflow', {
    runId, attempt: resume.attempt, providers, toolsConfirmed, locale: getLocale(),
  });
}

export function listWorkflowRuns() {
  return invoke<WorkflowRunHistory>('list_workflow_runs', { locale: getLocale() });
}

export function getWorkflowRun(runId: string) {
  return invoke<WorkflowRun>('get_workflow_run', { runId, locale: getLocale() });
}

export function deleteWorkflowRun(runId: string) {
  return invoke<void>('delete_workflow_run', { runId, locale: getLocale() });
}

export function listPlugins() {
  return invoke<PluginSummary[]>('list_plugins', { locale: getLocale() });
}

export function installPlugin() {
  const locale = getLocale();
  return invoke<PluginSummary | null>('install_plugin', { locale, title: getMessages(locale).plugins.selectFolder });
}

export function installCodeReviewExamplePlugin() {
  return invoke<PluginSummary>('install_code_review_example_plugin', { locale: getLocale() });
}

export function uninstallPlugin(pluginId: string) {
  return invoke<void>('uninstall_plugin', { pluginId, locale: getLocale() });
}

export async function importWorkflow() {
  const title = getMessages(getLocale()).workspace.importTitle;
  const text = await invoke<string | null>('import_workflow', { title });
  return text === null ? null : parseWorkflow(text);
}

export function exportWorkflow(workflow: Workflow, roles: readonly AgentRole[] = []) {
  const locale = getLocale();
  return invoke<boolean>('export_workflow', {
    workflowJson: serializeWorkflow(workflow, roles),
    locale,
    title: getMessages(locale).workspace.exportTitle,
  });
}

export type TextFileExtension = 'txt' | 'md' | 'csv' | 'json';

export async function importWorkflowInputFile() {
  const locale = getLocale();
  if (!isTauri()) throw new LocalizedError(({ files }) => files.desktopRequired);
  return invoke<{ name: string; content: string } | null>('import_workflow_input', {
    title: getMessages(locale).files.chooseInput,
    locale,
  });
}

export async function exportTextFile(content: string, extension: TextFileExtension, fileName: string, title: string) {
  if (!isTauri()) throw new LocalizedError(({ files }) => files.desktopRequired);
  const locale = getLocale();
  return invoke<boolean>('export_text_file', {
    content,
    extension,
    fileName,
    title,
    locale,
  });
}
