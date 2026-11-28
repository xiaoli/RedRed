import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Download, FolderOpen, History, PackagePlus, PanelLeft, Play, Plus, Settings, TestTube2, X } from 'lucide-react';
import { AgentTester } from './components/AgentTester';
import { FlowEditor } from './components/FlowEditor';
import { NodePropertiesPanel } from './components/NodePropertiesPanel';
import { Settings as SettingsPanel } from './components/Settings';
import { WorkflowDialog } from './components/WorkflowDialog';
import { WorkflowHistoryDialog } from './components/WorkflowHistoryDialog';
import { WorkflowRunPanel } from './components/WorkflowRunPanel';
import { WorkflowSidebar } from './components/WorkflowSidebar';
import { useWorkflowRun } from './hooks/useWorkflowRun';
import { exportWorkflow, importWorkflow, installCodeReviewExamplePlugin, listPlugins } from './lib/api';
import { createId } from './lib/workflowFile';
import { getSelectedWorkflow, useWorkflowStore } from './stores/useWorkflowStore';
import type { AgentNodeData, PluginSummary, WorkflowNode } from './types';

const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg border border-gray-300 bg-white px-2.5 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50';
const nodeLabels = { agent: 'Agent', input: '输入', output: '输出', condition: '条件' };

function App() {
  const { selection, loading, loadError, saving, saveError, initialize, retrySave, openWorkflow, editCanvas, updateNodeData } = useWorkflowStore();
  const currentWorkflow = useWorkflowStore(getSelectedWorkflow);
  const [showLibrary, setShowLibrary] = useState(true);
  const [workflowDialog, setWorkflowDialog] = useState<{ id?: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [nodeType, setNodeType] = useState<WorkflowNode['type']>('agent');
  const [testAgent, setTestAgent] = useState<AgentNodeData | null>(null);
  const [showRunPanel, setShowRunPanel] = useState(false);
  const [showRunHistory, setShowRunHistory] = useState(false);
  const [plugins, setPlugins] = useState<PluginSummary[] | null>(null);
  const [pluginError, setPluginError] = useState<string | null>(null);
  const [fileBusy, setFileBusy] = useState(false);
  const [installingExamplePlugin, setInstallingExamplePlugin] = useState(false);
  const [fileNotice, setFileNotice] = useState<{ text: string; error?: boolean } | null>(null);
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
      setPluginError('无法读取已安装插件。' + String(problem));
    }
  }, []);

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
    setTestAgent(null);
    setFileNotice(null);
    execution.reset();
  }

  async function installExamplePlugin() {
    setInstallingExamplePlugin(true);
    setFileNotice(null);
    try {
      await installCodeReviewExamplePlugin();
      await refreshPlugins();
      setFileNotice({ text: '已安装代码审查插件' });
    } catch (problem) {
      await refreshPlugins();
      setFileNotice({ text: '无法安装示例插件。' + String(problem), error: true });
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
          data: { label: '新 Agent', role: '', modelId: '', systemPrompt: '', pluginIds: [] },
        };
        break;
      case 'input':
        node = { ...base, type: 'input', data: { label: '输入', defaultValue: '' } };
        break;
      case 'output':
        node = { ...base, type: 'output', data: { label: '输出' } };
        break;
      case 'condition':
        node = { ...base, type: 'condition', data: { label: '条件', field: '' } };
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
          if (imported) setFileNotice({ text: '已导入 ' + imported.metadata.name });
        }
      } else if (currentWorkflow && await exportWorkflow(currentWorkflow)) {
        setFileNotice({ text: '已导出 ' + currentWorkflow.metadata.name });
      }
    } catch (problem) {
      setFileNotice({ text: problem instanceof Error ? problem.message : String(problem), error: true });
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
            title={showLibrary ? '隐藏工作流导航' : '显示工作流导航'}
            aria-label={showLibrary ? '隐藏工作流导航' : '显示工作流导航'}
            aria-controls="workflow-sidebar"
            aria-expanded={showLibrary}
            className={button + ' shrink-0'}
          >
            <PanelLeft className="h-4 w-4" />
          </button>
          <h1 className="text-xl font-bold text-gray-800">RedRed</h1>
          <p className="max-w-64 truncate text-sm text-gray-700" title={currentWorkflow?.metadata.name}>{currentWorkflow?.metadata.name}</p>
          {!isExample && !loading && <span role="status" className={'shrink-0 text-xs ' + (saveError ? 'text-red-700' : 'text-gray-500')}>
            {saveError ? '未保存' : saving ? '保存中…' : '已保存'}
          </span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isExample && selection && (
            <button type="button" onClick={() => changeWorkflow(() => useWorkflowStore.getState().copyWorkflow(selection))} disabled={!canManage} className={button}>
              <Copy className="h-4 w-4" /> 复制为我的工作流
            </button>
          )}
          {!isExample && <div className="flex gap-1">
            <select
              aria-label="节点类型"
              value={nodeType}
              disabled={running}
              onChange={(event) => setNodeType(event.target.value as WorkflowNode['type'])}
              className={button}
            >
              <option value="agent">Agent</option>
              <option value="input">输入</option>
              <option value="condition">条件</option>
              <option value="output">输出</option>
            </select>
            <button onClick={addWorkflowNode} disabled={running} className={button}>
              <Plus className="h-4 w-4" /> 添加节点
            </button>
          </div>}
          <button onClick={() => void handleFile('import')} disabled={!canManage} className={button}>
            <FolderOpen className="h-4 w-4" /> 导入
          </button>
          <button onClick={() => void handleFile('export')} disabled={fileBusy || !currentWorkflow} className={button}>
            <Download className="h-4 w-4" /> 导出
          </button>
          {selectedNode?.type === 'agent' && !showRunPanel && !readOnly && (
            <button onClick={() => setTestAgent(selectedNode.data)} className={button}>
              <TestTube2 className="h-4 w-4" /> 测试节点
            </button>
          )}
          <button
            onClick={() => setShowRunPanel(true)}
            disabled={loading || fileBusy || !currentWorkflow?.nodes.length}
            aria-expanded={showRunPanel}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-4 w-4" /> {running ? '运行中' : '运行'}
          </button>
          <button onClick={() => setShowRunHistory(true)} className={button}>
            <History className="h-4 w-4" /> 运行历史
          </button>
          <button onClick={() => setShowSettings(true)} aria-label="系统设置" className={button}>
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      {(loadError || saveError) && (
        <div className="flex items-center justify-between gap-3 bg-red-50 px-4 py-2 text-sm text-red-800">
          <p role="alert" className="min-w-0 break-words">{loadError ? '无法读取工作流。' + loadError : '无法保存工作流。' + saveError}</p>
          <button type="button" onClick={() => void (loadError ? initialize() : retrySave())} className={button + ' shrink-0'}>重试</button>
        </div>
      )}

      {fileNotice && (
        <div className={'flex items-center justify-between gap-3 px-4 py-2 text-sm ' +
          (fileNotice.error ? 'bg-red-50 text-red-800' : 'bg-blue-50 text-blue-800')}
        >
          <p role={fileNotice.error ? 'alert' : 'status'} className="break-words">{fileNotice.text}</p>
          <button aria-label="关闭文件提示" onClick={() => setFileNotice(null)}><X className="h-4 w-4" /></button>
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
                  <PackagePlus className="h-4 w-4" /> {installingExamplePlugin ? '正在安装…' : '安装代码审查插件'}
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
              <h2 className="font-semibold text-gray-800">{nodeLabels[selectedNode.type]}节点</h2>
              <button onClick={() => setSelectedNodeId(null)} aria-label="关闭节点属性" className="text-gray-600">
                <X className="h-5 w-5" />
              </button>
            </div>
            <label className="block space-y-1 text-sm font-medium text-gray-700">
              <span>节点名称</span>
              <input
                value={selectedNode.data.label}
                readOnly={isExample}
                onChange={(event) => updateNodeData(currentWorkflow.id, selectedNode.id, { label: event.target.value }, propertyEditGroup.current)}
                className="w-full rounded-lg border border-gray-300 px-3 py-2"
              />
            </label>
            {selectedNode.type === 'input' && (
              <label className="block space-y-1 text-sm font-medium text-gray-700">
                <span>默认输入</span>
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
                <span>JSON 布尔字段名</span>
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
