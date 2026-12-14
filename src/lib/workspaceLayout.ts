import type { Rect, Viewport, XYPosition } from '@xyflow/react';
import type { WorkflowSelection } from './workflowLibrary';
import type { AgentRole, Workflow } from '../types';
import type { WorkflowLink, WorkflowPort } from './workflowLinks';
import { readAgentRoles } from './workflowFile';

export const personalProjectId = 'personal';
export const examplesProjectId = 'examples';
export const canvasMinZoom = 0.025;
export const canvasMaxZoom = 2;

export interface WorkspaceProject {
  id: string;
  name: string | null;
  queue: 'arrival' | 'priority';
  dailyAt: string | null;
  scheduleInputs: Record<string, string>;
  agentRoles: AgentRole[];
}

export interface WorkflowPlacement {
  projectId: string;
  position: XYPosition | null;
  priority: number;
  draft?: true;
}

export interface WorkspaceLayout {
  projects: WorkspaceProject[];
  placements: Record<string, WorkflowPlacement>;
  viewports: Record<string, WorkspaceViewport>;
  links: WorkflowLink[];
}

export type WorkspaceViewport = Viewport & { detailFrame?: string };

export type WorkspaceSelection = { kind: 'project'; id: string } | WorkflowSelection;

export const emptyWorkspace: WorkspaceLayout = {
  projects: [{ id: personalProjectId, name: null, queue: 'arrival', dailyAt: null, scheduleInputs: {}, agentRoles: [] }],
  placements: {},
  viewports: {},
  links: [],
};

export function frameId({ kind, id }: WorkspaceSelection) {
  return kind + ':' + encodeURIComponent(JSON.stringify(id));
}

export function placementKey(id: string) {
  return frameId({ kind: 'workflow', id });
}

export function canvasNodeId(target: WorkflowSelection, id: string) {
  return frameId(target) + ':node:' + encodeURIComponent(JSON.stringify(id));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function position(value: unknown): XYPosition | null {
  const { x, y } = record(value);
  return typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y) ? { x, y } : null;
}

function workflowPort(value: unknown): WorkflowPort | null {
  const { workflowId, nodeId } = record(value);
  return typeof workflowId === 'string' && typeof nodeId === 'string' ? { workflowId, nodeId } : null;
}

function normalizeViewport(value: unknown): WorkspaceViewport | null {
  const viewport = record(value);
  const point = position(value);
  const { zoom, detailFrame } = viewport;
  return point && typeof zoom === 'number' && zoom >= canvasMinZoom && zoom <= canvasMaxZoom
    ? { ...point, zoom, detailFrame: typeof detailFrame === 'string' ? detailFrame : undefined }
    : null;
}

