import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  Panel,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Redo2, Undo2 } from 'lucide-react';
import { AgentNode } from './nodes/AgentNode';
import { ConditionNode } from './nodes/ConditionNode';
import { TextNode } from './nodes/TextNode';
import { CanvasRunStatus } from './CanvasRunStatus';
import { RunStatusBadge } from './RunStatusBadge';
import { useMessages } from '../lib/i18n';
import { useWorkflowStore, type CanvasGraph, type CanvasHistoryDirection } from '../stores/useWorkflowStore';
import type { Workflow, WorkflowEdge, WorkflowNode, WorkflowRun } from '../types';

const nodeTypes = { agent: AgentNode, input: TextNode, output: TextNode, condition: ConditionNode };
const fitViewOptions = { padding: 0.2 };
const deleteKeys = ['Backspace', 'Delete'];
const historyButton = 'inline-flex items-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-transparent';

type EditorNode = WorkflowNode & Pick<Node, 'dragging' | 'measured' | 'selected'>;
type EditorEdge = WorkflowEdge & Pick<Edge, 'selected' | 'style' | 'ariaLabel'>;

interface CanvasView {
  graph: CanvasGraph;
  readOnly: boolean;
  nodes: EditorNode[];
  edges: EditorEdge[];
}

function FitRunCanvas() {
  const { fitView } = useReactFlow();
  const width = useStore((state) => state.width);
  useEffect(() => {
    if (width > 0) void fitView(fitViewOptions);
  }, [fitView, width]);
  return null;
}

interface FlowEditorProps {
  workflow: Workflow;
  readOnly: boolean;
  historyBlocked: boolean;
  onNodeSelect: (nodeId: string | null) => void;
  run: WorkflowRun | null;
  runPanelVisible: boolean;
}

