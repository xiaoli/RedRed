import { useEffect, useRef, useState } from 'react';
import { Trash2, X } from 'lucide-react';
import { deleteWorkflowRun, getWorkflowRun, listWorkflowRuns } from '../lib/api';
import type { WorkflowRun, WorkflowRunHistory } from '../types';
import { RunStatusBadge } from './RunStatusBadge';
import { WorkflowRunResults } from './WorkflowRunResults';

const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });

function RunDetail({ id, liveRun }: { id: string; liveRun: WorkflowRun | null }) {
  const [saved, setSaved] = useState<WorkflowRun | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (liveRun) return;
    let current = true;
    void getWorkflowRun(id).then(
      (result) => { if (current) setSaved(result); },
      (problem) => { if (current) setError('无法读取这次运行。' + String(problem)); },
    );
    return () => { current = false; };
  }, [id, liveRun]);

  const run = liveRun ?? saved;
  if (run) {
    return (
      <div className="space-y-4">
        <header>
          <h3 className="break-words font-semibold text-slate-900">{run.workflowName}</h3>
          <p className="mt-1 text-xs text-slate-600">{dateFormat.format(run.startedAt)}</p>
        </header>
        <WorkflowRunResults key={run.id} run={run} />
      </div>
    );
  }
  return error
    ? <p role="alert" className="break-words text-sm text-red-800">{error}</p>
    : <p role="status" className="text-sm text-slate-600">正在读取运行详情…</p>;
}

export function WorkflowHistoryDialog({ liveRun, onClose }: { liveRun: WorkflowRun | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState<WorkflowRunHistory | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (deleting) return;
    let current = true;
    void listWorkflowRuns().then(
      (result) => {
        if (!current) return;
        setListError(null);
        setHistory(result);
      },
      (problem) => { if (current) setListError('无法读取运行记录。' + String(problem)); },
    );
    return () => { current = false; };
  }, [deleting, liveRun?.id, liveRun?.status]);

  const selected = history?.runs.find((run) => run.id === selectedId) ?? history?.runs[0];
  const id = selected?.id;
  const selectedLiveRun = liveRun?.id === id ? liveRun : null;
  const running = (selectedLiveRun?.status ?? selected?.status) === 'running';

  async function remove() {
    if (!id || running || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteWorkflowRun(id);
      setHistory((current) => current && ({ ...current, runs: current.runs.filter((run) => run.id !== id) }));
      setSelectedId(null);
      setConfirmDelete(false);
    } catch (problem) {
      setDeleteError('无法删除这次运行。' + String(problem));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="workflow-history-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      className="m-auto h-[min(720px,86vh)] w-[min(920px,94vw)] max-w-none overflow-hidden rounded-xl border border-slate-200 bg-white p-0 text-slate-900 shadow-xl backdrop:bg-slate-900/45"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <h2 id="workflow-history-title" className="font-semibold">运行历史</h2>
          <button type="button" onClick={onClose} aria-label="关闭运行历史" className="rounded p-1 text-slate-600 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </header>
        {(listError || deleteError) && <p role="alert" className="break-words px-5 py-4 text-sm text-red-800">{listError ?? deleteError}</p>}
        {!history && !listError && <p role="status" className="px-5 py-4 text-sm text-slate-600">正在读取运行历史…</p>}
        {!!history?.unreadable && (
          <p role="status" className="border-b border-amber-100 bg-amber-50 px-5 py-2 text-sm text-amber-900">
            {history.unreadable} 条运行记录无法读取。
          </p>
        )}
        {history?.runs.length === 0 && <p className="px-5 py-4 text-sm text-slate-600">还没有运行记录。</p>}
        {!!history?.runs.length && (
          <div className="flex min-h-0 flex-1">
            <ul aria-label="运行记录" className="w-64 shrink-0 space-y-1 overflow-y-auto border-r border-slate-200 bg-slate-50 p-3">
              {history.runs.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={id === item.id}
                    onClick={() => { setSelectedId(item.id); setConfirmDelete(false); setDeleteError(null); }}
                    disabled={deleting}
                    className={'block w-full rounded-lg border px-3 py-2.5 text-left ' + (id === item.id
                      ? 'border-blue-200 bg-white shadow-sm' : 'border-transparent hover:bg-slate-100')}
                  >
                    <span className="block break-words text-sm font-medium">{item.workflowName}</span>
                    <span className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5">
                      <span className="text-xs text-slate-600">{dateFormat.format(item.startedAt)}</span>
                      <RunStatusBadge status={liveRun?.id === item.id ? liveRun.status : item.status} />
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="min-h-0 flex-1 overflow-y-auto p-5">
                {id && <RunDetail key={id} id={id} liveRun={selectedLiveRun} />}
              </div>
              {id && !running && (
                <footer className="flex items-center justify-end gap-3 border-t border-slate-200 px-5 py-3">
                  {confirmDelete ? (
                    <>
                      <p className="mr-auto text-sm text-slate-600">删除这次本地记录？</p>
                      <button type="button" onClick={() => setConfirmDelete(false)} disabled={deleting} className="text-sm text-slate-600 hover:text-slate-900">返回</button>
                      <button type="button" onClick={() => void remove()} disabled={deleting} className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700 disabled:opacity-50">确认删除</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirmDelete(true)} className="flex items-center gap-1.5 text-sm text-red-700 hover:text-red-900">
                      <Trash2 className="h-4 w-4" /> 删除记录
                    </button>
                  )}
                </footer>
              )}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
