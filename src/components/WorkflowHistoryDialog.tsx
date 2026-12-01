import { useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Square, Trash2, X } from 'lucide-react';
import { cancelWorkflow, deleteWorkflowRun, getWorkflowRun, isElixirRunId, listWorkflowRuns } from '../lib/api';
import { asError, errorText, useLocaleStore, useMessages, type Locale } from '../lib/i18n';
import type { WorkflowRun, WorkflowRunHistory } from '../types';
import { LanguageSelect } from './LanguageSelect';
import { RunStatusBadge } from './RunStatusBadge';
import { WorkflowRunResults } from './WorkflowRunResults';

const dateFormats: Record<Locale, Intl.DateTimeFormat> = {
  en: new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'medium' }),
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' }),
};

function RunDetail({ id, liveRun }: { id: string; liveRun: WorkflowRun | null }) {
  const messages = useMessages();
  const dateFormat = useLocaleStore((state) => dateFormats[state.locale]);
  const [saved, setSaved] = useState<WorkflowRun | null>(null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    if (liveRun) return;
    let current = true;
    let timer: number | undefined;
    async function read() {
      let stillRunning = false;
      try {
        const result = await getWorkflowRun(id);
        if (!current) return;
        setSaved(result);
        setError(null);
        stillRunning = result.status === 'running';
      } catch (problem) {
        if (!current) return;
        setError(asError(problem));
        stillRunning = isElixirRunId(id);
      }
      if (stillRunning) timer = window.setTimeout(() => void read(), 750);
    }
    void read();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [id, liveRun]);

  const run = liveRun ?? saved;
  if (run) {
    return (
      <div className="space-y-4">
        <header>
          <h3 className="break-words font-semibold text-slate-900">{run.workflowName}</h3>
          <p className="mt-1 text-xs text-slate-600">{dateFormat.format(run.startedAt)}</p>
          <p className="mt-1 text-xs text-slate-600">
            {run.trigger?.type === 'schedule'
              ? messages.history.scheduledFor(dateFormat.format(run.trigger.scheduledAt))
              : messages.history.manualTrigger}
          </p>
        </header>
        {error && !liveRun && <p role="alert" className="text-sm text-red-800">{messages.history.detailError(errorText(error, messages))}</p>}
        <WorkflowRunResults key={run.id} run={run} />
      </div>
    );
  }
  return error
    ? <p role="alert" className="break-words text-sm text-red-800">{messages.history.detailError(errorText(error, messages))}</p>
    : <p role="status" className="text-sm text-slate-600">{messages.history.loadingDetail}</p>;
}

