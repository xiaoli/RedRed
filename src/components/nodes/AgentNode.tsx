import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Bot, ContactRound } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import type { AgentNodeData } from '../../types';
import { CanvasRunBadge } from '../CanvasRunStatus';

export function AgentNode({ id, data, selected }: NodeProps) {
  const { canvas, node: text } = useMessages();
  const node = data as AgentNodeData & { projectRoleName?: string };
  const AgentIcon = node.projectRoleName ? ContactRound : Bot;
  return (
    <div
      className={`px-4 py-3 shadow-lg rounded-lg bg-white border-2 min-w-[200px] ${
        selected ? 'border-blue-500' : 'border-gray-300'
      }`}
    >
      <Handle type="target" position={Position.Top} className="w-3 h-3" />

      <div className="mb-2 flex items-center gap-2">
        <AgentIcon aria-hidden="true" className="h-5 w-5 shrink-0 text-blue-600" />
        <div className="max-w-52 break-words text-sm font-semibold">{node.label || canvas.types.agent}</div>
        <CanvasRunBadge id={id} />
      </div>

      <div className="text-xs text-gray-600 space-y-1">
        {node.projectRoleName && node.projectRoleName !== node.label && (
          <div className="break-words font-medium text-blue-700">{node.projectRoleName}</div>
        )}
        {node.role && node.role !== node.projectRoleName && <div className="font-medium">{node.role}</div>}
        {!node.role && !node.projectRoleName && <div className="font-medium">{text.noRole}</div>}
        <div className="text-gray-500">{node.modelId || text.noModel}</div>
        {!!node.pluginIds?.length && <div>{text.pluginCount(node.pluginIds.length)}</div>}
      </div>

      <Handle type="source" position={Position.Bottom} className="w-3 h-3" />
    </div>
  );
}
