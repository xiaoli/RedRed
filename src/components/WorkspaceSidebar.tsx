import { useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Folder, MoreHorizontal, Plus, Workflow as WorkflowIcon } from 'lucide-react';
import { useLocaleStore, useMessages } from '../lib/i18n';
import { getWorkflowExamples } from '../lib/workflowExamples';
import { examplesProjectId, personalProjectId, placementKey, type WorkspaceSelection } from '../lib/workspaceLayout';
import { useWorkflowStore } from '../stores/useWorkflowStore';

interface WorkspaceSidebarProps {
  disabled: boolean;
  onOpen: (selection: WorkspaceSelection) => void;
  onNewProject: () => void;
  onNewWorkflow: (projectId: string) => void;
  onManage: (id: string) => void;
}

const iconButton = 'grid h-7 w-7 shrink-0 place-items-center rounded-md text-slate-600 hover:bg-slate-200 disabled:opacity-50';

export function WorkspaceSidebar({ disabled, onOpen, onNewProject, onNewWorkflow, onManage }: WorkspaceSidebarProps) {
  const locale = useLocaleStore((state) => state.locale);
  const { projects: text, workflows: workflowText } = useMessages();
  const { projects, placements } = useWorkflowStore((state) => state.workspace);
  const workflows = useWorkflowStore((state) => state.workflows);
  const selection = useWorkflowStore((state) => state.selection);
  const activeProjectId = selection?.kind === 'project'
    ? selection.id
    : selection?.kind === 'workflow'
      ? placements[placementKey(selection.id)]?.projectId ?? personalProjectId
      : examplesProjectId;
  const loading = useWorkflowStore((state) => state.loading);
  const loadError = useWorkflowStore((state) => state.loadError);
  const locked = disabled || loading || !!loadError;
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());

  function toggle(projectId: string) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  }

  return (
    <nav id="workflow-sidebar" aria-label={text.title} className="flex w-48 shrink-0 flex-col overflow-y-auto border-r border-slate-200 bg-white p-3 lg:w-56">
      <div className="mb-3 flex shrink-0 items-center justify-between gap-2 pl-2">
        <h2 className="text-sm font-semibold text-slate-900">{text.title}</h2>
        <button type="button" aria-label={text.new} title={text.new} disabled={locked} onClick={onNewProject} className={iconButton}>
          <Plus aria-hidden="true" className="h-4 w-4" />
        </button>
      </div>
      {loading && <p role="status" className="px-2 py-1.5 text-xs text-slate-600">{workflowText.loading}</p>}
      <ul className="space-y-3">
        {[...projects, { id: examplesProjectId, name: text.examples }].map((project) => {
          const example = project.id === examplesProjectId;
          const name = project.name ?? text.personal;
          const children = example ? getWorkflowExamples(locale) : workflows.filter(({ id }) => placements[placementKey(id)]?.projectId === project.id);
          const active = activeProjectId === project.id;
          const expanded = !collapsed.has(project.id);
          const Chevron = expanded ? ChevronDown : ChevronRight;
          const FolderIcon = example ? BookOpen : Folder;
          return (
            <li key={project.id}>
              <div className={'flex items-center gap-0.5 rounded-lg p-0.5 ' + (active ? 'bg-blue-50 text-blue-800' : 'text-slate-700 hover:bg-slate-100')}>
                {!!children.length && (
                  <button type="button" aria-label={text.toggle(name)} aria-expanded={expanded} onClick={() => toggle(project.id)} className={iconButton}>
                    <Chevron aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  title={name}
                  disabled={disabled || loading || (!example && !!loadError)}
                  onClick={() => onOpen({ kind: 'project', id: project.id })}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-2 pl-1 text-left text-sm font-semibold disabled:opacity-60"
                >
                  <FolderIcon aria-hidden="true" className={'h-4 w-4 shrink-0 ' + (example ? 'text-teal-600' : 'text-blue-600')} />
                  <span className="truncate">{name}</span>
                </button>
                {!example && (
                  <button type="button" aria-label={text.newWorkflow(name)} title={workflowText.new} disabled={locked} onClick={() => onNewWorkflow(project.id)} className={iconButton}>
                    <Plus aria-hidden="true" className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {expanded && !!children.length && (
                <ul className="ml-4 mt-1 space-y-0.5 border-l border-slate-200 pl-2">
                  {children.map((workflow) => {
                    const kind = example ? 'example' : 'workflow';
                    const active = selection?.kind === kind && selection.id === workflow.id;
                    return (
                      <li key={workflow.id} className={'flex items-center gap-0.5 rounded-md ' + (active ? 'bg-blue-50 text-blue-800' : 'text-slate-700 hover:bg-slate-100')}>
                        <button
                          type="button"
                          aria-current={active ? 'true' : undefined}
                          title={workflow.metadata.name}
                          disabled={disabled || loading || (!example && !!loadError)}
                          onClick={() => onOpen({ kind, id: workflow.id })}
                          className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-2 text-left text-sm disabled:opacity-60"
                        >
                          <WorkflowIcon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          <span className="truncate">{workflow.metadata.name}</span>
                        </button>
                        {!example && (
                          <button type="button" aria-label={workflowText.manageName(workflow.metadata.name)} title={workflowText.manage} disabled={locked} onClick={() => onManage(workflow.id)} className={iconButton}>
                            <MoreHorizontal aria-hidden="true" className="h-4 w-4" />
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
