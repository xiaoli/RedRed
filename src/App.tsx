import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ContactRound, Copy, Download, FolderOpen, History, PackagePlus, PanelLeft, Play, Plus, Settings, Sparkles, TestTube2, X } from 'lucide-react';
import { ReactFlowProvider } from '@xyflow/react';
import { AgentTester } from './components/AgentTester';
import { FlowEditor } from './components/FlowEditor';
import { LanguageSelect } from './components/LanguageSelect';
import { NodePropertiesPanel } from './components/NodePropertiesPanel';
import { ProjectKnowledgeDialog } from './components/ProjectKnowledgeDialog';
import { ProjectRolesDialog } from './components/ProjectRolesDialog';
import { ProjectSettings } from './components/ProjectSettings';
import { Settings as SettingsPanel } from './components/Settings';
import { WorkflowDialog } from './components/WorkflowDialog';
import { WorkflowHistoryDialog } from './components/WorkflowHistoryDialog';
import { WorkflowPlannerDialog } from './components/WorkflowPlannerDialog';
import { WorkflowRunPanel } from './components/WorkflowRunPanel';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import { useKnowledgeDocuments } from './hooks/useKnowledgeDocuments';
import { useWorkflowRun } from './hooks/useWorkflowRun';
import { createWorkflowRunRequest, exportWorkflow, importWorkflow, installCodeReviewExamplePlugin, listPlugins, syncProjectSchedules } from './lib/api';
import { emptyAgentSettings, resolveAgent } from './lib/agentRoles';
import { LocalizedError, asError, errorText, useLocaleStore, useMessages, type Message } from './lib/i18n';
import { codeReviewExampleId, getWorkflowExamples, meetingExampleId } from './lib/workflowExamples';
import { createId, maxWorkflowReviewRounds } from './lib/workflowFile';
import { compileProjectRun, validateLink, workflowEntryNodes } from './lib/workflowLinks';
import { examplesProjectId, frameId, personalProjectId, placementKey, type WorkspaceSelection } from './lib/workspaceLayout';
import { getSelectedWorkflow, useWorkflowStore } from './stores/useWorkflowStore';
import { useSystemStore } from './stores/useSystemStore';
import type { AgentNodeData, AgentRole, PluginSummary, WorkflowNode, WorkflowRun } from './types';

const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const noProjectRoles: readonly AgentRole[] = [];
const roleOptionPrefix = 'role:';

type WorkspaceDialog = { mode: 'project'; id?: string } | { mode: 'workflow'; id?: string; projectId: string };

