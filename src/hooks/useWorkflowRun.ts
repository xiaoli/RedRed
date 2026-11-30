import { useRef, useState } from 'react';
import { cancelWorkflow, executeWorkflow } from '../lib/api';
import { LocalizedError, asError, errorText } from '../lib/i18n';
import { createId } from '../lib/workflowFile';
import type { WorkflowRunOptions } from '../lib/workflowLinks';
import type { Workflow, WorkflowRun } from '../types';

export function useWorkflowRun() {
  const activeId = useRef<string | null>(null);
  const [run, setRun] = useState<WorkflowRun | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [canCancel, setCanCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  async function start(workflow: Workflow, inputs: Record<string, string>, options?: WorkflowRunOptions, projectId?: string) {
    if (activeId.current) return;
    const id = createId('run');
    activeId.current = id;
    setError(null);
    setHistoryError(null);
    setRun({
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
    });
    try {
      const result = await executeWorkflow(id, workflow, inputs, (update) => {
        if (activeId.current !== update.runId) return;
        if (update.type === 'started') setCanCancel(true);
        setRun((current) => {
          if (current?.id !== update.runId || current.status !== 'running') return current;
          return update.type === 'started'
            ? { ...current, startedAt: update.startedAt }
            : { ...current, nodes: current.nodes.map((node) => node.id === update.node.id ? update.node : node) };
        });
      }, options, projectId);
      setRun(result.run);
      setHistoryError(result.historyError);
    } catch (problem) {
      setRun(null);
      const error = asError(problem);
      setError(new LocalizedError((messages) => messages.run.startError(errorText(error, messages))));
    } finally {
      activeId.current = null;
      setCanCancel(false);
      setCancelling(false);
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
    setHistoryError(null);
  }

  return { run, error, historyError, canCancel, cancelling, start, cancel, reset, isActive: () => activeId.current !== null };
}
