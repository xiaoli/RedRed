import { useState } from 'react';
import { Play, Square, X } from 'lucide-react';
import { errorText, useListFormatter, useMessages } from '../lib/i18n';
import type { useWorkflowRun } from '../hooks/useWorkflowRun';
import { useSystemStore } from '../stores/useSystemStore';
import type { Workflow } from '../types';
import { WorkflowRunResults } from './WorkflowRunResults';

interface WorkflowRunPanelProps {
  workflow: Workflow;
  execution: ReturnType<typeof useWorkflowRun>;
  onClose: () => void;
  visible: boolean;
  fileBusy: boolean;
  example?: {
    modelId: string;
    onModelChange: (modelId: string) => void;
    missingPlugin: boolean;
    installingPlugin: boolean;
    onSettings: () => void;
    onInstallPlugin: () => void;
  };
}

export function WorkflowRunPanel({ workflow, execution, onClose, visible, fileBusy, example }: WorkflowRunPanelProps) {
  const messages = useMessages();
  const { run: text, common } = messages;
  const list = useListFormatter();
  const { run, error, historyError, canCancel, cancelling, start, cancel } = execution;
  const providers = useSystemStore((state) => state.config.providers);
  const hasUpstream = new Set(workflow.edges.map((edge) => edge.target));
  const fields = workflow.nodes.filter((node) =>
    node.type === 'input' || (node.type === 'agent' && !hasUpstream.has(node.id))
  );
  const [draft, setDraft] = useState(() => new Map<string, string>());
  const inputs = Object.fromEntries(fields.map((field) => [
    field.id, draft.get(field.id) ?? (field.type === 'input' ? field.data.defaultValue ?? '' : ''),
  ]));
  const running = run?.status === 'running';
  const models = example ? providers.flatMap((provider) => {
    const baseURL = provider.baseURL?.trim().replace(/\/+$/, '') || 'https://api.openai.com/v1';
    if (baseURL === 'https://api.openai.com/v1' && !provider.apiKey.trim()) return [];
    return provider.models.map((model) => ({ id: provider.id + '/' + model.id, label: model.name + ' · ' + provider.name }));
  }) : [];
  const defaultModelIds = [...new Set(workflow.nodes.flatMap((node) => node.type === 'agent' ? [node.data.modelId] : []))];
  const defaultModelReady = defaultModelIds.every((id) => models.some((model) => model.id === id));
  const defaultModelId = defaultModelReady && defaultModelIds.length === 1 ? defaultModelIds[0] : '';
  const modelOverride = models.find((model) => model.id === example?.modelId)?.id;
  const modelReady = !example || defaultModelReady || !!modelOverride;

  function runWorkflow() {
    if (!modelOverride) return start(workflow, inputs);
    return start({
      ...workflow,
      nodes: workflow.nodes.map((node) => node.type === 'agent' && node.data.modelId !== modelOverride
        ? { ...node, data: { ...node.data, modelId: modelOverride, reasoningParams: undefined, temperature: undefined } }
        : node),
    }, inputs);
  }

  return (
    <aside aria-labelledby="run-title" hidden={!visible} className={visible ? 'flex w-96 shrink-0 flex-col border-l border-slate-200 bg-white xl:w-[27rem]' : 'hidden'}>
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <h2 id="run-title" className="font-semibold text-slate-900">{text.title}</h2>
          <p className="break-words text-sm text-slate-600">{workflow.metadata.name}</p>
        </div>
        <button type="button" onClick={onClose} aria-label={text.closePanel} className="shrink-0 rounded p-1 text-slate-600 hover:bg-slate-100">
          <X className="h-5 w-5" />
        </button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
        {example && !running && defaultModelIds.length > 0 && (
          <div className="space-y-1.5">
            <label htmlFor="example-model" className="block text-sm font-medium text-slate-700">{text.exampleModel}</label>
            <select
              id="example-model"
              value={modelOverride ?? defaultModelId}
              onChange={(event) => example.onModelChange(event.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {!defaultModelId && (
                <option value="">{defaultModelReady ? text.defaultModel(list.format(defaultModelIds)) : text.selectConfiguredModel}</option>
              )}
              {models.map((model) => (
                <option key={model.id} value={model.id}>{model.id === defaultModelId ? text.defaultModel(model.label) : model.label}</option>
              ))}
            </select>
            {!modelReady && <button type="button" onClick={example.onSettings} className="text-sm text-blue-700 hover:underline">{text.openModelSettings}</button>}
          </div>
        )}
        {example?.missingPlugin && (
          <button type="button" onClick={example.onInstallPlugin} disabled={example.installingPlugin} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
            {example.installingPlugin ? common.installing : text.installToRun}
          </button>
        )}
        {!running && fields.map((field, index) => (
          <div key={field.id} className="space-y-1">
            <label htmlFor={'workflow-input-' + index} className="block break-words text-sm font-medium text-slate-700">
              {field.data.label}
            </label>
            <textarea
              id={'workflow-input-' + index}
              value={inputs[field.id]}
              onChange={(event) => setDraft(new Map(draft).set(field.id, event.target.value))}
              rows={3}
              className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>
        ))}
        {error && <p role="alert" className="break-words rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorText(error, messages)}</p>}
        {run && <WorkflowRunResults key={run.id} run={run} />}
        {historyError && <p role="alert" className="break-words rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{text.saveHistoryError(historyError)}</p>}
      </div>
      <footer className="border-t border-slate-200 px-5 py-3">
        {running ? (
          <button
            type="button"
            onClick={() => void cancel()}
            disabled={!canCancel || cancelling}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <Square className="h-4 w-4" /> {cancelling ? text.cancelling : text.cancel}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void runWorkflow()}
            disabled={workflow.nodes.length === 0 || fileBusy || !modelReady || example?.missingPlugin || example?.installingPlugin}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-4 w-4" /> {run ? text.again : text.start}
          </button>
        )}
      </footer>
    </aside>
  );
}
