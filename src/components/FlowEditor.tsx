import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  addEdge,
  getViewportForBounds,
  Panel,
  useReactFlow,
  useStore,
  type Connection,
  type Edge,
  type Node,
  type NodeChange,
  type Rect,
  type XYPosition,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Maximize, Redo2, Undo2 } from 'lucide-react';
import { AgentNode } from './nodes/AgentNode';
import { ConditionNode } from './nodes/ConditionNode';
import { TextNode } from './nodes/TextNode';
import { WorkspaceFrame } from './nodes/WorkspaceFrame';
import { WorkflowHandoffEdge } from './WorkflowHandoffEdge';
import { ReviewFeedbackEdge } from './ReviewFeedbackEdge';
import { CanvasRunStatus } from './CanvasRunStatus';
import { RunStatusBadge } from './RunStatusBadge';
import { useLocaleStore, useMessages } from '../lib/i18n';
import { buildProjectCanvas, type CanvasEdge } from '../lib/workspaceCanvas';
import { canvasMaxZoom, canvasMinZoom, canvasNodeId, frameId, placementKey, type WorkspaceSelection } from '../lib/workspaceLayout';
import { validateLink } from '../lib/workflowLinks';
import { getWorkflowExamples } from '../lib/workflowExamples';
import { createId } from '../lib/workflowFile';
import { useWorkflowStore, type CanvasHistoryDirection } from '../stores/useWorkflowStore';
import type { WorkflowRun } from '../types';

const nodeTypes = {
  agent: AgentNode, input: TextNode, output: TextNode, condition: ConditionNode,
  workflowFrame: WorkspaceFrame,
};
const edgeTypes = { handoff: WorkflowHandoffEdge, reviewFeedback: ReviewFeedbackEdge };
const deleteKeys = ['Backspace', 'Delete'];
const historyButton = 'inline-flex items-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:hover:bg-transparent';
const detailZoom = 0.58;

interface FlowEditorProps {
  locked: boolean;
  historyBlocked: boolean;
  projectId: string;
  selection: WorkspaceSelection | null;
  selectedNodeId: string | null;
  focusRequest: { target: WorkspaceSelection } | null;
  onSelect: (target: WorkspaceSelection, nodeId?: string | null) => void;
  onClearNode: () => void;
  run: WorkflowRun | null;
  runPanelVisible: boolean;
}

function extendBounds(bounds: Rect | undefined, next: Rect): Rect {
  if (!bounds) return next;
  const x = Math.min(bounds.x, next.x);
  const y = Math.min(bounds.y, next.y);
  return {
    x, y,
    width: Math.max(bounds.x + bounds.width, next.x + next.width) - x,
    height: Math.max(bounds.y + bounds.height, next.y + next.height) - y,
  };
}

function sameConnection(edge: Pick<Edge, 'source' | 'target' | 'sourceHandle' | 'targetHandle'>, connection: Connection) {
  return edge.source === connection.source && edge.target === connection.target &&
    (edge.sourceHandle ?? null) === connection.sourceHandle && (edge.targetHandle ?? null) === connection.targetHandle;
}

