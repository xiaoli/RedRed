import { create } from 'zustand';
import type { XYPosition } from '@xyflow/react';
import type { Workflow, WorkflowNode } from '../types';
import { asError, getLocale, getMessages, type Locale } from '../lib/i18n';
import { defaultExampleId, getWorkflowExamples } from '../lib/workflowExamples';
import { createId, normalizeWorkflow } from '../lib/workflowFile';
import { readWorkflowLibrary, writeWorkflowLibrary } from '../lib/workflowLibrary';
import type { WorkflowLibraryContents, WorkflowSelection } from '../lib/workflowLibrary';
import { emptyWorkspace, examplesProjectId, personalProjectId, placeUnpositionedFrames, placementKey, type WorkspaceSelection, type WorkspaceViewport } from '../lib/workspaceLayout';
import { validateLink, type LinkError, type WorkflowLink } from '../lib/workflowLinks';

export type CanvasGraph = Pick<Workflow, 'nodes' | 'edges'>;
export type CanvasHistoryDirection = 'undo' | 'redo';

interface CanvasHistory {
  past: CanvasGraph[];
  future: CanvasGraph[];
  group?: symbol;
}

interface WorkflowStore extends WorkflowLibraryContents {
  loading: boolean;
  loadError: Error | null;
  saving: boolean;
  saveError: Error | null;
  canvasHistories: ReadonlyMap<string, CanvasHistory>;
  initialize: () => Promise<void>;
  retrySave: () => Promise<void>;
  openSelection: (selection: WorkspaceSelection) => void;
  createProject: (name: string) => void;
  renameProject: (id: string, name: string) => void;
  deleteProject: (id: string) => void;
  setProjectQueue: (id: string, queue: 'arrival' | 'priority') => void;
  setProjectSchedule: (id: string, dailyAt: string | null) => void;
  setProjectScheduleInput: (id: string, inputId: string, value: string) => void;
  createWorkflow: (name: string, projectId: string) => void;
  saveWorkflowDraft: (workflow: Workflow, projectId: string) => void;
  activateWorkflow: (id: string) => void;
  importWorkflow: (workflow: Workflow) => void;
  copyWorkflow: (selection: WorkflowSelection) => void;
  updateWorkflow: (id: string, name: string, projectId: string) => void;
  deleteWorkflow: (id: string) => void;
  moveWorkflowFrames: (frames: { workflowId: string; position: XYPosition }[]) => void;
  setWorkspaceViewport: (projectId: string, viewport: WorkspaceViewport) => void;
  setWorkflowPriority: (id: string, priority: number) => void;
  addLink: (link: Omit<WorkflowLink, 'id'>) => LinkError | undefined;
  removeLink: (id: string) => void;
  editCanvas: (id: string, edit: (graph: CanvasGraph) => CanvasGraph, group?: symbol) => void;
  restoreCanvas: (id: string, direction: CanvasHistoryDirection) => boolean;
  updateNodeData: (workflowId: string, nodeId: string, updates: Partial<WorkflowNode['data']>, group?: symbol) => void;
}

const exampleSelection: WorkflowSelection = { kind: 'example', id: defaultExampleId };
const historyLimit = 50;

export function getSelectedWorkflow({ workflows, selection }: Pick<WorkflowLibraryContents, 'workflows' | 'selection'>, locale: Locale = getLocale()) {
  if (!selection || selection.kind === 'project') return undefined;
  const choices = selection.kind === 'example' ? getWorkflowExamples(locale) : workflows;
  return choices.find((workflow) => workflow.id === selection.id);
}

function hasSelection(state: WorkflowLibraryContents, selection: WorkspaceSelection | null) {
  if (selection?.kind === 'project') {
    return selection.id === examplesProjectId || state.workspace.projects.some(({ id }) => id === selection.id);
  }
  return !!getSelectedWorkflow({ workflows: state.workflows, selection });
}

