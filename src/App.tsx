import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Copy, Download, FolderOpen, History, PackagePlus, PanelLeft, Play, Plus, Settings, TestTube2, X } from 'lucide-react';
import { AgentTester } from './components/AgentTester';
import { FlowEditor } from './components/FlowEditor';
import { LanguageSelect } from './components/LanguageSelect';
import { NodePropertiesPanel } from './components/NodePropertiesPanel';
import { Settings as SettingsPanel } from './components/Settings';
import { WorkflowDialog } from './components/WorkflowDialog';
import { WorkflowHistoryDialog } from './components/WorkflowHistoryDialog';
import { WorkflowRunPanel } from './components/WorkflowRunPanel';
import { WorkflowSidebar } from './components/WorkflowSidebar';
import { useWorkflowRun } from './hooks/useWorkflowRun';
import { exportWorkflow, importWorkflow, installCodeReviewExamplePlugin, listPlugins } from './lib/api';
import { asError, errorText, useLocaleStore, useMessages, type Message } from './lib/i18n';
import { defaultExampleId } from './lib/workflowExamples';
import { createId } from './lib/workflowFile';
import { getSelectedWorkflow, useWorkflowStore } from './stores/useWorkflowStore';
import type { AgentNodeData, PluginSummary, WorkflowNode } from './types';

const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';

