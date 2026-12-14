// 系统级Provider配置
export interface ProviderConfig {
  id: string;
  name: string;
  kind?: 'local-magpie';
  apiKey: string;
  baseURL?: string;
  models: ModelInfo[];
  modelsSynced?: boolean;
}

// 推理参数类型
export type ReasoningParamType =
  | 'temperature'           // 传统模型 (GPT-4, Claude 3.5, 等)
  | 'openai-reasoning'      // OpenAI o1/o3
  | 'claude-effort'         // Claude Sonnet 4+
  | 'gemini-thinking';      // Gemini

export interface ModelInfo {
  id: string;
  name: string;
  source?: 'provider' | 'manual';
  description?: string;
  contextWindow?: number;
  // 推理参数配置
  reasoningType?: ReasoningParamType;
}

// 系统配置
export interface SystemConfig {
  providers: ProviderConfig[];
}

// Agent节点定义
export interface AgentNode {
  id: string;
  type: 'agent';
  position: { x: number; y: number };
  data: AgentNodeData | AgentRoleReference;
}

// OpenAI o1/o3 推理参数
export interface OpenAIReasoningParams {
  type: 'openai-reasoning';
  effort: 'low' | 'medium' | 'high';
}

// Claude Sonnet 4+ 推理参数
export interface ClaudeEffortParams {
  type: 'claude-effort';
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

// Gemini 推理参数
export interface GeminiThinkingParams {
  type: 'gemini-thinking';
  budgetTokens: number;
}

// 传统 Temperature 参数
export interface TemperatureParams {
  type: 'temperature';
  value: number; // 0.0 - 2.0
}

export type ReasoningParams =
  | TemperatureParams
  | OpenAIReasoningParams
  | ClaudeEffortParams
  | GeminiThinkingParams;

export type AgentSettings = {
  role: string;
  modelId: string; // 格式: "providerId/modelId"
  systemPrompt: string;

  // 推理参数 (根据模型自动适配)
  reasoningParams?: ReasoningParams;

  // 已废弃，保留用于向后兼容
  temperature?: number;

  pluginIds?: string[];
  knowledgeIds?: string[];
  outputSchema?: Record<string, unknown>;
};

export type AgentNodeData = AgentSettings & { label: string };

export type AgentRoleReference = { label: string; roleId: string };

export interface AgentRole {
  id: string;
  name: string;
  data: AgentSettings;
}

// 其他节点类型
export interface InputNode {
  id: string;
  type: 'input';
  position: { x: number; y: number };
  data: {
    label: string;
    defaultValue?: string;
  };
}

export interface OutputNode {
  id: string;
  type: 'output';
  position: { x: number; y: number };
  data: {
    label: string;
  };
}

export interface ConditionNode {
  id: string;
  type: 'condition';
  position: { x: number; y: number };
  data: {
    label: string;
    field: string;
    maxReviewRounds?: number;
  };
}

export type ConditionBranch = 'true' | 'false';
export type WorkflowNode = AgentNode | InputNode | OutputNode | ConditionNode;

// 连接边
export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  data?: {
    strictMode?: boolean; // 是否启用严格schema验证
  };
}

// Workflow定义
export interface Workflow {
  id: string;
  version: string;
  metadata: WorkflowMetadata;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowMetadata {
  name: string;
  description: string;
  author?: string;
  tags?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PluginSummary {
  id: string;
  version: string | null;
  description: string | null;
  skills: string[];
  connections: { name: string; url: string }[];
  warnings: string[];
}

export interface KnowledgeDocument {
  id: string;
  name: string;
  ownerProjectId: string;
  sharedWith: string[];
  bytes: number;
}

export interface AgentResult {
  output: string;
  jsonOutput?: Record<string, unknown>;
  skills: string[];
  toolCalls: string[];
}

export type RunStatus = 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted';
export type NodeStatus = RunStatus | 'waiting' | 'skipped';

export interface WorkflowNodeAttempt {
  status: NodeStatus;
  startedAt: number | null;
  finishedAt: number | null;
  result: AgentResult | null;
  selectedBranch?: ConditionBranch | null;
  error: string | null;
  reviewRound?: number;
}

export interface WorkflowNodeRun extends WorkflowNodeAttempt {
  id: string;
  label: string;
  nodeType: WorkflowNode['type'];
  branchSkipped?: boolean;
  reused?: boolean;
  previousAttempts?: WorkflowNodeAttempt[];
}

export interface WorkflowRunSummary {
  id: string;
  workflowId: string;
  workflowName: string;
  status: RunStatus;
  startedAt: number;
  finishedAt: number | null;
  trigger: { type: 'manual' } | { type: 'schedule'; scheduledAt: number };
  resumeCount?: number;
}

export interface WorkflowRun extends WorkflowRunSummary {
  inputs?: Record<string, string>;
  nodes: WorkflowNodeRun[];
  error: string | null;
  resume?: { attempt: number; providerIds: string[]; toolNodes: string[] } | null;
}

export interface WorkflowRunHistory {
  runs: WorkflowRunSummary[];
  unreadable: number;
}
