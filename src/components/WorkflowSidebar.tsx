import { BookOpen, MoreHorizontal, Plus, Workflow as WorkflowIcon } from 'lucide-react';
import { useLocaleStore, useMessages } from '../lib/i18n';
import { getWorkflowExamples } from '../lib/workflowExamples';
import type { WorkflowSelection } from '../lib/workflowLibrary';
import { useWorkflowStore } from '../stores/useWorkflowStore';

interface WorkflowSidebarProps {
  disabled: boolean;
  onOpen: (selection: WorkflowSelection) => void;
  onNew: () => void;
  onManage: (id: string) => void;
}

const iconButton = 'grid h-7 w-7 shrink-0 place-items-center rounded-md text-gray-600 hover:bg-gray-200 disabled:opacity-50';

export function WorkflowSidebar({ disabled, onOpen, onNew, onManage }: WorkflowSidebarProps) {
  const locale = useLocaleStore((state) => state.locale);
  const { workflows: text } = useMessages();
  const workflows = useWorkflowStore((state) => state.workflows);
  const selection = useWorkflowStore((state) => state.selection);
  const loading = useWorkflowStore((state) => state.loading);
  const loadError = useWorkflowStore((state) => state.loadError);
  const locked = disabled || loading || !!loadError;

  return (
    <nav id="workflow-sidebar" aria-label={text.navigation} className="flex w-52 shrink-0 flex-col overflow-y-auto border-r border-gray-200 bg-gray-50 p-3 lg:w-60">
      <section aria-labelledby="personal-workflows-title" className="flex min-h-24 max-h-[65%] flex-col">
        <div className="mb-2 flex shrink-0 items-center justify-between gap-2 px-2">
          <h2 id="personal-workflows-title" className="text-sm font-semibold text-gray-800">{text.personal}</h2>
          <button type="button" aria-label={text.new} title={text.new} disabled={locked} onClick={onNew} className={iconButton}>
            <Plus className="h-4 w-4" />
          </button>
        </div>
        {loading && <p role="status" className="px-2 py-1.5 text-xs text-gray-600">{text.loading}</p>}
        {!loading && !loadError && workflows.length === 0 && <p className="px-2 py-1.5 text-xs text-gray-600">{text.empty}</p>}
        {!!workflows.length && (
          <ul className="min-h-0 space-y-0.5 overflow-y-auto">
            {workflows.map((workflow) => {
              const active = selection?.kind === 'workflow' && selection.id === workflow.id;
              return (
                <li key={workflow.id} className={'flex items-center gap-1 rounded-md pr-1 ' + (active ? 'bg-blue-50 text-blue-800' : 'text-gray-700 hover:bg-gray-100')}>
                  <button
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    title={workflow.metadata.name}
                    disabled={locked}
                    onClick={() => onOpen({ kind: 'workflow', id: workflow.id })}
                    className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-left text-sm disabled:opacity-60"
                  >
                    <WorkflowIcon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{workflow.metadata.name}</span>
                  </button>
                  <button type="button" aria-label={text.manageName(workflow.metadata.name)} title={text.manage} disabled={locked} onClick={() => onManage(workflow.id)} className={iconButton}>
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="example-workflows-title" className="mt-4 border-t border-gray-200 pt-4">
        <h2 id="example-workflows-title" className="mb-2 px-2 text-sm font-semibold text-gray-800">{text.examples}</h2>
        <ul className="space-y-0.5">
          {getWorkflowExamples(locale).map((workflow) => {
            const active = selection?.kind === 'example' && selection.id === workflow.id;
            return (
              <li key={workflow.id}>
                <button
                  type="button"
                  aria-current={active ? 'true' : undefined}
                  title={workflow.metadata.description}
                  disabled={disabled || loading}
                  onClick={() => onOpen({ kind: 'example', id: workflow.id })}
                  className={'flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm disabled:opacity-60 ' +
                    (active ? 'bg-blue-50 text-blue-800' : 'text-gray-700 hover:bg-gray-100')}
                >
                  <BookOpen className="h-4 w-4 shrink-0" />
                  <span className="break-words">{workflow.metadata.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </nav>
  );
}
