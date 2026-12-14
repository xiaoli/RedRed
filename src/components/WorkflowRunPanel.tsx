import { useState } from 'react';
import { Download, FolderOpen, Play, Square, X } from 'lucide-react';
import { exportTextFile, importWorkflowInputFile } from '../lib/api';
import { resolveAgent } from '../lib/agentRoles';
import { LocalizedError, asError, errorText, useListFormatter, useMessages } from '../lib/i18n';
import { meetingExampleId } from '../lib/workflowExamples';
import { workflowEntryNodes, type WorkflowRunOptions } from '../lib/workflowLinks';
import type { useWorkflowRun } from '../hooks/useWorkflowRun';
import { useSystemStore } from '../stores/useSystemStore';
import { availableModelOptions } from '../utils/modelConfig';
import type { AgentRole, Workflow, WorkflowRun } from '../types';
import { WorkflowRunResults, type ResumeRun } from './WorkflowRunResults';

interface WorkflowRunPanelProps {
  workflow: Workflow;
  agentRoles: readonly AgentRole[];
  execution: ReturnType<typeof useWorkflowRun>;
  run: WorkflowRun | null;
  onResume: ResumeRun;
  onClose: () => void;
  visible: boolean;
  fileBusy: boolean;
  onFileBusyChange: (busy: boolean) => void;
  projectRun?: WorkflowRunOptions;
  projectId?: string;
  projectWorkflowNames?: Record<string, string>;
  example?: {
    modelId: string;
    onModelChange: (modelId: string) => void;
    missingPlugin: boolean;
    installingPlugin: boolean;
    onSettings: () => void;
    onInstallPlugin: () => void;
  };
}

