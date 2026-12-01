import { useContext } from 'react';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { GitBranch } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import type { ConditionBranch, ConditionNode as ConditionNodeType } from '../../types';
import { CanvasRunBadge, CanvasRunStatus } from '../CanvasRunStatus';

const exits = [
  { id: 'true', left: '25%' },
  { id: 'false', left: '75%' },
] satisfies { id: ConditionBranch; left: string }[];

export function ConditionNode({ id, data, selected }: NodeProps) {
  const { canvas, node: text } = useMessages();
  const node = data as ConditionNodeType['data'];
  const run = useContext(CanvasRunStatus).get(id);
  const rounds = node.maxReviewRounds;
  return (
    <div className={'w-[224px] rounded-lg border-2 bg-white px-3 py-2.5 shadow-sm ' +
      (selected ? 'border-blue-500' : 'border-slate-300')}
    >
      <Handle type="target" position={Position.Top} className="h-3 w-3" />
      <div className="flex items-center gap-2">
        <GitBranch aria-hidden="true" className="h-4 w-4 shrink-0 text-indigo-600" />
        <div className="min-w-0 flex-1 break-words text-sm font-semibold text-slate-900">{node.label || canvas.types.condition}</div>
        <CanvasRunBadge id={id} />
      </div>
      <p className="mt-1 truncate font-mono text-xs text-slate-600" title={node.field}>{node.field || text.noField}</p>
      {rounds !== undefined && <p className="mt-1 text-xs text-slate-600">{text.reviewRoundLimit(rounds)}</p>}
      {run?.error && <p className="mt-2 break-words text-xs text-red-800">{run.error}</p>}
      <div className="mt-2 grid grid-cols-2 border-t border-slate-200 pt-1.5 text-center text-xs font-medium">
        {exits.map(({ id: branch, left }) => {
          const isFeedback = rounds !== undefined && branch === 'false';
          const label = isFeedback ? canvas.revise : canvas.branches[branch];
          const active = run?.selectedBranch === branch;
          return (
            <span key={branch} className={isFeedback ? 'text-amber-800' : active ? 'text-blue-700' : 'text-slate-600'}>
              {label}
              <Handle
                id={branch}
                type="source"
                position={Position.Bottom}
                aria-label={label}
                className="h-3 w-3"
                style={{ left, background: isFeedback ? '#b45309' : active ? '#2563eb' : undefined }}
              />
            </span>
          );
        })}
      </div>
    </div>
  );
}
