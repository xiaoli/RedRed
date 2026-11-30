import { BaseEdge, getSmoothStepPath, useInternalNode, type EdgeProps } from '@xyflow/react';

export function WorkflowHandoffEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style }: EdgeProps) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  const bottom = Math.max(
    sourceNode ? sourceNode.internals.positionAbsolute.y + (sourceNode.height ?? 0) : sourceY,
    targetNode ? targetNode.internals.positionAbsolute.y + (targetNode.height ?? 0) : targetY,
  );
  const [path] = getSmoothStepPath({
    sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
    centerY: sourceX > targetX ? bottom + 16 : undefined,
    offset: 12, borderRadius: 8,
  });
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />;
}