export function WorkflowRunPanel({ workflow, agentRoles, execution, run, onResume, onClose, visible, fileBusy, onFileBusyChange, projectRun, projectId, projectWorkflowNames, example }: WorkflowRunPanelProps) {
  const messages = useMessages();
  const { run: text, common, files } = messages;
  const list = useListFormatter();
  const { error, canCancel, cancelling, start, cancel, isActive } = execution;
  const providers = useSystemStore((state) => state.config.providers);
  const fields = workflowEntryNodes(workflow, projectRun?.handoffs);
  const [draft, setDraft] = useState(() => new Map<string, string>());
  const [inputFiles, setInputFiles] = useState(() => new Map<string, string>());
  const [inputErrors, setInputErrors] = useState(() => new Map<string, Error>());
  const [minutesError, setMinutesError] = useState<Error | null>(null);
  const [minutesSaved, setMinutesSaved] = useState(false);
  const inputs = Object.fromEntries(fields.map((field) => [
    field.id, draft.get(field.id) ?? (field.type === 'input' ? field.data.defaultValue ?? '' : ''),
  ]));
  const running = run?.status === 'running';
  const meetingExample = !!example && workflow.id === meetingExampleId;
  const completedMinutes = meetingExample && run?.status === 'completed' && run.workflowId === workflow.id
    ? run.nodes.find((node) => node.nodeType === 'output' && node.status === 'completed')?.result?.output
    : undefined;
  const models = example ? availableModelOptions(providers) : [];
  const defaultModelIds = example ? [...new Set(workflow.nodes.flatMap((node) => node.type === 'agent'
    ? [resolveAgent(node.data, agentRoles).modelId]
    : []))] : [];
  const defaultModelReady = defaultModelIds.every((id) => models.some((model) => model.id === id));
  const defaultModelId = defaultModelReady && defaultModelIds.length === 1 ? defaultModelIds[0] : '';
  const modelOverride = models.find((model) => model.id === example?.modelId)?.id;
  const modelReady = !example || defaultModelReady || !!modelOverride;
  const recipient = models.find(({ id }) => id === (modelOverride ?? defaultModelId))?.providerName;

  async function chooseInputFile(inputId: string) {
    onFileBusyChange(true);
    setInputErrors((current) => {
      const next = new Map(current);
      next.delete(inputId);
      return next;
    });
    try {
      const file = await importWorkflowInputFile();
      if (file) {
        setDraft((current) => new Map(current).set(inputId, file.content));
        setInputFiles((current) => new Map(current).set(inputId, file.name));
      }
    } catch (problem) {
      const error = asError(problem);
      setInputErrors((current) => new Map(current).set(
        inputId,
        new LocalizedError((messages) => messages.files.openInputError(errorText(error, messages))),
      ));
    } finally {
      onFileBusyChange(false);
    }
  }

  async function saveMinutes(content: string) {
    onFileBusyChange(true);
    setMinutesError(null);
    setMinutesSaved(false);
    try {
      setMinutesSaved(await exportTextFile(content, 'md', 'meeting-minutes.md', text.meetingFiles.save));
    } catch (problem) {
      const error = asError(problem);
      setMinutesError(new LocalizedError((messages) => messages.run.meetingFiles.saveError(errorText(error, messages))));
    } finally {
      onFileBusyChange(false);
    }
  }

  function runWorkflow() {
    setMinutesSaved(false);
    setMinutesError(null);
    if (!modelOverride) return start(workflow, inputs, projectRun, projectId, agentRoles);
    return start({
      ...workflow,
      nodes: workflow.nodes.map((node) => {
        if (node.type !== 'agent') return node;
        const data = resolveAgent(node.data, agentRoles);
        return data.modelId === modelOverride ? node
          : { ...node, data: { ...data, modelId: modelOverride, reasoningParams: undefined, temperature: undefined } };
      }),
    }, inputs, projectRun, projectId, agentRoles);
  }

  return (
    <aside aria-labelledby="run-title" hidden={!visible} className={visible ? 'flex w-96 shrink-0 flex-col border-l border-slate-200 bg-white xl:w-[27rem]' : 'hidden'}>
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <h2 id="run-title" className="font-semibold text-slate-900">{projectRun ? messages.projects.run : text.title}</h2>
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
        {!running && fields.map((field, index) => {
          const inputId = 'workflow-input-' + index;
          return (
            <div key={field.id} className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor={inputId} className="break-words text-sm font-medium text-slate-700">
                  {projectWorkflowNames?.[field.id] && <span className="block text-xs text-slate-500">{projectWorkflowNames[field.id]}</span>}
                  {field.data.label}
                </label>
                <button
                  type="button"
                  onClick={() => void chooseInputFile(field.id)}
                  disabled={fileBusy}
                  aria-label={`${files.openInput}: ${field.data.label}`}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2 py-1 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                >
                  <FolderOpen aria-hidden="true" className="h-4 w-4" /> {files.openInput}
                </button>
              </div>
              <p className="text-xs text-slate-500">{files.inputFormatHint}</p>
              {inputFiles.has(field.id) && (
                <p role="status" className="break-words text-xs text-slate-600">{files.selectedInput(inputFiles.get(field.id)!)}</p>
              )}
              <textarea
                id={inputId}
                value={inputs[field.id]}
                readOnly={fileBusy}
                aria-describedby={meetingExample && field.type === 'input' && recipient ? 'meeting-notes-recipient' : undefined}
                onChange={(event) => setDraft(new Map(draft).set(field.id, event.target.value))}
                rows={field.type === 'input' ? 6 : 3}
                className="block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              {meetingExample && field.type === 'input' && recipient && (
                <p id="meeting-notes-recipient" className="break-words text-xs text-slate-600">{text.meetingFiles.recipient(recipient)}</p>
              )}
              {inputErrors.has(field.id) && (
                <p role="alert" className="break-words rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorText(inputErrors.get(field.id)!, messages)}</p>
              )}
            </div>
          );
        })}
        {error && <p role="alert" className="break-words rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorText(error, messages)}</p>}
        {run && <WorkflowRunResults key={run.id} run={run} onResume={onResume} fileBusy={fileBusy} onFileBusyChange={onFileBusyChange} />}
      </div>
      <footer className="space-y-2 border-t border-slate-200 px-5 py-3">
        <div className="flex flex-wrap gap-2">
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
              disabled={workflow.nodes.length === 0 || fileBusy || isActive() || !modelReady || example?.missingPlugin || example?.installingPlugin}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Play className="h-4 w-4" /> {run ? text.again : text.start}
            </button>
          )}
          {completedMinutes && completedMinutes.trim() && (
            <button
              type="button"
              onClick={() => void saveMinutes(completedMinutes)}
              disabled={fileBusy}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download aria-hidden="true" className="h-4 w-4" /> {text.meetingFiles.save}
            </button>
          )}
        </div>
        {minutesSaved && <p role="status" className="text-sm text-green-700">{text.meetingFiles.saved}</p>}
        {minutesError && <p role="alert" className="break-words text-sm text-red-800">{errorText(minutesError, messages)}</p>}
      </footer>
    </aside>
  );
}
