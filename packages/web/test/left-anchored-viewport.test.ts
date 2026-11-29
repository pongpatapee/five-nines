import { describe, expect, it } from 'vitest';
import { leftAnchoredViewport } from '../src/canvas/geometry.ts';

const opts = { padding: 0.15, minZoom: 0.25, maxZoom: 1 };

describe('leftAnchoredViewport', () => {
  it('puts a lone clients node near the left edge, vertically centered, at full zoom', () => {
    const v = leftAnchoredViewport({ x: 0, y: 0, width: 120, height: 60 }, { width: 1000, height: 600 }, opts);
    expect(v.zoom).toBe(1);
    expect(v.x).toBeLessThan(150);
    expect(v.x).toBeGreaterThan(0);
    expect(v.y).toBe(270);
  });

  it('zooms out to fit a design wider than the canvas, with all of it in view', () => {
    const bounds = { x: 0, y: 0, width: 2000, height: 300 };
    const v = leftAnchoredViewport(bounds, { width: 1000, height: 600 }, opts);
    expect(v.zoom).toBeCloseTo(1000 / (2000 * 1.3));
    expect(v.x).toBeGreaterThan(0);
    expect(v.x + 2000 * v.zoom).toBeLessThan(1000);
  });

  it('never pushes a design further right than centring would', () => {
    const v = leftAnchoredViewport({ x: 0, y: 0, width: 760, height: 100 }, { width: 1000, height: 600 }, opts);
    expect(v.x).toBeLessThanOrEqual((1000 - 760 * v.zoom) / 2);
  });

  it('fits and centres the design below a band covered by floating controls', () => {
    const insetTop = 84;
    const lone = leftAnchoredViewport({ x: 0, y: 0, width: 120, height: 60 }, { width: 1000, height: 600 }, { ...opts, insetTop });
    expect(lone.y).toBe(insetTop + (600 - insetTop - 60) / 2);
    // A tall design zooms to fit the height left, and its top starts below the band.
    const tall = leftAnchoredViewport({ x: 0, y: 0, width: 400, height: 1200 }, { width: 1000, height: 600 }, { ...opts, insetTop });
    expect(tall.y).toBeGreaterThanOrEqual(insetTop);
    expect(tall.y + 1200 * tall.zoom).toBeLessThanOrEqual(600);
  });
});