export function normalizeWorkspace(value: unknown, workflows: Workflow[]): WorkspaceLayout {
  const data = record(value);
  const projects: WorkspaceProject[] = [];
  const ids = new Set<string>();
  if (Array.isArray(data.projects)) {
    for (const entry of data.projects) {
      const project = record(entry);
      const { id, name } = project;
      if (typeof id !== 'string' || !id.trim() || id === examplesProjectId || ids.has(id)) continue;
      if (id !== personalProjectId && (typeof name !== 'string' || !name.trim())) continue;
      ids.add(id);
      const dailyAt = typeof project.dailyAt === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(project.dailyAt)
        ? project.dailyAt : null;
      const scheduleInputs = Object.fromEntries(Object.entries(record(project.scheduleInputs))
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      projects.push({
        id, name: typeof name === 'string' ? name : null,
        queue: project.queue === 'priority' ? 'priority' : 'arrival',
        dailyAt,
        scheduleInputs,
        agentRoles: readAgentRoles(project.agentRoles, true),
      });
    }
  }
  if (!ids.has(personalProjectId)) {
    projects.unshift(emptyWorkspace.projects[0]);
    ids.add(personalProjectId);
  }
  const savedPlacements = record(data.placements);
  const placements = Object.fromEntries<WorkflowPlacement>(workflows.map(({ id }) => {
    const key = placementKey(id);
    const saved = record(savedPlacements[key]);
    const projectId = typeof saved.projectId === 'string' && ids.has(saved.projectId) ? saved.projectId : null;
    return [key, {
      projectId: projectId ?? personalProjectId,
      position: projectId ? position(saved.position) : null,
      priority: saved.priority === 1 || saved.priority === 2 ? saved.priority : 0,
      draft: saved.draft === true ? true : undefined,
    }];
  }));
  const viewports: Record<string, WorkspaceViewport> = {};
  for (const [projectId, value] of Object.entries(record(data.viewports))) {
    if (projectId !== examplesProjectId && !ids.has(projectId)) continue;
    const viewport = normalizeViewport(value);
    if (viewport) viewports[projectId] = viewport;
  }
  const links: WorkflowLink[] = [];
  const linkIds = new Set<string>();
  if (Array.isArray(data.links)) {
    for (const value of data.links) {
      const link = record(value);
      const from = workflowPort(link.from);
      const to = workflowPort(link.to);
      if (typeof link.id !== 'string' || linkIds.has(link.id) || !from || !to) continue;
      const fromProject = placements[placementKey(from.workflowId)]?.projectId;
      if (!fromProject || fromProject !== placements[placementKey(to.workflowId)]?.projectId) continue;
      linkIds.add(link.id);
      links.push({ id: link.id, from, to });
    }
  }
  return placeUnpositionedFrames({ projects, placements, viewports, links }, workflows);
}

type Size = { width: number; height: number };

export function moveRect(rect: Rect, point: XYPosition): Rect {
  return { ...rect, x: rect.x + point.x, y: rect.y + point.y };
}

function frameBounds(children: Rect[], minimum: Size, sidePadding: number, topPadding: number): Rect {
  const left = Math.min(0, ...children.map(({ x }) => x)) - sidePadding;
  const top = Math.min(0, ...children.map(({ y }) => y)) - topPadding;
  const right = Math.max(0, ...children.map(({ x, width }) => x + width)) + sidePadding;
  const bottom = Math.max(0, ...children.map(({ y, height }) => y + height)) + sidePadding;
  return { x: left, y: top, width: Math.max(minimum.width, right - left), height: Math.max(minimum.height, bottom - top) };
}

const nodeEstimates = {
  agent: { width: 280, height: 130 },
  input: { width: 240, height: 64 },
  output: { width: 240, height: 64 },
  condition: { width: 224, height: 110 },
};

export function workflowBounds(workflow: Workflow, measured: (nodeId: string) => Size | undefined = () => undefined): Rect {
  const children = workflow.nodes.map(({ id, type, position }) => ({ ...position, ...(measured(id) ?? nodeEstimates[type]) }));
  return frameBounds(children, { width: 300, height: 204 }, 28, 66);
}

export function placeFrame(bounds: Rect, occupied: Rect[], rowWidth: number, gap: number): XYPosition {
  const fromLeft = occupied.slice().sort((a, b) => a.x - b.x);
  let top = 0;
  while (true) {
    let left = 0;
    let nextTop = Infinity;
    for (const rect of fromLeft) {
      const after = rect.x + rect.width + gap;
      const below = rect.y + rect.height + gap;
      if (below <= top || rect.y >= top + bounds.height + gap || after <= left) continue;
      if (left + bounds.width + gap <= rect.x) break;
      left = after;
      nextTop = Math.min(nextTop, below);
    }
    if (left === 0 || left + bounds.width <= rowWidth) return { x: left - bounds.x, y: top - bounds.y };
    top = nextTop;
  }
}

export function placeUnpositionedFrames(layout: WorkspaceLayout, workflows: Workflow[]): WorkspaceLayout {
  const placements = { ...layout.placements };
  const occupiedByProject = new Map(layout.projects.map(({ id }) => [id, [] as Rect[]]));
  const frames = workflows.slice().reverse().map((workflow) => ({
    key: placementKey(workflow.id),
    bounds: workflowBounds(workflow),
  }));

  for (const { key, bounds } of frames) {
    const placement = placements[key];
    if (placement?.position) occupiedByProject.get(placement.projectId)?.push(moveRect(bounds, placement.position));
  }
  for (const { key, bounds } of frames) {
    if (placements[key]?.position) continue;
    const projectId = placements[key]?.projectId ?? personalProjectId;
    const occupied = occupiedByProject.get(projectId)!;
    const position = placeFrame(bounds, occupied, 1650, 52);
    occupied.push(moveRect(bounds, position));
    placements[key] = { ...placements[key], projectId, position, priority: placements[key]?.priority ?? 0 };
  }

  return { ...layout, placements };
}
