import { useState } from 'react';
import { ChevronRight, Download, RotateCcw } from 'lucide-react';
import { exportTextFile, type TextFileExtension } from '../lib/api';
import { asError, errorText, useListFormatter, useMessages } from '../lib/i18n';
import type { WorkflowNodeAttempt, WorkflowNodeRun, WorkflowRun } from '../types';
import { safeFileName, workflowRunMarkdown } from '../lib/workflowRunExport';
import { AgentResultView } from './AgentResultView';
import { RunStatusBadge, nodeDisplayStatus } from './RunStatusBadge';

function AttemptBadges({ attempt, showRound = true }: {
  attempt: WorkflowNodeAttempt & Pick<WorkflowNodeRun, 'branchSkipped' | 'reused'>;
  showRound?: boolean;
}) {
  const { run, canvas } = useMessages();
  const { reviewRound, selectedBranch } = attempt;
  const branch = selectedBranch === 'false' && reviewRound ? canvas.revise : selectedBranch && canvas.branches[selectedBranch];
  return (
    <span className="flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs">
      {showRound && reviewRound !== undefined && <span className="text-slate-600">{run.reviewRound(reviewRound)}</span>}
      {branch && <span className="text-blue-700">{run.branch(branch)}</span>}
      <RunStatusBadge status={nodeDisplayStatus(attempt)} />
    </span>
  );
}

export type ResumeRun = (run: WorkflowRun, toolsConfirmed: boolean) => Promise<void>;

