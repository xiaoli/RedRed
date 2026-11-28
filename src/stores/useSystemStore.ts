import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { SystemConfig, ProviderConfig, ModelInfo } from '../types';

interface SystemStore {
  config: SystemConfig;
  addProvider: (provider: ProviderConfig) => void;
  updateProvider: (id: string, provider: Partial<ProviderConfig>) => void;
  removeProvider: (id: string) => void;
  getModelById: (modelId: string) => { provider: ProviderConfig; model: ModelInfo } | null;
}

export const useSystemStore = create<SystemStore>()(
  persist(
    (set, get) => ({
      config: {
        providers: [
          // 示例 Provider 配置 (用于演示，可以在设置中删除)
          {
            id: 'openai',
            name: 'OpenAI',
            apiKey: '', // 用户需要填写
            baseURL: 'https://api.openai.com/v1',
            models: [
              {
                id: 'gpt-4.1-mini',
                name: 'GPT-4.1 mini',
                reasoningType: 'temperature',
              },
              {
                id: 'gpt-4',
                name: 'GPT-4',
                contextWindow: 8192,
                reasoningType: 'temperature',
              },
              {
                id: 'gpt-3.5-turbo',
                name: 'GPT-3.5 Turbo',
                description: '快速且经济的模型',
                contextWindow: 16385,
                reasoningType: 'temperature',
              },
              {
                id: 'o1-preview',
                name: 'O1 Preview',
                description: 'OpenAI 推理模型',
                contextWindow: 128000,
                reasoningType: 'openai-reasoning',
              },
              {
                id: 'o3-mini',
                name: 'O3 Mini',
                description: 'O3 系列推理模型',
                contextWindow: 128000,
                reasoningType: 'openai-reasoning',
              },
            ],
          },
          {
            id: 'anthropic',
            name: 'Anthropic',
            apiKey: '',
            baseURL: 'https://api.anthropic.com/v1',
            models: [
              {
                id: 'claude-3-5-sonnet-20241022',
                name: 'Claude 3.5 Sonnet',
                description: 'Claude 3.5 Sonnet 模型',
                contextWindow: 200000,
                reasoningType: 'temperature',
              },
              {
                id: 'claude-sonnet-4-6',
                name: 'Claude Sonnet 4.6',
                description: '支持自适应推理',
                contextWindow: 200000,
                reasoningType: 'claude-effort',
              },
            ],
          },
        ],
      },
      addProvider: (provider) =>
        set((state) => ({
          config: {
            ...state.config,
            providers: [...state.config.providers, provider],
          },
        })),
      updateProvider: (id, updates) =>
        set((state) => ({
          config: {
            ...state.config,
            providers: state.config.providers.map((p) =>
              p.id === id ? { ...p, ...updates } : p
            ),
          },
        })),
      removeProvider: (id) =>
        set((state) => ({
          config: {
            ...state.config,
            providers: state.config.providers.filter((p) => p.id !== id),
          },
        })),
      getModelById: (modelId) => {
        const separator = modelId.indexOf('/');
        if (separator === -1) return null;
        const providerId = modelId.slice(0, separator);
        const model = modelId.slice(separator + 1);
        const provider = get().config.providers.find((p) => p.id === providerId);
        if (!provider) return null;
        const modelInfo = provider.models.find((m) => m.id === model);
        return modelInfo ? { provider, model: modelInfo } : null;
      },
    }),
    {
      name: 'redred-system-config',
    }
  )
);
