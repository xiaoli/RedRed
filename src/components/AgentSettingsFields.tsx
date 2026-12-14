import { useId } from 'react';
import { BookOpen } from 'lucide-react';
import { validateAgentOutputSchema } from '../lib/api';
import { LocalizedError, asError, errorText, useMessages } from '../lib/i18n';
import { maxAgentKnowledgeBytes } from '../lib/knowledge';
import { useSystemStore } from '../stores/useSystemStore';
import { availableModelOptions, getModelReasoningType, getDefaultReasoningParams } from '../utils/modelConfig';
import type { AgentSettings, KnowledgeDocument, PluginSummary, ReasoningParamType } from '../types';
import { ReasoningParamsEditor } from './ReasoningParamsEditor';

export type AgentSettingsDraft = Omit<AgentSettings, 'outputSchema'> & {
  outputFormat: 'text' | 'json';
  schemaText: string;
};

export interface AgentSettingsResources {
  plugins: PluginSummary[] | null;
  pluginError: Error | null;
  knowledge?: {
    projectId: string;
    documents: KnowledgeDocument[] | null;
    error: Error | null;
    onOpen: () => void;
  };
}

export function createAgentSettingsDraft({ outputSchema, ...settings }: AgentSettings): AgentSettingsDraft {
  return {
    ...settings,
    outputFormat: outputSchema ? 'json' : 'text',
    schemaText: JSON.stringify(outputSchema ?? { type: 'object' }, null, 2),
  };
}

function reasoningFor(settings: AgentSettings, type: ReasoningParamType) {
  return settings.reasoningParams ??
    (type === 'temperature' && settings.temperature !== undefined
      ? { type: 'temperature' as const, value: settings.temperature }
      : getDefaultReasoningParams(type));
}

export async function validateAgentSettingsDraft(draft: AgentSettingsDraft, saved?: AgentSettings): Promise<AgentSettings> {
  if (saved && JSON.stringify(draft) === JSON.stringify(createAgentSettingsDraft(saved))) return saved;
  const { outputFormat, schemaText, ...settings } = draft;
  const model = useSystemStore.getState().getModelById(settings.modelId)?.model;
  if (model && (settings.reasoningParams || settings.temperature !== undefined || model.source !== 'provider')) {
    settings.reasoningParams = reasoningFor(settings, model.reasoningType ?? getModelReasoningType(model.id));
  }
  if (outputFormat === 'text') return settings;

  let schema: unknown;
  try {
    schema = JSON.parse(schemaText);
  } catch {
    throw new LocalizedError(({ node }) => node.invalidSchema);
  }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new LocalizedError(({ node }) => node.schemaMustBeObject);
  }
  const outputSchema = schema as Record<string, unknown>;
  try {
    await validateAgentOutputSchema(outputSchema);
  } catch (problem) {
    const error = asError(problem);
    throw new LocalizedError((messages) => messages.node.schemaError(errorText(error, messages)));
  }
  return { ...settings, outputSchema };
}

interface AgentSettingsFieldsProps extends AgentSettingsResources {
  draft: AgentSettingsDraft;
  onChange: (draft: AgentSettingsDraft) => void;
  schemaErrorId?: string;
}

export function AgentSettingsFields({ draft, onChange, schemaErrorId, plugins, pluginError, knowledge }: AgentSettingsFieldsProps) {
  const id = useId();
  const messages = useMessages();
  const { node: text, plugins: pluginText, knowledge: knowledgeText } = messages;
  const providers = useSystemStore((state) => state.config.providers);
  const availableModels = availableModelOptions(providers);
  const selectedModel = availableModels.find((model) => model.id === draft.modelId);
  const currentReasoningType = selectedModel
    ? selectedModel.model.reasoningType ?? getModelReasoningType(selectedModel.model.id)
    : 'temperature';
  const reasoning = reasoningFor(draft, currentReasoningType);
  const enabled = draft.pluginIds ?? [];
  const missing = plugins ? enabled.filter((id) => !plugins.some((plugin) => plugin.id === id)) : [];
  const knowledgeIds = draft.knowledgeIds ?? [];
  const documents = knowledge?.documents;
  const unavailable = documents ? knowledgeIds.filter((id) => !documents.some((doc) => doc.id === id)) : [];
  const selectedBytes = documents?.reduce((total, doc) => total + (knowledgeIds.includes(doc.id) ? doc.bytes : 0), 0) ?? 0;

  function toggleDocument(id: string, checked: boolean) {
    const selected = checked ? [...knowledgeIds, id] : knowledgeIds.filter((selectedId) => selectedId !== id);
    onChange({ ...draft, knowledgeIds: selected });
  }

  function togglePlugin(id: string, checked: boolean) {
    const selected = checked ? [...enabled, id] : enabled.filter((value) => value !== id);
    onChange({ ...draft, pluginIds: selected });
  }

  function handleModelChange(modelId: string) {
    const model = availableModels.find((option) => option.id === modelId)?.model;
    onChange({
      ...draft,
      modelId,
      temperature: undefined,
      reasoningParams: model && model.source !== 'provider'
        ? getDefaultReasoningParams(model.reasoningType ?? getModelReasoningType(model.id))
        : undefined,
    });
  }

  return (
    <>
      <div className="space-y-2">
        <label htmlFor={id + '-output-format'} className="block text-sm font-medium text-gray-700">{text.outputFormat}</label>
        <select
          id={id + '-output-format'}
          value={draft.outputFormat}
          onChange={(event) => onChange({ ...draft, outputFormat: event.target.value === 'json' ? 'json' : 'text' })}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
        >
          <option value="text">{text.textOutput}</option>
          <option value="json">{text.jsonObject}</option>
        </select>
        {draft.outputFormat === 'json' && (
          <>
            <label htmlFor={id + '-output-schema'} className="block text-sm font-medium text-gray-700">JSON Schema</label>
            <textarea
              id={id + '-output-schema'}
              value={draft.schemaText}
              onChange={(event) => onChange({ ...draft, schemaText: event.target.value })}
              spellCheck={false}
              rows={7}
              aria-invalid={schemaErrorId ? true : undefined}
              aria-describedby={schemaErrorId}
              className="block w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </>
        )}
      </div>

      {/* Role */}
      <div>
        <label htmlFor={id + '-role'} className="block text-sm font-medium text-gray-700 mb-1">
          {text.role}
        </label>
        <input
          id={id + '-role'}
          type="text"
          value={draft.role || ''}
          onChange={(e) => onChange({ ...draft, role: e.target.value })}
          placeholder={text.rolePlaceholder}
          className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
      </div>

      {/* Model Selection */}
      <div>
        <label htmlFor={id + '-model'} className="block text-sm font-medium text-gray-700 mb-1">
          {text.model}
        </label>
        {(availableModels.length > 0 || draft.modelId) && (
          <select
            id={id + '-model'}
            value={draft.modelId || ''}
            onChange={(e) => handleModelChange(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">{text.selectModel}</option>
            {draft.modelId && !selectedModel && (
              <option value={draft.modelId} disabled>{text.modelNotConfigured(draft.modelId)}</option>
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
        <label htmlFor={id + '-prompt'} className="block text-sm font-medium text-gray-700 mb-1">
          {text.systemPrompt}
        </label>
        <textarea
          id={id + '-prompt'}
          value={draft.systemPrompt || ''}
          onChange={(e) => onChange({ ...draft, systemPrompt: e.target.value })}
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
            onChange={(reasoningParams) => onChange({ ...draft, reasoningParams })}
          />
          {selectedModel.model.source === 'provider' && !draft.reasoningParams && draft.temperature === undefined && (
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
    </>
  );
}
