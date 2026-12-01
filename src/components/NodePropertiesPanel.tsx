import { useState } from 'react';
import { BookOpen, X } from 'lucide-react';
import { validateAgentOutputSchema } from '../lib/api';
import { LocalizedError, asError, errorText, useMessages } from '../lib/i18n';
import { maxAgentKnowledgeBytes } from '../lib/knowledge';
import { useSystemStore } from '../stores/useSystemStore';
import { ReasoningParamsEditor } from './ReasoningParamsEditor';
import { availableModelOptions, getModelReasoningType, getDefaultReasoningParams } from '../utils/modelConfig';
import type { AgentNodeData, KnowledgeDocument, PluginSummary, ReasoningParams } from '../types';

interface NodePropertiesPanelProps {
  nodeData: AgentNodeData;
  plugins: PluginSummary[] | null;
  pluginError: Error | null;
  knowledge?: {
    projectId: string;
    documents: KnowledgeDocument[] | null;
    error: Error | null;
    onOpen: () => void;
  };
  readOnly?: boolean;
  onClose: () => void;
  onSave: (data: AgentNodeData) => void;
}

function outputSchemaText(data: AgentNodeData) {
  return JSON.stringify(data.outputSchema ?? { type: 'object' }, null, 2);
}

export function NodePropertiesPanel({
  nodeData,
  plugins,
  pluginError,
  knowledge,
  readOnly = false,
  onClose,
  onSave,
}: NodePropertiesPanelProps) {
  const messages = useMessages();
  const { canvas, common, node: text, plugins: pluginText } = messages;
  const providers = useSystemStore((state) => state.config.providers);
  const [savedData, setSavedData] = useState(nodeData);
  const [formData, setFormData] = useState(nodeData);
  const [outputFormat, setOutputFormat] = useState(nodeData.outputSchema ? 'json' : 'text');
  const [schemaText, setSchemaText] = useState(() => outputSchemaText(nodeData));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<Error | null>(null);

  if (savedData !== nodeData) {
    setSavedData(nodeData);
    setFormData(nodeData);
    setOutputFormat(nodeData.outputSchema ? 'json' : 'text');
    setSchemaText(outputSchemaText(nodeData));
    setSaveError(null);
  }

  const availableModels = availableModelOptions(providers);
  const selectedModel = availableModels.find((m) => m.id === formData.modelId);
  const currentReasoningType = selectedModel
    ? selectedModel.model.reasoningType ?? getModelReasoningType(selectedModel.model.id)
    : 'temperature';
  const reasoning = formData.reasoningParams ??
    (currentReasoningType === 'temperature' && formData.temperature !== undefined
      ? { type: 'temperature' as const, value: formData.temperature }
      : getDefaultReasoningParams(currentReasoningType));
  const enabled = formData.pluginIds ?? [];
  const missing = plugins ? enabled.filter((id) => !plugins.some((plugin) => plugin.id === id)) : [];
  const knowledgeText = messages.knowledge;
  const knowledgeIds = formData.knowledgeIds ?? [];
  const documents = knowledge?.documents;
  const unavailable = documents ? knowledgeIds.filter((id) => !documents.some((doc) => doc.id === id)) : [];
  const selectedBytes = documents?.reduce((total, doc) => total + (knowledgeIds.includes(doc.id) ? doc.bytes : 0), 0) ?? 0;

  function toggleDocument(id: string, checked: boolean) {
    const knowledgeIds = checked ? [...(formData.knowledgeIds ?? []), id]
      : formData.knowledgeIds?.filter((selectedId) => selectedId !== id);
    setFormData({ ...formData, knowledgeIds });
  }

  const togglePlugin = (id: string, checked: boolean) => {
    const next = checked ? [...enabled, id] : enabled.filter((value) => value !== id);
    setFormData({ ...formData, pluginIds: next });
  };

  // 处理模型切换
  const handleModelChange = (modelId: string) => {
    const model = availableModels.find((m) => m.id === modelId)?.model;
    setFormData({
      ...formData,
      modelId,
      temperature: undefined,
      reasoningParams: model && model.source !== 'provider'
        ? getDefaultReasoningParams(model.reasoningType ?? getModelReasoningType(model.id))
        : undefined,
    });
  };

  // 处理推理参数变化
  const handleReasoningParamsChange = (params: ReasoningParams) => {
    setFormData({
      ...formData,
      reasoningParams: params,
    });
  };

  async function save() {
    setSaveError(null);
    const hasReasoningOverride = formData.reasoningParams || formData.temperature !== undefined;
    const data = selectedModel && (hasReasoningOverride || selectedModel.model.source !== 'provider')
      ? { ...formData, reasoningParams: reasoning }
      : { ...formData };
    if (outputFormat === 'text') {
      onSave({ ...data, outputSchema: undefined });
      return;
    }
    let schema: unknown;
    try {
      schema = JSON.parse(schemaText);
    } catch {
      setSaveError(new LocalizedError(({ node }) => node.invalidSchema));
      return;
    }
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
      setSaveError(new LocalizedError(({ node }) => node.schemaMustBeObject));
      return;
    }
    const outputSchema = schema as Record<string, unknown>;
    setSaving(true);
    try {
      await validateAgentOutputSchema(outputSchema);
      onSave({ ...data, outputSchema });
    } catch (problem) {
      const error = asError(problem);
      setSaveError(new LocalizedError((messages) => messages.node.schemaError(errorText(error, messages))));
    } finally {
      setSaving(false);
    }
  }

  return (
    <aside className="w-80 shrink-0 border-l border-gray-200 bg-white overflow-y-auto lg:w-96">
      {/* Header */}
      <div className="sticky top-0 bg-white border-b border-gray-200 px-4 py-3 flex items-center justify-between">
        <h3 className="font-semibold text-gray-800">{canvas.properties.agent}</h3>
        <button onClick={onClose} aria-label={text.closeProperties} className="text-gray-500 hover:text-gray-700">
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Content */}
      <fieldset disabled={saving || readOnly} className="p-4 space-y-4">
        {/* Label */}
        <div>
          <label htmlFor="agent-label" className="block text-sm font-medium text-gray-700 mb-1">
            {text.name}
          </label>
          <input
            id="agent-label"
            type="text"
            value={formData.label || ''}
            onChange={(e) => setFormData({ ...formData, label: e.target.value })}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="space-y-2">
          <label htmlFor="agent-output-format" className="block text-sm font-medium text-gray-700">{text.outputFormat}</label>
          <select
            id="agent-output-format"
            value={outputFormat}
            onChange={(event) => { setOutputFormat(event.target.value); setSaveError(null); }}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="text">{text.textOutput}</option>
            <option value="json">{text.jsonObject}</option>
          </select>
          {outputFormat === 'json' && (
            <>
              <label htmlFor="agent-output-schema" className="block text-sm font-medium text-gray-700">JSON Schema</label>
              <textarea
                id="agent-output-schema"
                value={schemaText}
                onChange={(event) => { setSchemaText(event.target.value); setSaveError(null); }}
                spellCheck={false}
                rows={7}
                aria-invalid={saveError ? true : undefined}
                aria-describedby={saveError ? 'agent-save-error' : undefined}
                className="block w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </>
          )}
        </div>

        {/* Role */}
        <div>
          <label htmlFor="agent-role" className="block text-sm font-medium text-gray-700 mb-1">
            {text.role}
          </label>
          <input
            id="agent-role"
            type="text"
            value={formData.role || ''}
            onChange={(e) => setFormData({ ...formData, role: e.target.value })}
            placeholder={text.rolePlaceholder}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {/* Model Selection */}
        <div>
          <label htmlFor="agent-model" className="block text-sm font-medium text-gray-700 mb-1">
            {text.model}
          </label>
          {(availableModels.length > 0 || formData.modelId) && (
            <select
              id="agent-model"
              value={formData.modelId || ''}
              onChange={(e) => handleModelChange(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">{text.selectModel}</option>
              {formData.modelId && !selectedModel && (
                <option value={formData.modelId} disabled>{text.modelNotConfigured(formData.modelId)}</option>
              )}
              {availableModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          )}
          {availableModels.length === 0 && (
            <div className="mt-1 p-3 bg-yellow-50 border border-yellow-200 rounded-lg text-sm text-yellow-800">
              {text.noProviders}
            </div>
          )}
        </div>

        {/* System Prompt */}
        <div>
          <label htmlFor="agent-prompt" className="block text-sm font-medium text-gray-700 mb-1">
            {text.systemPrompt}
          </label>
          <textarea
            id="agent-prompt"
            value={formData.systemPrompt || ''}
            onChange={(e) => setFormData({ ...formData, systemPrompt: e.target.value })}
            placeholder={text.promptPlaceholder}
            rows={8}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 font-mono text-sm"
          />
        </div>

        {/* Reasoning Parameters (根据模型动态显示) */}
        {selectedModel && (
          <div className="border-t border-gray-200 pt-4">
            <ReasoningParamsEditor
              type={currentReasoningType}
              value={reasoning}
              onChange={handleReasoningParamsChange}
            />
            {selectedModel.model.source === 'provider' && !formData.reasoningParams && formData.temperature === undefined && (
              <p className="mt-2 text-xs text-gray-600">{text.providerDefaultReasoning}</p>
            )}
            {currentReasoningType === 'gemini-thinking' && (
              <p className="mt-2 text-xs text-gray-600">{text.defaultThinkingBudget}</p>
            )}
          </div>
        )}

        <fieldset className="space-y-2 border-t border-gray-200 pt-3">
          <legend className="pr-2 text-sm font-medium text-gray-700">{text.enabledPlugins}</legend>
          {pluginError && <p role="alert" className="text-sm text-red-700">{text.cannotLoadPlugins}</p>}
          {!plugins && !pluginError && <p className="text-sm text-gray-500">{pluginText.loading}</p>}
          {plugins?.length === 0 && <p className="text-sm text-gray-500">{text.installPlugins}</p>}
          {plugins?.map((plugin) => (
            <label key={plugin.id} className="flex items-start gap-2 rounded-md border border-gray-200 p-2.5 text-sm">
              <input
                type="checkbox"
                checked={enabled.includes(plugin.id)}
                onChange={(event) => togglePlugin(plugin.id, event.target.checked)}
                className="mt-1 accent-blue-600"
              />
              <span className="min-w-0 break-words">
                <span className="block font-medium text-gray-800">{plugin.id}</span>
                {plugin.description && <span className="block text-xs text-gray-600">{plugin.description}</span>}
              </span>
            </label>
          ))}
          {missing.map((id) => (
            <label key={id} className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-900">
              <input type="checkbox" checked onChange={() => togglePlugin(id, false)} className="accent-blue-600" />
              <span className="min-w-0 break-words">{text.pluginNotInstalled(id)}</span>
            </label>
          ))}
        </fieldset>

        {knowledge && <fieldset className="space-y-2 border-t border-gray-200 pt-3">
          <legend className="pr-2 text-sm font-medium text-gray-700">{knowledgeText.agentTitle}</legend>
          <button type="button" onClick={knowledge.onOpen} className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
            <BookOpen aria-hidden="true" className="h-4 w-4" /> {knowledgeText.title}
          </button>
          {knowledge.error && <p role="alert" className="break-words text-sm text-red-700">{errorText(knowledge.error, messages)}</p>}
          {!documents && !knowledge.error && <p role="status" className="text-sm text-slate-500">{knowledgeText.loading}</p>}
          {documents?.length === 0 && <p className="text-sm text-slate-500">{knowledgeText.empty}</p>}
          {!!documents?.length && <p className="text-xs text-slate-600">{knowledgeText.agentLimit}</p>}
          {documents?.map((doc) => {
            const checked = knowledgeIds.includes(doc.id);
            return (
              <label key={doc.id} className="flex items-start gap-2 rounded-md border border-slate-200 p-2.5 text-sm text-slate-800">
                <input type="checkbox" checked={checked} disabled={!checked && selectedBytes + doc.bytes > maxAgentKnowledgeBytes}
                  onChange={(event) => toggleDocument(doc.id, event.target.checked)} className="mt-1 accent-blue-600" />
                <span className="min-w-0 break-words">
                  <span className="block font-medium">{doc.name}</span>
                  {doc.ownerProjectId !== knowledge.projectId && <span className="block text-xs text-slate-600">{knowledgeText.shared}</span>}
                </span>
              </label>
            );
          })}
          {!!unavailable.length && <p className="text-xs text-amber-900">{knowledgeText.unavailableHint}</p>}
          {unavailable.map((id) => (
            <label key={id} className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50 p-2.5 text-sm text-amber-900">
              <input type="checkbox" checked onChange={() => toggleDocument(id, false)} className="accent-blue-600" /> {knowledgeText.unavailable}
            </label>
          ))}
          {!!knowledgeIds.length && <p className="text-xs text-slate-600">{knowledgeText.modelUse}</p>}
        </fieldset>}

        {saveError && <p id="agent-save-error" role="alert" className="break-words text-sm text-red-700">{errorText(saveError, messages)}</p>}
        {!readOnly && <div className="flex gap-2 pt-4 border-t border-gray-200">
          <button
            onClick={() => void save()}
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
          >
            {saving ? text.validating : common.save}
          </button>
          <button
            onClick={onClose}
            className="px-4 py-2 text-gray-700 border border-gray-300 rounded-lg hover:bg-gray-50"
          >
            {common.cancel}
          </button>
        </div>}
      </fieldset>
    </aside>
  );
}
