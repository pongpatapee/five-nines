import { useLayoutEffect, useMemo, useState } from 'react';
import type { Dimensions } from './flow.ts';
import type { InternalCanvasHandle } from './handle.ts';
import { STACK_CARD_SELECTOR } from './nodes/index.ts';
import { NO_OVERHANG, separateLayout, type Footprint, type Overhang } from './separate.ts';
import type { Draft, Rect, XY } from './types.ts';
import { useTweenedLayout } from './useTweenedLayout.ts';

export interface SeparatedDraftOptions {
  /** Off for an editable canvas: nodes stay exactly where the player put them. */
  enabled: boolean;
  /** Node boxes as React Flow measured them, in flow units. */
  measured: Readonly<Record<string, Dimensions>>;
  handle: InternalCanvasHandle;
  /** How long nodes glide to their new places; 0 to jump (reduced motion). */
  durationMs: number;
}

/**
 * The draft to draw on a read-only canvas: its layout with overlapping nodes moved apart (`separateLayout`) by their
 * drawn size, the measured box plus the cards stacked behind it, gliding there when it changes. A copy: `draft` and
 * its layout are never changed, so the player's own positions come back with the editor. Sizes only ever grow here,
 * so a live row that comes and goes during a run doesn't make the design breathe in and out.
 *
 * Also returns the box around every drawing where it is headed (not where a glide has got to), for fitting the view;
 * null while disabled or before anything is measured.
 */
export function useSeparatedDraft(
  draft: Draft,
  { enabled, measured, handle, durationMs }: SeparatedDraftOptions,
): { draft: Draft; fitBounds: Rect | null } {
  const [footprints, setFootprints] = useState<Record<string, Footprint>>({});
  // After every commit that may change a node's drawing: its box (`measured`) or its stacked cards (the design).
  useLayoutEffect(() => {
    if (!enabled) return;
    const container = handle.getContainer();
    if (!container) return;
    const zoom = handle.getViewport().zoom;
    setFootprints((prev) => {
      let next: Record<string, Footprint> | null = null;
      for (const [id, size] of Object.entries(measured)) {
        const element = container.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
        if (!element) continue;
        const seen: Footprint = { ...size, overhang: measureOverhang(element, zoom) };
        const old = prev[id];
        const grown = old ? largest(old, seen) : seen;
        if (old && sameFootprint(old, grown)) continue;
        (next ??= { ...prev })[id] = grown;
      }
      return next ?? prev;
    });
  }, [enabled, handle, measured, draft.design]);

  const separated = useMemo(
    () => (enabled ? separateLayout(draft.layout, footprints) : null),
    [enabled, draft.layout, footprints],
  );
  const tweened = useTweenedLayout(separated, durationMs);
  const shown = useMemo(
    () => (tweened && tweened !== draft.layout ? { ...draft, layout: tweened } : draft),
    [draft, tweened],
  );
  const fitBounds = useMemo(() => (separated ? drawingBounds(separated, footprints) : null), [separated, footprints]);
  return { draft: shown, fitBounds };
}

/** How far a node's stacked cards reach outside its box, in flow units, from where the browser draws them. */
function measureOverhang(element: HTMLElement, zoom: number): Overhang {
  const cards = element.querySelectorAll(STACK_CARD_SELECTOR);
  if (cards.length === 0) return NO_OVERHANG;
  const box = element.getBoundingClientRect();
  const overhang = { ...NO_OVERHANG };
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    overhang.top = Math.max(overhang.top, (box.top - rect.top) / zoom);
    overhang.right = Math.max(overhang.right, (rect.right - box.right) / zoom);
    overhang.bottom = Math.max(overhang.bottom, (rect.bottom - box.bottom) / zoom);
    overhang.left = Math.max(overhang.left, (box.left - rect.left) / zoom);
  }
  return overhang;
}

/** Each side of two footprints at its larger. */
function largest(a: Footprint, b: Footprint): Footprint {
  return {
    width: Math.max(a.width, b.width),
    height: Math.max(a.height, b.height),
    overhang: {
      top: Math.max(a.overhang.top, b.overhang.top),
      right: Math.max(a.overhang.right, b.overhang.right),
      bottom: Math.max(a.overhang.bottom, b.overhang.bottom),
      left: Math.max(a.overhang.left, b.overhang.left),
    },
  };
}

function sameFootprint(a: Footprint, b: Footprint): boolean {
  return (
    a.width === b.width &&
    a.height === b.height &&
    a.overhang.top === b.overhang.top &&
    a.overhang.right === b.overhang.right &&
    a.overhang.bottom === b.overhang.bottom &&
    a.overhang.left === b.overhang.left
  );
}

/** The box around every measured node's drawing at `layout`, or null when none is measured yet. */
function drawingBounds(layout: Readonly<Record<string, XY>>, footprints: Readonly<Record<string, Footprint>>): Rect | null {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const [id, position] of Object.entries(layout)) {
    const footprint = footprints[id];
    if (!footprint) continue;
    const { width, height, overhang } = footprint;
    left = Math.min(left, position.x - overhang.left);
    top = Math.min(top, position.y - overhang.top);
    right = Math.max(right, position.x + width + overhang.right);
    bottom = Math.max(bottom, position.y + height + overhang.bottom);
  }
  return left === Infinity ? null : { x: left, y: top, width: right - left, height: bottom - top };
}
