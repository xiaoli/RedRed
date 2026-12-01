import { BaseEdge, getSmoothStepPath, useInternalNode, type EdgeProps } from '@xyflow/react';

export function ReviewFeedbackEdge({ id, source, target, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, markerEnd, style }: EdgeProps) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);
  const sourceRight = sourceNode ? sourceNode.internals.positionAbsolute.x + (sourceNode.measured.width ?? 0) : sourceX;
  const targetRight = targetNode ? targetNode.internals.positionAbsolute.x + (targetNode.measured.width ?? 0) : targetX;
  const [path] = getSmoothStepPath({
    sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition,
    centerX: Math.max(sourceRight, targetRight) + 17,
    offset: 18,
    borderRadius: 8,
  });
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />;
}
