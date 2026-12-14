import { MarkerType, type Edge, type Node, type Rect, type XYPosition } from '@xyflow/react';
import type { Messages } from './i18n';
import type { WorkflowSelection } from './workflowLibrary';
import { isReviewFeedback } from './workflowLinks';
import { canvasNodeId, examplesProjectId, frameId, moveRect, placeFrame, placementKey, workflowBounds, type WorkspaceLayout } from './workspaceLayout';
import type { Workflow, WorkflowNode } from '../types';
import { resolveAgent } from './agentRoles';

type Size = { width: number; height: number };

export type CanvasItem =
  | { kind: 'frame'; target: WorkflowSelection; offset: XYPosition; bounds: Rect }
  | { kind: 'node'; target: WorkflowSelection; nodeId: string; nodeType: WorkflowNode['type']; offset: XYPosition };

type FramePort = { id: string; label: string };
export type CanvasFrameData = {
  name: string; example: boolean; active?: boolean; locked?: boolean;
  inputs?: FramePort[]; outputs?: FramePort[];
};
export type CanvasEdge = Edge & ({ workflow: WorkflowSelection; edgeId: string } | { projectId: string });
const pipeColor = '#3d67ba';
const reviewColor = '#b45309';

function subtract(point: XYPosition, offset: XYPosition): XYPosition {
  return { x: point.x - offset.x, y: point.y - offset.y };
}

export function buildProjectCanvas(
  layout: Pick<WorkspaceLayout, 'placements' | 'links' | 'projects'>,
  projectId: string | null,
  workflows: Workflow[],
  examples: Workflow[],
  measurements: ReadonlyMap<string, Size>,
  messages: Messages,
) {
  const { canvas } = messages;
  const nodes: Node[] = [];
  const edges: CanvasEdge[] = [];
  const items = new Map<string, CanvasItem>();
  if (!projectId) return { nodes, edges, items };

  const example = projectId === examplesProjectId;
  const roles = example ? [] : layout.projects.find(({ id }) => id === projectId)?.agentRoles ?? [];
  const visibleWorkflows = example
    ? examples
    : workflows.filter(({ id }) => layout.placements[placementKey(id)]?.projectId === projectId);
  const visibleWorkflowIds = new Set(visibleWorkflows.map(({ id }) => id));
  const visibleLinks = example ? [] : layout.links.filter(({ from, to }) =>
    visibleWorkflowIds.has(from.workflowId) && visibleWorkflowIds.has(to.workflowId));
  const occupied: Rect[] = [];

  for (const workflow of visibleWorkflows) {
    const target: WorkflowSelection = { kind: example ? 'example' : 'workflow', id: workflow.id };
    const local = workflowBounds(workflow, (id) => measurements.get(canvasNodeId(target, id)));
    const saved = example ? undefined : layout.placements[placementKey(workflow.id)];
    const savedPosition = saved?.position;
    const placement = savedPosition ?? placeFrame(local, occupied, 1650, 52);
    const rect = moveRect(local, placement);
    occupied.push(rect);

    const workflowId = frameId(target);
    const byId = new Map(workflow.nodes.map((node) => [node.id, node]));
    const labels = new Map(workflow.nodes.map((node) => [node.id, node.data.label || canvas.types[node.type]]));
    const ports = (type: 'input' | 'output') => example || saved?.draft ? undefined : workflow.nodes.flatMap((node) => node.type === type
      ? [{ id: canvasNodeId(target, node.id), label: labels.get(node.id)! }]
      : []);

    nodes.push({
      id: workflowId, type: 'workflowFrame', position: { x: rect.x, y: rect.y },
      width: rect.width, height: rect.height, deletable: false, selectable: false, connectable: false, focusable: false,
      dragHandle: '.workspace-frame-heading', zIndex: 1,
      style: { pointerEvents: 'none' },
      data: { name: workflow.metadata.name, example, inputs: ports('input'), outputs: ports('output') } satisfies CanvasFrameData,
    });
    items.set(workflowId, { kind: 'frame', target, offset: local, bounds: rect });

    for (const node of workflow.nodes) {
      const id = canvasNodeId(target, node.id);
      const roleId = node.type === 'agent' && 'roleId' in node.data ? node.data.roleId : undefined;
      const projectRoleName = roleId
        ? roles.find(({ id }) => id === roleId)?.name
        : undefined;
      const nodeData = node.type === 'agent'
        ? {
          ...resolveAgent(node.data, roles),
          projectRoleName,
        }
        : node.data;
      nodes.push({
        ...node, data: nodeData, id, parentId: workflowId, position: subtract(node.position, local), measured: measurements.get(id),
        deletable: !example, connectable: !example, zIndex: 3,
        ariaLabel: labels.get(node.id),
      });
      items.set(id, { kind: 'node', target, nodeId: node.id, nodeType: node.type, offset: { x: -local.x, y: -local.y } });
    }

    for (const edge of workflow.edges) {
      const feedback = isReviewFeedback(edge, byId.get(edge.source));
      edges.push({
        ...edge, id: workflowId + ':edge:' + encodeURIComponent(JSON.stringify(edge.id)), workflow: target, edgeId: edge.id,
        source: canvasNodeId(target, edge.source), target: canvasNodeId(target, edge.target),
        deletable: !example, reconnectable: !example, zIndex: 2,
        type: feedback ? 'reviewFeedback' : undefined,
        style: feedback ? { stroke: reviewColor, strokeWidth: 2, strokeDasharray: '5 4' } : undefined,
        markerEnd: feedback ? { type: MarkerType.ArrowClosed, color: reviewColor } : undefined,
        ariaLabel: (feedback ? canvas.revise + '. ' : '') +
          canvas.connection(labels.get(edge.source) ?? edge.source, labels.get(edge.target) ?? edge.target),
      });
    }
  }

  for (const link of visibleLinks) {
    const from: WorkflowSelection = { kind: 'workflow', id: link.from.workflowId };
    const to: WorkflowSelection = { kind: 'workflow', id: link.to.workflowId };
    const sourceHandle = canvasNodeId(from, link.from.nodeId);
    const targetHandle = canvasNodeId(to, link.to.nodeId);
    const source = items.get(sourceHandle);
    const target = items.get(targetHandle);
    if (source?.kind !== 'node' || source.nodeType !== 'output' || target?.kind !== 'node' || target.nodeType !== 'input') continue;
    const fromName = visibleWorkflows.find(({ id }) => id === from.id)?.metadata.name ?? from.id;
    const toName = visibleWorkflows.find(({ id }) => id === to.id)?.metadata.name ?? to.id;
    edges.push({
      id: 'handoff:' + link.id, type: 'handoff', projectId, source: frameId(from), target: frameId(to), sourceHandle, targetHandle,
      deletable: false, reconnectable: false, zIndex: 2, selectable: false,
      ariaLabel: canvas.connection(fromName, toName),
      style: { stroke: pipeColor, strokeWidth: 2.5 },
      markerEnd: { type: MarkerType.ArrowClosed, color: pipeColor },
    });
  }

  return { nodes, edges, items };
}
