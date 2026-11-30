import { invoke, isTauri } from '@tauri-apps/api/core';
import type { KnowledgeDocument } from '../types';
import { getLocale, getMessages } from './i18n';
import { createId } from './workflowFile';

export const maxAgentKnowledgeBytes = 32 * 1024;

export function listKnowledgeDocuments(projectId: string) {
  if (!isTauri()) return Promise.resolve([] as KnowledgeDocument[]);
  return invoke<KnowledgeDocument[]>('list_knowledge_documents', { projectId, locale: getLocale() });
}

export async function importKnowledgeDocument(projectId: string) {
  const locale = getLocale();
  const documentId = createId('document');
  const imported = await invoke<boolean>('import_knowledge_document', {
    projectId, documentId, locale, title: getMessages(locale).knowledge.importFile,
  });
  return imported ? documentId : null;
}

export function readKnowledgeDocument(projectId: string, documentId: string) {
  return invoke<string>('read_knowledge_document', { projectId, documentId, locale: getLocale() });
}

export function shareKnowledgeDocument(projectId: string, documentId: string, targetProjectId: string, enabled: boolean) {
  return invoke<void>('share_knowledge_document', { projectId, documentId, targetProjectId, enabled, locale: getLocale() });
}

export function deleteKnowledgeDocument(projectId: string, documentId: string) {
  return invoke<void>('delete_knowledge_document', { projectId, documentId, locale: getLocale() });
}
