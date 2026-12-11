import type { AgentNode, InputNode, Workflow, WorkflowEdge, WorkflowNode } from '../types';
import { canvasNodeId, placementKey, type WorkflowPlacement } from './workspaceLayout';

export interface WorkflowPort {
  workflowId: string;
  nodeId: string;
}

export interface WorkflowLink {
  id: string;
  from: WorkflowPort;
  to: WorkflowPort;
}

export type LinkError = 'missingPort' | 'differentProject' | 'occupiedInput' | 'cycle' | 'draftWorkflow';
type Placements = Readonly<Record<string, WorkflowPlacement>>;

export function validateLink(
  { from, to }: Omit<WorkflowLink, 'id'>,
  workflows: Workflow[],
  placements: Placements,
  links: WorkflowLink[],
): LinkError | undefined {
  const source = workflows.find(({ id }) => id === from.workflowId);
  const target = workflows.find(({ id }) => id === to.workflowId);
  if (!source?.nodes.some(({ id, type }) => id === from.nodeId && type === 'output') ||
    !target?.nodes.some(({ id, type }) => id === to.nodeId && type === 'input')) return 'missingPort';

  const sourcePlacement = placements[placementKey(source.id)];
  const targetPlacement = placements[placementKey(target.id)];
  if (!sourcePlacement || targetPlacement?.projectId !== sourcePlacement.projectId) return 'differentProject';
  if (sourcePlacement.draft || targetPlacement.draft) return 'draftWorkflow';
  if (target.edges.some((edge) => edge.target === to.nodeId) ||
    links.some((link) => link.to.workflowId === to.workflowId && link.to.nodeId === to.nodeId)) return 'occupiedInput';

  const pending = [to.workflowId];
  const visited = new Set<string>();
  while (pending.length) {
    const id = pending.pop()!;
    if (id === from.workflowId) return 'cycle';
    if (visited.has(id)) continue;
    visited.add(id);
    for (const link of links) if (link.from.workflowId === id) pending.push(link.to.workflowId);
  }
}

export interface WorkflowRunOptions {
  handoffs: WorkflowEdge[];
  priorities?: Record<string, number>;
}

export function isReviewFeedback(edge: WorkflowEdge, source: WorkflowNode | undefined) {
  return edge.sourceHandle === 'false' && source?.type === 'condition' && source.data.maxReviewRounds !== undefined;
}

export function workflowEntryNodes(workflow: Workflow, handoffs: WorkflowEdge[] = []) {
  const nodes = new Map(workflow.nodes.map((node) => [node.id, node]));
  const incoming = new Set(handoffs.map((edge) => edge.target));
  for (const edge of workflow.edges) {
    if (!isReviewFeedback(edge, nodes.get(edge.source))) incoming.add(edge.target);
  }
  return workflow.nodes.filter((node): node is InputNode | AgentNode =>
    (node.type === 'input' || node.type === 'agent') && !incoming.has(node.id));
}

export function compileProjectRun(
  id: string,
  name: string,
  workflows: Workflow[],
  links: WorkflowLink[],
  placements: Placements,
  prioritize: boolean,
) {
  const nodes: Workflow['nodes'] = [];
  const edges: WorkflowEdge[] = [];
  const priorities: Record<string, number> = {};
  const workflowNames: Record<string, string> = {};
  for (const workflow of workflows) {
    const ownId = (id: string) => canvasNodeId({ kind: 'workflow', id: workflow.id }, id);
    for (const node of workflow.nodes) {
      const id = ownId(node.id);
      nodes.push({ ...node, id });
      workflowNames[id] = workflow.metadata.name;
      if (prioritize) priorities[id] = placements[placementKey(workflow.id)].priority;
    }
    for (const edge of workflow.edges) {
      edges.push({ ...edge, id: ownId(edge.id), source: ownId(edge.source), target: ownId(edge.target) });
    }
  }
  const endpoint = ({ workflowId, nodeId }: WorkflowPort) => canvasNodeId({ kind: 'workflow', id: workflowId }, nodeId);
  const handoffs = links.map(({ id, from, to }) => ({ id, source: endpoint(from), target: endpoint(to) }));
  const now = new Date().toISOString();
  const workflow: Workflow = {
    id, version: '1.0', metadata: { name, description: '', createdAt: now, updatedAt: now }, nodes, edges,
  };
  const options: WorkflowRunOptions = { handoffs, priorities: prioritize ? priorities : undefined };
  return { workflow, options, workflowNames };
}
