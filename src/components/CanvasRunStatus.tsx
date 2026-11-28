import { createContext, useContext } from 'react';
import type { WorkflowNodeRun } from '../types';
import { RunStatusBadge } from './RunStatusBadge';

export const CanvasRunStatus = createContext<ReadonlyMap<string, WorkflowNodeRun>>(new Map());

export function CanvasRunBadge({ id }: { id: string }) {
  const status = useContext(CanvasRunStatus).get(id)?.status;
  return status && <RunStatusBadge status={status} />;
}
