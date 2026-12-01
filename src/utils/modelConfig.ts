import type { ModelInfo, ProviderConfig, ReasoningParamType, ReasoningParams } from '../types';

export const defaultModelBaseUrl = 'https://api.openai.com/v1';

const authenticatedModelHosts = new Set([
  'api.openai.com',
  'api.anthropic.com',
  'generativelanguage.googleapis.com',
  'openrouter.ai',
  'eu.openrouter.ai',
]);

export function needsModelApiKey(baseUrl?: string): boolean {
  try {
    const url = new URL(baseUrl?.trim() || defaultModelBaseUrl);
    if (url.hostname === 'generativelanguage.googleapis.com' && url.searchParams.get('key')) return false;
    return authenticatedModelHosts.has(url.hostname);
  } catch {
    return false;
  }
}

export function availableProviderModels(provider: ProviderConfig): ModelInfo[] {
  return needsModelApiKey(provider.baseURL) && !provider.apiKey.trim() ? [] : provider.models;
}

export function availableModelOptions(providers: ProviderConfig[]) {
  return providers.flatMap((provider) => availableProviderModels(provider).map((model) => ({
    id: `${provider.id}/${model.id}`,
    label: `${model.name} · ${provider.name}`,
    providerName: provider.name,
    model,
  })));
}

export function mergeProviderModels(current: ModelInfo[], catalog: Pick<ModelInfo, 'id' | 'name'>[]): ModelInfo[] {
  const previous = new Map(current.map((model) => [model.id, model]));
  const listed = new Set(catalog.map(({ id }) => id));
  const synced = catalog.map((model): ModelInfo => {
    const saved = previous.get(model.id);
    if (saved?.source === 'manual') return saved;
    return {
      ...saved,
      ...model,
      name: model.name === model.id ? saved?.name ?? model.name : model.name,
      source: 'provider',
    };
  });
  return [...synced, ...current.filter((model) => model.source === 'manual' && !listed.has(model.id))];
}

/**
 * 获取模型的推理参数类型
 */
export function getModelReasoningType(modelId: string): ReasoningParamType {
  const lowerModelId = modelId.toLowerCase();
  const modelName = lowerModelId.slice(lowerModelId.lastIndexOf('/') + 1);

  if (/^(o[134](?:-|$)|gpt-5(?:[.-]|$))/.test(modelName)) {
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
