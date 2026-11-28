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
