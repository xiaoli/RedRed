import type { AgentRole, AgentSettings, ReasoningParams, Workflow, WorkflowEdge, WorkflowNode } from '../types';
import { referencedRoleIds } from './agentRoles';
import { LocalizedError, type Messages } from './i18n';

type FieldLabel = (messages: Messages['file']) => string;

export interface WorkflowFile {
  workflow: Workflow;
  agentRoles: AgentRole[];
}

export const maxWorkflowReviewRounds = 10;

function object(value: unknown, label: FieldLabel): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new LocalizedError(({ file }) => file.mustBeObject(label(file)));
  }
  return value as Record<string, unknown>;
}

function nonempty(value: unknown, label: FieldLabel): string {
  if (typeof value !== 'string' || !value.trim()) throw new LocalizedError(({ file }) => file.mustHaveText(label(file)));
  return value;
}

function text(value: unknown, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function reasoningParams(value: unknown): ReasoningParams | undefined {
  if (value == null) return undefined;
  const data = object(value, (file) => file.reasoning);
  const type = data.type;
  if (type === 'temperature' && typeof data.value === 'number' && data.value >= 0 && data.value <= 2) {
    return { type, value: data.value };
  }
  if (type === 'gemini-thinking' && Number.isInteger(data.budgetTokens)) {
    return { type, budgetTokens: data.budgetTokens as number };
  }
  const effort = data.effort;
  if (type === 'openai-reasoning' || type === 'claude-effort') {
    if (effort === 'low' || effort === 'medium' || effort === 'high') return { type, effort };
    if (type === 'claude-effort' && (effort === 'xhigh' || effort === 'max')) return { type, effort };
  }
  throw new LocalizedError(({ file }) => file.badReasoning);
}

function readAgentSettings(data: Record<string, unknown>, label: string, includeProjectKnowledge: boolean): AgentSettings {
  const pluginIds = data.pluginIds ?? [];
  if (!Array.isArray(pluginIds) || pluginIds.some((entry) => typeof entry !== 'string' || !entry.trim())) {
    throw new LocalizedError(({ file }) => file.badPlugins(label));
  }
  return {
    modelId: text(data.modelId),
    role: text(data.role),
    systemPrompt: text(data.systemPrompt),
    reasoningParams: reasoningParams(data.reasoningParams),
    temperature: number(data.temperature),
    pluginIds,
    knowledgeIds: includeProjectKnowledge && Array.isArray(data.knowledgeIds)
      ? [...new Set(data.knowledgeIds.filter((entry): entry is string => typeof entry === 'string' && !!entry.trim()))]
      : undefined,
    outputSchema: data.outputSchema == null
      ? undefined
      : object(data.outputSchema, (file) => file.nodeSchema(label)),
  };
}

function readNode(value: unknown, includeProjectKnowledge: boolean): WorkflowNode {
  const node = object(value, (file) => file.node);
  const id = nonempty(node.id, (file) => file.nodeId);
  const type = node.type;
  const point = object(node.position, (file) => file.position);
  const x = number(point.x);
  const y = number(point.y);
  if (x === undefined || y === undefined) throw new LocalizedError(({ file }) => file.badPosition(id));
  const position = { x, y };
  const data = object(node.data, (file) => file.nodeData);
  const label = text(data.label, id);
  switch (type) {
    case 'agent': {
      const settings = data.roleId == null
        ? { label, ...readAgentSettings(data, label, includeProjectKnowledge) }
        : { label, roleId: nonempty(data.roleId, (file) => file.agentRoleId) };
      return { id, type, position, data: settings };
    }
    case 'input':
      return { id, type, position, data: { label, defaultValue: text(data.defaultValue) } };
    case 'output':
      return { id, type, position, data: { label } };
    case 'condition': {
      const maxReviewRounds = data.maxReviewRounds == null ? undefined : number(data.maxReviewRounds);
      if (data.maxReviewRounds != null &&
        (maxReviewRounds === undefined || !Number.isInteger(maxReviewRounds) || maxReviewRounds < 1 || maxReviewRounds > maxWorkflowReviewRounds)) {
        throw new LocalizedError(({ file }) => file.badReviewRounds(label, maxWorkflowReviewRounds));
      }
      return { id, type, position, data: { label, field: text(data.field), maxReviewRounds } };
    }
    default:
      throw new LocalizedError(({ file }) => file.badType(id));
  }
}

function readEdge(value: unknown, nodes: Map<string, WorkflowNode>): WorkflowEdge {
  const edge = object(value, (file) => file.edge);
  const source = nonempty(edge.source, (file) => file.edgeSource);
  const target = nonempty(edge.target, (file) => file.edgeTarget);
  const sourceNode = nodes.get(source);
  if (!sourceNode || !nodes.has(target)) throw new LocalizedError(({ file }) => file.missingEndpoint);
  const sourceHandle = typeof edge.sourceHandle === 'string' ? edge.sourceHandle : undefined;
  if (sourceNode.type === 'condition' && sourceHandle !== 'true' && sourceHandle !== 'false') {
    throw new LocalizedError(({ file }) => file.badBranch(sourceNode.data.label));
  }
  const data = edge.data == null ? undefined : object(edge.data, (file) => file.edgeSettings);
  return {
    id: nonempty(edge.id, (file) => file.edgeId),
    source,
    target,
    sourceHandle,
    targetHandle: typeof edge.targetHandle === 'string' ? edge.targetHandle : undefined,
    data: typeof data?.strictMode === 'boolean' ? { strictMode: data.strictMode } : undefined,
  };
}

export function createId(prefix: string): string {
  const random = crypto.getRandomValues(new Uint32Array(4));
  return prefix + '-' + Array.from(random, (part) => part.toString(16).padStart(8, '0')).join('');
}

function readWorkflow(value: unknown, includeProjectKnowledge: boolean): Workflow {
  const workflow = object(value, (file) => file.workflow);
  const metadata = object(workflow.metadata, (file) => file.metadata);
  if (!Array.isArray(workflow.nodes) || !Array.isArray(workflow.edges)) {
    throw new LocalizedError(({ file }) => file.missingGraph);
  }
  const nodes = workflow.nodes.map((node) => readNode(node, includeProjectKnowledge));
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  if (nodesById.size !== nodes.length) throw new LocalizedError(({ file }) => file.duplicateNodes);
  const edges = workflow.edges.map((edge) => readEdge(edge, nodesById));
  if (new Set(edges.map((edge) => edge.id)).size !== edges.length) throw new LocalizedError(({ file }) => file.duplicateEdges);
  const createdAt = text(metadata.createdAt) || new Date().toISOString();
  return {
    id: text(workflow.id) || createId('workflow'),
    version: text(workflow.version, '1.0'),
    metadata: {
      name: nonempty(metadata.name, (file) => file.workflowName),
      description: text(metadata.description),
      author: typeof metadata.author === 'string' ? metadata.author : undefined,
      tags: Array.isArray(metadata.tags) ? metadata.tags.filter((tag): tag is string => typeof tag === 'string') : undefined,
      createdAt,
      updatedAt: text(metadata.updatedAt, createdAt),
    },
    nodes,
    edges,
  };
}

export function normalizeWorkflow(value: unknown): Workflow {
  return readWorkflow(value, true);
}

export function readAgentRoles(value: unknown, includeProjectKnowledge: boolean): AgentRole[] {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new LocalizedError(({ file }) => file.invalidAgentRoles);
  const ids = new Set<string>();
  return value.map((entry) => {
    const role = object(entry, (file) => file.agentRole);
    const id = nonempty(role.id, (file) => file.agentRoleId);
    if (ids.has(id)) throw new LocalizedError(({ file }) => file.duplicateAgentRoles);
    ids.add(id);
    const name = nonempty(role.name, (file) => file.agentRoleName);
    return {
      id, name,
      data: readAgentSettings(object(role.data, (file) => file.nodeData), name, includeProjectKnowledge),
    };
  });
}

export function validateWorkflowRoles(workflow: Workflow, roles: readonly AgentRole[]) {
  const ids = new Set(roles.map(({ id }) => id));
  for (const id of referencedRoleIds(workflow.nodes)) {
    if (!ids.has(id)) throw new LocalizedError(({ file }) => file.missingAgentRole(id));
  }
}

export function parseWorkflow(contents: string): WorkflowFile {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new LocalizedError(({ file }) => file.invalidJson);
  }
  const workflow = readWorkflow(value, false);
  const agentRoles = readAgentRoles(object(value, (file) => file.workflow).agentRoles, false);
  validateWorkflowRoles(workflow, agentRoles);
  return { workflow, agentRoles };
}

export function serializeWorkflow(workflow: Workflow, roles: readonly AgentRole[] = []): string {
  validateWorkflowRoles(workflow, roles);
  const used = referencedRoleIds(workflow.nodes);
  const agentRoles = readAgentRoles(roles.filter(({ id }) => used.has(id)), false);
  const contents = readWorkflow({
    ...workflow,
    metadata: { ...workflow.metadata, updatedAt: new Date().toISOString() },
  }, false);
  return JSON.stringify({ ...contents, agentRoles: agentRoles.length ? agentRoles : undefined }, null, 2) + '\n';
}
