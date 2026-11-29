/**
 * Build mode: the editable canvas with the component bar floating over it, and a side panel that shows one thing at a
 * time (docs/design.md, "Build"): the card of the kind picked on the bar, else the selected node's or line's settings,
 * else the design checks. The cost meter and Run sit pinned at the panel's foot.
 *
 * The editor owns only UI state (selection). The draft lives in the store; every edit goes through `onDraftChange`
 * using the pure draft operations from `canvas/`.
 */
import {
  checkConnection,
  designCostUsdPerMonth,
  nodeCostsUsdPerMonth,
  peakLoad,
  type ComponentKind,
  type DesignIssue,
  type Edge,
  type Level,
  type NodeSpec,
} from '@five-nines/sim';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import {
  addNode,
  connect,
  createNodeSpec,
  DesignCanvas,
  MIN_ZOOM,
  moveNode,
  NODE_HEIGHT,
  NODE_WIDTH,
  nextNodeId,
  removeElements,
  replaceNode,
  type CanvasHandle,
  type CanvasSelection,
  type DeleteRequest,
  type Draft,
  type XY,
} from '../canvas/index.ts';
import { useEscape } from '../screens/escape.ts';
import { build } from '../theme/index.ts';
import { isTypingTarget, PALETTE_DRAG_TYPE } from './config.ts';
import { Inspector } from './Inspector.tsx';
import { IssueList } from './IssueList.tsx';
import { issueMarks, runBlocker, sortIssues } from './issues.ts';
import { ComponentInfo } from './ComponentInfo.tsx';
import { pendingDesign } from './pending.ts';
import { CostMeter } from './CostMeter.tsx';
import { costPreview } from './cost.ts';
import { ComponentToolbar } from './ComponentToolbar.tsx';
import {
  centeredAt,
  findFreeSpot,
  occupiedRects,
  preferredPosition,
  rectContains,
  revealViewport,
  visibleFlowRect,
} from './placement.ts';
import { RunBar } from './RunBar.tsx';
import { isDeletable, resolveSelection } from './selection.ts';

export interface EditorProps {
  /** The level being played. `level.components` lists the component kinds the palette may offer. */
  level: Level;
  /** The current draft (design + layout). Autosaved by the store; treat as immutable. */
  draft: Draft;
  /**
   * Replace the draft. Call on every edit, including node drags (cheap: storage writes are debounced).
   * The clients node must stay; `removeElements` already guarantees that.
   */
  onDraftChange(draft: Draft): void;
  /**
   * `validateDesign(draft.design, level)`, recomputed by the screen whenever the draft changes. Errors block running;
   * warnings don't. Issues with `nodeId` should mark that node (`DesignCanvas` `marks`) and select it when clicked.
   */
  issues: readonly DesignIssue[];
  /**
   * Run the current draft. The screen ignores the call while `issues` contains errors, so the editor should disable
   * its Run button (showing why) and only call this when runnable. Bind it to the R key too.
   */
  onRun(): void;
  /** Reset the level to its starting draft (just the clients). Confirm with the player first. */
  onReset(): void;
  /** A message about the last run attempt that didn't start (e.g. the simulation worker failed). Null when none. */
  notice: string | null;
  /**
   * Whether the editor is the surface the player is using. False while something covers it (e.g. the debrief):
   * keyboard shortcuts (R, Delete) are off and the editor is inert. Default true.
   */
  active?: boolean;
}

