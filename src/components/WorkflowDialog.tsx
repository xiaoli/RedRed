import { useEffect, useRef, useState } from 'react';
import { Copy, Trash2, X } from 'lucide-react';
import { useMessages } from '../lib/i18n';
import { LanguageSelect } from './LanguageSelect';

interface WorkflowDialogProps {
  mode: 'workflow' | 'project';
  initialName?: string;
  projectPicker?: { id: string; choices: { id: string; name: string }[] };
  onClose: () => void;
  onSave: (name: string, projectId: string) => void;
  onCopy?: () => void;
  onDelete?: () => void;
}

const button = 'inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium';

export function WorkflowDialog({ mode, initialName, projectPicker, onClose, onSave, onCopy, onDelete }: WorkflowDialogProps) {
  const { common, projects, workflows } = useMessages();
  const text = mode === 'project' ? projects : workflows;
  const editing = initialName !== undefined;
  const dialog = useRef<HTMLDialogElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(initialName ?? '');
  const [projectId, setProjectId] = useState(projectPicker?.id ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const changed = name.trim() !== initialName || (projectPicker && projectId !== projectPicker.id);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    nameField.current?.select();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="manage-workflow-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto w-[min(440px,90vw)] max-w-none rounded-lg border border-gray-200 bg-white p-0 shadow-xl backdrop:bg-gray-900/40"
    >
      <header className="flex items-center justify-between gap-3 border-b border-gray-200 px-5 py-4">
        <h2 id="manage-workflow-title" className="font-semibold text-gray-900">
          {confirmDelete ? text.deleteHeading : editing ? text.manage : text.new}
        </h2>
        <div className="flex items-center gap-2">
          <LanguageSelect />
          <button type="button" aria-label={text.closeDialog} onClick={onClose} className="rounded-md p-1 text-gray-600 hover:bg-gray-100">
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>
      {confirmDelete ? (
        <div className="space-y-5 p-5">
          <p className="break-words text-sm text-gray-700">{text.deleteName(initialName ?? '')}</p>
          <footer className="flex justify-end gap-2">
            <button type="button" onClick={() => setConfirmDelete(false)} className={button + ' text-gray-700 hover:bg-gray-100'}>{common.back}</button>
            <button type="button" onClick={onDelete} className={button + ' bg-red-600 text-white hover:bg-red-700'}>{common.confirmDelete}</button>
          </footer>
        </div>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); if (name.trim() && changed) onSave(name, projectId); }} className="space-y-5 p-5">
          <label className="block space-y-1.5 text-sm font-medium text-gray-700">
            <span>{text.name}</span>
            <input ref={nameField} value={name} onChange={(event) => setName(event.target.value)} required placeholder={text.namePlaceholder} className="w-full rounded-md border border-gray-300 px-3 py-2" />
          </label>
          {projectPicker && (
            <label className="block space-y-1.5 text-sm font-medium text-gray-700">
              <span>{workflows.project}</span>
              <select aria-label={workflows.project} value={projectId} onChange={(event) => setProjectId(event.target.value)} className="w-full rounded-md border border-gray-300 bg-white px-3 py-2">
                {projectPicker.choices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
          <footer className="flex flex-wrap items-center gap-1.5">
            {onCopy && (
              <button type="button" onClick={onCopy} className={button + ' text-gray-700 hover:bg-gray-100'}>
                <Copy className="h-4 w-4" /> {common.copy}
              </button>
            )}
            {onDelete && (
              <button type="button" onClick={() => setConfirmDelete(true)} className={button + ' text-red-700 hover:bg-red-50'}>
                <Trash2 className="h-4 w-4" /> {common.delete}
              </button>
            )}
            <button type="submit" disabled={!name.trim() || !changed} className={button + ' ml-auto bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50'}>
              {editing ? projectPicker ? common.save : common.rename : common.create}
            </button>
          </footer>
        </form>
      )}
    </dialog>
  );
}
