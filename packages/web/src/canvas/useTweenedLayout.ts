import { useLayoutEffect, useRef, useState } from 'react';
import type { XY } from './types.ts';

/**
 * Node positions that glide to `target` over `durationMs` (ease-out) whenever it changes, rather than jumping. The
 * positions go through React Flow like any others, so edges, and everything that reads node or edge geometry from
 * the canvas, follow every step of the way. With `durationMs` 0 (reduced motion) they jump. Nodes new to `target`
 * appear in place. Returns `target` itself once settled; null for a null target (nothing to follow).
 */
export function useTweenedLayout(
  target: Readonly<Record<string, XY>> | null,
  durationMs: number,
): Readonly<Record<string, XY>> | null {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(shown);
  shownRef.current = shown;

  useLayoutEffect(() => {
    const from = shownRef.current;
    if (from === target) return;
    if (!from || !target || durationMs <= 0 || !Object.keys(target).some((id) => from[id] && !samePoint(from[id]!, target[id]!))) {
      setShown(target);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / durationMs);
      if (t >= 1) {
        setShown(target);
        return;
      }
      const ease = 1 - (1 - t) ** 3;
      const next: Record<string, XY> = {};
      for (const [id, to] of Object.entries(target)) {
        const at = from[id];
        next[id] = at ? { x: at.x + (to.x - at.x) * ease, y: at.y + (to.y - at.y) * ease } : to;
      }
      setShown(next);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);

  return shown;
}

function samePoint(a: XY, b: XY): boolean {
  return a.x === b.x && a.y === b.y;
}
