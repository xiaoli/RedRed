import {
  AlertCircle, CheckCircle2, Circle, CircleMinus, CircleStop, Loader2, SkipForward,
} from 'lucide-react';
import { useMessages } from '../lib/i18n';
import type { NodeStatus, WorkflowNodeRun } from '../types';

const statuses = {
  waiting: { Icon: Circle, color: 'bg-slate-100 text-slate-600' },
  running: { Icon: Loader2, color: 'bg-blue-50 text-blue-700' },
  completed: { Icon: CheckCircle2, color: 'bg-emerald-50 text-emerald-700' },
  failed: { Icon: AlertCircle, color: 'bg-red-50 text-red-700' },
  cancelled: { Icon: CircleStop, color: 'bg-amber-50 text-amber-800' },
  skipped: { Icon: SkipForward, color: 'bg-slate-100 text-slate-600' },
  interrupted: { Icon: CircleMinus, color: 'bg-amber-50 text-amber-800' },
  notRun: { Icon: Circle, color: 'bg-slate-100 text-slate-600' },
  reused: { Icon: CheckCircle2, color: 'bg-emerald-50 text-emerald-700' },
};

export function nodeDisplayStatus(node: Pick<WorkflowNodeRun, 'status' | 'branchSkipped' | 'reused'>) {
  if (node.status === 'completed' && node.reused) return 'reused';
  if (node.status === 'skipped' && node.branchSkipped === false) return 'notRun';
  return node.status;
}

export function RunStatusBadge({ status }: { status: NodeStatus | 'notRun' | 'reused' }) {
  const { run } = useMessages();
  const { Icon, color } = statuses[status];
  return (
    <span className={'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium ' + color}>
      <Icon aria-hidden="true" className={status === 'running' ? 'h-3.5 w-3.5 animate-spin motion-reduce:animate-none' : 'h-3.5 w-3.5'} />
      {run.status[status]}
    </span>
  );
}
