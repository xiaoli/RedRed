import type { ReasoningParams, Workflow, WorkflowEdge, WorkflowNode } from '../types';

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(label + '须为对象');
  }
  return value as Record<string, unknown>;
}

function nonempty(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(label + '不能为空');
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
  const data = object(value, '推理参数');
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
  throw new Error('工作流含有无效的推理参数');
}

function readNode(value: unknown): WorkflowNode {
  const node = object(value, '节点');
  const id = nonempty(node.id, '节点 ID');
  const type = node.type;
  const point = object(node.position, '节点位置');
  const x = number(point.x);
  const y = number(point.y);
  if (x === undefined || y === undefined) throw new Error('节点「' + id + '」的位置无效');
  const position = { x, y };
  const data = object(node.data, '节点配置');
  const label = text(data.label, id);
  switch (type) {
    case 'agent': {
      const pluginIds = data.pluginIds ?? [];
      if (!Array.isArray(pluginIds) || pluginIds.some((entry) => typeof entry !== 'string' || !entry.trim())) {
        throw new Error('节点「' + label + '」的插件 ID 列表无效');
      }
      return {
        id, type, position,
        data: {
          label,
          modelId: text(data.modelId),
          role: text(data.role),
          systemPrompt: text(data.systemPrompt),
          reasoningParams: reasoningParams(data.reasoningParams),
          temperature: number(data.temperature),
          pluginIds,
          outputSchema: data.outputSchema == null
            ? undefined
            : object(data.outputSchema, '节点「' + label + '」的输出 Schema'),
        },
      };
    }
    case 'input':
      return { id, type, position, data: { label, defaultValue: text(data.defaultValue) } };
    case 'output':
      return { id, type, position, data: { label } };
    case 'condition':
      return { id, type, position, data: { label, field: text(data.field) } };
    default:
      throw new Error('节点「' + id + '」的类型不受支持');
  }
}

function readEdge(value: unknown, nodes: Map<string, WorkflowNode>): WorkflowEdge {
  const edge = object(value, '连线');
  const source = nonempty(edge.source, '连线起点');
  const target = nonempty(edge.target, '连线终点');
  const sourceNode = nodes.get(source);
  if (!sourceNode || !nodes.has(target)) throw new Error('连线引用了不存在的节点');
  const sourceHandle = typeof edge.sourceHandle === 'string' ? edge.sourceHandle : undefined;
  if (sourceNode.type === 'condition' && sourceHandle !== 'true' && sourceHandle !== 'false') {
    throw new Error('条件节点「' + sourceNode.data.label + '」的连线必须从「是」或「否」出口引出');
  }
  const data = edge.data == null ? undefined : object(edge.data, '连线设置');
  return {
    id: nonempty(edge.id, '连线 ID'),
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

export function normalizeWorkflow(value: unknown): Workflow {
  const workflow = object(value, '工作流');
  const metadata = object(workflow.metadata, '工作流信息');
  if (!Array.isArray(workflow.nodes) || !Array.isArray(workflow.edges)) {
    throw new Error('工作流需要节点和连线列表');
  }
  const nodes = workflow.nodes.map(readNode);
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  if (nodesById.size !== nodes.length) throw new Error('工作流含有重复的节点 ID');
  const edges = workflow.edges.map((edge) => readEdge(edge, nodesById));
  if (new Set(edges.map((edge) => edge.id)).size !== edges.length) throw new Error('工作流含有重复的连线 ID');
  const createdAt = text(metadata.createdAt) || new Date().toISOString();
  return {
    id: text(workflow.id) || createId('workflow'),
    version: text(workflow.version, '1.0'),
    metadata: {
      name: nonempty(metadata.name, '工作流名称'),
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

export function parseWorkflow(contents: string): Workflow {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error('工作流文件不是有效的 JSON');
  }
  return normalizeWorkflow(value);
}

export function serializeWorkflow(workflow: Workflow): string {
  return JSON.stringify(normalizeWorkflow({
    ...workflow,
    metadata: { ...workflow.metadata, updatedAt: new Date().toISOString() },
  }), null, 2) + '\n';
}
