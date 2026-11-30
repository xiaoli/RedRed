import { useCallback, useEffect, useRef, useState } from 'react';
import type { KnowledgeDocument } from '../types';
import { asError } from '../lib/i18n';
import { listKnowledgeDocuments } from '../lib/knowledge';

export function useKnowledgeDocuments(projectId: string | undefined) {
  const [state, setState] = useState<{ projectId: string; documents: KnowledgeDocument[] | null; error: Error | null }>();
  const request = useRef(0);

  const refresh = useCallback(async () => {
    if (!projectId) return;
    const id = ++request.current;
    try {
      const documents = await listKnowledgeDocuments(projectId);
      if (id === request.current) setState({ projectId, documents, error: null });
    } catch (problem) {
      if (id === request.current) setState({ projectId, documents: null, error: asError(problem) });
    }
  }, [projectId]);

  useEffect(() => {
    void refresh();
    return () => { request.current += 1; };
  }, [refresh]);

  const current = state?.projectId === projectId ? state : undefined;
  return { documents: current?.documents ?? null, error: current?.error ?? null, refresh };
}
