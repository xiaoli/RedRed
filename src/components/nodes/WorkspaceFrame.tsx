import { useEffect } from 'react';
import { Handle, Position, useUpdateNodeInternals, type Node, type NodeProps } from '@xyflow/react';
import { Workflow } from 'lucide-react';
import type { CanvasFrameData } from '../../lib/workspaceCanvas';

export function WorkspaceFrame({ id, data }: NodeProps<Node<CanvasFrameData>>) {
  const updateNode = useUpdateNodeInternals();
  const { inputs, outputs } = data;
  useEffect(() => {
    if (inputs || outputs) updateNode(id);
  }, [id, inputs, outputs, updateNode]);

  return (
    <div className="workspace-frame" data-active={data.active} data-example={data.example}>
      <button type="button" className="workspace-frame-heading" title={data.name} aria-current={data.active ? 'true' : undefined}>
        <Workflow aria-hidden="true" className="workspace-frame-icon" />
        <span>{data.name}</span>
      </button>
      {(['target', 'source'] as const).map((side) => {
        const ports = (side === 'target' ? inputs : outputs) ?? [];
        return ports.map((port, index) => (
          <Handle
            key={port.id}
            id={port.id}
            type={side}
            position={side === 'target' ? Position.Left : Position.Right}
            title={port.label}
            aria-label={port.label}
            isConnectable={!data.locked}
            style={{ top: (index + 1) / (ports.length + 1) * 100 + '%' }}
            className="workspace-frame-port nodrag"
          />
        ));
      })}
    </div>
  );
}
