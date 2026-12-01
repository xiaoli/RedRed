import { useEffect, useRef, useState } from 'react';
import { cancelWorkflow, getWorkflowRun, startWorkflow } from '../lib/api';
import { LocalizedError, asError, errorText } from '../lib/i18n';
import { createId } from '../lib/workflowFile';
import type { WorkflowRunOptions } from '../lib/workflowLinks';
import type { Workflow, WorkflowRun } from '../types';

export function useWorkflowRun() {
  const activeId = useRef<string | null>(null);
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [canCancel, setCanCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [backgroundId, setBackgroundId] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<Error | null>(null);

  useEffect(() => {
    if (!backgroundId) return;
    let current = true;
    let timer: number | undefined;

    async function refresh(id: string) {
      try {
        const snapshot = await getWorkflowRun(id);
        if (!current) return;
        setRun(snapshot);
        setRefreshError(null);
        if (snapshot.status !== 'running') {
          activeId.current = null;
          setCanCancel(false);
          setCancelling(false);
          setError(null);
          setBackgroundId(null);
          return;
        }
      } catch (problem) {
        if (!current) return;
        const error = asError(problem);
        setRefreshError(new LocalizedError((messages) => messages.run.refreshError(errorText(error, messages))));
      }
      timer = window.setTimeout(() => void refresh(id), 750);
    }

    void refresh(backgroundId);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [backgroundId]);

  async function start(workflow: Workflow, inputs: Record<string, string>, options?: WorkflowRunOptions, projectId?: string) {
    if (activeId.current) return;
    const id = createId('run-elixir');
    let watching = false;
    activeId.current = id;
    setError(null);
    setRefreshError(null);
    const initialRun: WorkflowRun = {
      id,
      workflowId: workflow.id,
      workflowName: workflow.metadata.name,
      status: 'running',
      startedAt: Date.now(),
      finishedAt: null,
      trigger: { type: 'manual' },
      nodes: workflow.nodes.map((node) => ({
        id: node.id,
        label: node.data.label,
        nodeType: node.type,
        status: 'waiting',
        startedAt: null,
        finishedAt: null,
        result: null,
        error: null,
      })),
      error: null,
    };
    setRun(initialRun);
    try {
      const snapshot = await startWorkflow(id, workflow, inputs, options, projectId);
      setRun(snapshot);
      if (snapshot.status === 'running') {
        watching = true;
        setCanCancel(true);
        setBackgroundId(id);
      }
    } catch (problem) {
      setRun(null);
      const error = asError(problem);
      setError(new LocalizedError((messages) => messages.run.startError(errorText(error, messages))));
    } finally {
      if (!watching) {
        activeId.current = null;
        setCanCancel(false);
        setCancelling(false);
      }
    }
  }

  async function cancel() {
    const id = activeId.current;
    if (!id || !canCancel || cancelling) return;
    setError(null);
    setCancelling(true);
    try {
      await cancelWorkflow(id);
    } catch (problem) {
      if (activeId.current !== id) return;
      const error = asError(problem);
      setError(new LocalizedError((messages) => messages.run.cancelError(errorText(error, messages))));
      setCancelling(false);
    }
  }

  function reset() {
    if (activeId.current) return;
    setRun(null);
    setError(null);
    setRefreshError(null);
  }

  return { run, error: error ?? refreshError, canCancel, cancelling, start, cancel, reset, isActive: () => activeId.current !== null };
}
