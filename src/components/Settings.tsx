import { useState } from 'react';
import { X, Plus, Trash2, Save, AlertCircle, Settings as SettingsIcon } from 'lucide-react';
import { useMessages } from '../lib/i18n';
import { useSystemStore } from '../stores/useSystemStore';
import { LanguageSelect } from './LanguageSelect';
import { PluginSettings } from './PluginSettings';
import type { PluginSummary, ProviderConfig } from '../types';

interface SettingsProps {
  isOpen: boolean;
  onClose: () => void;
  plugins: PluginSummary[] | null;
  pluginError: Error | null;
  onRefreshPlugins: () => Promise<void>;
}

export function Settings({ isOpen, onClose, plugins, pluginError, onRefreshPlugins }: SettingsProps) {
  const { common, settings: text } = useMessages();
  const { config, addProvider, updateProvider, removeProvider } = useSystemStore();
  const [section, setSection] = useState<'providers' | 'plugins'>('providers');
  const [editingProvider, setEditingProvider] = useState<Partial<ProviderConfig> | null>(null);
  const [isAddingNew, setIsAddingNew] = useState(false);

  if (!isOpen) return null;

  const handleSaveProvider = () => {
    if (!editingProvider?.name?.trim()) {
      alert(text.providerNameRequired);
      return;
    }

    if (isAddingNew) {
      const newProvider: ProviderConfig = {
        id: `provider-${Date.now()}`,
        name: editingProvider.name.trim(),
        apiKey: editingProvider.apiKey?.trim() ?? '',
        baseURL: editingProvider.baseURL || '',
        models: editingProvider.models || [],
      };
      addProvider(newProvider);
    } else if (editingProvider.id) {
      updateProvider(editingProvider.id, editingProvider);
    }

    setEditingProvider(null);
    setIsAddingNew(false);
  };

  const handleAddNew = () => {
    setIsAddingNew(true);
    setEditingProvider({
      name: '',
      apiKey: '',
      baseURL: '',
      models: [],
    });
  };

  const handleEditProvider = (provider: ProviderConfig) => {
    setIsAddingNew(false);
    setEditingProvider({ ...provider });
  };

  const handleAddModel = () => {
    if (!editingProvider) return;
    const modelId = prompt(text.modelId)?.trim();
    if (!modelId) return;
    if (editingProvider.models?.some((model) => model.id === modelId)) {
      alert(text.modelDuplicate);
      return;
    }
    const modelName = prompt(text.displayName, modelId)?.trim();
    if (modelId && modelName) {
      setEditingProvider({
        ...editingProvider,
        models: [...(editingProvider.models || []), { id: modelId, name: modelName }],
      });
    }
  };

  const handleRemoveModel = (modelId: string) => {
    if (!editingProvider) return;
    setEditingProvider({
      ...editingProvider,
      models: (editingProvider.models || []).filter((m) => m.id !== modelId),
    });
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <div role="dialog" aria-modal="true" aria-labelledby="settings-title" className="mx-4 flex h-[min(720px,90vh)] w-full max-w-4xl flex-col overflow-hidden rounded-lg bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200">
          <h2 id="settings-title" className="text-xl font-semibold text-gray-800">{common.settings}</h2>
          <div className="flex items-center gap-3">
            <LanguageSelect />
            <button onClick={onClose} aria-label={common.closeSettings} className="text-gray-500 hover:text-gray-700">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        <nav aria-label={text.categories} className="flex gap-4 border-b border-gray-200 px-6">
          {(['providers', 'plugins'] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={section === item}
              onClick={() => setSection(item)}
              className={'border-b-2 px-1 py-3 text-sm font-medium ' +
                (section === item ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-600 hover:text-gray-900')}
            >
              {item === 'providers' ? text.providers : common.plugins}
            </button>
          ))}
        </nav>
        {section === 'plugins' && (
          <PluginSettings plugins={plugins} listError={pluginError} onRefresh={onRefreshPlugins} />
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
                <div
                  key={provider.id}
                  onClick={() => handleEditProvider(provider)}
                  className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                    editingProvider?.id === provider.id
                      ? 'border-blue-500 bg-blue-50'
                      : 'border-gray-200 hover:border-gray-300'
                  }`}
                >
                  <div className="font-medium text-sm">{provider.name}</div>
                  <div className="text-xs text-gray-500 mt-1">
                    {text.modelCount(provider.models.length)}
                  </div>
                </div>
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
                    value={editingProvider.name || ''}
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
                    value={editingProvider.apiKey || ''}
                    onChange={(e) =>
                      setEditingProvider({ ...editingProvider, apiKey: e.target.value })
                    }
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
                    onChange={(e) =>
                      setEditingProvider({ ...editingProvider, baseURL: e.target.value })
                    }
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
                    {(editingProvider.models || []).map((model) => (
                      <div
                        key={model.id}
                        className="flex items-center justify-between p-2 bg-gray-50 rounded border border-gray-200"
                      >
                        <div>
                          <div className="text-sm font-medium">{model.name}</div>
                          <div className="text-xs text-gray-500">{model.id}</div>
                        </div>
                        <button
                          onClick={() => handleRemoveModel(model.id)}
                          aria-label={text.removeModel(model.name)}
                          className="text-red-600 hover:text-red-700"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    ))}

                    {(!editingProvider.models || editingProvider.models.length === 0) && (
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
                      setEditingProvider(null);
                      setIsAddingNew(false);
                    }}
                    className="px-4 py-2 text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
                  >
                    {common.cancel}
                  </button>

                  {!isAddingNew && editingProvider.id && (
                    <button
                      onClick={() => {
                        if (confirm(text.confirmRemoveProvider)) {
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
