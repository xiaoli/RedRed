import { ChevronRight } from 'lucide-react';
import { useMessages } from '../lib/i18n';
import type { WorkflowNodeAttempt, WorkflowRun } from '../types';
import { AgentResultView } from './AgentResultView';
import { RunStatusBadge } from './RunStatusBadge';

function AttemptBadges({ attempt, showRound = true }: { attempt: WorkflowNodeAttempt; showRound?: boolean }) {
  const { run, canvas } = useMessages();
  const { reviewRound, selectedBranch, status } = attempt;
  const branch = selectedBranch === 'false' && reviewRound ? canvas.revise : selectedBranch && canvas.branches[selectedBranch];
  return (
    <span className="flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs">
      {showRound && reviewRound !== undefined && <span className="text-slate-600">{run.reviewRound(reviewRound)}</span>}
      {branch && <span className="text-blue-700">{run.branch(branch)}</span>}
      <RunStatusBadge status={status} />
    </span>
  );
}

export function WorkflowRunResults({ run }: { run: WorkflowRun }) {
  const { run: text } = useMessages();
  const complete = run.nodes.filter((node) => node.status === 'completed').length;
  const skipped = run.nodes.filter((node) => node.status === 'skipped').length;
  const hasOutput = run.nodes.some((node) => node.nodeType === 'output' && node.result);
  const fallback = run.status !== 'running' && !hasOutput
    ? run.nodes.filter((node) => node.result).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))[0]?.id
    : undefined;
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
                  {node.result && <AgentResultView result={node.result} />}
                  {node.error && node.error !== run.error && <p className="break-words text-sm text-red-800">{node.error}</p>}
                  {node.previousAttempts?.map((attempt) => (
                    <details key={attempt.reviewRound} className="group/attempt rounded-md border border-slate-200">
                      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 p-2 text-xs font-medium text-slate-700 [&::-webkit-details-marker]:hidden">
                        <span className="flex items-center gap-1.5">
                          <ChevronRight aria-hidden="true" className="h-3.5 w-3.5 text-slate-500 group-open/attempt:rotate-90" />
                          {text.reviewRound(attempt.reviewRound)}
                        </span>
                        <AttemptBadges attempt={attempt} showRound={false} />
                      </summary>
                      {attempt.result && <div className="px-2 pb-2"><AgentResultView result={attempt.result} /></div>}
                    </details>
                  ))}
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
