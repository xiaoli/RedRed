import { useEffect, useRef, useState } from 'react';
import { cancelWorkflow, getWorkflowRun, resumeWorkflow, startWorkflow } from '../lib/api';
import { LocalizedError, asError, errorText } from '../lib/i18n';
import { createId } from '../lib/workflowFile';
import type { WorkflowRunOptions } from '../lib/workflowLinks';
import type { AgentRole, Workflow, WorkflowRun } from '../types';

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

  function watch(snapshot: WorkflowRun) {
    setRun(snapshot);
    setError(null);
    setRefreshError(null);
    const running = snapshot.status === 'running';
    if (!running) activeId.current = null;
    setCanCancel(running);
    setCancelling(false);
    setBackgroundId(running ? snapshot.id : null);
  }

  async function start(workflow: Workflow, inputs: Record<string, string>, options?: WorkflowRunOptions, projectId?: string, roles: readonly AgentRole[] = []) {
    if (activeId.current) return;
    const id = createId('run-elixir');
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
      watch(await startWorkflow(id, workflow, inputs, options, projectId, roles));
    } catch (problem) {
      activeId.current = null;
      setRun(null);
      const error = asError(problem);
      setError(new LocalizedError((messages) => messages.run.startError(errorText(error, messages))));
    }
  }

  async function resume(previous: WorkflowRun, toolsConfirmed: boolean) {
    if (activeId.current) throw new LocalizedError((messages) => messages.run.alreadyRunning);
    if (!previous.resume) throw new LocalizedError((messages) => messages.run.resumeUnavailable);
    const { id, resume } = previous;
    activeId.current = id;
    try {
      watch(await resumeWorkflow(id, resume, toolsConfirmed));
    } catch (problem) {
      // A lost response can leave a continuation running. Reconnect to the
      // accepted attempt without submitting the request a second time.
      const snapshot = await getWorkflowRun(id).catch(() => null);
      if (snapshot && (snapshot.resumeCount ?? 0) > resume.attempt) {
        watch(snapshot);
        return;
      }
      activeId.current = null;
      throw problem;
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

  return { run, error: error ?? refreshError, canCancel, cancelling, start, resume, cancel, reset, isActive: () => activeId.current !== null };
}
