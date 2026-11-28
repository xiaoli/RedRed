import {
  AlertCircle, CheckCircle2, Circle, CircleMinus, CircleStop, Loader2, SkipForward,
} from 'lucide-react';
import type { NodeStatus } from '../types';

const statuses = {
  waiting: { label: '等待中', Icon: Circle, color: 'bg-slate-100 text-slate-600' },
  running: { label: '运行中', Icon: Loader2, color: 'bg-blue-50 text-blue-700' },
  completed: { label: '已完成', Icon: CheckCircle2, color: 'bg-emerald-50 text-emerald-700' },
  failed: { label: '失败', Icon: AlertCircle, color: 'bg-red-50 text-red-700' },
  cancelled: { label: '已取消', Icon: CircleStop, color: 'bg-amber-50 text-amber-800' },
  skipped: { label: '已跳过', Icon: SkipForward, color: 'bg-slate-100 text-slate-600' },
  interrupted: { label: '已中断', Icon: CircleMinus, color: 'bg-amber-50 text-amber-800' },
};

export function RunStatusBadge({ status }: { status: NodeStatus }) {
  const { label, Icon, color } = statuses[status];
  return (
    <span className={'inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium ' + color}>
      <Icon aria-hidden="true" className={status === 'running' ? 'h-3.5 w-3.5 animate-spin motion-reduce:animate-none' : 'h-3.5 w-3.5'} />
      {label}
    </span>
  );
}