function targetProject(state: WorkflowLibraryContents, selection = state.selection) {
  if (selection?.kind === 'project' && selection.id !== examplesProjectId) return selection.id;
  if (selection?.kind === 'workflow') return state.workspace.placements[placementKey(selection.id)]?.projectId ?? personalProjectId;
  return personalProjectId;
}

function fallbackSelection(workflows: Workflow[]): WorkflowSelection {
  const first = workflows[0];
  return first ? { kind: 'workflow', id: first.id } : exampleSelection;
}

function uniqueName(name: string, workflows: Workflow[], locale: Locale) {
  const { numberedName } = getMessages(locale).workflows;
  const names = new Set(workflows.map((workflow) => workflow.metadata.name));
  let candidate = name;
  let number = 2;
  while (names.has(candidate)) {
    candidate = numberedName(name, number++);
  }
  return candidate;
}

function updateTimestamp(workflow: Workflow): Workflow {
  return { ...workflow, metadata: { ...workflow.metadata, updatedAt: new Date().toISOString() } };
}

function sameNodeData(left: WorkflowNode['data'], right: WorkflowNode['data']) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function samePosition(left: XYPosition | null, right: XYPosition) {
  return left?.x === right.x && left.y === right.y;
}

function sameCanvas(left: CanvasGraph, right: CanvasGraph) {
  return left.edges === right.edges && left.nodes.length === right.nodes.length && left.nodes.every((node, index) => {
    const other = right.nodes[index];
    return node === other || (node.id === other.id && node.type === other.type &&
      node.position === other.position && sameNodeData(node.data, other.data));
  });
}