export function WorkflowHistoryDialog({ liveRun, onClose }: { liveRun: WorkflowRun | null; onClose: () => void }) {
  const messages = useMessages();
  const { common, history: text } = messages;
  const dateFormat = useLocaleStore((state) => dateFormats[state.locale]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [history, setHistory] = useState<WorkflowRunHistory | null>(null);
  const [listError, setListError] = useState<Error | null>(null);
  const [deleteError, setDeleteError] = useState<Error | null>(null);
  const [cancelError, setCancelError] = useState<Error | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listen('project-schedule-activity', () => setRefreshKey((value) => value + 1)).then((stop) => {
      if (disposed) stop();
      else unlisten = stop;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (deleting) return;
    let current = true;
    let timer: number | undefined;
    async function read() {
      try {
        const result = await listWorkflowRuns();
        if (!current) return;
        setListError(null);
        setHistory(result);
        if (!result.backgroundUnavailable && !result.runs.some((run) => run.status === 'running')) return;
      } catch (problem) {
        if (!current) return;
        setListError(asError(problem));
        return;
      }
      timer = window.setTimeout(() => void read(), 750);
    }
    void read();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [deleting, liveRun?.id, liveRun?.status, refreshKey]);

  const selected = history?.runs.find((run) => run.id === selectedId) ?? history?.runs[0];
  const id = selected?.id;
  const selectedLiveRun = liveRun?.id === id ? liveRun : null;
  const running = (selectedLiveRun?.status ?? selected?.status) === 'running';

  async function cancelRun() {
    if (!id || !running || cancelling) return;
    setCancelling(true);
    setCancelError(null);
    try {
      await cancelWorkflow(id);
      setRefreshKey((value) => value + 1);
    } catch (problem) {
      setCancelError(asError(problem));
    } finally {
      setCancelling(false);
    }
  }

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
      setDeleteError(asError(problem));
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
          <h2 id="workflow-history-title" className="font-semibold">{text.title}</h2>
          <div className="flex items-center gap-2">
            <LanguageSelect />
            <button type="button" onClick={onClose} aria-label={text.close} className="rounded p-1 text-slate-600 hover:bg-slate-100">
              <X className="h-5 w-5" />
            </button>
          </div>
        </header>
        {(listError || deleteError || cancelError) && <p role="alert" className="break-words px-5 py-4 text-sm text-red-800">
          {listError ? text.listError(errorText(listError, messages)) : deleteError ? text.deleteError(errorText(deleteError, messages)) : cancelError && messages.run.cancelError(errorText(cancelError, messages))}
        </p>}
        {history?.backgroundUnavailable && (
          <p role="status" className="border-b border-amber-100 bg-amber-50 px-5 py-2 text-sm text-amber-900">{text.backgroundUnavailable}</p>
        )}
        {!history && !listError && <p role="status" className="px-5 py-4 text-sm text-slate-600">{text.loading}</p>}
        {!!history?.unreadable && (
          <p role="status" className="border-b border-amber-100 bg-amber-50 px-5 py-2 text-sm text-amber-900">
            {text.unreadable(history.unreadable)}
          </p>
        )}
        {history?.runs.length === 0 && <p className="px-5 py-4 text-sm text-slate-600">{text.empty}</p>}
        {!!history?.runs.length && (
          <div className="flex min-h-0 flex-1">
            <ul aria-label={text.runs} className="w-64 shrink-0 space-y-1 overflow-y-auto border-r border-slate-200 bg-slate-50 p-3">
              {history.runs.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-current={id === item.id}
                    onClick={() => { setSelectedId(item.id); setConfirmDelete(false); setDeleteError(null); setCancelError(null); }}
                    disabled={deleting}
                    className={'block w-full rounded-lg border px-3 py-2.5 text-left ' + (id === item.id
                      ? 'border-blue-200 bg-white shadow-sm' : 'border-transparent hover:bg-slate-100')}
                  >
                    <span className="block break-words text-sm font-medium">{item.workflowName}</span>
                    <span className="mt-1 block text-xs text-slate-600">
                      {item.trigger?.type === 'schedule' ? text.scheduleTrigger : text.manualTrigger}
                    </span>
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
              {id && running && (
                <footer className="flex justify-end border-t border-slate-200 px-5 py-3">
                  <button type="button" onClick={() => void cancelRun()} disabled={cancelling} className="flex items-center gap-1.5 text-sm text-slate-700 hover:text-slate-900 disabled:opacity-50">
                    <Square aria-hidden="true" className="h-4 w-4" /> {cancelling ? messages.run.cancelling : messages.run.cancel}
                  </button>
                </footer>
              )}
              {id && !running && (
                <footer className="flex items-center justify-end gap-3 border-t border-slate-200 px-5 py-3">
                  {confirmDelete ? (
                    <>
                      <p className="mr-auto text-sm text-slate-600">{text.confirmDelete}</p>
                      <button type="button" onClick={() => setConfirmDelete(false)} disabled={deleting} className="text-sm text-slate-600 hover:text-slate-900">{common.back}</button>
                      <button type="button" onClick={() => void remove()} disabled={deleting} className="rounded-md bg-red-600 px-3 py-1.5 text-sm text-white hover:bg-red-700 disabled:opacity-50">{common.confirmDelete}</button>
                    </>
                  ) : (
                    <button type="button" onClick={() => setConfirmDelete(true)} className="flex items-center gap-1.5 text-sm text-red-700 hover:text-red-900">
                      <Trash2 className="h-4 w-4" /> {text.delete}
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
