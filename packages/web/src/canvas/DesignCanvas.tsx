import type { Edge } from '@five-nines/sim';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  ReactFlow,
  ReactFlowProvider,
  type EdgeChange,
  type EdgeTypes,
  type IsValidConnection,
  type NodeChange,
  type OnConnect,
  type OnDelete,
  useConnection,
  useNodesInitialized,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useReducedMotion } from '../useReducedMotion.ts';
import { acceptsConnection, classifyTargets, type ConnectionDrag, type ConnectionRule } from './connecting.ts';
import { CanvasHandleContext, DecorationsContext, EdgeRegistryContext, type EdgeGeometryRegistry } from './context.ts';
import { FlowEdge } from './FlowEdge.tsx';
import {
  connectionToEdge,
  draftToFlowEdges,
  draftToFlowNodes,
  flowEdgeToEdge,
  type DesignFlowEdge,
  type DesignFlowNode,
  type Dimensions,
} from './flow.ts';
import { useCreateCanvasHandle, type CanvasHandle } from './handle.ts';
import { NODE_TYPES } from './nodes/index.ts';
import type { CanvasSelection, DeleteRequest, Draft, LiveFrame, NodeMark, XY } from './types.ts';
import { useSeparatedDraft } from './useSeparatedDraft.ts';

const edgeTypes: EdgeTypes = { flow: FlowEdge };
const EDGE_MARKER = { type: MarkerType.ArrowClosed, width: 14, height: 14, color: 'var(--edge-color)' } as const;
const NO_MARKS: Readonly<Record<string, NodeMark>> = {};
const NO_NOTES: Readonly<Record<string, string>> = {};
const DELETE_KEYS = ['Backspace', 'Delete'];
/** Graph-paper square, in flow units. Matches `--grid-minor-size` so the canvas and the page share a grid. */
const GRID_MINOR = 24;
/** How far out the player can zoom. */
export const MIN_ZOOM = 0.25;
/** How long nodes take to glide apart when a run's live rows make them taller. */
const SEPARATE_MS = 450;

export interface DesignCanvasProps {
  /** The design and positions to render. The canvas never mutates it; edits come back through the callbacks. */
  draft: Draft;
  /**
   * `readOnly`: pan and zoom only (playback, results, reference solutions). Nodes are shown moved apart where their
   * drawings would overlap (`separateLayout`), since a run's live rows make them taller than the layout allows for;
   * the view keeps the spread-out design fitted until someone pans, zooms or focuses it. `draft.layout` is untouched.
   * `editable`: also select, drag, connect and delete (Delete/Backspace). Clients can't be deleted. Nodes are shown
   * exactly where the layout puts them.
   */
  mode: 'readOnly' | 'editable';
  /** Live stats for the current playback instant. Nodes show utilization, queues, rotation and failing glow. */
  live?: LiveFrame | null;
  /** Visual marks per node id: validation issues, or the playback focus pulse. */
  marks?: Readonly<Record<string, NodeMark>>;
  /** Expected peak utilization per node id (`peakLoad`), shown on the nodes while there are no live stats. */
  forecast?: Readonly<Record<string, number>> | null;
  /** Each node's monthly cost in the level (`nodeCostsUsdPerMonth`): use-billed parts are priced from its traffic. */
  costs?: Readonly<Record<string, number>> | null;
  /** A short line pinned above a node, by node id: the troublemaker's mark during playback. */
  notes?: Readonly<Record<string, string>>;

  /**
   * Controlled selection. Pass it together with `onSelectionChange`; leave it undefined to let the canvas track
   * selection itself. Only meaningful in editable mode.
   */
  selection?: CanvasSelection | null;
  /** The player selected a node or edge, or clicked empty space (null). */
  onSelectionChange?: (selection: CanvasSelection | null) => void;
  /** A node is being dragged. Fires on every move with the (grid-snapped) top-left position; update `draft.layout`. */
  onNodeMove?: (id: string, position: XY) => void;
  /** The player dragged a new connection from `edge.from`'s right handle to `edge.to`'s left handle (or back). */
  onConnect?: (edge: Edge) => void;
  /**
   * Editable mode: the rule for a new connection, null to accept or the reason to refuse. The canvas asks it both to
   * accept a drop and, while a line is being drawn, to mark every node green (it would take the line) or red (it
   * wouldn't, with the reason on hover), so the marks and the drop can't disagree. Without it, only self-loops are
   * refused and nothing is marked.
   */
  connectionRule?: ConnectionRule;
  /** The player pressed Delete/Backspace. Includes edges attached to deleted nodes. Never includes the clients. */
  onDelete?: (request: DeleteRequest) => void;

  /**
   * Rendered over the whole canvas with `pointer-events: none`, inside the canvas context, so it can call
   * `useCanvasHandle()`. The playback particle layer goes here.
   */
  overlay?: ReactNode;
  /** Rendered inside the canvas element above the graph, with pointer events (e.g. floating controls). */
  children?: ReactNode;
  /** Receives the imperative handle once mounted. Same object `useCanvasHandle()` returns inside `overlay`. */
  onReady?: (handle: CanvasHandle) => void;

