import { Handle, Position, type NodeProps } from '@xyflow/react';
import { Bot } from 'lucide-react';
import type { AgentNodeData } from '../../types';
import { CanvasRunBadge } from '../CanvasRunStatus';

export function AgentNode({ id, data, selected }: NodeProps) {
  const node = data as AgentNodeData;
  return (
    <div
      className={`px-4 py-3 shadow-lg rounded-lg bg-white border-2 min-w-[200px] ${
        selected ? 'border-blue-500' : 'border-gray-300'
      }`}
    >
      <Handle type="target" position={Position.Top} className="w-3 h-3" />

      <div className="mb-2 flex items-center gap-2">
        <Bot className="h-5 w-5 shrink-0 text-blue-600" />
        <div className="max-w-52 break-words text-sm font-semibold">{node.label || 'Agent'}</div>
        <CanvasRunBadge id={id} />
      </div>

      <div className="text-xs text-gray-600 space-y-1">
        <div className="font-medium">{node.role || '未设置角色'}</div>
        <div className="text-gray-500">{node.modelId || '未选择模型'}</div>
        {!!node.pluginIds?.length && <div>{node.pluginIds.length} 个插件</div>}
      </div>

      <Handle type="source" position={Position.Bottom} className="w-3 h-3" />
    </div>
  );
}