export function FlowEditor({ workflow, readOnly, historyBlocked, onNodeSelect, run, runPanelVisible }: FlowEditorProps) {
  const { canvas } = useMessages();
  const editCanvas = useWorkflowStore((state) => state.editCanvas);
  const restoreCanvas = useWorkflowStore((state) => state.restoreCanvas);
  const history = useWorkflowStore((state) => state.canvasHistories.get(workflow.id));
  const isPersonalWorkflow = useWorkflowStore((state) => state.selection?.kind === 'workflow');
  const [view, setView] = useState<CanvasView>(() => ({
    graph: workflow, readOnly, nodes: workflow.nodes, edges: workflow.edges,
  }));
  if (view.graph.nodes !== workflow.nodes || view.graph.edges !== workflow.edges || view.readOnly !== readOnly) {
    // Keep selection and measurement local while applying saved edits and history restores.
    const previousNodes = new Map(view.nodes.map((node) => [node.id, node]));
    const selectedEdges = new Set(view.edges.filter((edge) => edge.selected).map((edge) => edge.id));
    setView({
      graph: workflow,
      readOnly,
      nodes: workflow.nodes.map((node) => {
        const previous = previousNodes.get(node.id);
        if (!previous) return node;
        const dragging = !readOnly && previous.dragging;
        return {
          ...node,
          position: dragging ? previous.position : node.position,
          dragging,
          measured: previous.measured,
          selected: !readOnly && previous.selected,
        };
      }),
      edges: workflow.edges.map((edge) => !readOnly && selectedEdges.has(edge.id) ? { ...edge, selected: true } : edge),
    });
  }

  const historyEnabled = isPersonalWorkflow && !readOnly && !historyBlocked && !view.nodes.some((node) => node.dragging);
  const restore = useCallback((direction: CanvasHistoryDirection) => (
    historyEnabled && restoreCanvas(workflow.id, direction)
  ), [historyEnabled, restoreCanvas, workflow.id]);

  useEffect(() => {
    if (!historyEnabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
      const key = event.key.toLowerCase();
      if (key === 'z') {
        if (restore(event.shiftKey ? 'redo' : 'undo')) event.preventDefault();
      } else if (key === 'y' && event.ctrlKey && !event.shiftKey) {
        if (restore('redo')) event.preventDefault();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [historyEnabled, restore]);

  const nodeRuns = useMemo(() => new Map(run?.nodes.map((node) => [node.id, node])), [run]);
  const edges = useMemo(() => {
    const labels = new Map(workflow.nodes.map((node) => [node.id, node.data.label || canvas.types[node.type]]));
    return view.edges.map((edge) => {
      const branch = nodeRuns.get(edge.source)?.selectedBranch;
      const ariaLabel = canvas.connection(labels.get(edge.source) ?? edge.source, labels.get(edge.target) ?? edge.target);
      return {
        ...edge,
        ariaLabel,
        style: branch
          ? (branch === edge.sourceHandle ? { stroke: '#2563eb', strokeWidth: 2 } : { opacity: 0.35 })
          : edge.style,
      };
    });
  }, [canvas, view.edges, workflow.nodes, nodeRuns]);

  return (
    <div className="min-h-0 min-w-0 flex-1">
      <CanvasRunStatus.Provider value={nodeRuns}>
        <ReactFlow<EditorNode, EditorEdge>
          className="workflow-canvas"
          aria-label={canvas.label}
          ariaLabelConfig={canvas.accessibility}
          nodes={view.nodes}
          edges={edges}
          onNodesChange={(changes) => {
            const viewChanges = changes.filter((change) => change.type === 'dimensions' ||
              (!readOnly && (change.type === 'select' || change.type === 'position')));
            if (viewChanges.length) {
              setView((current) => ({ ...current, nodes: applyNodeChanges(viewChanges, current.nodes) }));
            }
            if (readOnly) return;
            // React Flow sends the final positions together when the pointer is released.
            const positions = new Map<string, WorkflowNode['position']>();
            for (const change of viewChanges) {
              if (change.type === 'position' && change.position && !change.dragging) positions.set(change.id, change.position);
            }
            if (!positions.size) return;
            editCanvas(workflow.id, (graph) => {
              const nodes = graph.nodes.map((node) => {
                const position = positions.get(node.id);
                return position && (position.x !== node.position.x || position.y !== node.position.y)
                  ? { ...node, position }
                  : node;
              });
              return nodes.some((node, index) => node !== graph.nodes[index]) ? { ...graph, nodes } : graph;
            });
          }}
          onEdgesChange={readOnly ? undefined : (changes) => {
            const selection = changes.filter((change) => change.type === 'select');
            if (selection.length) {
              setView((current) => ({ ...current, edges: applyEdgeChanges(selection, current.edges) }));
            }
          }}
          onDelete={readOnly ? undefined : ({ nodes, edges }) => {
            const nodeIds = new Set(nodes.map((node) => node.id));
            const edgeIds = new Set(edges.map((edge) => edge.id));
            editCanvas(workflow.id, (graph) => {
              const nodes = graph.nodes.filter((node) => !nodeIds.has(node.id));
              const edges = graph.edges.filter((edge) => !edgeIds.has(edge.id) && !nodeIds.has(edge.source) && !nodeIds.has(edge.target));
              return nodes.length === graph.nodes.length && edges.length === graph.edges.length ? graph : { nodes, edges };
            });
          }}
          onConnect={readOnly ? undefined : (connection) => editCanvas(workflow.id, (graph) => {
            const edges = addEdge(connection, graph.edges);
            return edges === graph.edges ? graph : { ...graph, edges };
          })}
          isValidConnection={(connection) => {
            if (connection.source === connection.target) return false;
            const target = workflow.nodes.find((node) => node.id === connection.target);
            return target?.type !== 'condition' || !edges.some((edge) => edge.target === connection.target);
          }}
          onNodeClick={(_event, node) => onNodeSelect(node.id)}
          onPaneClick={() => onNodeSelect(null)}
          nodeTypes={nodeTypes}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          elementsSelectable={!readOnly}
          edgesReconnectable={!readOnly}
          deleteKeyCode={readOnly ? null : deleteKeys}
          fitView
          fitViewOptions={fitViewOptions}
          minZoom={0.4}
          proOptions={{ hideAttribution: true }}
        >
          <Background />
          <Controls showInteractive={!readOnly} />
          <MiniMap />
          {isPersonalWorkflow && (
            <Panel position="top-right" role="group" aria-label={canvas.history} className="flex gap-0.5 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
              <button
                type="button"
                title={canvas.undoShortcut}
                aria-keyshortcuts="Meta+Z Control+Z"
                className={historyButton}
                disabled={!historyEnabled || !history?.past.length}
                onClick={() => restore('undo')}
              >
                <Undo2 aria-hidden="true" className="h-4 w-4" /> {canvas.undo}
              </button>
              <button
                type="button"
                title={canvas.redoShortcut}
                aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y"
                className={historyButton}
                disabled={!historyEnabled || !history?.future.length}
                onClick={() => restore('redo')}
              >
                <Redo2 aria-hidden="true" className="h-4 w-4" /> {canvas.redo}
              </button>
            </Panel>
          )}
          {runPanelVisible && <FitRunCanvas />}
          {run && (
            <Panel position="top-left" className="flex items-center gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-600 shadow-sm">
              {run.status === 'running' ? canvas.currentRun : canvas.lastRun} <RunStatusBadge status={run.status} />
            </Panel>
          )}
        </ReactFlow>
      </CanvasRunStatus.Provider>
    </div>
  );
}