  /**
   * Editable mode only: whether Delete/Backspace deletes the selection. Default true. Turn it off while something
   * covers the canvas (e.g. a modal), since React Flow listens on the whole document.
   */
  deleteKey?: boolean;
  /**
   * A band at the top of the canvas, in px, that floating controls cover (the editor's component bar). The first view
   * fits the design below it.
   */
  reserveTop?: number;
  /** A click on empty canvas, in flow coordinates: where an armed component is placed. */
  onPaneClick?: (point: XY) => void;
  /** Allow panning and wheel zoom. Default true. Turn off for small embedded previews so the page scrolls. */
  panZoom?: boolean;
  className?: string;
}

/** The shared React Flow canvas: renders a `Draft` and reports edits as intents. Owns its own React Flow provider. */
export function DesignCanvas(props: DesignCanvasProps) {
  return (
    <ReactFlowProvider>
      <DesignCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

function DesignCanvasInner({
  draft,
  mode,
  live = null,
  marks = NO_MARKS,
  forecast = null,
  notes = NO_NOTES,
  costs = null,
  selection: controlledSelection,
  onSelectionChange,
  onNodeMove,
  onConnect,
  connectionRule,
  onDelete,
  overlay,
  children,
  onReady,
  deleteKey = true,
  reserveTop = 0,
  onPaneClick,
  panZoom = true,
  className,
}: DesignCanvasProps) {
  const editable = mode === 'editable';
  const [registry] = useState<EdgeGeometryRegistry>(() => new Map());
  const handle = useCreateCanvasHandle(registry);

  // Selection: controlled when the parent passes `selection`, otherwise tracked here.
  const [ownSelection, setOwnSelection] = useState<CanvasSelection | null>(null);
  const selection = editable ? (controlledSelection !== undefined ? controlledSelection : ownSelection) : null;
  // Node and edge select events arrive in separate callbacks within one gesture; a ref sees the latest value.
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const select = useCallback(
    (next: CanvasSelection | null) => {
      selectionRef.current = next;
      setOwnSelection(next);
      onSelectionChange?.(next);
    },
    [onSelectionChange],
  );

  // React Flow re-measures nodes that come without `measured`, so keep what it reported.
  const [measured, setMeasured] = useState<Record<string, Dimensions>>({});

  // Read-only canvases show the nodes moved apart where they would overlap (a run's live rows make them taller).
  const reducedMotion = useReducedMotion();
  const { draft: shown, fitBounds } = useSeparatedDraft(draft, {
    enabled: !editable,
    measured,
    handle,
    durationMs: reducedMotion ? 0 : SEPARATE_MS,
  });

  // The first view: once the nodes are measured, the design sits at the left with room to build towards the right,
  // rather than React Flow's centred fit view. Only once, so the player's own panning is never undone.
  const nodesInitialized = useNodesInitialized();
  const framed = useRef(false);
  useEffect(() => {
    if (!nodesInitialized || framed.current) return;
    framed.current = true;
    void handle.fitView({ durationMs: 0, padding: 0.15, insetTop: reserveTop, ...(fitBounds ? { bounds: fitBounds } : {}) });
    // Not on `fitBounds`: once framed, later bounds are the refit's job (below), which respects a view someone moved.
  }, [nodesInitialized, handle, reserveTop]);

  // As nodes move apart (or grow), a view still showing the fit is fitted again, gliding with them.
  const boundsKey = fitBounds ? [fitBounds.x, fitBounds.y, fitBounds.width, fitBounds.height].map(Math.round).join() : '';
  const fittedKey = useRef(boundsKey);
  useEffect(() => {
    if (!fitBounds || !framed.current || fittedKey.current === boundsKey) return;
    fittedKey.current = boundsKey;
    handle.refit(fitBounds, reducedMotion ? 0 : SEPARATE_MS);
  }, [boundsKey, fitBounds, handle, reducedMotion]);

  const nodes = useMemo(() => draftToFlowNodes(shown, { selection, measured }), [shown, selection, measured]);
  const edges = useMemo(
    () => draftToFlowEdges(draft, { selection }).map((edge) => ({ ...edge, markerEnd: EDGE_MARKER })),
    [draft, selection],
  );

  const handleNodesChange = useCallback(
    (changes: NodeChange<DesignFlowNode>[]) => {
      let newDims: Record<string, Dimensions> | null = null;
      for (const change of changes) {
        switch (change.type) {
          case 'dimensions':
            if (change.dimensions) (newDims ??= {})[change.id] = change.dimensions;
            break;
          case 'position':
            if (change.position) onNodeMove?.(change.id, change.position);
            break;
          case 'select':
            if (change.selected) select({ kind: 'node', id: change.id });
            else if (selectionRef.current?.kind === 'node' && selectionRef.current.id === change.id) select(null);
            break;
          default:
            // Removals are reported once, through `onDelete`.
            break;
        }
      }
      if (newDims) {
        const dims = newDims;
        setMeasured((prev) => {
          const changed = Object.entries(dims).some(
            ([id, d]) => prev[id]?.width !== d.width || prev[id]?.height !== d.height,
          );
          return changed ? { ...prev, ...dims } : prev;
        });
      }
    },
    [onNodeMove, select],
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange<DesignFlowEdge>[]) => {
      for (const change of changes) {
        if (change.type !== 'select') continue;
        const current = selectionRef.current;
        if (change.selected) {
          const [from, to] = change.id.split('->') as [string, string];
          select({ kind: 'edge', edge: { from, to } });
        } else if (current?.kind === 'edge' && `${current.edge.from}->${current.edge.to}` === change.id) {
          select(null);
        }
      }
    },
    [select],
  );

  const handleConnect = useCallback<OnConnect>((connection) => onConnect?.(connectionToEdge(connection)), [onConnect]);

  const handleDelete = useCallback<OnDelete<DesignFlowNode, DesignFlowEdge>>(
    ({ nodes: deletedNodes, edges: deletedEdges }) => {
      onDelete?.({ nodeIds: deletedNodes.map((node) => node.id), edges: deletedEdges.map(flowEdgeToEdge) });
      select(null);
    },
    [onDelete, select],
  );

  const isValidConnection = useCallback<IsValidConnection<DesignFlowEdge>>(
    (connection) => acceptsConnection(connectionRule, connectionToEdge(connection)),
    [connectionRule],
  );

  // While a line is being drawn: what each node would make of it. The selectors return strings, so the canvas
  // re-renders as a drag starts, ends or reaches a new node, not on every pointer move.
  const dragKey = useConnection((c) => (c.inProgress ? `${c.fromHandle.type}\u0000${c.fromNode.id}` : null));
  const dragOver = useConnection((c) => (c.inProgress ? (c.toNode?.id ?? null) : null));
  const connecting = useMemo(() => {
    if (!editable || !connectionRule || dragKey === null) return null;
    const [handle, nodeId] = dragKey.split('\u0000') as [ConnectionDrag['handle'], string];
    return classifyTargets(nodes.map((node) => node.id), { nodeId, handle }, connectionRule);
  }, [editable, connectionRule, dragKey, nodes]);

  const handlePaneClick = useCallback(
    (event: { clientX: number; clientY: number }) => onPaneClick?.(handle.clientToFlow({ x: event.clientX, y: event.clientY })),
    [onPaneClick, handle],
  );

  // A pan or zoom by the player (not a programmatic move, which has no event) stops the view following the fit.
  const handleMoveStart = useCallback((event: unknown) => {
    if (event) handle.viewMovedByPlayer();
  }, [handle]);

  useEffect(() => {
    onReady?.(handle);
  }, [handle, onReady]);

  const decorations = useMemo(
    () => ({ live, marks, forecast, notes, costs, connecting, connectingOver: connecting ? dragOver : null }),
    [live, marks, forecast, notes, costs, connecting, dragOver],
  );
  const classes = ['design-canvas', `design-canvas--${mode}`];
  if (live) classes.push('design-canvas--live');
  if (connecting) classes.push('design-canvas--connecting');
  if (className) classes.push(className);

  return (
    <CanvasHandleContext.Provider value={handle}>
      <EdgeRegistryContext.Provider value={registry}>
        <DecorationsContext.Provider value={decorations}>
          <ReactFlow<DesignFlowNode, DesignFlowEdge>
            className={classes.join(' ')}
            colorMode="light"
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            edgeTypes={edgeTypes}
            onNodesChange={handleNodesChange}
            onEdgesChange={handleEdgesChange}
            onConnect={handleConnect}
            onDelete={handleDelete}
            onPaneClick={onPaneClick ? handlePaneClick : undefined}
            onMoveStart={handleMoveStart}
            isValidConnection={isValidConnection}
            nodesDraggable={editable}
            nodesConnectable={editable}
            elementsSelectable={editable}
            edgesFocusable={editable}
            nodesFocusable={editable}
            deleteKeyCode={editable && deleteKey ? DELETE_KEYS : null}
            selectionKeyCode={null}
            multiSelectionKeyCode={null}
            snapToGrid
            snapGrid={[10, 10]}
            panOnDrag={panZoom}
            zoomOnScroll={panZoom}
            zoomOnPinch={panZoom}
            zoomOnDoubleClick={false}
            preventScrolling={panZoom}
            minZoom={MIN_ZOOM}
            maxZoom={2}
          >
            {/* Graph paper that pans and zooms with the design: a fine grid, and a heavier line every five squares. */}
            <Background id="minor" variant={BackgroundVariant.Lines} gap={GRID_MINOR} lineWidth={1} color="var(--grid-minor)" />
            <Background
              id="major"
              variant={BackgroundVariant.Lines}
              gap={GRID_MINOR * 5}
              lineWidth={1}
              color="var(--grid-major)"
              bgColor="transparent"
            />
            {overlay && <div className="design-canvas__overlay">{overlay}</div>}
            {children}
          </ReactFlow>
        </DecorationsContext.Provider>
      </EdgeRegistryContext.Provider>
    </CanvasHandleContext.Provider>
  );
}
