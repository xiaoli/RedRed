import { useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { FileText, Plus, Trash2, X } from 'lucide-react';
import type { useKnowledgeDocuments } from '../hooks/useKnowledgeDocuments';
import { asError, errorText, useMessages } from '../lib/i18n';
import { deleteKnowledgeDocument, importKnowledgeDocument, readKnowledgeDocument, shareKnowledgeDocument } from '../lib/knowledge';

interface ProjectKnowledgeDialogProps {
  projectId: string;
  projects: { id: string; name: string }[];
  library: ReturnType<typeof useKnowledgeDocuments>;
  savingProject: boolean;
  onClose: () => void;
}

const button = 'inline-flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium disabled:opacity-50';

export function ProjectKnowledgeDialog({ projectId, projects, library, savingProject, onClose }: ProjectKnowledgeDialogProps) {
  const messages = useMessages();
  const { knowledge: text, common } = messages;
  const dialog = useRef<HTMLDialogElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; content: string | null; error: Error | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [mutationError, setMutationError] = useState<Error | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { documents, error, refresh } = library;
  const selected = documents?.find(({ id }) => id === selectedId);
  const visibleId = selected?.id;
  const selectedPreview = preview?.id === visibleId ? preview : null;
  const otherProjects = projects.filter(({ id }) => id !== projectId);
  const owned = selected?.ownerProjectId === projectId;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (!visibleId) return;
    let current = true;
    void readKnowledgeDocument(projectId, visibleId).then(
      (content) => { if (current) setPreview({ id: visibleId, content, error: null }); },
      (problem: unknown) => { if (current) setPreview({ id: visibleId, content: null, error: asError(problem) }); },
    );
    return () => { current = false; };
  }, [projectId, visibleId]);

  async function change(action: () => Promise<void>) {
    setBusy(true);
    setMutationError(null);
    try {
      await action();
      await refresh();
    } catch (problem) {
      setMutationError(asError(problem));
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  function select(id: string | null) {
    if (id !== selectedId) setPreview(null);
    setSelectedId(id);
    setConfirmDelete(false);
  }

  const actionDisabled = busy || savingProject;

  return (
    <dialog ref={dialog} aria-labelledby="knowledge-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[min(850px,92vw)] max-w-none overflow-hidden rounded-xl border border-slate-200 bg-white p-0 shadow-xl backdrop:bg-slate-900/40">
      <header className="flex items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
        <div className="min-w-0">
          <h2 id="knowledge-dialog-title" className="font-semibold text-slate-900">{text.title}</h2>
          <p className="break-words text-sm text-slate-600">{projects.find(({ id }) => id === projectId)?.name}</p>
        </div>
        <button type="button" onClick={onClose} disabled={busy} aria-label={text.close} className="rounded-md p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-50">
          <X aria-hidden="true" className="h-5 w-5" />
        </button>
      </header>
      {!isTauri() ? <p className="p-5 text-sm text-slate-700">{text.desktopRequired}</p> : (
        <div className="grid max-h-[70vh] grid-cols-[minmax(12rem,1fr)_minmax(0,2fr)] divide-x divide-slate-200 overflow-hidden">
          <div className="space-y-4 overflow-y-auto p-4">
            <div>
              <button type="button" disabled={actionDisabled} onClick={() => void change(async () => {
                const id = await importKnowledgeDocument(projectId);
                if (id) select(id);
              })} className={button + ' bg-blue-600 text-white hover:bg-blue-700'}>
                <Plus aria-hidden="true" className="h-4 w-4" /> {text.importFile}
              </button>
              <p className="mt-2 text-xs text-slate-500">{text.importHint}</p>
            </div>
            {error && <div className="space-y-1">
              <p role="alert" className="break-words text-sm text-red-700">{errorText(error, messages)}</p>
              <button type="button" onClick={() => void refresh()} className="text-sm font-medium text-blue-700 underline">{common.retry}</button>
            </div>}
            {!documents && !error && <p role="status" className="text-sm text-slate-500">{text.loading}</p>}
            {documents?.length === 0 && <p className="text-sm text-slate-500">{text.empty}</p>}
            <ul className="space-y-1">
              {documents?.map((doc) => (
                <li key={doc.id}>
                  <button type="button" disabled={busy} aria-pressed={doc.id === visibleId} onClick={() => select(doc.id)}
                    className={'flex w-full items-start gap-2 rounded-md px-2 py-2 text-left text-sm ' + (doc.id === visibleId
                      ? 'bg-blue-50 text-blue-900' : 'text-slate-700 hover:bg-slate-100')}>
                    <FileText aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="min-w-0 break-words">
                      <span className="block font-medium">{doc.name}</span>
                      {doc.ownerProjectId !== projectId && <span className="block text-xs text-slate-600">
                        {text.fromProject(projects.find(({ id }) => id === doc.ownerProjectId)?.name ?? doc.ownerProjectId)}
                      </span>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="min-h-56 space-y-4 overflow-y-auto p-5">
            {mutationError && <p role="alert" className="break-words text-sm text-red-700">{errorText(mutationError, messages)}</p>}
            {selected ? (
              <>
                <h3 className="break-words font-semibold text-slate-900">{selected.name}</h3>
                {selectedPreview?.error && <p role="alert" className="text-sm text-red-700">{errorText(selectedPreview.error, messages)}</p>}
                {!selectedPreview && <p role="status" className="text-sm text-slate-500">{text.loading}</p>}
                {selectedPreview?.content && <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800">{selectedPreview.content}</pre>}
                {owned && <>
                  {otherProjects.length > 0 && <fieldset disabled={actionDisabled} className="space-y-2">
                    <legend className="mb-1 text-sm font-semibold text-slate-800">{text.shareWith}</legend>
                    {otherProjects.map(({ id, name }) => (
                      <label key={id} className="flex items-start gap-2 break-words text-sm text-slate-700">
                        <input type="checkbox" className="mt-1 accent-blue-600" checked={selected.sharedWith.includes(id)} onChange={(event) => {
                          const enabled = event.target.checked;
                          void change(() => shareKnowledgeDocument(projectId, selected.id, id, enabled));
                        }} />
                        <span className="min-w-0">{name}</span>
                      </label>
                    ))}
                  </fieldset>}
                  {confirmDelete ? (
                    <div className="space-y-2 border-t border-slate-200 pt-3">
                      <p className="text-sm text-slate-700">{text.deleteHint}</p>
                      <div className="flex flex-wrap gap-2">
                        <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)} className={button + ' text-slate-700 hover:bg-slate-100'}>{common.back}</button>
                        <button type="button" disabled={actionDisabled} onClick={() => void change(async () => {
                          await deleteKnowledgeDocument(projectId, selected.id);
                          select(null);
                        })} className={button + ' bg-red-600 text-white hover:bg-red-700'}>{common.confirmDelete}</button>
                      </div>
                    </div>
                  ) : (
                    <button type="button" disabled={actionDisabled} onClick={() => setConfirmDelete(true)} className={button + ' text-red-700 hover:bg-red-50'}>
                      <Trash2 aria-hidden="true" className="h-4 w-4" /> {text.remove}
                    </button>
                  )}
                </>}
              </>
            ) : !!documents?.length && <p className="text-sm text-slate-500">{text.selectDocument}</p>}
          </div>
        </div>
      )}
    </dialog>
  );
}
