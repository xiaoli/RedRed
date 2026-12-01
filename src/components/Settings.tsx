import { lazy, Suspense, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, LoaderCircle, Play, Plus, Save, Settings as SettingsIcon, Trash2, X } from 'lucide-react';
import { asError, errorText, useMessages } from '../lib/i18n';
import { testModelConnection } from '../lib/api';
import { createId } from '../lib/workflowFile';
import { useSystemStore } from '../stores/useSystemStore';
import { LanguageSelect } from './LanguageSelect';
import { PluginSettings } from './PluginSettings';
import type { PluginSummary, ProviderConfig } from '../types';

const ThirdPartyNotices = lazy(async () => {
  const { default: notices } = await import('../../THIRD_PARTY_NOTICES.txt?raw');
  return {
    default: () => <pre className="mt-3 whitespace-pre-wrap break-words text-xs">{notices}</pre>,
  };
});

interface SettingsProps {
  isOpen: boolean;
  onClose: () => void;
  canTryExample: boolean;
  onTryExample: (modelId: string) => void;
  plugins: PluginSummary[] | null;
  pluginError: Error | null;
  onRefreshPlugins: () => Promise<void>;
}

type ConnectionTest = { modelId: string } & (
  { status: 'pending' | 'passed' } | { status: 'failed'; error: Error }
);

type ProviderDraft = Omit<ProviderConfig, 'id'> & { id?: string };

