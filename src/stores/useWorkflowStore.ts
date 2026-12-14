import { create } from 'zustand';
import type { XYPosition } from '@xyflow/react';
import type { AgentNode, AgentNodeData, AgentRole, AgentRoleReference, AgentSettings, Workflow, WorkflowNode } from '../types';
import { referencedRoleIds } from '../lib/agentRoles';
import { LocalizedError, asError, getLocale, getMessages, type Locale } from '../lib/i18n';
import { defaultExampleId, getWorkflowExamples } from '../lib/workflowExamples';
import { createId, normalizeWorkflow, validateWorkflowRoles, type WorkflowFile } from '../lib/workflowFile';
import { readWorkflowLibrary, writeWorkflowLibrary } from '../lib/workflowLibrary';
import type { WorkflowLibraryContents, WorkflowSelection } from '../lib/workflowLibrary';
import { fitsPlannedOutput, type PlannedRoleChoice } from '../lib/workflowPlan';
import { emptyWorkspace, examplesProjectId, personalProjectId, placeUnpositionedFrames, placementKey, type WorkspaceLayout, type WorkspaceProject, type WorkspaceSelection, type WorkspaceViewport } from '../lib/workspaceLayout';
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
  saveAgentRole: (projectId: string, name: string, data: AgentSettings, previous?: AgentRole) => AgentRole | undefined;
  saveAgentNode: (projectId: string, workflowId: string, nodeId: string, data: AgentNodeData, roleId?: string, newRoleName?: string) => void;
  deleteAgentRole: (projectId: string, roleId: string) => void;
  setProjectQueue: (id: string, queue: 'arrival' | 'priority') => void;
  setProjectSchedule: (id: string, dailyAt: string | null) => void;
  setProjectScheduleInput: (id: string, inputId: string, value: string) => void;
  createWorkflow: (name: string, projectId: string) => void;
  saveWorkflowDraft: (workflow: Workflow, projectId: string, roleChoices?: ReadonlyMap<string, PlannedRoleChoice>) => void;
  activateWorkflow: (id: string) => void;
  importWorkflow: (file: WorkflowFile) => void;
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

function uniqueName(name: string, entries: readonly { name: string }[], locale = getLocale()) {
  const { numberedName } = getMessages(locale).workflows;
  const names = new Set(entries.map((entry) => entry.name));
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

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stableJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => JSON.stringify(key) + ':' + stableJson(item))
      .join(',') + '}';
  }
  return JSON.stringify(value) ?? 'undefined';
}

function sameSettings(left: AgentSettings, right: AgentSettings) {
  return stableJson(left) === stableJson(right);
}

function newAgentRole(name: string, data: AgentSettings, roles: readonly AgentRole[]): AgentRole {
  return { id: createId('agent-role'), name: uniqueName(name, roles), data };
}

function withAgentRoles(workspace: WorkspaceLayout, project: WorkspaceProject, agentRoles: AgentRole[]) {
  const projects = workspace.projects.map((item) => item === project ? { ...project, agentRoles } : item);
  return { ...workspace, projects };
}

function mapRoleReferences<Graph extends CanvasGraph>(
  graph: Graph,
  replace: (reference: AgentRoleReference) => AgentNode['data'],
): Graph {
  const nodes = graph.nodes.map((node) => {
    if (node.type !== 'agent' || !('roleId' in node.data)) return node;
    const data = replace(node.data);
    return data === node.data ? node : { ...node, data };
  });
  return nodes.every((node, index) => node === graph.nodes[index]) ? graph : { ...graph, nodes };
}

function mapCanvasHistory(history: CanvasHistory, update: (graph: CanvasGraph) => CanvasGraph): CanvasHistory {
  return { ...history, past: history.past.map(update), future: history.future.map(update) };
}