function ResumeControls({ run, onResume }: { run: WorkflowRun; onResume: ResumeRun }) {
  const messages = useMessages();
  const list = useListFormatter();
  const [confirming, setConfirming] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [problem, setProblem] = useState<Error | null>(null);
  const tools = run.resume?.toolNodes ?? [];
  const { run: text, common } = messages;

  async function resume() {
    if (resuming) return;
    if (tools.length && !confirming) {
      setConfirming(true);
      return;
    }
    setResuming(true);
    setProblem(null);
    try {
      await onResume(run, confirming);
      setConfirming(false);
    } catch (error) {
      setProblem(asError(error));
    } finally {
      setResuming(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-xs text-slate-600">{text.resumeHelp}</p>
      {confirming && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-950">{text.resumeTools(list.format(tools))}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={resuming} onClick={() => void resume()} className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
          <RotateCcw aria-hidden="true" className="h-4 w-4" />
          {resuming ? text.resuming : confirming ? text.confirmResume : text.resume}
        </button>
        {confirming && <button type="button" disabled={resuming} onClick={() => setConfirming(false)} className="rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-100">{common.back}</button>}
      </div>
      {problem && <p role="alert" className="break-words text-sm text-red-800">{text.resumeError(errorText(problem, messages))}</p>}
    </div>
  );
}

export function WorkflowRunResults({ run, onResume, fileBusy, onFileBusyChange }: {
  run: WorkflowRun;
  onResume: ResumeRun;
  fileBusy: boolean;
  onFileBusyChange: (busy: boolean) => void;
}) {
  const messages = useMessages();
  const { run: text, files } = messages;
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<Error | null>(null);
  const complete = run.nodes.filter((node) => node.status === 'completed').length;
  const skipped = run.nodes.filter((node) => nodeDisplayStatus(node) === 'skipped').length;
  const hasOutput = run.nodes.some((node) => node.nodeType === 'output' && node.result);
  const fallback = run.status !== 'running' && !hasOutput
    ? run.nodes.filter((node) => node.result).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0]?.id
    : undefined;

  async function saveFile(content: string, extension: TextFileExtension, fileName: string, title: string) {
    if (saving || fileBusy) return;
    setSaving(true);
    setSaved(false);
    setSaveError(null);
    onFileBusyChange(true);
    try {
      setSaved(await exportTextFile(content, extension, fileName, title));
    } catch (problem) {
      setSaveError(asError(problem));
    } finally {
      setSaving(false);
      onFileBusyChange(false);
    }
  }

  function saveNodeResult(node: WorkflowNodeRun, result: NonNullable<WorkflowNodeRun['result']>, attemptName?: string) {
    const extension = result.jsonOutput ? 'json' : 'txt';
    const content = result.jsonOutput ? JSON.stringify(result, null, 2) : result.output;
    const attemptSuffix = attemptName ? `-${safeFileName(attemptName)}` : '';
    const fileName = `${safeFileName(run.workflowName)}-${safeFileName(node.label)}${attemptSuffix}.${extension}`;
    void saveFile(content, extension, fileName, files.saveOutputTitle);
  }

  function exportResultButton(onClick: () => void) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={fileBusy || saving}
        className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50"
      >
        <Download aria-hidden="true" className="h-3.5 w-3.5" /> {files.saveNodeResult}
      </button>
    );
  }

  return (
    <section aria-label={text.results} className="space-y-3">
      <div className="flex items-center justify-between gap-3" role="status">
        <RunStatusBadge status={run.status} />
        <span className="text-right text-xs tabular-nums text-slate-600">
          {text.progressCount(complete, run.nodes.length, skipped)}
        </span>
      </div>
      <progress value={complete + skipped} max={run.nodes.length || 1} aria-label={text.progress} className="h-1.5 w-full overflow-hidden rounded-full accent-blue-600" />
      {run.error && <p role="alert" className="break-words rounded-lg bg-red-50 p-3 text-sm text-red-800">{run.error}</p>}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void saveFile(workflowRunMarkdown(run), 'md', `${safeFileName(run.workflowName)}-run.md`, files.saveRunTitle)}
          disabled={fileBusy || saving}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <Download aria-hidden="true" className="h-3.5 w-3.5" /> {files.saveRunMarkdown}
        </button>
        <button
          type="button"
          onClick={() => void saveFile(JSON.stringify(run, null, 2), 'json', `${safeFileName(run.workflowName)}-run.json`, files.saveRunTitle)}
          disabled={fileBusy || saving}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          <Download aria-hidden="true" className="h-3.5 w-3.5" /> {files.saveRunJson}
        </button>
      </div>
      {saved && <p role="status" className="text-xs text-emerald-700">{files.saved}</p>}
      {saveError && <p role="alert" className="break-words text-sm text-red-800">{files.saveError(errorText(saveError, messages))}</p>}
      {run.resume && <ResumeControls key={run.resume.attempt} run={run} onResume={onResume} />}
      <ol className="space-y-2">
        {run.nodes.map((node) => (
          <li key={node.id} className="rounded-lg border border-slate-200 bg-white">
            {node.result || !!node.previousAttempts?.length ? (
              <details open={node.nodeType === 'output' || node.id === fallback} className="group">
                <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium text-slate-800 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
                  <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-slate-500 group-open:rotate-90" />
                  <span className="min-w-0 flex-1 break-words">{node.label}</span>
                  <AttemptBadges attempt={node} />
                </summary>
                <div className="space-y-2 px-3 pb-3">
                  {node.result && <div className="flex justify-end">{exportResultButton(() => saveNodeResult(node, node.result!))}</div>}
                  {node.result && <AgentResultView result={node.result} />}
                  {node.error && node.error !== run.error && <p className="break-words text-sm text-red-800">{node.error}</p>}
                  {node.previousAttempts?.map((attempt, index) => {
                    const attemptName = attempt.reviewRound === undefined
                      ? `attempt-${index + 1}`
                      : `review-round-${attempt.reviewRound}`;
                    return (
                      <details key={index} className="group/attempt rounded-md border border-slate-200">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-2 text-xs font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
                          <span className="flex items-center gap-1.5">
                            <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-slate-500 group-open/attempt:rotate-90" />
                            {attempt.reviewRound === undefined ? text.attempt(index + 1) : text.reviewRound(attempt.reviewRound)}
                          </span>
                          <AttemptBadges attempt={attempt} showRound={false} />
                        </summary>
                        {attempt.result && (
                          <div className="space-y-1 px-2 pb-2">
                            <div className="flex justify-end">{exportResultButton(() => saveNodeResult(node, attempt.result!, attemptName))}</div>
                            <AgentResultView result={attempt.result} />
                          </div>
                        )}
                        {attempt.error && <p className="break-words px-2 pb-2 text-sm text-red-800">{attempt.error}</p>}
                      </details>
                    );
                  })}
                </div>
              </details>
            ) : (
              <div className="space-y-2 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2 text-sm font-medium text-slate-800">
                  <span className="min-w-0 break-words">{node.label}</span>
                  <AttemptBadges attempt={node} />
                </div>
                {node.error && <p role="alert" className="break-words text-sm text-red-800">{node.error}</p>}
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