export function Settings({ isOpen, onClose, canTryExample, onTryExample, plugins, pluginError, onRefreshPlugins }: SettingsProps) {
  const messages = useMessages();
  const { common, settings: text } = messages;
  const { config, addProvider, updateProvider, removeProvider } = useSystemStore();
  const [section, setSection] = useState<'providers' | 'plugins' | 'about'>('providers');
  const [editingProvider, setEditingProvider] = useState<ProviderDraft | null>(null);
  const [connectionTest, setConnectionTest] = useState<ConnectionTest | null>(null);
  const testRequestId = useRef(0);

  const invalidateTest = () => {
    testRequestId.current += 1;
    setConnectionTest(null);
  };

  if (!isOpen) return null;

  const handleSaveProvider = () => {
    const name = editingProvider?.name.trim();
    if (!editingProvider || !name) {
      alert(text.providerNameRequired);
      return;
    }

    const provider: ProviderConfig = {
      ...editingProvider,
      id: editingProvider.id ?? createId('provider'),
      name,
      apiKey: editingProvider.apiKey.trim(),
      baseURL: editingProvider.baseURL?.trim(),
    };
    if (editingProvider.id) updateProvider(editingProvider.id, provider);
    else addProvider(provider);

    invalidateTest();
    setEditingProvider(null);
    return provider.id;
  };

  const handleTryExample = () => {
    if (!canTryExample || connectionTest?.status !== 'passed') return;
    const providerId = handleSaveProvider();
    if (providerId) onTryExample(`${providerId}/${connectionTest.modelId}`);
  };

  const handleAddNew = () => {
    invalidateTest();
    setEditingProvider({
      name: '',
      apiKey: '',
      baseURL: '',
      models: [],
    });
  };

  const handleEditProvider = (provider: ProviderConfig) => {
    invalidateTest();
    setEditingProvider({ ...provider });
  };

  const handleAddModel = () => {
    if (!editingProvider) return;
    const modelId = prompt(text.modelId)?.trim();
    if (!modelId) return;
    if (editingProvider.models.some((model) => model.id === modelId)) {
      alert(text.modelDuplicate);
      return;
    }
    const modelName = prompt(text.displayName, modelId)?.trim();
    if (modelName) {
      invalidateTest();
      setEditingProvider({
        ...editingProvider,
        models: [...editingProvider.models, { id: modelId, name: modelName }],
      });
    }
  };

  const handleRemoveModel = (modelId: string) => {
    if (!editingProvider) return;
    invalidateTest();
    setEditingProvider({
      ...editingProvider,
      models: editingProvider.models.filter((model) => model.id !== modelId),
    });
  };

  const handleTestModel = async (modelId: string) => {
    if (!editingProvider || connectionTest?.status === 'pending') return;
    const requestId = ++testRequestId.current;
    setConnectionTest({ modelId, status: 'pending' });
    try {
      await testModelConnection({
        modelId,
        apiKey: editingProvider.apiKey.trim(),
        baseUrl: editingProvider.baseURL?.trim() || undefined,
      });
      if (requestId === testRequestId.current) {
        setConnectionTest({ modelId, status: 'passed' });
      }
    } catch (problem) {
      if (requestId === testRequestId.current) {
        setConnectionTest({ modelId, status: 'failed', error: asError(problem) });
      }
    }
  };

  const sections = { providers: text.providers, plugins: common.plugins, about: text.about };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="mx-4 flex h-[min(720px,90vh)] w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 id="settings-title" className="text-xl font-semibold text-gray-800">{common.settings}</h2>
          <div className="flex items-center gap-3">
            <LanguageSelect />
            <button
              onClick={() => {
                invalidateTest();
                onClose();
              }}
              aria-label={common.closeSettings}
              className="text-gray-500 hover:text-gray-700"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <nav aria-label={text.categories} className="flex gap-4 border-b border-gray-200 px-6">
          {(['providers', 'plugins', 'about'] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={section === item}
              onClick={() => setSection(item)}
              className={'border-b-2 px-1 py-3 text-sm font-medium ' +
                (section === item ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-600 hover:text-gray-900')}
            >
              {sections[item]}
            </button>
          ))}
        </nav>
        {section === 'plugins' && (
          <PluginSettings plugins={plugins} listError={pluginError} onRefresh={onRefreshPlugins} />
        )}
        {section === 'about' && (
          <section aria-labelledby="third-party-title" className="min-h-0 flex-1 overflow-y-auto p-6">
            <h3 id="third-party-title" className="font-medium text-gray-900">{text.thirdParty}</h3>
            <p className="mt-2 text-sm text-gray-600">{text.reactFlowCredit}</p>
            <details className="mt-4 rounded-lg border border-gray-200 p-3 text-sm text-gray-700">
              <summary className="cursor-pointer font-medium">{text.thirdPartyLicense}</summary>
              <Suspense fallback={null}>
                <ThirdPartyNotices />
              </Suspense>
            </details>
          </section>
        )}
        <div className={section === 'providers' ? 'flex min-h-0 flex-1' : 'hidden'}>
          {/* Provider List */}
          <div className="w-1/3 border-r border-gray-200 overflow-y-auto p-4">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-medium text-gray-700">{text.providerList}</h3>
              <button
                onClick={handleAddNew}
                aria-label={text.addProvider}
                className="p-1 text-blue-600 hover:text-blue-700"
              >
                <Plus className="w-5 h-5" />
              </button>
            </div>

            {config.providers.length === 0 && (
              <div className="text-center py-8 text-gray-500 text-sm">
                <AlertCircle className="w-8 h-8 mx-auto mb-2 text-gray-400" />
                <p>{text.noProvider}</p>
                <p className="mt-1">{text.addProviderHint}</p>
              </div>
            )}

            <div className="space-y-2">
              {config.providers.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  aria-pressed={editingProvider?.id === provider.id}
                  onClick={() => handleEditProvider(provider)}
                  className={`w-full rounded-lg border p-3 text-left transition-colors ${
                    editingProvider?.id === provider.id
                      ? 'border-blue-500 bg-blue-50'
                      : 'border-gray-200 hover:border-gray-300'
                  }`}
                >
                  <span className="block break-words text-sm font-medium">{provider.name}</span>
                  <span className="mt-1 block text-xs text-gray-500">
                    {text.modelCount(provider.models.length)}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Provider Editor */}
          <div className="flex-1 overflow-y-auto p-6">
            {editingProvider ? (
              <div className="space-y-4">
                <div>
                  <label htmlFor="provider-name" className="block text-sm font-medium text-gray-700 mb-1">
                    {text.providerName}
                  </label>
                  <input
                    id="provider-name"
                    type="text"
                    value={editingProvider.name}
                    onChange={(e) =>
                      setEditingProvider({ ...editingProvider, name: e.target.value })
                    }
                    placeholder={text.providerPlaceholder}
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label htmlFor="provider-key" className="block text-sm font-medium text-gray-700 mb-1">
                    {text.apiKey}
                  </label>
                  <input
                    id="provider-key"
                    type="password"
                    value={editingProvider.apiKey}
                    onChange={(e) => {
                      invalidateTest();
                      setEditingProvider({ ...editingProvider, apiKey: e.target.value });
                    }}
                    placeholder="sk-..."
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label htmlFor="provider-url" className="block text-sm font-medium text-gray-700 mb-1">
                    {text.baseUrl}
                  </label>
                  <input
                    id="provider-url"
                    type="text"
                    value={editingProvider.baseURL || ''}
                    onChange={(e) => {
                      invalidateTest();
                      setEditingProvider({ ...editingProvider, baseURL: e.target.value });
                    }}
                    placeholder="https://api.openai.com/v1"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <p className="text-xs text-gray-500 mt-1">
                    {text.baseUrlHint}
                  </p>
                </div>

                {/* Models */}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-sm font-medium text-gray-700">
                      {text.models}
                    </label>
                    <button
                      onClick={handleAddModel}
                      className="text-xs text-blue-600 hover:text-blue-700 flex items-center gap-1"
                    >
                      <Plus className="w-4 h-4" />
                      {text.addModel}
                    </button>
                  </div>

                  <div className="space-y-2">
                    {editingProvider.models.map((model) => (
                      <div
                        key={model.id}
                        className="rounded border border-gray-200 bg-gray-50 p-2"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0 break-words">
                            <div className="text-sm font-medium">{model.name}</div>
                            <div className="text-xs text-gray-500">{model.id}</div>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              aria-label={text.testModelConnection(model.name)}
                              disabled={connectionTest?.status === 'pending'}
                              onClick={() => void handleTestModel(model.id)}
                              className="rounded border border-blue-200 px-2 py-1 text-xs text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {text.testConnection}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveModel(model.id)}
                              aria-label={text.removeModel(model.name)}
                              className="text-red-600 hover:text-red-700"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        {connectionTest?.modelId === model.id && (
                          <div className="mt-2 text-sm">
                            {connectionTest.status === 'pending' && (
                              <p role="status" className="flex items-center gap-1.5 text-blue-700">
                                <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />
                                {text.testingConnection}
                              </p>
                            )}
                            {connectionTest.status === 'passed' && (
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                                <p role="status" className="flex min-w-0 items-center gap-1.5 text-green-700">
                                  <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0" />
                                  {text.connectionSuccess}
                                </p>
                                <button
                                  type="button"
                                  disabled={!canTryExample}
                                  onClick={handleTryExample}
                                  className="inline-flex items-center gap-1.5 rounded border border-blue-200 bg-white px-2 py-1 text-left text-xs font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <Play aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
                                  {text.saveAndTryExample}
                                </button>
                              </div>
                            )}
                            {connectionTest.status === 'failed' && (
                              <p role="alert" className="text-red-700">{errorText(connectionTest.error, messages)}</p>
                            )}
                          </div>
                        )}
                      </div>
                    ))}

                    {editingProvider.models.length === 0 && (
                      <div className="text-center py-4 text-gray-500 text-sm">
                        {text.noModels}
                      </div>
                    )}
                  </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-3 pt-4 border-t border-gray-200">
                  <button
                    onClick={handleSaveProvider}
                    className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700"
                  >
                    <Save className="w-4 h-4" />
                    {common.save}
                  </button>

                  <button
                    onClick={() => {
                      invalidateTest();
                      setEditingProvider(null);
                    }}
                    className="px-4 py-2 text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
                  >
                    {common.cancel}
                  </button>

                  {editingProvider.id && (
                    <button
                      onClick={() => {
                        if (confirm(text.confirmRemoveProvider)) {
                          invalidateTest();
                          removeProvider(editingProvider.id!);
                          setEditingProvider(null);
                        }
                      }}
                      aria-label={text.removeProvider}
                      className="ml-auto text-red-600 hover:text-red-700"
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-center h-full text-gray-500">
                <div className="text-center">
                  <SettingsIcon className="w-12 h-12 mx-auto mb-3 text-gray-400" />
                  <p>{text.selectProvider}</p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
