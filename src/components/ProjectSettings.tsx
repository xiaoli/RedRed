import { useState } from 'react';
import { ArrowDown, X } from 'lucide-react';
import { useMessages } from '../lib/i18n';
import { canvasNodeId, type WorkspaceProject } from '../lib/workspaceLayout';
import type { LinkError, WorkflowLink } from '../lib/workflowLinks';
import { useWorkflowStore } from '../stores/useWorkflowStore';
import type { Workflow } from '../types';

interface ProjectSettingsProps {
  project: WorkspaceProject;
  workflows: Workflow[];
  links: WorkflowLink[];
  errors: ReadonlyMap<string, LinkError>;
  disabled: boolean;
}

const selectClass = 'w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900';

export function ProjectSettings({ project, workflows, links, errors, disabled }: ProjectSettingsProps) {
  const { projects: text, canvas } = useMessages();
  const { setProjectQueue, setProjectSchedule, setProjectScheduleInput, addLink, removeLink } = useWorkflowStore.getState();
  const [source, setSource] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<LinkError | null>(null);

  const ports = workflows.flatMap((workflow) => workflow.nodes.flatMap((node) => {
    if (node.type !== 'input' && node.type !== 'output') return [];
    return [{
      key: canvasNodeId({ kind: 'workflow', id: workflow.id }, node.id),
      label: workflow.metadata.name + ' / ' + (node.data.label || canvas.types[node.type]),
      type: node.type,
      endpoint: { workflowId: workflow.id, nodeId: node.id },
    }];
  }));
  const labels = new Map(ports.map((port) => [port.key, port.label]));
  const outputs = ports.filter((port) => port.type === 'output');
  const inputs = ports.filter((port) => port.type === 'input');
  const from = outputs.find((port) => port.key === source)?.endpoint;
  const to = inputs.find((port) => port.key === target)?.endpoint;
  const canLink = outputs.some((output) => inputs.some((input) => output.endpoint.workflowId !== input.endpoint.workflowId));
  const incoming = new Set<string>();
  for (const workflow of workflows) {
    for (const edge of workflow.edges) incoming.add(canvasNodeId({ kind: 'workflow', id: workflow.id }, edge.target));
  }
  for (const link of links) incoming.add(canvasNodeId({ kind: 'workflow', id: link.to.workflowId }, link.to.nodeId));
  const scheduledInputs = workflows.flatMap((workflow) => workflow.nodes.flatMap((node) => {
    const key = canvasNodeId({ kind: 'workflow', id: workflow.id }, node.id);
    if (node.type !== 'input' && node.type !== 'agent' || incoming.has(key)) return [];
    return [{
      key,
      label: workflow.metadata.name + ' / ' + node.data.label,
      value: project.scheduleInputs[key] ?? (node.type === 'input' ? node.data.defaultValue ?? '' : ''),
    }];
  }));

  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-5">
      <label className="block space-y-1.5 text-xs font-medium text-slate-600">
        <span>{text.queue}</span>
        <select aria-label={text.queue} value={project.queue} onChange={(event) => setProjectQueue(project.id, event.target.value === 'priority' ? 'priority' : 'arrival')} className={selectClass}>
          <option value="arrival">{text.arrival}</option>
          <option value="priority">{text.priority}</option>
        </select>
      </label>
      <section className="space-y-2 border-t border-slate-200 pt-4">
        <label className="block space-y-1.5 text-xs font-medium text-slate-600">
          <span>{text.dailySchedule}</span>
          <input
            type="time"
            aria-label={text.dailySchedule}
            value={project.dailyAt ?? ''}
            onChange={(event) => setProjectSchedule(project.id, event.target.value || null)}
            className={selectClass}
          />
        </label>
        <p className="text-xs leading-5 text-slate-500">{text.dailyScheduleHint}</p>
        {!!project.dailyAt && !workflows.length && <p role="alert" className="text-xs text-red-800">{text.scheduleNeedsWorkflow}</p>}
        {!!project.dailyAt && errors.size > 0 && <p role="alert" className="text-xs text-red-800">{text.scheduleNeedsValidLinks}</p>}
        {!!project.dailyAt && !!scheduledInputs.length && (
          <div className="space-y-3 pt-1">
            <h3 className="text-xs font-semibold text-slate-700">{text.scheduledInputs}</h3>
            <p className="text-xs leading-5 text-slate-500">{text.scheduledInputHint}</p>
            {scheduledInputs.map(({ key, label, value }) => (
              <label key={key} className="block space-y-1.5 text-xs font-medium text-slate-600">
                <span>{label}</span>
                <textarea
                  aria-label={label}
                  value={value}
                  onChange={(event) => setProjectScheduleInput(project.id, key, event.target.value)}
                  rows={3}
                  className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
                />
              </label>
            ))}
          </div>
        )}
      </section>
      {(canLink || links.length > 0) && (
        <section className="space-y-3 border-t border-slate-200 pt-4">
          <h3 className="text-sm font-semibold text-slate-900">{text.handoffs}</h3>
          {!!links.length && (
            <ul className="space-y-2">
              {links.map(({ id, from, to }) => {
                const label = ({ workflowId, nodeId }: typeof from, fallback: string) =>
                  labels.get(canvasNodeId({ kind: 'workflow', id: workflowId }, nodeId)) ?? fallback;
                const issue = errors.get(id);
                return (
                  <li key={id} className="flex items-start gap-2 rounded-md bg-slate-50 p-2 text-xs text-slate-700">
                    <div className="min-w-0 flex-1 space-y-1 break-words">
                      <p>{label(from, text.fromOutput)}</p>
                      <ArrowDown aria-hidden="true" className="h-3 w-3 text-blue-700" />
                      <p>{label(to, text.toInput)}</p>
                      {issue && <p className="text-red-800">{text.linkErrors[issue]}</p>}
                    </div>
                    <button type="button" onClick={() => removeLink(id)} aria-label={text.removeHandoff} title={text.removeHandoff} className="rounded p-1 text-slate-600 hover:bg-slate-200">
                      <X aria-hidden="true" className="h-3.5 w-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          {canLink && (
            <form onSubmit={(event) => {
              event.preventDefault();
              if (!from || !to) return;
              const issue = addLink({ from, to });
              setError(issue ?? null);
              if (!issue) {
                setSource('');
                setTarget('');
              }
            }} className="space-y-2.5">
              <label className="block space-y-1 text-xs font-medium text-slate-600">
                <span>{text.fromOutput}</span>
                <select aria-label={text.fromOutput} value={source} onChange={(event) => { setSource(event.target.value); setError(null); }} className={selectClass}>
                  <option value="">{text.selectPort}</option>
                  {outputs.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <label className="block space-y-1 text-xs font-medium text-slate-600">
                <span>{text.toInput}</span>
                <select aria-label={text.toInput} value={target} onChange={(event) => { setTarget(event.target.value); setError(null); }} className={selectClass}>
                  <option value="">{text.selectPort}</option>
                  {inputs.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              {error && <p role="alert" className="text-xs text-red-800">{text.linkErrors[error]}</p>}
              <button type="submit" disabled={!from || !to} className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50">
                {text.addHandoff}
              </button>
            </form>
          )}
        </section>
      )}
    </fieldset>
  );
}
