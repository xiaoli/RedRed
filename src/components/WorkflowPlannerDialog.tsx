import { useEffect, useMemo, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { Background, Controls, MarkerType, ReactFlow } from '@xyflow/react';
import { Loader2, Sparkles, X } from 'lucide-react';
import { planWorkflow } from '../lib/api';
import { asError, errorText, useMessages } from '../lib/i18n';
import { isReviewFeedback } from '../lib/workflowLinks';
import { useSystemStore } from '../stores/useSystemStore';
import type { Workflow } from '../types';
import { availableModelOptions } from '../utils/modelConfig';
import { LanguageSelect } from './LanguageSelect';
import { ReviewFeedbackEdge } from './ReviewFeedbackEdge';
import { AgentNode } from './nodes/AgentNode';
import { ConditionNode } from './nodes/ConditionNode';
import { TextNode } from './nodes/TextNode';

interface WorkflowPlannerDialogProps {
  projects: { id: string; name: string }[];
  initialProjectId: string;
  onClose: () => void;
  onSettings: () => void;
  onSave: (workflow: Workflow, projectId: string) => void;
}

const control = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 disabled:bg-slate-50';
const button = 'inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50';
const nodeTypes = { agent: AgentNode, input: TextNode, condition: ConditionNode, output: TextNode };
const edgeTypes = { reviewFeedback: ReviewFeedbackEdge };
const fitViewOptions = { padding: 0.18, maxZoom: 1 };
const reviewColor = '#b45309';

export function WorkflowPlannerDialog({ projects, initialProjectId, onClose, onSettings, onSave }: WorkflowPlannerDialogProps) {
  const messages = useMessages();
  const { common, workflowPlanner: text, workflows } = messages;
  const providers = useSystemStore((state) => state.config.providers);
  const models = availableModelOptions(providers);
  const [selectedModelId, setSelectedModelId] = useState<string>();
  const modelId = selectedModelId ?? models[0]?.id ?? '';
  const available = models.some(({ id }) => id === modelId);
  const [projectId, setProjectId] = useState(initialProjectId);
  const [goal, setGoal] = useState('');
  const [draft, setDraft] = useState<Workflow | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const goalField = useRef<HTMLTextAreaElement>(null);
  const desktop = isTauri();
  const canPlan = desktop && available && !!goal.trim() && !planning;
  const preview = showPreview && draft;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (!showPreview) goalField.current?.focus();
  }, [showPreview]);

  async function generate() {
    if (!canPlan) return;
    setPlanning(true);
    setError(null);
    try {
      setDraft(await planWorkflow(modelId, goal.trim()));
      setShowPreview(true);
    } catch (problem) {
      setError(asError(problem));
    } finally {
      setPlanning(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="workflow-planner-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className={'m-auto max-h-[90vh] max-w-none overflow-hidden rounded-xl border border-slate-200 bg-white p-0 shadow-xl backdrop:bg-slate-900/40 ' +
        (preview ? 'w-[min(980px,94vw)]' : 'w-[min(600px,94vw)]')}
    >
      <div className="flex max-h-[calc(90vh-2px)] flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <h2 id="workflow-planner-title" className="flex items-center gap-2 font-semibold text-slate-900">
            <Sparkles aria-hidden="true" className="h-5 w-5 text-blue-600" />
            {text.title}
          </h2>
          <div className="flex items-center gap-2">
            <LanguageSelect />
            <button aria-label={workflows.closeDialog} type="button" onClick={onClose} className="rounded-md p-1 text-slate-600 hover:bg-slate-100">
              <X className="h-5 w-5" />
            </button>
          </div>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto p-5">
          <form hidden={!!preview} id="workflow-planner-form" onSubmit={(event) => { event.preventDefault(); void generate(); }} className="space-y-4">
            <label className="block space-y-1.5 text-sm font-medium text-slate-700">
              <span>{text.goal}</span>
              <textarea
                ref={goalField}
                value={goal}
                rows={5}
                maxLength={4000}
                required
                disabled={planning}
                placeholder={text.goalPlaceholder}
                onChange={(event) => { setGoal(event.target.value); setDraft(null); setError(null); }}
                className={control + ' block resize-y'}
              />
            </label>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="min-w-0 space-y-1.5 text-sm font-medium text-slate-700">
                <span>{text.model}</span>
                <select
                  value={modelId}
                  disabled={!desktop || !models.length || planning}
                  onChange={(event) => { setSelectedModelId(event.target.value); setDraft(null); setError(null); }}
                  className={control + ' truncate'}
                >
                  {!available && <option value={modelId}>{text.selectModel}</option>}
                  {models.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
                </select>
              </label>
              <label className="min-w-0 space-y-1.5 text-sm font-medium text-slate-700">
                <span>{workflows.project}</span>
                <select value={projectId} onChange={(event) => setProjectId(event.target.value)} className={control}>
                  {projects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
            </div>
            <p className="text-xs leading-5 text-slate-600">{text.modelHint}</p>
          </form>
          {!desktop ? (
            <p role="status" className="text-sm text-slate-700">{text.desktopRequired}</p>
          ) : models.length === 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-blue-50 px-3 py-2 text-sm text-slate-800">
              <p>{text.modelRequired}</p>
              <button type="button" onClick={onSettings} className={button + ' bg-white text-blue-700 hover:bg-blue-100'}>{common.settings}</button>
            </div>
          )}
          {error && <p role="alert" className="break-words rounded-md bg-red-50 p-3 text-sm text-red-800">{text.error(errorText(error, messages))}</p>}
          {planning && <p role="status" className="text-sm text-slate-700">{text.generating}</p>}
          {preview && <WorkflowPlanPreview key={preview.id} workflow={preview} />}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
          {preview && (
            <button type="button" onClick={() => setShowPreview(false)} disabled={planning} className={button + ' mr-auto text-slate-700 hover:bg-slate-50'}>
              {text.editGoal}
            </button>
          )}
          {draft && !preview && (
            <button type="button" onClick={() => setShowPreview(true)} disabled={planning} className={button + ' text-slate-700 hover:bg-slate-50'}>
              {text.preview}
            </button>
          )}
          <button
            type="submit"
            form="workflow-planner-form"
            disabled={!canPlan}
            className={button + (preview ? ' border border-slate-300 text-slate-700 hover:bg-slate-50' : ' bg-blue-600 text-white hover:bg-blue-700')}
          >
            {planning && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
            {draft ? text.regenerate : text.generate}
          </button>
          {preview && (
            <button
              type="button"
              disabled={!available || planning || !projects.some(({ id }) => id === projectId)}
              onClick={() => onSave(preview, projectId)}
              className={button + ' bg-blue-600 text-white hover:bg-blue-700'}
            >
              {text.saveDraft}
            </button>
          )}
        </footer>
      </div>
    </dialog>
  );
}

function WorkflowPlanPreview({ workflow }: { workflow: Workflow }) {
  const { workflowPlanner: text, canvas, node: nodeText } = useMessages();
  const [selectedId, setSelectedId] = useState(workflow.nodes.find(({ type }) => type === 'agent')?.id ?? '');
  const selected = workflow.nodes.find(({ id }) => id === selectedId);
  const edges = useMemo(() => {
    const byId = new Map(workflow.nodes.map((node) => [node.id, node]));
    return workflow.edges.map((edge) => {
      const feedback = isReviewFeedback(edge, byId.get(edge.source));
      const color = feedback ? reviewColor : '#64748b';
      const branch = edge.sourceHandle;
      return {
        ...edge,
        type: feedback ? 'reviewFeedback' : 'smoothstep',
        label: branch === 'true' || (branch === 'false' && !feedback) ? canvas.branches[branch] : undefined,
        style: { stroke: color, strokeWidth: 1.5, strokeDasharray: feedback ? '5 4' : undefined },
        markerEnd: { type: MarkerType.ArrowClosed, color },
      };
    });
  }, [workflow, canvas.branches]);

  return (
    <section aria-label={text.preview} className="space-y-3">
      <div>
        <h3 className="break-words font-semibold text-slate-900">{workflow.metadata.name}</h3>
        <p className="mt-1 break-words text-sm text-slate-600">{workflow.metadata.description}</p>
      </div>
      <div className="grid gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="workflow-canvas h-[clamp(16rem,54vh,28rem)] overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
          <ReactFlow
            id="workflow-plan-preview"
            aria-label={text.preview}
            ariaLabelConfig={canvas.accessibility}
            nodes={workflow.nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            fitView
            fitViewOptions={fitViewOptions}
            minZoom={0.06}
            nodesDraggable={false}
            nodesConnectable={false}
            edgesReconnectable={false}
            elementsSelectable={false}
            deleteKeyCode={null}
            onNodeClick={(_event, node) => setSelectedId(node.id)}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={20} color="#cbd5e1" />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <div className="flex h-56 min-w-0 flex-col gap-3 rounded-lg border border-slate-200 bg-white p-3 md:h-[clamp(16rem,54vh,28rem)]">
          <label className="shrink-0 space-y-1.5 text-sm font-medium text-slate-700">
            <span>{text.inspect}</span>
            <select value={selectedId} onChange={(event) => setSelectedId(event.target.value)} className={control + ' truncate'}>
              {workflow.nodes.map(({ id, type, data }) => <option key={id} value={id}>{canvas.types[type]} · {data.label}</option>)}
            </select>
          </label>
          <div className="min-h-0 space-y-2 overflow-y-auto break-words text-sm text-slate-700">
            {selected?.type === 'agent' && !('roleId' in selected.data) && (
              <>
                <p className="font-semibold text-slate-900">{selected.data.role}</p>
                <p className="whitespace-pre-wrap">{selected.data.systemPrompt}</p>
                {selected.data.outputSchema && (
                  <details>
                    <summary className="cursor-pointer font-medium">{text.schema}</summary>
                    <pre className="mt-2 whitespace-pre-wrap break-words rounded bg-slate-50 p-2 text-xs">{JSON.stringify(selected.data.outputSchema, null, 2)}</pre>
                  </details>
                )}
              </>
            )}
            {selected?.type === 'condition' && (
              <>
                <p>{nodeText.booleanField} <code>{selected.data.field}</code></p>
                {selected.data.maxReviewRounds && <p>{nodeText.reviewRoundLimit(selected.data.maxReviewRounds)}</p>}
              </>
            )}
            {selected?.type === 'input' && <p>{text.inputHint}</p>}
            {selected?.type === 'output' && <p>{text.outputHint}</p>}
          </div>
        </div>
      </div>
    </section>
  );
}
