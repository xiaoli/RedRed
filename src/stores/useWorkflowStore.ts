import { create } from 'zustand';
import type { Workflow, WorkflowNode } from '../types';
import { asError, getLocale, getMessages, type Locale } from '../lib/i18n';
import { defaultExampleId, getWorkflowExamples } from '../lib/workflowExamples';
import { createId, normalizeWorkflow } from '../lib/workflowFile';
import { readWorkflowLibrary, writeWorkflowLibrary } from '../lib/workflowLibrary';
import type { WorkflowLibraryContents, WorkflowSelection } from '../lib/workflowLibrary';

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
  openWorkflow: (selection: WorkflowSelection) => void;
  createWorkflow: (name: string) => void;
  importWorkflow: (workflow: Workflow) => void;
  copyWorkflow: (selection: WorkflowSelection) => void;
  renameWorkflow: (id: string, name: string) => void;
  deleteWorkflow: (id: string) => void;
  editCanvas: (id: string, edit: (graph: CanvasGraph) => CanvasGraph, group?: symbol) => void;
  restoreCanvas: (id: string, direction: CanvasHistoryDirection) => boolean;
  updateNodeData: (workflowId: string, nodeId: string, updates: Partial<WorkflowNode['data']>, group?: symbol) => void;
}

const exampleSelection: WorkflowSelection = { kind: 'example', id: defaultExampleId };
const historyLimit = 50;

export function getSelectedWorkflow({ workflows, selection }: WorkflowLibraryContents, locale: Locale = getLocale()) {
  if (!selection) return undefined;
  const choices = selection.kind === 'example' ? getWorkflowExamples(locale) : workflows;
  return choices.find((workflow) => workflow.id === selection.id);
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
    const { workflows, selection } = get();
    pending = { workflows, selection };
    void retrySave();
  }

  function addWorkflow(workflow: Workflow) {
    const { workflows, loading, loadError } = get();
    if (loading || loadError) return;
    commit({ workflows: [workflow, ...workflows], selection: { kind: 'workflow', id: workflow.id } });
  }

  function editableWorkflow(id: string) {
    const state = get();
    if (state.selection?.kind === 'workflow' && state.selection.id === id) return getSelectedWorkflow(state);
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
        const selection = getSelectedWorkflow(saved) ? saved.selection : fallbackSelection(saved.workflows);
        set({ workflows: saved.workflows, selection, loading: false });
      } catch (error) {
        set({ loading: false, loadError: asError(error) });
      } finally {
        reading = false;
      }
    },

    openWorkflow: (selection) => {
      const state = get();
      if (state.loading || !getSelectedWorkflow({ ...state, selection })) return;
      if (state.selection?.kind === selection.kind && state.selection.id === selection.id) return;
      if (state.loadError) {
        if (selection.kind === 'example') set({ selection });
        return;
      }
      commit({ selection });
    },

    createWorkflow: (name) => {
      const trimmed = name.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      addWorkflow({
        id: createId('workflow'),
        version: '1.0',
        metadata: { name: trimmed, description: '', createdAt: now, updatedAt: now },
        nodes: [],
        edges: [],
      });
    },

    importWorkflow: (workflow) => {
      const { workflows } = get();
      const locale = getLocale();
      const idTaken = [...workflows, ...getWorkflowExamples(locale)].some(({ id }) => id === workflow.id);
      addWorkflow(updateTimestamp({
        ...workflow,
        id: idTaken ? createId('workflow') : workflow.id,
        metadata: { ...workflow.metadata, name: uniqueName(workflow.metadata.name, workflows, locale) },
      }));
    },

    copyWorkflow: (selection) => {
      const { workflows } = get();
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
      });
    },

    renameWorkflow: (id, name) => {
      const trimmed = name.trim();
      const { workflows } = get();
      const workflow = workflows.find((item) => item.id === id);
      if (!trimmed || !workflow || workflow.metadata.name === trimmed) return;
      const renamed = updateTimestamp({ ...workflow, metadata: { ...workflow.metadata, name: trimmed } });
      commit({ workflows: workflows.map((item) => item.id === id ? renamed : item) });
    },

    deleteWorkflow: (id) => {
      const { workflows, selection, canvasHistories } = get();
      const index = workflows.findIndex((workflow) => workflow.id === id);
      if (index < 0) return;
      const remaining = workflows.filter((workflow) => workflow.id !== id);
      const neighbor = remaining[index] ?? remaining[index - 1];
      const nextSelection = neighbor ? { kind: 'workflow' as const, id: neighbor.id } : exampleSelection;
      const remainingHistories = new Map(canvasHistories);
      remainingHistories.delete(id);
      commit({
        workflows: remaining,
        selection: selection?.kind === 'workflow' && selection.id === id ? nextSelection : selection,
        canvasHistories: remainingHistories,
      });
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