export function FlowEditor({ locked, historyBlocked, projectId, selection, selectedNodeId, focusRequest, onSelect, onClearNode, run, runPanelVisible }: FlowEditorProps) {
  const locale = useLocaleStore((state) => state.locale);
  const messages = useMessages();
  const { canvas } = messages;
  const workflows = useWorkflowStore((state) => state.workflows);
  const placements = useWorkflowStore((state) => state.workspace.placements);
  const projects = useWorkflowStore((state) => state.workspace.projects);
  const links = useWorkflowStore((state) => state.workspace.links);
  const addLink = useWorkflowStore((state) => state.addLink);
  const editCanvas = useWorkflowStore((state) => state.editCanvas);
  const moveWorkflowFrames = useWorkflowStore((state) => state.moveWorkflowFrames);
  const saveViewport = useWorkflowStore((state) => state.setWorkspaceViewport);
  const restoreCanvas = useWorkflowStore((state) => state.restoreCanvas);
  const personalId = selection?.kind === 'workflow' ? selection.id : null;
  const history = useWorkflowStore((state) => personalId ? state.canvasHistories.get(personalId) : undefined);

  const [initialViewport] = useState(() => useWorkflowStore.getState().workspace.viewports[projectId] ?? null);
  const [measurements, setMeasurements] = useState<ReadonlyMap<string, { width: number; height: number }>>(new Map());
  const [dragPositions, setDragPositions] = useState<ReadonlyMap<string, XYPosition>>(new Map());
  const [nodeSelection, setNodeSelection] = useState<ReadonlySet<string>>(new Set());
  const [edgeSelection, setEdgeSelection] = useState<ReadonlySet<string>>(new Set());
  const [expandedFrame, setExpandedFrame] = useState(initialViewport?.detailFrame);
  const expanded = useRef(expandedFrame);
  const container = useRef<HTMLDivElement>(null);
  const reconnecting = useRef<string | null>(null);
  const lastFocus = useRef<FlowEditorProps['focusRequest']>(null);
  const initialized = useRef(false);
  const lastRunFit = useRef<string | null>(null);
  const { viewportInitialized, setViewport } = useReactFlow<Node, CanvasEdge>();
  const width = useStore((state) => state.width);
  const height = useStore((state) => state.height);
  const zoom = useStore((state) => state.transform[2]);

  const examples = getWorkflowExamples(locale);
  const graph = useMemo(
    () => buildProjectCanvas({ placements, links, projects }, projectId, workflows, examples, measurements, messages),
    [placements, links, projects, projectId, workflows, examples, measurements, messages],
  );
  const activeFrame = selection && selection.kind !== 'project' ? frameId(selection) : null;
  const activeNode = selection && selection.kind !== 'project' && selectedNodeId ? canvasNodeId(selection, selectedNodeId) : null;
  useEffect(() => {
    setNodeSelection(new Set());
    setEdgeSelection(new Set());
  }, [activeFrame]);
  const overview = zoom < detailZoom;
  const nodes = useMemo(() => graph.nodes.map((node) => {
    const item = graph.items.get(node.id)!;
    const position = dragPositions.get(node.id) ?? node.position;
    const editable = !locked && item.target.kind !== 'example';
    if (item.kind === 'frame') {
      return {
        ...node, position, draggable: editable, connectable: editable && item.target.kind === 'workflow',
        className: overview && expandedFrame !== node.id ? 'workspace-frame-overview' : undefined,
        data: { ...node.data, active: node.id === activeFrame, locked: !editable },
      };
    }
    const detail = !overview || node.parentId === expandedFrame;
    return {
      ...node, position,
      className: detail ? undefined : 'workspace-detail-hidden',
      draggable: editable && detail,
      selectable: detail,
      focusable: detail,
      connectable: editable && detail,
      selected: node.id === activeNode || (editable && node.parentId === activeFrame && nodeSelection.has(node.id)),
    };
  }), [graph, dragPositions, locked, overview, expandedFrame, activeFrame, activeNode, nodeSelection]);

  const nodeRuns = useMemo(() => {
    if (!run || !selection) return new Map();
    if (selection.kind === 'project') return new Map(run.nodes.map((node) => [node.id, node]));
    return new Map(run.nodes.map((node) => [canvasNodeId(selection, node.id), node]));
  }, [run, selection]);
  const edges = useMemo(() => graph.edges.map((edge) => {
    if ('projectId' in edge) return edge;
    const branch = nodeRuns.get(edge.source)?.selectedBranch;
    const detail = !overview || frameId(edge.workflow) === expandedFrame;
    const editable = !locked && detail && edge.workflow.kind === 'workflow';
    return {
      ...edge,
      className: detail ? undefined : 'workspace-detail-hidden',
      selected: editable && frameId(edge.workflow) === activeFrame && edgeSelection.has(edge.id),
      selectable: editable, deletable: editable, reconnectable: editable, focusable: editable,
      style: branch
        ? (branch === edge.sourceHandle
          ? { stroke: '#2563eb', strokeWidth: 2, ...edge.style }
          : { ...edge.style, opacity: 0.35 })
        : edge.style,
    };
  }), [graph, nodeRuns, locked, overview, expandedFrame, activeFrame, edgeSelection]);

  const fit = useCallback((target: WorkspaceSelection | null, animate: boolean) => {
    const size = container.current?.getBoundingClientRect();
    if (!viewportInitialized || !size || size.width < 1 || size.height < 1) return false;
    const item = target ? graph.items.get(frameId(target)) : undefined;
    let bounds = target && target.kind !== 'project' && item?.kind === 'frame' ? item.bounds : undefined;
    if (!target || target.kind === 'project') {
      if (target && target.id !== projectId) return false;
      for (const entry of graph.items.values()) {
        if (entry.kind === 'frame') bounds = extendBounds(bounds, entry.bounds);
      }
    }
    if (!bounds) return false;
    const maxZoom = target && target.kind !== 'project' ? 1.25 : 0.54;
    const padding = target ? { top: '50px', bottom: '32px', left: '28px', right: '28px' } as const : 0.2;
    const viewport = getViewportForBounds(bounds, size.width, size.height, canvasMinZoom, maxZoom, padding);
    const duration = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 180 : 0;
    expanded.current = target && target.kind !== 'project' ? frameId(target) : undefined;
    setExpandedFrame(expanded.current);
    void setViewport(viewport, { duration });
    return true;
  }, [graph.items, projectId, viewportInitialized, setViewport]);

  useEffect(() => {
    if (!viewportInitialized || width < 1 || height < 1 || initialized.current) return;
    initialized.current = true;
    if (!initialViewport) fit(null, false);
  }, [fit, initialViewport, viewportInitialized, width, height]);

  useEffect(() => {
    if (!focusRequest || lastFocus.current === focusRequest) return;
    if (fit(focusRequest.target, true)) lastFocus.current = focusRequest;
  }, [fit, focusRequest]);

  useEffect(() => {
    if (!runPanelVisible) lastRunFit.current = null;
    else if (selection && activeFrame !== lastRunFit.current && fit(selection, true)) lastRunFit.current = activeFrame;
  }, [fit, runPanelVisible, selection, activeFrame]);

  const historyEnabled = !!personalId && !locked && !historyBlocked && !dragPositions.size;
  const restore = useCallback((direction: CanvasHistoryDirection) => (
    historyEnabled && personalId !== null && restoreCanvas(personalId, direction)
  ), [historyEnabled, restoreCanvas, personalId]);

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

  function pickNode(nodeId: string) {
    const item = graph.items.get(nodeId);
    if (!item) return;
    onSelect(item.target, item.kind === 'node' ? item.nodeId : null);
  }

  function changeNodes(changes: NodeChange<Node>[]) {
    const sizes = changes.filter((change) => change.type === 'dimensions' && change.dimensions && graph.items.get(change.id)?.kind === 'node');
    if (sizes.length) {
      setMeasurements((current) => {
        const next = new Map(current);
        for (const change of sizes) {
          if (change.type !== 'dimensions' || !change.dimensions) continue;
          const previous = current.get(change.id);
          if (previous?.width !== change.dimensions.width || previous.height !== change.dimensions.height) next.set(change.id, change.dimensions);
        }
        return next;
      });
    }
    if (locked) return;

    const selections = changes.filter((change) => change.type === 'select');
    if (selections.length) {
      setNodeSelection((current) => {
        const next = new Set(current);
        for (const { id, selected } of selections) if (selected) next.add(id); else next.delete(id);
        return next;
      });
      const picked = selections.filter((change) => change.selected);
      if (picked.length === 1) pickNode(picked[0].id);
      if (!picked.length && selections.some(({ id }) => id === activeNode)) onClearNode();
    }

    const positions = changes.filter((change) => change.type === 'position' && change.position);
    if (!positions.length) return;
    setDragPositions((current) => {
      const next = new Map(current);
      for (const change of positions) {
        if (change.type !== 'position' || !change.position) continue;
        if (change.dragging) next.set(change.id, change.position);
        else next.delete(change.id);
      }
      return next;
    });

    const frames: { workflowId: string; position: XYPosition }[] = [];
    const movedNodes = new Map<string, Map<string, XYPosition>>();
    for (const change of positions) {
      if (change.type !== 'position' || change.dragging || !change.position) continue;
      const item = graph.items.get(change.id);
      if (!item) continue;
      const position = { x: change.position.x - item.offset.x, y: change.position.y - item.offset.y };
      if (item.kind === 'frame' && item.target.kind === 'workflow') {
        frames.push({ workflowId: item.target.id, position });
      } else if (item.kind === 'node' && item.target.kind === 'workflow') {
        const local = movedNodes.get(item.target.id) ?? new Map();
        local.set(item.nodeId, position);
        movedNodes.set(item.target.id, local);
      }
    }

    if (frames.length) moveWorkflowFrames(frames);
    for (const [id, local] of movedNodes) {
      editCanvas(id, (current) => {
        const nodes = current.nodes.map((node) => {
          const position = local.get(node.id);
          return position && (position.x !== node.position.x || position.y !== node.position.y) ? { ...node, position } : node;
        });
        return nodes.some((node, index) => node !== current.nodes[index]) ? { ...current, nodes } : current;
      });
    }
  }

  function connectionEndpoints(connection: Connection | CanvasEdge) {
    const from = graph.items.get(connection.source);
    const to = graph.items.get(connection.target);
    if (locked || from?.kind !== 'node' || to?.kind !== 'node' || from === to || from.target.kind !== 'workflow' ||
      to.target.kind !== 'workflow' || from.target.id !== to.target.id || from.nodeType === 'output' || to.nodeType === 'input') return;
    return { from, to };
  }

  function validConnection(connection: Connection | CanvasEdge) {
    const link = handoff(connection);
    if (link) return !locked && reconnecting.current === null && !validateLink(link, workflows, placements, links);
    const endpoints = connectionEndpoints(connection);
    if (!endpoints) return false;
    return endpoints.to.nodeType !== 'condition' ||
      !graph.edges.some((edge) => edge.target === connection.target && edge.id !== reconnecting.current);
  }

  function handoff(connection: Connection | CanvasEdge) {
    const from = graph.items.get(connection.sourceHandle ?? '');
    const to = graph.items.get(connection.targetHandle ?? '');
    if (from?.kind !== 'node' || to?.kind !== 'node' || from.target.kind !== 'workflow' || to.target.kind !== 'workflow' ||
      frameId(from.target) !== connection.source || frameId(to.target) !== connection.target) return;
    return {
      from: { workflowId: from.target.id, nodeId: from.nodeId },
      to: { workflowId: to.target.id, nodeId: to.nodeId },
    };
  }

  function connect(connection: Connection, old?: Extract<CanvasEdge, { workflow: unknown }>) {
    const link = handoff(connection);
    if (link && !locked && !old) {
      if (!addLink(link)) onSelect({ kind: 'project', id: placements[placementKey(link.from.workflowId)].projectId });
      return;
    }
    const endpoints = connectionEndpoints(connection);
    if (!endpoints || (old && old.workflow.id !== endpoints.from.target.id) || !validConnection(connection)) return;
    const local = { ...connection, source: endpoints.from.nodeId, target: endpoints.to.nodeId };
    editCanvas(endpoints.from.target.id, (current) => {
      if (current.edges.some((edge) => sameConnection(edge, local))) return current;
      const edges = old
        ? current.edges.map((edge) => edge.id === old.edgeId ? { ...edge, ...local } : edge)
        : addEdge({ id: createId('edge'), ...local }, current.edges);
      return { ...current, edges };
    });
  }

  return (
    <div ref={container} className="min-h-0 min-w-0 flex-1">
      <CanvasRunStatus.Provider value={nodeRuns}>
        <ReactFlow<Node, CanvasEdge>
          className="workflow-canvas workspace-canvas"
          style={{ '--workspace-label-scale': 1 / Math.max(zoom, 0.09) } as CSSProperties}
          data-detail={overview ? 'overview' : 'nodes'}
          aria-label={canvas.label}
          ariaLabelConfig={canvas.accessibility}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          defaultViewport={initialViewport ?? undefined}
          minZoom={canvasMinZoom}
          maxZoom={canvasMaxZoom}
          onMoveEnd={(event, viewport) => {
            if (event?.type === 'wheel' && viewport.zoom < detailZoom) {
              expanded.current = undefined;
              setExpandedFrame(undefined);
            }
            saveViewport(projectId, { ...viewport, detailFrame: expanded.current });
          }}
          onNodesChange={changeNodes}
          onEdgesChange={(changes) => {
            if (locked) return;
            setEdgeSelection((current) => {
              const next = new Set(current);
              for (const change of changes) {
                if (change.type === 'select') {
                  if (change.selected) next.add(change.id);
                  else next.delete(change.id);
                }
              }
              return next;
            });
          }}
          onDelete={({ nodes, edges }) => {
            if (locked || !personalId) return;
            const nodeIds = new Set(nodes.flatMap((node) => {
              const item = graph.items.get(node.id);
              return item?.kind === 'node' && item.target.kind === 'workflow' && item.target.id === personalId ? [item.nodeId] : [];
            }));
            const edgeIds = new Set(edges.flatMap((edge) => 'workflow' in edge && edge.workflow.kind === 'workflow' && edge.workflow.id === personalId
              ? [edge.edgeId] : []));
            editCanvas(personalId, (current) => {
              const nodes = current.nodes.filter((node) => !nodeIds.has(node.id));
              const edges = current.edges.filter((edge) => !edgeIds.has(edge.id) && !nodeIds.has(edge.source) && !nodeIds.has(edge.target));
              return nodes.length === current.nodes.length && edges.length === current.edges.length ? current : { nodes, edges };
            });
          }}
          onConnectStart={(_event, { nodeId }) => {
            const item = nodeId ? graph.items.get(nodeId) : undefined;
            if (item?.kind === 'node' && item.target.kind === 'workflow' && frameId(item.target) !== activeFrame) onSelect(item.target);
          }}
          onConnect={(connection) => connect(connection)}
          onReconnect={(edge, connection) => { if ('workflow' in edge) connect(connection, edge); }}
          onReconnectStart={(_event, edge) => { reconnecting.current = edge.id; }}
          onReconnectEnd={() => { reconnecting.current = null; }}
          isValidConnection={validConnection}
          onNodeClick={(_event, node) => { if (!locked) pickNode(node.id); }}
          onEdgeClick={(_event, edge) => {
            if (!locked) onSelect('projectId' in edge ? { kind: 'project', id: edge.projectId } : edge.workflow);
          }}
          onNodeDoubleClick={(_event, node) => {
            const item = graph.items.get(node.id);
            if (item?.kind === 'frame') fit(item.target, true);
          }}
          onPaneClick={onClearNode}
          deleteKeyCode={locked || !personalId ? null : deleteKeys}
          autoPanOnNodeFocus={false}
          zoomOnDoubleClick={false}
          zIndexMode="manual"
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={18} color="#c8d2e2" />
          <Controls showFitView={false} showInteractive={false} onZoomOut={() => {
            expanded.current = undefined;
            setExpandedFrame(undefined);
          }} />
          <MiniMap<Node>
            pannable zoomable
            style={width < 500 ? { width: 94, height: 64 } : { width: 132, height: 84 }}
            nodeColor={(node) => node.type === 'workflowFrame' ? '#a4b5d1' : '#647fa9'}
          />
          <Panel position="top-right" role="group" aria-label={canvas.actions} className="flex gap-0.5 rounded-lg border border-slate-200 bg-white p-1 shadow-sm">
            <button type="button" className={historyButton} onClick={() => fit(null, true)}>
              <Maximize aria-hidden="true" className="h-4 w-4" /> {canvas.fitWorkspace}
            </button>
            {personalId && (
              <>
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
              </>
            )}
          </Panel>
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