function App() {
  const locale = useLocaleStore((state) => state.locale);
  const messages = useMessages();
  const { canvas, common, node: nodeMessages, run, workspace, workflows, projects: projectText, workflowPlanner } = messages;
  const { selection, workflows: savedWorkflows, loading, loadError, saving, saveError, initialize, retrySave, openSelection, editCanvas, updateNodeData } = useWorkflowStore();
  const { projects, placements, links } = useWorkflowStore((state) => state.workspace);
  const systemConfig = useSystemStore((state) => state.config);
  const currentWorkflow = useWorkflowStore((state) => getSelectedWorkflow(state, locale));
  const [showLibrary, setShowLibrary] = useState(true);
  const [workspaceDialog, setWorkspaceDialog] = useState<WorkspaceDialog | null>(null);
  const [showPlanner, setShowPlanner] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ target: WorkspaceSelection } | null>(null);
  const [showFrame, setShowFrame] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [nodeChoice, setNodeChoice] = useState('agent');
  const [testAgent, setTestAgent] = useState<AgentNodeData | null>(null);
  const [showRunPanel, setShowRunPanel] = useState(false);
  const [exampleModelId, setExampleModelId] = useState('');
  const [showRunHistory, setShowRunHistory] = useState(false);
  const [showKnowledge, setShowKnowledge] = useState(false);
  const [showRoles, setShowRoles] = useState(false);
  const [plugins, setPlugins] = useState<PluginSummary[] | null>(null);
  const [pluginError, setPluginError] = useState<Error | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [installingExamplePlugin, setInstallingExamplePlugin] = useState(false);
  const [fileNotice, setFileNotice] = useState<{ text: Message; error?: boolean } | null>(null);
  const pluginRequest = useRef(0);
  const propertyEditGroup = useRef<symbol>();
  const execution = useWorkflowRun();
  const running = execution.run?.status === 'running';
  const isExample = selection?.kind === 'example';
  const readOnly = isExample || running || !!loadError;
  const canManage = !loading && !loadError && !fileBusy && !running;
  const selectedKey = selection ? frameId(selection) : '';
  const selectedNode = currentWorkflow?.nodes.find((node) => node.id === selectedNodeId);
  const managingWorkflow = useWorkflowStore((state) => workspaceDialog?.mode === 'workflow' ? state.workflows.find((workflow) => workflow.id === workspaceDialog.id) : undefined);
  const managingProject = workspaceDialog?.mode === 'project' ? projects.find(({ id }) => id === workspaceDialog.id) : undefined;
  const projectChoices = projects.map(({ id, name, agentRoles }) => ({ id, name: name ?? projectText.personal, agentRoles }));
  const currentProjectId = selection?.kind === 'project' ? selection.id : isExample ? examplesProjectId : currentWorkflow && placements[placementKey(currentWorkflow.id)]?.projectId;
  const activeCanvasProjectId = currentProjectId ?? personalProjectId;
  const currentProjectName = currentProjectId === examplesProjectId ? projectText.examples : projectChoices.find(({ id }) => id === currentProjectId)?.name;
  const currentProject = projects.find(({ id }) => id === currentProjectId);
  const currentProjectRoles = currentProject?.agentRoles ?? noProjectRoles;
  const selectedAgentData = selectedNode?.type === 'agent' ? selectedNode.data : undefined;
  const nodeRole = currentProjectRoles.find(({ id }) => nodeChoice === roleOptionPrefix + id);
  const nodeType = nodeChoice === 'input' || nodeChoice === 'condition' || nodeChoice === 'output' ? nodeChoice : 'agent';
  const availableNodeChoice = nodeRole ? nodeChoice : nodeType;
  if (nodeChoice !== availableNodeChoice) setNodeChoice(availableNodeChoice);
  const selectedDraft = currentWorkflow && placements[placementKey(currentWorkflow.id)]?.draft;
  const selectedProject = selection?.kind === 'project' ? currentProject : undefined;
  const knowledgeProjectId = currentProjectId === examplesProjectId || loadError ? undefined : currentProjectId;
  const knowledgeLibrary = useKnowledgeDocuments(showRoles || showKnowledge || selectedAgentData ? knowledgeProjectId : undefined);
  const agentResources = {
    plugins,
    pluginError,
    knowledge: knowledgeProjectId ? {
      projectId: knowledgeProjectId,
      documents: knowledgeLibrary.documents,
      error: knowledgeLibrary.error,
      onOpen: () => setShowKnowledge(true),
    } : undefined,
  };
  const projectGraph = useMemo(() => {
    if (!selectedProject || !currentProjectName) return;
    const allWorkflows = savedWorkflows.filter(({ id }) => placements[placementKey(id)]?.projectId === selectedProject.id);
    const workflows = allWorkflows.filter(({ id }) => !placements[placementKey(id)].draft);
    const projectLinks = links.filter(({ from }) => placements[placementKey(from.workflowId)]?.projectId === selectedProject.id);
    const errors = new Map(projectLinks.flatMap((link) => {
      const error = validateLink(link, workflows, placements, projectLinks.filter(({ id }) => id !== link.id));
      return error ? [[link.id, error] as const] : [];
    }));
    const run = errors.size ? undefined : compileProjectRun(frameId({ kind: 'project', id: selectedProject.id }), currentProjectName,
      workflows.slice().reverse(), projectLinks, placements, selectedProject.queue === 'priority');
    return { count: allWorkflows.length, workflows, links: projectLinks, errors, run };
  }, [selectedProject, savedWorkflows, currentProjectName, placements, links]);
  const projectSchedulePlans = useMemo(() => projects.flatMap((project) => {
    if (!project.dailyAt) return [];
    const projectWorkflows = savedWorkflows.filter(({ id }) => {
      const placement = placements[placementKey(id)];
      return placement?.projectId === project.id && !placement.draft;
    });
    if (!projectWorkflows.length) return [];
    const projectLinks = links.filter(({ from }) => placements[placementKey(from.workflowId)]?.projectId === project.id);
    const invalidLink = projectLinks.some((link) => validateLink(link, projectWorkflows, placements, projectLinks.filter(({ id }) => id !== link.id)));
    if (invalidLink) return [];
    const projectName = project.name ?? projectText.personal;
    const compiled = compileProjectRun(
      frameId({ kind: 'project', id: project.id }),
      projectName,
      projectWorkflows.slice().reverse(),
      projectLinks,
      placements,
      project.queue === 'priority',
    );
    const inputs = Object.fromEntries(workflowEntryNodes(compiled.workflow, compiled.options.handoffs).map((node) => {
      const fallback = node.type === 'input' ? node.data.defaultValue ?? '' : '';
      return [node.id, project.scheduleInputs[node.id] ?? fallback];
    }));
    return [{
      projectId: project.id,
      projectName,
      dailyAt: project.dailyAt,
      request: createWorkflowRunRequest(compiled.workflow, inputs, compiled.options, true, project.agentRoles),
    }];
  }), [projects, savedWorkflows, placements, links, projectText.personal, systemConfig]);
  const runTarget = currentWorkflow ?? projectGraph?.run?.workflow;
  const trackedRun = execution.run;
  const canvasRun = trackedRun && (trackedRun.workflowId === runTarget?.id ||
    (selectedProject && trackedRun.workflowId === 'project:' + selectedProject.id)) ? trackedRun : null;
  const missingExamplePlugin = isExample && currentWorkflow?.id === codeReviewExampleId && plugins?.every((plugin) => plugin.id !== 'code-review');

  if (selectedNodeId !== null && !selectedNode) setSelectedNodeId(null);

  const refreshPlugins = useCallback(async () => {
    const request = ++pluginRequest.current;
    try {
      const installed = await listPlugins();
      if (request !== pluginRequest.current) return;
      setPlugins(installed);
      setPluginError(null);
    } catch (problem) {
      if (request !== pluginRequest.current) return;
      setPlugins(null);
      setPluginError(asError(problem));
    }
  }, []);

  useLayoutEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  useEffect(() => {
    void initialize();
    void refreshPlugins();
  }, [initialize, refreshPlugins]);

  useEffect(() => {
    if (loading || loadError || saving || saveError) return;
    const timeout = window.setTimeout(() => {
      void syncProjectSchedules(projectSchedulePlans).catch((problem) => {
        const error = asError(problem);
        setFileNotice({
          text: (currentMessages) => currentMessages.projects.scheduleSyncError(errorText(error, currentMessages)),
          error: true,
        });
      });
    }, 400);
    return () => window.clearTimeout(timeout);
  }, [loading, loadError, saving, saveError, projectSchedulePlans, systemConfig, locale]);

  function changeSelection(action: () => void, focus = false, preserveRun = false) {
    if (execution.isActive() && !preserveRun) return;
    const previous = useWorkflowStore.getState().selection;
    action();
    const next = useWorkflowStore.getState().selection;
    if (focus && next) setFocusRequest({ target: next });
    if (previous === next) return;
    setSelectedNodeId(null);
    setShowFrame(!!next);
    setShowRunPanel(false);
    setExampleModelId('');
    setTestAgent(null);
    setShowKnowledge(false);
    setShowRoles(false);
    setFileNotice(null);
    if (!preserveRun) execution.reset();
  }

  async function resumeRun(run: WorkflowRun, toolsConfirmed: boolean) {
    if (fileBusy) throw new LocalizedError((messages) => messages.run.resumeWhileFileOpen);
    await execution.resume(run, toolsConfirmed);

    const { workflows, workspace: { projects } } = useWorkflowStore.getState();
    const project = projects.find(({ id }) => frameId({ kind: 'project', id }) === run.workflowId || 'project:' + id === run.workflowId);
    let target: WorkspaceSelection | undefined;
    if (project) target = { kind: 'project', id: project.id };
    else if (workflows.some(({ id }) => id === run.workflowId)) target = { kind: 'workflow', id: run.workflowId };
    else if (getWorkflowExamples(locale).some(({ id }) => id === run.workflowId)) target = { kind: 'example', id: run.workflowId };
    if (target) {
      const next = target;
      changeSelection(() => openSelection(next), true, true);
      setShowRunPanel(true);
    }
  }

  function selectOnCanvas(target: WorkspaceSelection, nodeId: string | null = null, focus = false) {
    if (execution.isActive() || fileBusy) return;
    changeSelection(() => openSelection(target), focus);
    setSelectedNodeId(nodeId);
    setShowFrame(!nodeId);
  }

  function openWorkflowDialog(id: string) {
    const projectId = placements[placementKey(id)]?.projectId ?? personalProjectId;
    setWorkspaceDialog({ mode: 'workflow', id, projectId });
  }

  function openMeetingExample(modelId: string) {
    if (execution.isActive() || fileBusy || useWorkflowStore.getState().loading) return;
    changeSelection(() => openSelection({ kind: 'example', id: meetingExampleId }), true);
    setExampleModelId(modelId);
    setShowRunPanel(true);
    setShowSettings(false);
  }

  async function installExamplePlugin() {
    setInstallingExamplePlugin(true);
    setFileNotice(null);
    try {
      await installCodeReviewExamplePlugin();
      await refreshPlugins();
      setFileNotice({ text: ({ workspace }) => workspace.installedExample });
    } catch (problem) {
      await refreshPlugins();
      const error = asError(problem);
      setFileNotice({ text: (messages) => messages.workspace.installExampleError(errorText(error, messages)), error: true });
    } finally {
      setInstallingExamplePlugin(false);
    }
  }

  const addWorkflowNode = () => {
    if (!currentWorkflow || !selection || readOnly || fileBusy || execution.isActive()) return;
    const count = currentWorkflow.nodes.length;
    const base = {
      id: createId('node'),
      position: { x: 80 + (count % 3) * 250, y: 70 + Math.floor(count / 3) * 165 },
    };
    let node: WorkflowNode;
    switch (nodeType) {
      case 'agent':
        node = {
          ...base, type: 'agent',
          data: nodeRole ? { label: nodeRole.name, roleId: nodeRole.id } : { label: nodeMessages.newAgent, ...emptyAgentSettings },
        };
        break;
      case 'input':
        node = { ...base, type: 'input', data: { label: canvas.types.input, defaultValue: '' } };
        break;
      case 'output':
        node = { ...base, type: 'output', data: { label: canvas.types.output } };
        break;
      case 'condition':
        node = { ...base, type: 'condition', data: { label: canvas.types.condition, field: '' } };
        break;
    }
    editCanvas(currentWorkflow.id, (graph) => ({ ...graph, nodes: [...graph.nodes, node] }));
    setSelectedNodeId(node.id);
    setFocusRequest({ target: selection });
  };

  const handleFile = async (operation: 'import' | 'export') => {
    if (fileBusy || (operation === 'import' && (!canManage || execution.isActive()))) return;
    setFileBusy(true);
    setFileNotice(null);
    try {
      if (operation === 'import') {
        const workflow = await importWorkflow();
        if (workflow && !execution.isActive()) {
          changeSelection(() => useWorkflowStore.getState().importWorkflow(workflow), true);
          const imported = getSelectedWorkflow(useWorkflowStore.getState());
          if (imported) setFileNotice({ text: ({ workspace }) => workspace.imported(imported.metadata.name) });
        }
      } else if (currentWorkflow && await exportWorkflow(currentWorkflow, currentProjectRoles)) {
        setFileNotice({ text: ({ workspace }) => workspace.exported(currentWorkflow.metadata.name) });
      }
    } catch (problem) {
      const error = asError(problem);
      setFileNotice({
        text: (messages) => {
          const format = operation === 'import' ? messages.workspace.importError : messages.workspace.exportError;
          return format(errorText(error, messages));
        },
        error: true,
      });
    } finally {
      setFileBusy(false);
    }
  };

  return (
    <div className="flex h-screen flex-col bg-gray-50">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-white px-4 py-3">
        <div className="flex min-w-0 max-w-full items-center gap-3">
          <button
            type="button"
            onClick={() => setShowLibrary(!showLibrary)}
            title={showLibrary ? workspace.hideLibrary : workspace.showLibrary}
            aria-label={showLibrary ? workspace.hideLibrary : workspace.showLibrary}
            aria-controls="workflow-sidebar"
            aria-expanded={showLibrary}
            className={button + ' shrink-0'}
          >
            <PanelLeft className="h-4 w-4" />
          </button>
          <h1 className="text-xl font-bold text-gray-800">RedRed</h1>
          <p className="max-w-64 truncate text-sm text-gray-700" title={currentWorkflow?.metadata.name ?? currentProjectName}>{currentWorkflow?.metadata.name ?? currentProjectName}</p>
          {!loading && !loadError && <span role="status" className={'shrink-0 text-xs ' + (saveError ? 'text-red-700' : 'text-gray-500')}>
            {saveError ? workspace.unsaved : saving ? workspace.saving : workspace.saved}
          </span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selection?.kind === 'example' && (
            <button type="button" onClick={() => changeSelection(() => useWorkflowStore.getState().copyWorkflow(selection), true)} disabled={!canManage} className={button}>
              <Copy className="h-4 w-4" /> {workflows.copyExample}
            </button>
          )}
          {selection?.kind === 'workflow' && <div className="flex gap-1">
            <select
              aria-label={canvas.nodeType}
              value={availableNodeChoice}
              disabled={!canManage}
              onChange={(event) => setNodeChoice(event.target.value)}
              className={button + ' max-w-48 truncate'}
            >
              <option value="agent">{canvas.types.agent}</option>
              <option value="input">{canvas.types.input}</option>
              <option value="condition">{canvas.types.condition}</option>
              <option value="output">{canvas.types.output}</option>
              {currentProjectRoles.length > 0 && (
                <optgroup label={projectText.agentRoles}>
                  {currentProjectRoles.map(({ id, name }) => <option key={id} value={roleOptionPrefix + id}>{name}</option>)}
                </optgroup>
              )}
            </select>
            <button onClick={addWorkflowNode} disabled={!canManage} className={button}>
              <Plus className="h-4 w-4" /> {workspace.addNode}
            </button>
          </div>}
          {currentProject && (
            <button type="button" disabled={!canManage} onClick={() => setShowRoles(true)} className={button}>
              <ContactRound aria-hidden="true" className="h-4 w-4" /> {projectText.agentRoles}
            </button>
          )}
          <button type="button" onClick={() => setShowPlanner(true)} disabled={!canManage} className={button}>
            <Sparkles aria-hidden="true" className="h-4 w-4 text-blue-600" /> {workflowPlanner.open}
          </button>
          <button onClick={() => void handleFile('import')} disabled={!canManage} className={button}>
            <FolderOpen className="h-4 w-4" /> {workspace.importWorkflow}
          </button>
          <button onClick={() => void handleFile('export')} disabled={fileBusy || !currentWorkflow} className={button}>
            <Download className="h-4 w-4" /> {workspace.exportWorkflow}
          </button>
          {selectedAgentData && !showRunPanel && !readOnly && (
            <button onClick={() => setTestAgent(resolveAgent(selectedAgentData, currentProjectRoles))} className={button}>
              <TestTube2 className="h-4 w-4" /> {workspace.testNode}
            </button>
          )}
          <button
            onClick={() => setShowRunPanel(true)}
            disabled={loading || fileBusy || !runTarget?.nodes.length}
            aria-expanded={showRunPanel}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-4 w-4" /> {running ? run.status.running : selectedProject ? projectText.run : run.button}
          </button>
          <button onClick={() => setShowRunHistory(true)} disabled={fileBusy} className={button}>
            <History className="h-4 w-4" /> {messages.history.title}
          </button>
          <button onClick={() => setShowSettings(true)} aria-label={common.settings} title={common.settings} className={button}>
            <Settings className="h-4 w-4" />
          </button>
          <LanguageSelect />
        </div>
      </header>

      {(loadError || saveError) && (
        <div className="flex items-center justify-between gap-3 bg-red-50 px-4 py-2 text-sm text-red-800">
          <p role="alert" className="min-w-0 break-words">{loadError ? workspace.loadError(errorText(loadError, messages)) : saveError && workspace.saveError(errorText(saveError, messages))}</p>
          <button type="button" onClick={() => void (loadError ? initialize() : retrySave())} className={button + ' shrink-0'}>{common.retry}</button>
        </div>
      )}

      {fileNotice && (
        <div className={'flex items-center justify-between gap-3 px-4 py-2 text-sm ' +
          (fileNotice.error ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-800')}
        >
          <p role={fileNotice.error ? 'alert' : 'status'} className="break-words">{fileNotice.text(messages)}</p>
          <button aria-label={workspace.closeNotice} onClick={() => setFileNotice(null)}><X className="h-4 w-4" /></button>
        </div>
      )}

      <main className="flex min-h-0 flex-1 overflow-hidden">
        {showLibrary && (
          <WorkspaceSidebar
            disabled={running || fileBusy}
            onOpen={(target) => selectOnCanvas(target, null, target.kind !== 'project')}
            onNewProject={() => setWorkspaceDialog({ mode: 'project' })}
            onNewWorkflow={(projectId) => setWorkspaceDialog({ mode: 'workflow', projectId })}
            onManage={openWorkflowDialog}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {!loading && (
            <ReactFlowProvider key={activeCanvasProjectId}>
              <FlowEditor
                projectId={activeCanvasProjectId}
                locked={running || fileBusy || !!loadError || showRoles}
                historyBlocked={showSettings || showRunHistory || showKnowledge || showPlanner || !!workspaceDialog || !!testAgent}
                selection={selection}
                selectedNodeId={selectedNodeId}
                focusRequest={focusRequest}
                onSelect={selectOnCanvas}
                onClearNode={() => setSelectedNodeId(null)}
                run={canvasRun}
                runPanelVisible={showRunPanel}
              />
            </ReactFlowProvider>
          )}
        </div>
        {showFrame && !selectedNode && !showRunPanel && !running && selection && (currentProjectName || currentWorkflow) && (
          <aside aria-label={selection.kind === 'project' ? projectText.details : workflows.details} className="workspace-inspector w-64 shrink-0 space-y-4 overflow-y-auto border-l border-slate-200 bg-white p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs text-slate-500">{selection.kind === 'project' ? projectText.details : currentProjectName}</p>
                <h2 className="mt-1 break-words font-semibold text-slate-900">{currentWorkflow?.metadata.name ?? currentProjectName}</h2>
              </div>
              <button type="button" onClick={() => setShowFrame(false)} aria-label={projectText.closeProperties} className="shrink-0 rounded p-1 text-slate-600 hover:bg-slate-100">
                <X className="h-4 w-4" />
              </button>
            </div>
            {selectedProject && projectGraph && (
              <>
                <p className="text-sm text-slate-600">{projectText.workflowCount(projectGraph.count)}</p>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={!canManage} onClick={() => setWorkspaceDialog({ mode: 'workflow', projectId: selectedProject.id })} className={button}>
                    <Plus className="h-4 w-4" /> {workflows.new}
                  </button>
                  <button type="button" disabled={!canManage} onClick={() => setWorkspaceDialog({ mode: 'project', id: selectedProject.id })} className={button}>{projectText.manage}</button>
                </div>
                <button type="button" disabled={!canManage} onClick={() => setShowKnowledge(true)} className={button}>
                  <BookOpen aria-hidden="true" className="h-4 w-4" /> {messages.knowledge.title}
                </button>
                {!!projectGraph.errors.size && <p role="alert" className="text-xs text-red-800">{projectText.invalidLinks}</p>}
                <ProjectSettings key={selectedProject.id} project={selectedProject} workflows={projectGraph.workflows} links={projectGraph.links} errors={projectGraph.errors} disabled={!canManage} />
              </>
            )}
            {currentWorkflow?.metadata.description && <p className="break-words text-sm text-slate-600">{currentWorkflow.metadata.description}</p>}
            {selection.kind === 'workflow' && (
              <>
                {selectedDraft && (
                  <div className="space-y-2 rounded-lg border border-blue-100 bg-blue-50 p-3">
                    <h3 className="text-sm font-semibold text-slate-900">{workflowPlanner.draft}</h3>
                    <p className="text-xs leading-5 text-slate-700">{workflowPlanner.activationHint}</p>
                    <button
                      type="button"
                      disabled={!canManage || !currentWorkflow.nodes.length}
                      onClick={() => useWorkflowStore.getState().activateWorkflow(selection.id)}
                      className={button}
                    >
                      {workflowPlanner.activate}
                    </button>
                  </div>
                )}
                <label className="block space-y-1.5 text-xs font-medium text-slate-600">
                  <span>{workflows.priority}</span>
                  <select
                    aria-label={workflows.priority}
                    value={placements[placementKey(selection.id)]?.priority ?? 0}
                    disabled={!canManage}
                    onChange={(event) => useWorkflowStore.getState().setWorkflowPriority(selection.id, Number(event.target.value))}
                    className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900"
                  >
                    {workflows.priorities.map((label, priority) => <option key={priority} value={priority}>{label}</option>)}
                  </select>
                </label>
                <button type="button" disabled={!canManage} onClick={() => openWorkflowDialog(selection.id)} className={button}>{workflows.manage}</button>
              </>
            )}
            {missingExamplePlugin && (
              <button type="button" onClick={() => void installExamplePlugin()} disabled={installingExamplePlugin} className={button}>
                <PackagePlus className="h-4 w-4" /> {installingExamplePlugin ? common.installing : workspace.installExample}
              </button>
            )}
          </aside>
        )}
        {currentWorkflow && selectedNode?.type === 'agent' && (
          <div className={showRunPanel || running ? 'hidden' : 'flex shrink-0'}>
            <NodePropertiesPanel
              key={selectedKey + ':' + selectedNode.id}
              nodeData={selectedNode.data}
              roles={currentProjectRoles}
              {...agentResources}
              readOnly={readOnly || fileBusy}
              onClose={() => setSelectedNodeId(null)}
              onSave={(data, role, newRoleName) => {
                const state = useWorkflowStore.getState();
                const workflow = getSelectedWorkflow(state);
                if (execution.isActive() || workflow?.id !== currentWorkflow.id ||
                  workflow.nodes.find((node) => node.id === selectedNode.id)?.data !== selectedNode.data || !knowledgeProjectId) return;
                if (role && !state.workspace.projects.find(({ id }) => id === knowledgeProjectId)?.agentRoles.includes(role)) {
                  throw new LocalizedError(({ projects }) => projects.roleSaveConflict);
                }
                state.saveAgentNode(
                  knowledgeProjectId,
                  currentWorkflow.id,
                  selectedNode.id,
                  data,
                  role?.id,
                  newRoleName,
                );
                setSelectedNodeId((id) => id === selectedNode.id ? null : id);
              }}
              onDeleteRole={(roleId) => {
                if (knowledgeProjectId) useWorkflowStore.getState().deleteAgentRole(knowledgeProjectId, roleId);
              }}
            />
          </div>
        )}
        {currentWorkflow && selectedNode && selectedNode.type !== 'agent' && !showRunPanel && !running && (
          <aside
            onFocusCapture={() => { propertyEditGroup.current = Symbol(); }}
            className="workspace-inspector w-80 shrink-0 space-y-5 overflow-y-auto border-l border-gray-200 bg-white p-4"
          >
            <div className="flex justify-between">
              <h2 className="font-semibold text-gray-800">{canvas.properties[selectedNode.type]}</h2>
              <button onClick={() => setSelectedNodeId(null)} aria-label={nodeMessages.closeProperties} className="text-gray-600">
                <X className="h-5 w-5" />
              </button>
            </div>
            <label className="block space-y-1 text-sm font-medium text-gray-700">
              <span>{nodeMessages.name}</span>
              <input
                value={selectedNode.data.label}
                readOnly={isExample}
                onChange={(event) => updateNodeData(currentWorkflow.id, selectedNode.id, { label: event.target.value }, propertyEditGroup.current)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2"
              />
            </label>
            {selectedNode.type === 'input' && (
              <label className="block space-y-1 text-sm font-medium text-gray-700">
                <span>{nodeMessages.defaultInput}</span>
                <textarea
                  value={selectedNode.data.defaultValue ?? ''}
                  readOnly={isExample}
                  onChange={(event) => updateNodeData(currentWorkflow.id, selectedNode.id, { defaultValue: event.target.value }, propertyEditGroup.current)}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2"
                  rows={4}
                />
              </label>
            )}
            {selectedNode.type === 'condition' && <>
              <label className="block space-y-1 text-sm font-medium text-gray-700">
                <span>{nodeMessages.booleanField}</span>
                <input
                  value={selectedNode.data.field}
                  readOnly={isExample}
                  onChange={(event) => updateNodeData(currentWorkflow.id, selectedNode.id, { field: event.target.value }, propertyEditGroup.current)}
                  spellCheck={false}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 font-mono"
                />
              </label>
              <label className="block space-y-1 text-sm font-medium text-gray-700">
                <span>{nodeMessages.reviewRounds}</span>
                <select
                  value={selectedNode.data.maxReviewRounds ?? ''}
                  disabled={isExample}
                  onChange={(event) => updateNodeData(currentWorkflow.id, selectedNode.id, {
                    maxReviewRounds: event.target.value === '' ? undefined : Number(event.target.value),
                  }, propertyEditGroup.current)}
                  className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2"
                >
                  <option value="">{nodeMessages.noReviewLoop}</option>
                  {Array.from({ length: maxWorkflowReviewRounds }, (_, index) => index + 1).map((count) =>
                    <option key={count} value={count}>{count}</option>
                  )}
                </select>
              </label>
              {selectedNode.data.maxReviewRounds !== undefined && <p className="text-xs text-slate-600">{nodeMessages.reviewLoopHelp}</p>}
            </>}
          </aside>
        )}
        {runTarget && (
          <WorkflowRunPanel
            key={selectedKey}
            workflow={runTarget}
            agentRoles={currentProjectRoles}
            execution={execution}
            run={canvasRun}
            onResume={resumeRun}
            onClose={() => setShowRunPanel(false)}
            visible={showRunPanel}
            fileBusy={fileBusy}
            onFileBusyChange={setFileBusy}
            projectRun={projectGraph?.run?.options}
            projectId={knowledgeProjectId}
            projectWorkflowNames={projectGraph?.run?.workflowNames}
            example={isExample ? {
              modelId: exampleModelId,
              onModelChange: setExampleModelId,
              missingPlugin: !!missingExamplePlugin,
              installingPlugin: installingExamplePlugin,
              onSettings: () => setShowSettings(true),
              onInstallPlugin: () => void installExamplePlugin(),
            } : undefined}
          />
        )}
      </main>

      <SettingsPanel
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
        canTryExample={!loading && !running && !fileBusy}
        onTryExample={openMeetingExample}
        plugins={plugins}
        pluginError={pluginError}
        onRefreshPlugins={refreshPlugins}
      />
      {testAgent && knowledgeProjectId && <AgentTester nodeData={testAgent} projectId={knowledgeProjectId} onClose={() => setTestAgent(null)} />}
      {showRoles && currentProject && currentProjectName && (
        <ProjectRolesDialog key={'roles:' + currentProject.id} project={currentProject} projectName={currentProjectName}
          workflows={savedWorkflows.filter(({ id }) => placements[placementKey(id)]?.projectId === currentProject.id)}
          disabled={!canManage} onClose={() => setShowRoles(false)} {...agentResources} />
      )}
      {showKnowledge && knowledgeProjectId && (
        <ProjectKnowledgeDialog key={'knowledge:' + knowledgeProjectId} projectId={knowledgeProjectId} projects={projectChoices}
          library={knowledgeLibrary} savingProject={saving} onClose={() => setShowKnowledge(false)} />
      )}
      {showRunHistory && <WorkflowHistoryDialog liveRun={execution.run} onResume={resumeRun} onClose={() => setShowRunHistory(false)} fileBusy={fileBusy} onFileBusyChange={setFileBusy} />}
      {showPlanner && (
        <WorkflowPlannerDialog
          projects={projectChoices}
          initialProjectId={currentProjectId && currentProjectId !== examplesProjectId ? currentProjectId : personalProjectId}
          onClose={() => setShowPlanner(false)}
          onSettings={() => {
            setShowPlanner(false);
            setShowSettings(true);
          }}
          onSave={(draft, projectId, roleChoices) => {
            if (!canManage || execution.isActive()) return;
            changeSelection(() => useWorkflowStore.getState().saveWorkflowDraft(draft, projectId, roleChoices), true);
            setShowPlanner(false);
          }}
        />
      )}
      {workspaceDialog && (
        <WorkflowDialog
          mode={workspaceDialog.mode}
          initialName={managingWorkflow?.metadata.name ?? (managingProject ? managingProject.name ?? projectText.personal : undefined)}
          projectPicker={workspaceDialog.mode === 'workflow' ? { id: workspaceDialog.projectId, choices: projectChoices } : undefined}
          onClose={() => setWorkspaceDialog(null)}
          onSave={(name, projectId) => {
            const state = useWorkflowStore.getState();
            if (managingProject) state.renameProject(managingProject.id, name);
            else if (managingWorkflow) {
              state.updateWorkflow(managingWorkflow.id, name, projectId);
              if (workspaceDialog.mode === 'workflow' && workspaceDialog.projectId !== projectId) {
                selectOnCanvas({ kind: 'workflow', id: managingWorkflow.id }, null, true);
              }
            } else if (workspaceDialog.mode === 'project') changeSelection(() => state.createProject(name), true);
            else changeSelection(() => state.createWorkflow(name, projectId), true);
            setWorkspaceDialog(null);
          }}
          onCopy={managingWorkflow ? () => {
            changeSelection(() => useWorkflowStore.getState().copyWorkflow({ kind: 'workflow', id: managingWorkflow.id }), true);
            setWorkspaceDialog(null);
          } : undefined}
          onDelete={managingWorkflow || (managingProject && managingProject.id !== personalProjectId && !Object.values(placements).some(({ projectId }) => projectId === managingProject.id)) ? () => {
            const state = useWorkflowStore.getState();
            if (managingWorkflow) changeSelection(() => state.deleteWorkflow(managingWorkflow.id), true);
            else if (managingProject) changeSelection(() => state.deleteProject(managingProject.id), true);
            setWorkspaceDialog(null);
          } : undefined}
        />
      )}
    </div>
  );
}

export default App;
