import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Workflow } from '../types';
import { LocalizedError, getLocale } from './i18n';
import { normalizeWorkflow, validateWorkflowRoles } from './workflowFile';
import { emptyWorkspace, normalizeWorkspace, placementKey, type WorkspaceLayout, type WorkspaceSelection } from './workspaceLayout';

export type WorkflowSelection = { kind: 'workflow' | 'example'; id: string };

export interface WorkflowLibraryContents {
  workflows: Workflow[];
  selection: WorkspaceSelection | null;
  workspace: WorkspaceLayout;
}

interface WorkflowLibrary extends WorkflowLibraryContents {
  revision: number;
}

const key = 'redred-workflow-library';

function readFromBrowser(): WorkflowLibrary {
  const contents = localStorage.getItem(key);
  return contents ? JSON.parse(contents) : { revision: 0, workflows: [], selection: null, workspace: emptyWorkspace };
}

export async function readWorkflowLibrary(): Promise<WorkflowLibrary> {
  const library = isTauri() ? await invoke<WorkflowLibrary>('load_workflow_library', { locale: getLocale() }) : readFromBrowser();
  if (!Number.isSafeInteger(library.revision) || library.revision < 0 || !Array.isArray(library.workflows)) {
    throw new LocalizedError(({ file }) => file.invalidLibrary);
  }
  const workflows = library.workflows.map(normalizeWorkflow);
  if (new Set(workflows.map((workflow) => workflow.id)).size !== workflows.length) {
    throw new LocalizedError(({ file }) => file.duplicateWorkflows);
  }
  const workspace = normalizeWorkspace(library.workspace, workflows);
  const roles = new Map(workspace.projects.map((project) => [project.id, project.agentRoles]));
  for (const workflow of workflows) {
    const placement = workspace.placements[placementKey(workflow.id)];
    validateWorkflowRoles(workflow, roles.get(placement.projectId) ?? []);
  }
  return { ...library, workflows, workspace };
}

export async function writeWorkflowLibrary(revision: number, contents: WorkflowLibraryContents): Promise<number> {
  const workflows = contents.workflows.map(normalizeWorkflow);
  const roles = new Map(contents.workspace.projects.map((project) => [project.id, project.agentRoles]));
  for (const workflow of workflows) {
    const placement = contents.workspace.placements[placementKey(workflow.id)];
    validateWorkflowRoles(workflow, roles.get(placement?.projectId ?? '') ?? []);
  }
  const library = { ...contents, workflows };
  if (isTauri()) return invoke<number>('save_workflow_library', { revision, contents: library, locale: getLocale() });
  if (readFromBrowser().revision !== revision) {
    throw new LocalizedError(({ file }) => file.libraryConflict);
  }
  const nextRevision = revision + 1;
  localStorage.setItem(key, JSON.stringify({ ...library, revision: nextRevision }));
  return nextRevision;
}
