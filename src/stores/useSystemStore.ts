import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { SystemConfig, ProviderConfig, ModelInfo } from '../types';
import { availableProviderModels, defaultModelBaseUrl } from '../utils/modelConfig';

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
          {
            id: 'openai',
            name: 'OpenAI',
            apiKey: '',
            baseURL: defaultModelBaseUrl,
            models: [],
          },
          {
            id: 'anthropic',
            name: 'Anthropic',
            apiKey: '',
            baseURL: 'https://api.anthropic.com/v1',
            models: [],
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
        const modelInfo = availableProviderModels(provider).find((m) => m.id === model);
        return modelInfo ? { provider, model: modelInfo } : null;
      },
    }),
    {
      name: 'redred-system-config',
    }
  )
);