function copyRoles(destination: WorkspaceProject, sourceRoles: readonly AgentRole[], graphs: readonly CanvasGraph[]) {
  const used = new Set(graphs.flatMap(({ nodes }) => [...referencedRoleIds(nodes)]));
  const remappedRoleIds = new Map<string, string>();
  const agentRoles = [...destination.agentRoles];
  for (const role of sourceRoles) {
    if (!used.has(role.id)) continue;
    const existing = agentRoles.find(({ id }) => id === role.id);
    const data = { ...role.data, knowledgeIds: undefined };
    if (existing && sameSettings({ ...existing.data, knowledgeIds: undefined }, data)) continue;
    const id = existing ? createId('agent-role') : role.id;
    agentRoles.push({ id, name: uniqueName(role.name, agentRoles), data });
    if (existing) remappedRoleIds.set(role.id, id);
  }
  const project = agentRoles.length === destination.agentRoles.length ? destination : { ...destination, agentRoles };
  function remap<Graph extends CanvasGraph>(graph: Graph): Graph {
    if (!remappedRoleIds.size) return graph;
    return mapRoleReferences(graph, (reference) => {
      const roleId = remappedRoleIds.get(reference.roleId);
      return roleId ? { ...reference, roleId } : reference;
    });
  }
  return { project, remap };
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

  function insertWorkflow(workflow: Workflow, workspace: WorkspaceLayout, projectId: string, draft?: true) {
    const workflows = [workflow, ...get().workflows];
    const placements = {
      ...workspace.placements,
      [placementKey(workflow.id)]: { projectId, position: null, priority: 0, draft },
    };
    commit({
      workflows,
      selection: { kind: 'workflow', id: workflow.id },
      workspace: placeUnpositionedFrames({ ...workspace, placements }, workflows),
    });
  }

  function addWorkflow(workflow: Workflow, projectId: string, draft?: true, importedRoles?: readonly AgentRole[]) {
    const { loading, loadError, workspace } = get();
    if (loading || loadError) return;
    const destination = workspace.projects.find(({ id }) => id === projectId)
      ?? workspace.projects.find(({ id }) => id === personalProjectId)!;
    validateWorkflowRoles(workflow, importedRoles ?? destination.agentRoles);
    const copied = importedRoles?.length ? copyRoles(destination, importedRoles, [workflow]) : undefined;
    const nextWorkspace = copied && copied.project !== destination
      ? withAgentRoles(workspace, destination, copied.project.agentRoles)
      : workspace;
    insertWorkflow(copied?.remap(workflow) ?? workflow, nextWorkspace, destination.id, draft);
  }

  function editableWorkflow(id: string) {
    const state = get();
    if (!state.loading && !state.loadError) return state.workflows.find((workflow) => workflow.id === id);
  }

  function commitCanvas(workflow: Workflow, graph: CanvasGraph, history: CanvasHistory, workspace?: WorkspaceLayout) {
    const { workflows, canvasHistories } = get();
    const updated = updateTimestamp({ ...workflow, ...graph });
    commit({
      workflows: workflows.map((item) => item.id === workflow.id ? updated : item),
      canvasHistories: new Map(canvasHistories).set(workflow.id, history),
      ...(workspace && { workspace }),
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
      const projects = [...workspace.projects, { id, name: trimmed, queue: 'arrival' as const, dailyAt: null, scheduleInputs: {}, agentRoles: [] }];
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

    saveAgentRole: (projectId, name, data, previous) => {
      const { workspace, loading, loadError } = get();
      const project = workspace.projects.find(({ id }) => id === projectId);
      const trimmed = name.trim();
      if (loading || loadError || !project || !trimmed) return;
      const roles = project.agentRoles;
      if (!previous) {
        const role = newAgentRole(trimmed, data, roles);
        commit({ workspace: withAgentRoles(workspace, project, [...roles, role]) });
        return role;
      }
      if (!roles.includes(previous)) return;
      const roleName = uniqueName(trimmed, roles.filter((role) => role !== previous));
      if (previous.name === roleName && sameSettings(previous.data, data)) return previous;
      const updated = { ...previous, name: roleName, data };
      const agentRoles = roles.map((role) => role === previous ? updated : role);
      commit({ workspace: withAgentRoles(workspace, project, agentRoles) });
      return updated;
    },

    saveAgentNode: (projectId, workflowId, nodeId, data, roleId, newRoleName) => {
      const { workflows, workspace, canvasHistories, loading, loadError } = get();
      const project = workspace.projects.find(({ id }) => id === projectId);
      const workflow = workflows.find(({ id }) => id === workflowId);
      const placement = workspace.placements[placementKey(workflowId)];
      const node = workflow?.nodes.find((item) => item.id === nodeId);
      if (loading || loadError || !project || !workflow || placement?.projectId !== projectId || node?.type !== 'agent') return;

      const { label, ...settings } = data;
      const name = newRoleName?.trim();
      let agentRoles = project.agentRoles;
      if (name) {
        const role = newAgentRole(name, settings, agentRoles);
        agentRoles = [...agentRoles, role];
        roleId = role.id;
      } else if (roleId !== undefined) {
        const role = agentRoles.find(({ id }) => id === roleId);
        if (!role) return;
        if (!sameSettings(role.data, settings)) {
          agentRoles = agentRoles.map((item) => item === role ? { ...role, data: settings } : item);
        }
      }

      const nextWorkspace = agentRoles === project.agentRoles ? undefined : withAgentRoles(workspace, project, agentRoles);
      const savedData = roleId !== undefined ? { label, roleId } : data;
      if (sameNodeData(node.data, savedData)) {
        if (nextWorkspace) commit({ workspace: nextWorkspace });
        return;
      }
      const current = { nodes: workflow.nodes, edges: workflow.edges };
      const nodes = current.nodes.map((item) => item === node ? { ...node, data: savedData } : item);
      const past = canvasHistories.get(workflowId)?.past ?? [];
      commitCanvas(workflow, { ...current, nodes }, { past: [...past, current].slice(-historyLimit), future: [] }, nextWorkspace);
    },

    deleteAgentRole: (projectId, roleId) => {
      const { workflows, workspace, canvasHistories, loading, loadError } = get();
      const project = workspace.projects.find(({ id }) => id === projectId);
      const role = project?.agentRoles.find(({ id }) => id === roleId);
      if (loading || loadError || !project || !role) return;
      const nextWorkspace = withAgentRoles(workspace, project, project.agentRoles.filter((item) => item !== role));
      const histories = new Map(canvasHistories);
      const detach = <Graph extends CanvasGraph>(graph: Graph) => mapRoleReferences(graph, (reference) =>
        reference.roleId === roleId ? { ...role.data, label: reference.label } : reference);
      const updatedWorkflows = workflows.map((workflow) => {
        if (workspace.placements[placementKey(workflow.id)]?.projectId !== projectId) return workflow;
        // Canvas undo and redo can restore nodes that used the removed role.
        const history = histories.get(workflow.id);
        if (history) histories.set(workflow.id, mapCanvasHistory(history, detach));
        const detached = detach(workflow);
        return detached === workflow ? workflow : updateTimestamp(detached);
      });
      commit({ workflows: updatedWorkflows, workspace: nextWorkspace, canvasHistories: histories });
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

    saveWorkflowDraft: (workflow, projectId, roleChoices) => {
      const { workflows, workspace, loading, loadError } = get();
      const project = workspace.projects.find(({ id }) => id === projectId);
      if (loading || loadError || !project || workflows.some(({ id }) => id === workflow.id)) {
        throw new LocalizedError(({ workflowPlanner }) => workflowPlanner.draftUnavailable);
      }

      const nodes = [...workflow.nodes];
      const agentRoles = [...project.agentRoles];
      for (const [nodeId, choice] of roleChoices ?? []) {
        const index = nodes.findIndex(({ id }) => id === nodeId);
        const node = nodes[index];
        if (node?.type !== 'agent' || 'roleId' in node.data) {
          throw new LocalizedError(({ workflowPlanner }) => workflowPlanner.invalidDraft);
        }
        const { label, ...settings } = node.data;
        let role: AgentRole;
        if (choice.kind === 'new') {
          const name = choice.name.trim();
          if (!name) throw new LocalizedError(({ workflowPlanner }) => workflowPlanner.missingRoleName);
          role = newAgentRole(name, settings, agentRoles);
          agentRoles.push(role);
        } else {
          const existing = project.agentRoles.find(({ id }) => id === choice.roleId);
          if (!existing || !fitsPlannedOutput(existing, settings.outputSchema)) {
            throw new LocalizedError(({ workflowPlanner }) => workflowPlanner.invalidBindings);
          }
          role = existing;
        }
        nodes[index] = { ...node, data: { label, roleId: role.id } };
      }

      const name = uniqueName(workflow.metadata.name, workflows.map(({ metadata }) => metadata));
      const draft = { ...workflow, metadata: { ...workflow.metadata, name }, nodes };
      validateWorkflowRoles(draft, agentRoles);
      const nextWorkspace = agentRoles.length > project.agentRoles.length
        ? withAgentRoles(workspace, project, agentRoles)
        : workspace;
      insertWorkflow(draft, nextWorkspace, projectId, true);
    },

    activateWorkflow: (id) => {
      const { workspace, loading, loadError } = get();
      const key = placementKey(id);
      const placement = workspace.placements[key];
      if (loading || loadError || !placement?.draft) return;
      const placements = { ...workspace.placements, [key]: { ...placement, draft: undefined } };
      commit({ workspace: { ...workspace, placements } });
    },

    importWorkflow: ({ workflow, agentRoles }) => {
      const state = get();
      const { workflows } = state;
      const locale = getLocale();
      const idTaken = [...workflows, ...getWorkflowExamples(locale)].some(({ id }) => id === workflow.id);
      addWorkflow(updateTimestamp({
        ...workflow,
        id: idTaken ? createId('workflow') : workflow.id,
        metadata: { ...workflow.metadata, name: uniqueName(workflow.metadata.name, workflows.map(({ metadata }) => metadata), locale) },
      }), targetProject(state), undefined, agentRoles);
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
        metadata: { ...copy.metadata, name: uniqueName(name, workflows.map(({ metadata }) => metadata), locale), createdAt: now, updatedAt: now },
      }, targetProject(state, selection), state.workspace.placements[placementKey(workflow.id)]?.draft);
    },

    updateWorkflow: (id, name, projectId) => {
      const trimmed = name.trim();
      const { workflows, workspace, canvasHistories, loading, loadError } = get();
      const workflow = workflows.find((item) => item.id === id);
      const destination = workspace.projects.find((project) => project.id === projectId);
      const key = placementKey(id);
      const placement = workspace.placements[key];
      if (loading || loadError || !trimmed || !workflow || !destination || !placement) return;
      const moved = placement.projectId !== projectId;
      if (!moved && workflow.metadata.name === trimmed) return;
      const updated = updateTimestamp({ ...workflow, metadata: { ...workflow.metadata, name: trimmed } });
      if (!moved) {
        commit({ workflows: workflows.map((item) => item === workflow ? updated : item) });
        return;
      }
      const source = workspace.projects.find(({ id }) => id === placement.projectId)!;
      const history = canvasHistories.get(id);
      const graphs = history ? [updated, ...history.past, ...history.future] : [updated];
      const copied = copyRoles(destination, source.agentRoles, graphs);
      const nextWorkflows = workflows.map((item) => item === workflow ? copied.remap(updated) : item);
      const placements = { ...workspace.placements, [key]: { ...placement, projectId, position: null } };
      const links = workspace.links.filter(({ from, to }) => from.workflowId !== id && to.workflowId !== id);
      const projects = workspace.projects.map((item) => item === destination ? copied.project : item);
      commit({
        workflows: nextWorkflows,
        workspace: placeUnpositionedFrames({ ...workspace, projects, placements, links }, nextWorkflows),
        canvasHistories: history ? new Map(canvasHistories).set(id, mapCanvasHistory(history, copied.remap)) : canvasHistories,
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
