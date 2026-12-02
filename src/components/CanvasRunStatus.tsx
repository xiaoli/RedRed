import { createContext, useContext } from 'react';
import type { WorkflowNodeRun } from '../types';
import { RunStatusBadge, nodeDisplayStatus } from './RunStatusBadge';

export const CanvasRunStatus = createContext<ReadonlyMap<string, WorkflowNodeRun>>(new Map());

export function CanvasRunBadge({ id }: { id: string }) {
  const node = useContext(CanvasRunStatus).get(id);
  return node && <RunStatusBadge status={nodeDisplayStatus(node)} />;
}
