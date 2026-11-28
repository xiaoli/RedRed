import { Handle, Position, type NodeProps } from '@xyflow/react';
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { CanvasRunBadge } from '../CanvasRunStatus';

export function TextNode({ id, type, data, selected }: NodeProps) {
  const { canvas } = useMessages();
  const isInput = type === 'input';
  const Icon = isInput ? ArrowDownToLine : ArrowUpFromLine;
  const nodeType = isInput ? canvas.types.input : canvas.types.output;
  const label = String(data.label || nodeType);
  const palette = isInput ? 'bg-sky-50 text-sky-800' : 'bg-emerald-50 text-emerald-800';
  const border = isInput
    ? (selected ? 'border-sky-600' : 'border-sky-200')
    : (selected ? 'border-emerald-600' : 'border-emerald-200');
  return (
    <div className={'relative flex min-w-[168px] items-center gap-2.5 rounded-lg border-2 px-3 py-2 shadow-sm ' +
      palette + ' ' + border}
    >
      {isInput ? (
        <Handle type="source" position={Position.Bottom} className="h-3 w-3" />
      ) : (
        <Handle type="target" position={Position.Top} className="h-3 w-3" />
      )}
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      <div className="min-w-0 max-w-52">
        {label !== nodeType && <div className="text-xs font-medium">{nodeType}</div>}
        <div className="break-words text-sm font-semibold text-slate-900">{label}</div>
      </div>
      <CanvasRunBadge id={id} />
    </div>
  );
}
