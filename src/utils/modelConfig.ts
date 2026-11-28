import type { ReasoningParamType, ReasoningParams } from '../types';

/**
 * 获取模型的推理参数类型
 */
export function getModelReasoningType(modelId: string): ReasoningParamType {
  const lowerModelId = modelId.toLowerCase();

  // OpenAI o1/o3 系列
  if (lowerModelId.includes('o1') || lowerModelId.includes('o3')) {
    return 'openai-reasoning';
  }

  // Claude Sonnet 4+ 系列
  if (lowerModelId.includes('claude') &&
      (lowerModelId.includes('sonnet-4') ||
       lowerModelId.includes('opus-4') ||
       lowerModelId.includes('haiku-4'))) {
    return 'claude-effort';
  }

  // Gemini 系列 (带 thinking 的模型)
  if (lowerModelId.includes('gemini') &&
      (lowerModelId.includes('thinking') ||
       lowerModelId.includes('2.5') ||
       lowerModelId.includes('2.0-flash-thinking'))) {
    return 'gemini-thinking';
  }

  // 默认使用 temperature
  return 'temperature';
}

/**
 * 获取默认推理参数
 */
export function getDefaultReasoningParams(type: ReasoningParamType): ReasoningParams {
  switch (type) {
    case 'openai-reasoning':
      return { type: 'openai-reasoning', effort: 'medium' };

    case 'claude-effort':
      return { type: 'claude-effort', effort: 'medium' };

    case 'gemini-thinking':
      return { type: 'gemini-thinking', budgetTokens: 2048 };

    case 'temperature':
    default:
      return { type: 'temperature', value: 0.7 };
  }
}

/**
 * 验证推理参数是否有效
 */
export function validateReasoningParams(params: ReasoningParams): boolean {
  switch (params.type) {
    case 'openai-reasoning':
      return ['low', 'medium', 'high'].includes(params.effort);

    case 'claude-effort':
      return ['low', 'medium', 'high', 'xhigh', 'max'].includes(params.effort);

    case 'gemini-thinking':
      return params.budgetTokens >= 1024 && params.budgetTokens <= 8192;

    case 'temperature':
      return params.value >= 0 && params.value <= 2;

    default:
      return false;
  }
}

/**
 * 推理参数的显示名称
 */
export const REASONING_PARAM_LABELS: Record<ReasoningParamType, string> = {
  'temperature': 'Temperature',
  'openai-reasoning': 'Reasoning Effort',
  'claude-effort': 'Thinking Effort',
  'gemini-thinking': 'Thinking Budget',
};

/**
 * 推理参数的描述
 */
export const REASONING_PARAM_DESCRIPTIONS: Record<ReasoningParamType, string> = {
  'temperature': '控制输出的随机性和创造性。较低值(0.0-0.3)适合代码和分析任务，较高值(0.7-1.0)适合创意写作。',
  'openai-reasoning': '控制模型的推理深度。更高的effort会使用更多token和时间，但能解决更复杂的问题。',
  'claude-effort': '控制自适应推理的强度。从low到max逐渐提升推理深度和准确性，但响应时间也会增加。',
  'gemini-thinking': '设置思考过程可用的token数量。更高的预算允许更深入的推理，但会增加成本和延迟。',
};

/**
 * OpenAI Reasoning Effort 选项
 */
export const OPENAI_REASONING_OPTIONS = [
  { value: 'low', label: 'Low', description: '快速响应，适合简单任务' },
  { value: 'medium', label: 'Medium', description: '平衡的推理深度，适合大多数场景' },
  { value: 'high', label: 'High', description: '深度推理，适合复杂问题' },
] as const;

/**
 * Claude Effort 选项
 */
export const CLAUDE_EFFORT_OPTIONS = [
  { value: 'low', label: 'Low', description: '最快响应' },
  { value: 'medium', label: 'Medium', description: '标准推理' },
  { value: 'high', label: 'High', description: '深度思考' },
  { value: 'xhigh', label: 'Extra High', description: '超强推理' },
  { value: 'max', label: 'Maximum', description: '最大推理强度' },
] as const;

/**
 * Gemini Thinking Budget 预设
 */
export const GEMINI_BUDGET_PRESETS = [
  { value: 1024, label: 'Minimal (1K)', description: '快速简单任务' },
  { value: 2048, label: 'Standard (2K)', description: '标准任务' },
  { value: 4096, label: 'Enhanced (4K)', description: '复杂任务' },
  { value: 8192, label: 'Maximum (8K)', description: '最复杂任务' },
] as const;
