import { describe, expect, it } from 'vitest';
import { NO_OVERHANG, separateLayout, type Footprint } from '../src/canvas/separate.ts';
import type { XY } from '../src/canvas/types.ts';

const GAP = 24;

function box(height: number, overhang = NO_OVERHANG, width = 200): Footprint {
  return { width, height, overhang };
}

/** The stacked cards behind a node with three or more copies: 18px up and to the right. */
const STACK_2 = { top: 18, right: 18, bottom: 0, left: 0 };

/** The smallest distance between any two drawings that share a horizontal span (negative when they overlap). */
function closestVerticalGap(layout: Readonly<Record<string, XY>>, footprints: Record<string, Footprint>): number {
  const ids = Object.keys(footprints);
  let closest = Infinity;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = drawing(ids[i]!);
      const b = drawing(ids[j]!);
      if (a.left >= b.right + GAP || b.left >= a.right + GAP) continue;
      closest = Math.min(closest, Math.max(b.top - a.bottom, a.top - b.bottom));
    }
  }
  return closest;

  function drawing(id: string) {
    const { x, y } = layout[id]!;
    const { width, height, overhang } = footprints[id]!;
    return { left: x - overhang.left, right: x + width + overhang.right, top: y - overhang.top, bottom: y + height + overhang.bottom };
  }
}

describe('separateLayout', () => {
  it('returns an already separated layout unchanged, as the same object', () => {
    const layout = { a: { x: 0, y: 0 }, b: { x: 0, y: 170 }, c: { x: 290, y: 0 } };
    const footprints = { a: box(100), b: box(100), c: box(400) };
    expect(separateLayout(layout, footprints, GAP)).toBe(layout);
  });

  it('leaves no overlaps, with the gap between drawings', () => {
    const layout = { a: { x: 0, y: -170 }, b: { x: 0, y: 0 }, c: { x: 0, y: 170 }, d: { x: 290, y: -85 }, e: { x: 290, y: 85 } };
    const footprints = { a: box(210), b: box(210), c: box(210), d: box(175), e: box(175) };
    expect(closestVerticalGap(layout, footprints)).toBeLessThan(0);
    const separated = separateLayout(layout, footprints, GAP);
    expect(closestVerticalGap(separated, footprints)).toBeCloseTo(GAP, 6);
  });

  it('keeps every node in its column and the order within it', () => {
    const layout = { low: { x: 0, y: 40 }, high: { x: 0, y: 0 }, mid: { x: 0, y: 20 }, other: { x: 290, y: 0 } };
    const footprints = { low: box(100), high: box(100), mid: box(100), other: box(100) };
    const separated = separateLayout(layout, footprints, GAP);
    for (const id of Object.keys(layout)) expect(separated[id]!.x).toBe(layout[id as keyof typeof layout].x);
    expect(separated.high!.y).toBeLessThan(separated.mid!.y);
    expect(separated.mid!.y).toBeLessThan(separated.low!.y);
    expect(separated.other).toEqual(layout.other);
  });

  it('breaks a tie in position by layout order', () => {
    const layout = { first: { x: 0, y: 0 }, second: { x: 0, y: 0 } };
    const separated = separateLayout(layout, { first: box(100), second: box(100) }, GAP);
    expect(separated.first!.y).toBe(-62);
    expect(separated.second!.y).toBe(62);
  });

  it('moves nodes only as much as needed: a colliding column spreads about its centre', () => {
    // Three 210-tall nodes laid out 170 apart need 234 between tops: 64 more each, so the ends move 64 and the
    // middle stays.
    const layout = { a: { x: 0, y: -170 }, b: { x: 0, y: 0 }, c: { x: 0, y: 170 } };
    const separated = separateLayout(layout, { a: box(210), b: box(210), c: box(210) }, GAP);
    expect(separated.a!.y).toBeCloseTo(-234, 6);
    expect(separated.b!.y).toBeCloseTo(0, 6);
    expect(separated.c!.y).toBeCloseTo(234, 6);
  });

  it('moves only the nodes that collide', () => {
    // a and b collide; c is far below b even after b moves down, so it stays put.
    const layout = { a: { x: 0, y: 0 }, b: { x: 0, y: 100 }, c: { x: 0, y: 600 } };
    const separated = separateLayout(layout, { a: box(100), b: box(100), c: box(100) }, GAP);
    expect(separated.a!.y).toBeCloseTo(-12, 6);
    expect(separated.b!.y).toBeCloseTo(112, 6);
    expect(separated.c).toBe(layout.c);
  });

  it('respects the stacked cards drawn above and to the right of a node', () => {
    // 124 apart fits two 100-tall boxes with the gap, but not the cards stacked 18 above the lower one.
    const layout = { a: { x: 0, y: 0 }, b: { x: 0, y: 124 } };
    const plain = separateLayout(layout, { a: box(100), b: box(100) }, GAP);
    expect(plain).toBe(layout);
    const footprints = { a: box(100), b: box(100, STACK_2) };
    const separated = separateLayout(layout, footprints, GAP);
    expect(separated.b!.y - separated.a!.y).toBeCloseTo(124 + 18, 6);
    expect(closestVerticalGap(separated, footprints)).toBeCloseTo(GAP, 6);
  });

  it('separates nodes in neighbouring columns whose drawings reach into each other', () => {
    // b's column starts 210 right of a's: clear of a 200-wide box with the gap, but not of a's stacked cards.
    const layout = { a: { x: 0, y: 0 }, b: { x: 210, y: 50 } };
    expect(separateLayout(layout, { a: box(100), b: box(100) }, 0)).toBe(layout);
    const footprints = { a: box(100, STACK_2), b: box(100) };
    const separated = separateLayout(layout, footprints, GAP);
    expect(separated.a!.x).toBe(0);
    expect(separated.b!.x).toBe(210);
    expect(separated.a!.y).toBeLessThan(separated.b!.y);
    expect(closestVerticalGap(separated, footprints)).toBeCloseTo(GAP, 6);
  });

  it('leaves nodes without a footprint where they are', () => {
    const layout = { a: { x: 0, y: 0 }, b: { x: 0, y: 10 }, unmeasured: { x: 0, y: 5 } };
    const separated = separateLayout(layout, { a: box(100), b: box(100) }, GAP);
    expect(separated.unmeasured).toBe(layout.unmeasured);
    expect(separated.b!.y - separated.a!.y).toBeCloseTo(124, 6);
  });
});
