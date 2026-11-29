import { useReactFlow, useStoreApi, type Viewport } from '@xyflow/react';

/** A fitted view never zooms past 1:1, so a small design reads at its true size rather than blown up. */
const FIT_MAX_ZOOM = 1;
import { useMemo } from 'react';
import type { EdgeGeometryRegistry } from './context.ts';
import { containerToFlow, flowToContainer, leftAnchoredViewport, type EdgeGeometry } from './geometry.ts';
import type { Rect, XY } from './types.ts';

export type { Viewport };

/**
 * Imperative access to a mounted `DesignCanvas`, for the playback overlay and for editor gestures that need
 * coordinates (e.g. dropping a palette item).
 *
 * Coordinate spaces:
 * - **flow**: the canvas's own space, where draft layout positions live.
 * - **container**: CSS pixels relative to the top-left of the canvas element (`getContainer()`). An overlay
 *   `<canvas>` absolutely positioned over the whole `DesignCanvas` draws in this space:
 *   `container = flow × zoom + (viewport.x, viewport.y)`.
 * - **client**: browser viewport pixels, as in `MouseEvent.clientX`.
 *
 * All getters read React Flow's store directly and are cheap enough to call every animation frame.
 */
export interface CanvasHandle {
  /** The current pan and zoom: `container = flow × zoom + (x, y)`. */
  getViewport(): Viewport;
  /** Calls `listener` whenever the viewport changes (pan, zoom, programmatic moves). Returns an unsubscribe. */
  subscribeViewport(listener: (viewport: Viewport) => void): () => void;
  /** Size of the canvas element in CSS pixels. */
  getSize(): { width: number; height: number };
  /** The canvas element (React Flow's root). Null before mount. */
  getContainer(): HTMLElement | null;

  flowToContainer(point: XY): XY;
  containerToFlow(point: XY): XY;
  /** For drops and pointer events: maps `clientX/clientY` to flow coordinates. */
  clientToFlow(point: XY): XY;

  /** A node's measured box in flow coordinates (including the clients node), or null if not measured yet. */
  getNodeRect(id: string): Rect | null;
  /** Every measured node's box in flow coordinates. */
  getNodeRects(): Record<string, Rect>;
  /**
   * Every rendered edge's endpoints in flow coordinates. Points along an edge come from
   * `pointOnEdge(geometry.source, geometry.target, t)` in `canvas/geometry.ts`, which matches the drawn curve.
   */
  getEdgeGeometry(): EdgeGeometry[];

  /** Smoothly centres the view on a node, optionally zooming. Resolves when the animation ends. */
  focusNode(id: string, options?: { zoom?: number; durationMs?: number }): Promise<void>;
  /** Fits every node in view, anchored left when the design is narrower than the canvas (`leftAnchoredViewport`). */
  fitView(options?: FitViewOptions): Promise<void>;
  /** Smoothly moves to the given pan and zoom. */
  setViewport(viewport: Viewport, options?: { durationMs?: number }): Promise<void>;
}

export interface FitViewOptions {
  durationMs?: number;
  /** A share of the canvas kept clear on each side. Default 0.2. */
  padding?: number;
  /** A band at the top of the canvas covered by floating controls: the design is fitted below it. */
  insetTop?: number;
  /** What to fit, in flow coordinates. Default: every node's box where it is now. */
  bounds?: Rect;
}

/**
 * The handle plus what only `DesignCanvas` uses: keeping a fitted view fitted while the nodes move apart during a run.
 */
export interface InternalCanvasHandle extends CanvasHandle {
  /**
   * Fits `bounds` (flow coordinates) the way the last `fitView` did, if the view still shows that fit: nothing since
   * (a pan or zoom by the player, `setViewport`, `focusNode`) has moved it. Otherwise does nothing, so a view
   * someone chose is never undone.
   */
  refit(bounds: Rect, durationMs: number): void;
  /** The player panned or zoomed: the view no longer follows the fit. */
  viewMovedByPlayer(): void;
}

/** Builds the handle for the React Flow instance in context. Internal to `DesignCanvas`. */
export function useCreateCanvasHandle(registry: EdgeGeometryRegistry): InternalCanvasHandle {
  const flow = useReactFlow();
  const store = useStoreApi();

  return useMemo<InternalCanvasHandle>(() => {
    /** The options of the fit the view shows, or null once something else has moved it. */
    let fitted: FitViewOptions | null = null;
    const viewport = (): Viewport => {
      const [x, y, zoom] = store.getState().transform;
      return { x, y, zoom };
    };
    const nodeRect = (id: string): Rect | null => {
      const node = store.getState().nodeLookup.get(id);
      const width = node?.measured.width;
      const height = node?.measured.height;
      if (!node || width === undefined || height === undefined) return null;
      return { ...node.internals.positionAbsolute, width, height };
    };

    const fitBounds = async (bounds: Rect, options: FitViewOptions): Promise<void> => {
      const { width, height } = store.getState();
      if (width === 0 || height === 0) return;
      const next = leftAnchoredViewport(
        bounds,
        { width, height },
        {
          padding: options.padding ?? 0.2,
          minZoom: store.getState().minZoom,
          maxZoom: FIT_MAX_ZOOM,
          insetTop: options.insetTop ?? 0,
        },
      );
      await flow.setViewport(next, { duration: options.durationMs ?? 300 });
    };

    return {
      getViewport: viewport,
      subscribeViewport(listener) {
        return store.subscribe((state, prev) => {
          if (state.transform !== prev.transform) {
            const [x, y, zoom] = state.transform;
            listener({ x, y, zoom });
          }
        });
      },
      getSize() {
        const { width, height } = store.getState();
        return { width, height };
      },
      getContainer: () => store.getState().domNode,
      flowToContainer: (point) => flowToContainer(point, viewport()),
      containerToFlow: (point) => containerToFlow(point, viewport()),
      clientToFlow: (point) => flow.screenToFlowPosition(point, { snapToGrid: false }),
      getNodeRect: nodeRect,
      getNodeRects() {
        const rects: Record<string, Rect> = {};
        for (const id of store.getState().nodeLookup.keys()) {
          const rect = nodeRect(id);
          if (rect) rects[id] = rect;
        }
        return rects;
      },
      getEdgeGeometry: () => [...registry.values()],
      async focusNode(id, options = {}) {
        const rect = nodeRect(id);
        if (!rect) return;
        fitted = null;
        await flow.setCenter(rect.x + rect.width / 2, rect.y + rect.height / 2, {
          zoom: options.zoom ?? viewport().zoom,
          duration: options.durationMs ?? 600,
        });
      },
      async fitView(options = {}) {
        const { bounds, ...rest } = options;
        const nodes = flow.getNodes();
        if (!bounds && nodes.length === 0) return;
        fitted = rest;
        await fitBounds(bounds ?? flow.getNodesBounds(nodes), rest);
      },
      refit(bounds, durationMs) {
        if (fitted) void fitBounds(bounds, { ...fitted, durationMs });
      },
      viewMovedByPlayer() {
        fitted = null;
      },
      async setViewport(next, options = {}) {
        fitted = null;
        await flow.setViewport(next, { duration: options.durationMs ?? 300 });
      },
    };
  }, [flow, store, registry]);
}