export const useWorkflowStore = create<WorkflowStore>()((set, get) => {
  let reading = false;
  let revision = 0;
  let pending: WorkflowLibraryContents | null = null;

  async function retrySave() {
    if (get().saving || !pending) return;
    set({ saving: true, saveError: null });
    // Keep one write in flight and retain the newest complete snapshot for the next write.
    while (pending) {
      const snapshot: WorkflowLibraryContents = pending;
      try {
        revision = await writeWorkflowLibrary(revision, snapshot);
      } catch (error) {
        set({ saving: false, saveError: asError(error) });
        return;
      }
      if (pending === snapshot) pending = null;
    }
    set({ saving: false });
  }

  function commit(changes: Partial<WorkflowLibraryContents & Pick<WorkflowStore, 'canvasHistories'>>) {
    set(changes);
    const { workflows, selection, workspace } = get();
    pending = { workflows, selection, workspace };
    void retrySave();
  }

  function addWorkflow(workflow: Workflow, projectId: string, draft?: true) {
    const { workflows, loading, loadError, workspace } = get();
    if (loading || loadError) return;
    const nextWorkflows = [workflow, ...workflows];
    const destination = workspace.projects.some(({ id }) => id === projectId) ? projectId : personalProjectId;
    const placements = {
      ...workspace.placements,
      [placementKey(workflow.id)]: { projectId: destination, position: null, priority: 0, draft },
    };
    commit({
      workflows: nextWorkflows,
      selection: { kind: 'workflow', id: workflow.id },
      workspace: placeUnpositionedFrames({ ...workspace, placements }, nextWorkflows),
    });
  }

  function editableWorkflow(id: string) {
    const state = get();
    if (!state.loading && !state.loadError) return state.workflows.find((workflow) => workflow.id === id);
  }

  function commitCanvas(workflow: Workflow, graph: CanvasGraph, history: CanvasHistory) {
    const { workflows, canvasHistories } = get();
    const updated = updateTimestamp({ ...workflow, ...graph });
    commit({
      workflows: workflows.map((item) => item.id === workflow.id ? updated : item),
      canvasHistories: new Map(canvasHistories).set(workflow.id, history),
    });
  }

  return {
    workflows: [],
    selection: exampleSelection,
    workspace: emptyWorkspace,
    loading: true,
    loadError: null,
    saving: false,
    saveError: null,
    canvasHistories: new Map(),
    retrySave,

    initialize: async () => {
      const { loading, loadError } = get();
      if (reading || (!loading && !loadError)) return;
      reading = true;
      set({ loading: true, loadError: null });
      try {
        const saved = await readWorkflowLibrary();
        revision = saved.revision;
        const selection = hasSelection(saved, saved.selection) ? saved.selection : fallbackSelection(saved.workflows);
        set({ workflows: saved.workflows, workspace: saved.workspace, selection, loading: false });
      } catch (error) {
        set({ loading: false, loadError: asError(error) });
      } finally {
        reading = false;
      }
    },

    openSelection: (selection) => {
      const state = get();
      if (state.loading || !hasSelection(state, selection)) return;
      if (state.selection?.kind === selection.kind && state.selection.id === selection.id) return;
      if (state.loadError) {
        if (selection.kind === 'example' || (selection.kind === 'project' && selection.id === examplesProjectId)) set({ selection });
        return;
      }
      commit({ selection });
    },

    createProject: (name) => {
      const trimmed = name.trim();
      const { loading, loadError, workspace, workflows } = get();
      if (!trimmed || loading || loadError) return;
      const id = createId('project');
      const projects = [...workspace.projects, { id, name: trimmed, queue: 'arrival' as const, dailyAt: null, scheduleInputs: {} }];
      commit({ workspace: placeUnpositionedFrames({ ...workspace, projects }, workflows), selection: { kind: 'project', id } });
    },

    renameProject: (id, name) => {
      const trimmed = name.trim();
      const { workspace } = get();
      const project = workspace.projects.find((item) => item.id === id);
      if (!trimmed || !project || project.name === trimmed) return;
      const projects = workspace.projects.map((item) => item === project ? { ...item, name: trimmed } : item);
      commit({ workspace: { ...workspace, projects } });
    },

    deleteProject: (id) => {
      const { workspace, selection } = get();
      if (id === personalProjectId || !workspace.projects.some((project) => project.id === id) ||
        Object.values(workspace.placements).some(({ projectId }) => projectId === id)) return;
      commit({
        workspace: { ...workspace, projects: workspace.projects.filter((project) => project.id !== id) },
        selection: selection?.kind === 'project' && selection.id === id ? { kind: 'project', id: personalProjectId } : selection,
      });
    },

    setProjectQueue: (id, queue) => {
      const { workspace } = get();
      if (!workspace.projects.some((project) => project.id === id && project.queue !== queue)) return;
      const projects = workspace.projects.map((project) => project.id === id ? { ...project, queue } : project);
      commit({ workspace: { ...workspace, projects } });
    },

    setProjectSchedule: (id, dailyAt) => {
      const { workspace } = get();
      const project = workspace.projects.find((item) => item.id === id);
      if (!project || project.dailyAt === dailyAt) return;
      const projects = workspace.projects.map((item) => item.id === id ? { ...item, dailyAt } : item);
      commit({ workspace: { ...workspace, projects } });
    },

    setProjectScheduleInput: (id, inputId, value) => {
      const { workspace } = get();
      const project = workspace.projects.find((item) => item.id === id);
      if (!project || project.scheduleInputs[inputId] === value) return;
      const scheduleInputs = { ...project.scheduleInputs, [inputId]: value };
      const projects = workspace.projects.map((item) => item.id === id ? { ...item, scheduleInputs } : item);
      commit({ workspace: { ...workspace, projects } });
    },

    createWorkflow: (name, projectId) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      addWorkflow({
        id: createId('workflow'),
        version: '1.0',
        metadata: { name: trimmed, description: '', createdAt: now, updatedAt: now },
        nodes: [],
        edges: [],
      }, projectId);
    },

    saveWorkflowDraft: (workflow, projectId) => {
      const { workflows, workspace } = get();
      if (workflows.some(({ id }) => id === workflow.id) ||
          !workspace.projects.some((project) => project.id === projectId)) return;
      const name = uniqueName(workflow.metadata.name, workflows, getLocale());
      addWorkflow({ ...workflow, metadata: { ...workflow.metadata, name } }, projectId, true);
    },

    activateWorkflow: (id) => {
      const { workspace, loading, loadError } = get();
      const key = placementKey(id);
      const placement = workspace.placements[key];
      if (loading || loadError || !placement?.draft) return;
      const placements = { ...workspace.placements, [key]: { ...placement, draft: undefined } };
      commit({ workspace: { ...workspace, placements } });
    },

    importWorkflow: (workflow) => {
      const state = get();
      const { workflows } = state;
      const locale = getLocale();
      const idTaken = [...workflows, ...getWorkflowExamples(locale)].some(({ id }) => id === workflow.id);
      addWorkflow(updateTimestamp({
        ...workflow,
        id: idTaken ? createId('workflow') : workflow.id,
        metadata: { ...workflow.metadata, name: uniqueName(workflow.metadata.name, workflows, locale) },
      }), targetProject(state));
    },

    copyWorkflow: (selection) => {
      const state = get();
      const { workflows } = state;
      const locale = getLocale();
      const workflow = getSelectedWorkflow({ workflows, selection }, locale);
      if (!workflow) return;
      const copy = structuredClone(normalizeWorkflow(workflow));
      const name = selection.kind === 'example' ? copy.metadata.name : getMessages(locale).workflows.copyName(copy.metadata.name);
      const now = new Date().toISOString();
      addWorkflow({
        ...copy,
        id: createId('workflow'),
        metadata: { ...copy.metadata, name: uniqueName(name, workflows, locale), createdAt: now, updatedAt: now },
      }, targetProject(state, selection), state.workspace.placements[placementKey(workflow.id)]?.draft);
    },

    updateWorkflow: (id, name, projectId) => {
      const trimmed = name.trim();
      const { workflows, workspace } = get();
      const workflow = workflows.find((item) => item.id === id);
      if (!trimmed || !workflow || !workspace.projects.some((project) => project.id === projectId)) return;
      const key = placementKey(id);
      const moved = workspace.placements[key].projectId !== projectId;
      if (!moved && workflow.metadata.name === trimmed) return;
      const updated = updateTimestamp({ ...workflow, metadata: { ...workflow.metadata, name: trimmed } });
      const nextWorkflows = workflows.map((item) => item === workflow ? updated : item);
      const placements = moved
        ? { ...workspace.placements, [key]: { ...workspace.placements[key], projectId, position: null } }
        : workspace.placements;
      const links = moved
        ? workspace.links.filter(({ from, to }) => from.workflowId !== id && to.workflowId !== id)
        : workspace.links;
      commit({
        workflows: nextWorkflows,
        workspace: moved ? placeUnpositionedFrames({ ...workspace, placements, links }, nextWorkflows) : workspace,
      });
    },

    deleteWorkflow: (id) => {
      const { workflows, selection, canvasHistories, workspace } = get();
      const index = workflows.findIndex((workflow) => workflow.id === id);
      if (index < 0) return;
      const remaining = workflows.filter((workflow) => workflow.id !== id);
      const placements = { ...workspace.placements };
      const key = placementKey(id);
      const projectId = placements[key].projectId;
      delete placements[key];
      const neighbor = remaining.find((workflow) => placements[placementKey(workflow.id)].projectId === projectId);
      const nextSelection: WorkspaceSelection = neighbor ? { kind: 'workflow', id: neighbor.id } : { kind: 'project', id: projectId };
      const remainingHistories = new Map(canvasHistories);
      remainingHistories.delete(id);
      commit({
        workflows: remaining,
        selection: selection?.kind === 'workflow' && selection.id === id ? nextSelection : selection,
        canvasHistories: remainingHistories,
        workspace: { ...workspace, placements, links: workspace.links.filter(({ from, to }) => from.workflowId !== id && to.workflowId !== id) },
      });
    },

    moveWorkflowFrames: (frames) => {
      const { workspace, loading, loadError } = get();
      if (loading || loadError) return;
      const placements = { ...workspace.placements };
      for (const { workflowId, position } of frames) {
        const key = placementKey(workflowId);
        const placement = placements[key];
        if (placement && !samePosition(placement.position, position)) {
          placements[key] = { ...placement, position };
        }
      }
      if (Object.entries(placements).some(([key, placement]) => placement !== workspace.placements[key])) {
        commit({ workspace: { ...workspace, placements } });
      }
    },

    setWorkspaceViewport: (projectId, viewport) => {
      const { loading, loadError, workspace } = get();
      if (loading || loadError) return;
      const current = workspace.viewports[projectId];
      if (samePosition(current ?? null, viewport) && current?.zoom === viewport.zoom && current?.detailFrame === viewport.detailFrame) return;
      commit({ workspace: { ...workspace, viewports: { ...workspace.viewports, [projectId]: viewport } } });
    },

    setWorkflowPriority: (id, priority) => {
      const { workspace } = get();
      const key = placementKey(id);
      const placement = workspace.placements[key];
      if (!placement || placement.priority === priority || ![0, 1, 2].includes(priority)) return;
      const placements = { ...workspace.placements, [key]: { ...placement, priority } };
      commit({ workspace: { ...workspace, placements } });
    },

    addLink: (link) => {
      const { workspace, workflows } = get();
      const error = validateLink(link, workflows, workspace.placements, workspace.links);
      if (error) return error;
      commit({ workspace: { ...workspace, links: [...workspace.links, { id: createId('link'), ...link }] } });
    },

    removeLink: (id) => {
      const { workspace } = get();
      if (!workspace.links.some((link) => link.id === id)) return;
      commit({ workspace: { ...workspace, links: workspace.links.filter((link) => link.id !== id) } });
    },

    editCanvas: (id, edit, group) => {
      const workflow = editableWorkflow(id);
      if (!workflow) return;
      const current = { nodes: workflow.nodes, edges: workflow.edges };
      const updated = edit(current);
      if (updated.nodes === current.nodes && updated.edges === current.edges) return;
      const history = get().canvasHistories.get(id);
      const past = history?.past ?? [];
      if (group !== undefined && group === history?.group) {
        const start = past[past.length - 1];
        // Native text undo can return the field to its value at the start of this edit.
        if (start && sameCanvas(updated, start)) {
          commitCanvas(workflow, start, { past: past.slice(0, -1), future: [] });
        } else {
          commitCanvas(workflow, updated, history);
        }
        return;
      }
      commitCanvas(workflow, updated, {
        past: [...past, current].slice(-historyLimit),
        future: [],
        group,
      });
    },

    restoreCanvas: (id, direction) => {
      const workflow = editableWorkflow(id);
      const history = get().canvasHistories.get(id);
      if (!workflow || !history) return false;
      const undoing = direction === 'undo';
      const source = undoing ? history.past : history.future;
      const restored = source[source.length - 1];
      if (!restored) return false;
      const current = { nodes: workflow.nodes, edges: workflow.edges };
      const remaining = source.slice(0, -1);
      commitCanvas(workflow, restored, undoing
        ? { past: remaining, future: [...history.future, current] }
        : { past: [...history.past, current], future: remaining });
      return true;
    },

    updateNodeData: (workflowId, nodeId, updates, group) => {
      get().editCanvas(workflowId, (graph) => {
        const node = graph.nodes.find((item) => item.id === nodeId);
        if (!node) return graph;
        const data = { ...node.data, ...updates };
        if (sameNodeData(data, node.data)) return graph;
        const updated = { ...node, data } as WorkflowNode;
        return { ...graph, nodes: graph.nodes.map((item) => item === node ? updated : item) };
      }, group);
    },
  };
});