function App() {
  const locale = useLocaleStore((state) => state.locale);
  const messages = useMessages();
  const { canvas, common, node: nodeMessages, run, workspace, workflows } = messages;
  const { selection, loading, loadError, saving, saveError, initialize, retrySave, openWorkflow, editCanvas, updateNodeData } = useWorkflowStore();
  const currentWorkflow = useWorkflowStore((state) => getSelectedWorkflow(state, locale));
  const [showLibrary, setShowLibrary] = useState(true);
  const [workflowDialog, setWorkflowDialog] = useState<{ id?: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [nodeType, setNodeType] = useState<WorkflowNode['type']>('agent');
  const [testAgent, setTestAgent] = useState<AgentNodeData | null>(null);
  const [showRunPanel, setShowRunPanel] = useState(false);
  const [exampleModelId, setExampleModelId] = useState('');
  const [showRunHistory, setShowRunHistory] = useState(false);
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
  const readOnly = isExample || running;
  const canManage = !loading && !loadError && !fileBusy && !running;
  const selectedKey = selection?.kind + ':' + selection?.id;
  const selectedNode = currentWorkflow?.nodes.find((node) => node.id === selectedNodeId);
  const managingWorkflow = useWorkflowStore((state) => state.workflows.find((workflow) => workflow.id === workflowDialog?.id));
  const missingExamplePlugin = isExample && currentWorkflow?.id === 'code-review' && plugins?.every((plugin) => plugin.id !== 'code-review');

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

  function changeWorkflow(action: () => void) {
    if (execution.isActive()) return;
    const previous = useWorkflowStore.getState().selection;
    action();
    const next = useWorkflowStore.getState().selection;
    if (previous === next) return;
    setSelectedNodeId(null);
    setShowRunPanel(false);
    setExampleModelId('');
    setTestAgent(null);
    setFileNotice(null);
    execution.reset();
  }

  function openMeetingExample(modelId: string) {
    if (execution.isActive() || fileBusy || useWorkflowStore.getState().loading) return;
    changeWorkflow(() => openWorkflow({ kind: 'example', id: defaultExampleId }));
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
    if (!currentWorkflow || readOnly || execution.isActive()) return;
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
          data: { label: nodeMessages.newAgent, role: '', modelId: '', systemPrompt: '', pluginIds: [] },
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
  };

  const handleFile = async (operation: 'import' | 'export') => {
    if (fileBusy || (operation === 'import' && (!canManage || execution.isActive()))) return;
    setFileBusy(true);
    setFileNotice(null);
    try {
      if (operation === 'import') {
        const workflow = await importWorkflow();
        if (workflow && !execution.isActive()) {
          changeWorkflow(() => useWorkflowStore.getState().importWorkflow(workflow));
          const imported = getSelectedWorkflow(useWorkflowStore.getState());
          if (imported) setFileNotice({ text: ({ workspace }) => workspace.imported(imported.metadata.name) });
        }
      } else if (currentWorkflow && await exportWorkflow(currentWorkflow)) {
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
          <p className="max-w-64 truncate text-sm text-gray-700" title={currentWorkflow?.metadata.name}>{currentWorkflow?.metadata.name}</p>
          {!isExample && !loading && <span role="status" className={'shrink-0 text-xs ' + (saveError ? 'text-red-700' : 'text-gray-500')}>
            {saveError ? workspace.unsaved : saving ? workspace.saving : workspace.saved}
          </span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isExample && selection && (
            <button type="button" onClick={() => changeWorkflow(() => useWorkflowStore.getState().copyWorkflow(selection))} disabled={!canManage} className={button}>
              <Copy className="h-4 w-4" /> {workflows.copyExample}
            </button>
          )}
          {!isExample && <div className="flex gap-1">
            <select
              aria-label={canvas.nodeType}
              value={nodeType}
              disabled={running}
              onChange={(event) => setNodeType(event.target.value as WorkflowNode['type'])}
              className={button}
            >
              <option value="agent">{canvas.types.agent}</option>
              <option value="input">{canvas.types.input}</option>
              <option value="condition">{canvas.types.condition}</option>
              <option value="output">{canvas.types.output}</option>
            </select>
            <button onClick={addWorkflowNode} disabled={running} className={button}>
              <Plus className="h-4 w-4" /> {workspace.addNode}
            </button>
          </div>}
          <button onClick={() => void handleFile('import')} disabled={!canManage} className={button}>
            <FolderOpen className="h-4 w-4" /> {workspace.importWorkflow}
          </button>
          <button onClick={() => void handleFile('export')} disabled={fileBusy || !currentWorkflow} className={button}>
            <Download className="h-4 w-4" /> {workspace.exportWorkflow}
          </button>
          {selectedNode?.type === 'agent' && !showRunPanel && !readOnly && (
            <button onClick={() => setTestAgent(selectedNode.data)} className={button}>
              <TestTube2 className="h-4 w-4" /> {workspace.testNode}
            </button>
          )}
          <button
            onClick={() => setShowRunPanel(true)}
            disabled={loading || fileBusy || !currentWorkflow?.nodes.length}
            aria-expanded={showRunPanel}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-4 w-4" /> {running ? run.status.running : run.button}
          </button>
          <button onClick={() => setShowRunHistory(true)} className={button}>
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
          <WorkflowSidebar
            disabled={running || fileBusy}
            onOpen={(target) => changeWorkflow(() => openWorkflow(target))}
            onNew={() => setWorkflowDialog({})}
            onManage={(id) => setWorkflowDialog({ id })}
          />
        )}
        <div className="flex min-w-0 flex-1 flex-col">
          {isExample && currentWorkflow && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-white px-4 py-2.5">
              <p className="min-w-0 flex-1 basis-48 text-sm text-gray-700">{currentWorkflow.metadata.description}</p>
              {missingExamplePlugin && (
                <button type="button" onClick={() => void installExamplePlugin()} disabled={installingExamplePlugin || running} className={button}>
                  <PackagePlus className="h-4 w-4" /> {installingExamplePlugin ? common.installing : workspace.installExample}
                </button>
              )}
            </div>
          )}
          {!loading && currentWorkflow && (
            <FlowEditor
              key={selectedKey}
              workflow={currentWorkflow}
              readOnly={readOnly}
              historyBlocked={fileBusy || showSettings || showRunHistory || !!workflowDialog || !!testAgent}
              run={execution.run}
              runPanelVisible={showRunPanel}
              onNodeSelect={setSelectedNodeId}
            />
          )}
        </div>
        {currentWorkflow && selectedNode?.type === 'agent' && (
          <div className={showRunPanel || running ? 'hidden' : 'flex shrink-0'}>
            <NodePropertiesPanel
              key={selectedKey + ':' + selectedNode.id}
              nodeData={selectedNode.data}
              plugins={plugins}
              pluginError={pluginError}
              readOnly={isExample}
              onClose={() => setSelectedNodeId(null)}
              onSave={(data) => {
                const workflow = getSelectedWorkflow(useWorkflowStore.getState());
                if (execution.isActive() || workflow?.id !== currentWorkflow.id ||
                  workflow.nodes.find((node) => node.id === selectedNode.id)?.data !== selectedNode.data) return;
                updateNodeData(currentWorkflow.id, selectedNode.id, data);
                setSelectedNodeId((id) => id === selectedNode.id ? null : id);
              }}
            />
          </div>
        )}
        {currentWorkflow && selectedNode && selectedNode.type !== 'agent' && !showRunPanel && !running && (
          <aside
            onFocusCapture={() => { propertyEditGroup.current = Symbol(); }}
            className="w-80 shrink-0 space-y-5 overflow-y-auto border-l border-gray-200 bg-white p-4"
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
            {selectedNode.type === 'condition' && (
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
            )}
          </aside>
        )}
        {currentWorkflow && (
          <WorkflowRunPanel
            key={selectedKey}
            workflow={currentWorkflow}
            execution={execution}
            onClose={() => setShowRunPanel(false)}
            visible={showRunPanel}
            fileBusy={fileBusy}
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
      {testAgent && <AgentTester nodeData={testAgent} onClose={() => setTestAgent(null)} />}
      {showRunHistory && <WorkflowHistoryDialog liveRun={execution.run} onClose={() => setShowRunHistory(false)} />}
      {workflowDialog && (
        <WorkflowDialog
          workflow={managingWorkflow}
          onClose={() => setWorkflowDialog(null)}
          onSave={(name) => {
            const state = useWorkflowStore.getState();
            if (managingWorkflow) state.renameWorkflow(managingWorkflow.id, name);
            else changeWorkflow(() => state.createWorkflow(name));
            setWorkflowDialog(null);
          }}
          onCopy={() => {
            if (managingWorkflow) changeWorkflow(() => useWorkflowStore.getState().copyWorkflow({ kind: 'workflow', id: managingWorkflow.id }));
            setWorkflowDialog(null);
          }}
          onDelete={() => {
            if (managingWorkflow) changeWorkflow(() => useWorkflowStore.getState().deleteWorkflow(managingWorkflow.id));
            setWorkflowDialog(null);
          }}
        />
      )}
    </div>
  );
}

export default App;
