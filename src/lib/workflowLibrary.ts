import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Workflow } from '../types';
import { LocalizedError, getLocale } from './i18n';
import { normalizeWorkflow } from './workflowFile';
import { emptyWorkspace, normalizeWorkspace, type WorkspaceLayout, type WorkspaceSelection } from './workspaceLayout';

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
  return {
    ...library,
    workflows,
    workspace: normalizeWorkspace(library.workspace, workflows),
  };
}

export async function writeWorkflowLibrary(revision: number, contents: WorkflowLibraryContents): Promise<number> {
  const library = { ...contents, workflows: contents.workflows.map(normalizeWorkflow) };
  if (isTauri()) return invoke<number>('save_workflow_library', { revision, contents: library, locale: getLocale() });
  if (readFromBrowser().revision !== revision) {
    throw new LocalizedError(({ file }) => file.libraryConflict);
  }
  const nextRevision = revision + 1;
  localStorage.setItem(key, JSON.stringify({ ...library, revision: nextRevision }));
  return nextRevision;
}
