import { useEffect, useId, useRef, useState } from 'react';
import { ContactRound, Copy, Plus, Trash2, X } from 'lucide-react';
import { emptyAgentSettings } from '../lib/agentRoles';
import { LocalizedError, asError, errorText, useMessages } from '../lib/i18n';
import type { WorkspaceProject } from '../lib/workspaceLayout';
import { useWorkflowStore } from '../stores/useWorkflowStore';
import type { AgentRole, Workflow } from '../types';
import { AgentSettingsFields, createAgentSettingsDraft, validateAgentSettingsDraft, type AgentSettingsDraft, type AgentSettingsResources } from './AgentSettingsFields';
import { LanguageSelect } from './LanguageSelect';

interface ProjectRolesDialogProps extends AgentSettingsResources {
  project: WorkspaceProject;
  projectName: string;
  workflows: Workflow[];
  disabled: boolean;
  onClose: () => void;
}

interface RoleDraft {
  original?: AgentRole;
  name: string;
  settings: AgentSettingsDraft;
}

const button = 'inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50';

export function ProjectRolesDialog({ project, projectName, workflows, disabled, onClose, ...resources }: ProjectRolesDialogProps) {
  const messages = useMessages();
  const { common, node, projects: text } = messages;
  const dialog = useRef<HTMLDialogElement>(null);
  const errorId = useId();
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const original = draft?.original;
  const usage = new Map<string, number>();
  for (const workflow of workflows) {
    for (const item of workflow.nodes) {
      if (item.type === 'agent' && 'roleId' in item.data) {
        const { roleId } = item.data;
        usage.set(roleId, (usage.get(roleId) ?? 0) + 1);
      }
    }
  }

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function select(role?: AgentRole) {
    setDraft({
      original: role,
      name: role?.name ?? '',
      settings: createAgentSettingsDraft(role?.data ?? emptyAgentSettings),
    });
    setConfirmDelete(false);
    setError(null);
  }

  async function save() {
    if (!draft?.name.trim() || saving || disabled) return;
    setError(null);
    setSaving(true);
    try {
      const settings = await validateAgentSettingsDraft(draft.settings, draft.original?.data);
      const saved = useWorkflowStore.getState().saveAgentRole(project.id, draft.name, settings, draft.original);
      if (!saved) throw new LocalizedError(({ projects }) => projects.roleSaveConflict);
      select(saved);
    } catch (problem) {
      setError(asError(problem));
    } finally {
      setSaving(false);
    }
  }

  function remove(role: AgentRole) {
    if (saving || disabled) return;
    useWorkflowStore.getState().deleteAgentRole(project.id, role.id);
    setDraft(null);
    setConfirmDelete(false);
    setError(null);
  }

  return (
    <dialog ref={dialog} aria-labelledby="project-roles-title"
      onCancel={(event) => {
        event.preventDefault();
        if (saving) return;
        if (confirmDelete) setConfirmDelete(false);
        else onClose();
      }}
      className="m-auto w-[min(760px,94vw)] max-w-none overflow-hidden rounded-xl border border-slate-200 bg-white p-0 shadow-xl backdrop:bg-slate-900/40">
      <div className="flex max-h-[88vh] flex-col">
        <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 break-words">
            <h2 id="project-roles-title" className="font-semibold text-slate-900">{text.agentRoles}</h2>
            <p className="text-sm text-slate-600">{projectName}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <LanguageSelect />
            <button type="button" onClick={onClose} disabled={saving} aria-label={text.closeAgentRoles} title={text.closeAgentRoles}
              className="rounded-md p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-50">
              <X aria-hidden="true" className="h-5 w-5" />
            </button>
          </div>
        </header>

        <div className="grid min-h-0 grid-rows-[auto_minmax(0,1fr)] sm:grid-cols-[minmax(11rem,1fr)_minmax(0,2.4fr)] sm:grid-rows-[minmax(0,1fr)]">
          <aside className="flex max-h-36 min-h-0 min-w-0 flex-col border-b border-slate-200 sm:max-h-none sm:border-b-0 sm:border-r">
            <div className="shrink-0 p-3">
              <button type="button" disabled={disabled || saving} onClick={() => select()}
                className={button + ' w-full border border-slate-300 text-slate-700 hover:bg-slate-50'}>
                <Plus aria-hidden="true" className="h-4 w-4 shrink-0" /> {text.newAgentRole}
              </button>
            </div>
            <ul className="min-h-0 space-y-1 overflow-y-auto px-3 pb-3">
              {project.agentRoles.map((role) => {
                const active = draft?.original?.id === role.id;
                return (
                  <li key={role.id}>
                    <button type="button" disabled={saving} aria-pressed={active} onClick={() => select(role)}
                      className={'flex w-full items-start gap-2 rounded-md px-2 py-2 text-left ' +
                        (active ? 'bg-blue-50 text-blue-900' : 'text-slate-800 hover:bg-slate-100')}>
                      <ContactRound aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
                      <span className="min-w-0 break-words">
                        <span className="block text-sm font-medium">{role.name}</span>
                        <span className="block text-xs text-slate-600">{text.roleUsage(usage.get(role.id) ?? 0)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          {draft ? (
            <form key={draft.original?.id ?? 'new'} className="flex min-h-0 min-w-0 flex-col"
              onSubmit={(event) => { event.preventDefault(); void save(); }}>
              <div className="min-h-0 flex-1 overflow-y-auto p-5">
                {confirmDelete && original ? (
                  <p className="break-words text-sm leading-6 text-slate-700">{node.removeProjectRoleConfirm(original.name)}</p>
                ) : (
                  <fieldset disabled={disabled || saving} className="min-w-0 space-y-4">
                    <label className="block space-y-1.5 text-sm font-medium text-slate-700">
                      <span>{node.projectRoleName}</span>
                      <input autoFocus required value={draft.name} placeholder={node.projectRoleNamePlaceholder}
                        onChange={(event) => { setDraft({ ...draft, name: event.target.value }); setError(null); }}
                        className="w-full rounded-lg border border-slate-300 px-3 py-2" />
                    </label>
                    <AgentSettingsFields {...resources} draft={draft.settings} schemaErrorId={error ? errorId : undefined}
                      onChange={(settings) => { setDraft({ ...draft, settings }); setError(null); }} />
                  </fieldset>
                )}
              </div>
              {error && <p role="alert" id={errorId} className="break-words px-5 pb-2 text-sm text-red-700">{errorText(error, messages)}</p>}
              <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-5 py-3">
                {confirmDelete && original ? (
                  <>
                    <button type="button" onClick={() => setConfirmDelete(false)} className={button + ' text-slate-700 hover:bg-slate-100'}>{common.back}</button>
                    <button type="button" disabled={disabled} onClick={() => remove(original)}
                      className={button + ' bg-red-700 text-white hover:bg-red-800'}>{common.confirmDelete}</button>
                  </>
                ) : (
                  <>
                    {original && (
                      <div className="mr-auto flex gap-1.5">
                        <button type="button" disabled={disabled || saving} aria-label={text.copyAgentRole} title={text.copyAgentRole}
                          onClick={() => {
                            setDraft({ name: messages.workflows.copyName(draft.name.trim() || original.name), settings: draft.settings });
                            setError(null);
                          }} className={button + ' text-slate-700 hover:bg-slate-100'}>
                          <Copy aria-hidden="true" className="h-4 w-4" />
                        </button>
                        <button type="button" disabled={disabled || saving} aria-label={node.removeProjectRole} title={node.removeProjectRole}
                          onClick={() => { setConfirmDelete(true); setError(null); }} className={button + ' text-red-700 hover:bg-red-50'}>
                          <Trash2 aria-hidden="true" className="h-4 w-4" />
                        </button>
                      </div>
                    )}
                    <button type="button" disabled={saving} onClick={() => { setDraft(null); setError(null); }}
                      className={button + ' text-slate-700 hover:bg-slate-100'}>{common.cancel}</button>
                    <button type="submit" disabled={disabled || saving || !draft.name.trim()}
                      className={button + ' bg-blue-600 text-white hover:bg-blue-700'}>
                      {saving ? node.validating : original ? common.save : common.create}
                    </button>
                  </>
                )}
              </footer>
            </form>
          ) : (
            <p className="p-5 text-sm text-slate-600">{project.agentRoles.length ? text.selectAgentRole : text.emptyAgentRoles}</p>
          )}
        </div>
      </div>
    </dialog>
  );
}