export function Editor({ level, draft, onDraftChange, issues, onRun, onReset, notice, active = true }: EditorProps) {
  const handleRef = useRef<CanvasHandle | null>(null);
  const [rawSelection, setRawSelection] = useState<CanvasSelection | null>(null);
  const selection = resolveSelection(draft, rawSelection);
  // The kind picked on the component bar, waiting for a click on the canvas. Picking one clears the selection, and
  // selecting something puts it down, so the side panel always shows the one thing the player last reached for.
  const [armed, setArmed] = useState<ComponentKind | null>(null);
  const setSelection = useCallback((next: CanvasSelection | null) => {
    setRawSelection(next);
    if (next) setArmed(null);
  }, []);
  const arm = (kind: ComponentKind | null) => {
    setArmed(kind);
    if (kind) setRawSelection(null);
  };
  useEscape(() => setArmed(null), active && armed !== null);

  // The band at the top of the canvas the component bar covers, measured from the bar itself (plus a margin), so the
  // first view fits the design below it whatever the bar's height. Measured before the canvas first frames the design.
  const canvasTopRef = useRef<HTMLDivElement>(null);
  const [barReserve, setBarReserve] = useState(0);
  useLayoutEffect(() => {
    const top = canvasTopRef.current;
    const bar = top?.querySelector('[role="toolbar"]');
    const canvas = top?.parentElement;
    if (!bar || !canvas) return;
    setBarReserve(Math.ceil(bar.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top) + BAR_MARGIN);
  }, [level.components]);

  // The cost of what the player is reaching for, shown on the meter above Run: the kind under the pointer on the bar,
  // else the picked one (as added), else the option hovered in the inspector of the selected node.
  const [hoveredKind, setHoveredKind] = useState<ComponentKind | null>(null);
  const [hoveredSpec, setHoveredSpec] = useState<NodeSpec | null>(null);
  const pendingKind = hoveredKind ?? armed;
  const selectedId = selection?.kind === 'node' ? selection.id : null;
  const previewDesign = useMemo(
    () => pendingDesign(draft, level, { kind: pendingKind, node: hoveredSpec?.id === selectedId ? hoveredSpec : null }),
    [draft, level, pendingKind, hoveredSpec, selectedId],
  );
  const budget = level.requirements.budgetUsdPerMonth;
  const preview = costPreview(draft.design, previewDesign, level);

  const sortedIssues = useMemo(() => sortIssues(issues), [issues]);
  const marks = useMemo(() => issueMarks(issues), [issues]);
  const blocker = runBlocker(issues);
  const load = useMemo(() => peakLoad(level, draft.design), [level, draft.design]);
  const costs = useMemo(() => nodeCostsUsdPerMonth(draft.design, level), [level, draft.design]);
  const forecast = useMemo(
    // DNS and the CDN have nothing to fill: no gauge.
    () => Object.fromEntries(Object.entries(load.nodes).filter(([, node]) => !node.unmetered).map(([id, node]) => [id, node.utilization])),
    [load],
  );

  // Canvas intents.
  const handleReady = useCallback((handle: CanvasHandle) => {
    handleRef.current = handle;
  }, []);
  const handleMove = useCallback((id: string, position: XY) => onDraftChange(moveNode(draft, id, position)), [draft, onDraftChange]);
  const handleConnect = useCallback((edge: Edge) => onDraftChange(connect(draft, edge)), [draft, onDraftChange]);
  // The one rule for a new line: the canvas asks it to accept a drop and to mark the nodes while one is drawn.
  const connectionRule = useCallback(
    (edge: Edge) => checkConnection(draft.design, level, edge)?.message ?? null,
    [draft.design, level],
  );
  const handleDelete = useCallback(
    (request: DeleteRequest) => onDraftChange(removeElements(draft, request)),
    [draft, onDraftChange],
  );

  // Adding components.
  const addAt = (kind: ComponentKind, position: XY) => {
    if (!level.components.includes(kind)) return;
    const id = nextNodeId(draft, kind);
    onDraftChange(addNode(draft, createNodeSpec(kind, id, level), position));
    setSelection({ kind: 'node', id });
  };

  // From the panel's "Add to canvas" (no pointer needed): the kind goes to its natural place in the flow, and the
  // view follows it there.
  const addInFlow = (kind: ComponentKind) => {
    const handle = handleRef.current;
    const occupied = occupiedRects(draft, handle?.getNodeRects() ?? {});
    const position = findFreeSpot({ preferred: preferredPosition(draft, kind), occupied });
    addAt(kind, position);
    if (!handle) return;
    const viewport = revealViewport({
      viewport: handle.getViewport(),
      size: handle.getSize(),
      target: { ...position, width: NODE_WIDTH, height: NODE_HEIGHT },
      context: occupied,
      minZoom: MIN_ZOOM,
    });
    if (viewport) void handle.setViewport(viewport, { durationMs: 300 });
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes(PALETTE_DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  // A picked kind goes where the player clicks, nudged to the nearest free spot.
  const handlePaneClick = (point: XY) => {
    if (!armed) return;
    const occupied = occupiedRects(draft, handleRef.current?.getNodeRects() ?? {});
    addAt(armed, findFreeSpot({ preferred: centeredAt(point), occupied }));
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const kind = event.dataTransfer.getData(PALETTE_DRAG_TYPE) as ComponentKind;
    const handle = handleRef.current;
    if (!kind || !handle) return;
    event.preventDefault();
    addAt(kind, centeredAt(handle.clientToFlow({ x: event.clientX, y: event.clientY })));
  };

  // Sidebar actions.
  const deleteSelection = () => {
    if (!selection || !isDeletable(selection)) return;
    const request: DeleteRequest =
      selection.kind === 'node' ? { nodeIds: [selection.id], edges: [] } : { nodeIds: [], edges: [selection.edge] };
    onDraftChange(removeElements(draft, request));
    setSelection(null);
  };

  const updateNode = (node: NodeSpec) => onDraftChange(replaceNode(draft, node));

  const selectNode = (id: string) => {
    setSelection({ kind: 'node', id });
    const handle = handleRef.current;
    const rect = handle?.getNodeRect(id);
    if (handle && rect && !rectContains(visibleFlowRect(handle.getViewport(), handle.getSize()), rect)) {
      void handle.focusNode(id, { durationMs: 400 });
    }
  };

  const reset = () => {
    setSelection(null);
    setArmed(null);
    onReset();
  };
  const showChecks = () => {
    setSelection(null);
    setArmed(null);
  };

  // What the canvas says to a new player: how to place, then how to connect; while a kind is picked, how to put it.
  const hint = armed
    ? build.armed(armed)
    : draft.design.nodes.length === 0
      ? build.place
      : draft.design.edges.length === 0
        ? build.connect
        : null;
  const errorCount = issues.filter((issue) => issue.severity === 'error').length;

  // R runs the design, unless the player is typing.
  const run = useCallback(() => {
    if (blocker === null) onRun();
  }, [blocker, onRun]);
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'r' && event.key !== 'R') return;
      if (event.repeat || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target as HTMLElement | null)) return;
      event.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [run, active]);

  return (
    <div className="editor" inert={!active}>
      <div
        className={`editor__canvas${armed ? ' is-armed' : ''}`}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <DesignCanvas
          mode="editable"
          draft={draft}
          selection={selection}
          onSelectionChange={setSelection}
          marks={marks}
          forecast={forecast}
          costs={costs}
          onNodeMove={handleMove}
          onConnect={handleConnect}
          connectionRule={connectionRule}
          onDelete={handleDelete}
          onReady={handleReady}
          onPaneClick={handlePaneClick}
          reserveTop={barReserve}
          deleteKey={active}
        />
        <div className="canvas-top" ref={canvasTopRef}>
          <ComponentToolbar components={level.components} armed={armed} onArm={arm} onHover={setHoveredKind} />
          {hint && (
            <p className="canvas-hint" role="status" data-stage={armed ? 'armed' : draft.design.nodes.length === 0 ? 'place' : 'connect'}>
              {hint}
            </p>
          )}
        </div>
      </div>
      <aside className="editor-sidebar" aria-label="Build tools">
        <div className="editor-sidebar__scroll">
          {armed ? (
            <ComponentInfo kind={armed} onAdd={() => addInFlow(armed)} />
          ) : selection ? (
            <Inspector level={level} draft={draft} load={load} selection={selection} onNodeChange={updateNode} onNodePreview={setHoveredSpec} onDelete={deleteSelection} />
          ) : (
            <IssueList issues={sortedIssues} onSelectNode={selectNode} />
          )}
        </div>
        {(armed || selection) && (
          <button type="button" className="editor-sidebar__checks" data-errors={errorCount > 0 || undefined} onClick={showChecks}>
            {build.checksSummary(errorCount, issues.length - errorCount)}
          </button>
        )}
        <RunBar
          blocker={blocker}
          notice={notice}
          onRun={run}
          onReset={reset}
          meter={<CostMeter costUsdPerMonth={designCostUsdPerMonth(draft.design, level)} budgetUsdPerMonth={budget} preview={preview} />}
        />
      </aside>
    </div>
  );
}

/** Space kept between the component bar and the design in the first view. */
const BAR_MARGIN = 12;
