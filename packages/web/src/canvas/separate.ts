/**
 * Overlap removal for the canvas: moves nodes apart vertically, as little as possible, so no two drawn nodes overlap.
 * Pure geometry in flow coordinates, so it can be unit tested without React Flow.
 *
 * The player's layout is spaced for nodes as they look while building. During a run a node grows its live rows
 * (arrivals, rotation, a queue bar, a cell per machine), so nodes laid out one row gap apart can run into each other.
 * The canvas shows the separated positions instead; the draft's own layout is never changed.
 */
import type { XY } from './types.ts';

/** How far a node's drawing reaches outside its box, in flow units: the cards stacked behind it, for instance. */
export interface Overhang {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_OVERHANG: Overhang = { top: 0, right: 0, bottom: 0, left: 0 };

/** A node's size as drawn: its box (the measured node) and what is drawn beyond it. */
export interface Footprint {
  width: number;
  height: number;
  overhang: Overhang;
}

/** Room kept clear between two nodes' drawings, in flow units: one square of the canvas's graph paper. */
export const SEPARATION_GAP = 24;

interface Item {
  id: string;
  index: number;
  x: number;
  /** Where the layout puts the box's top. */
  y: number;
  /** How far the drawing reaches above the box. */
  above: number;
  /** The top of the drawing (box top less the overhang above it) where the layout puts it. */
  desired: number;
  /** The height of the drawing, overhangs included. */
  extent: number;
  left: number;
  right: number;
}

interface Constraint {
  /** The item that stays above. */
  above: number;
  below: number;
  /** The least distance from `above`'s drawing top to `below`'s. */
  distance: number;
}

interface Block {
  members: number[];
  /** The block's reference position: a member's drawing top is `position + offset[member]`. */
  position: number;
}

/**
 * Positions (top-left, like the layout) at which no two nodes' drawings overlap or come closer than `gap`.
 *
 * - **Columns stay put.** Nodes only move vertically, so every node keeps its x and its column.
 * - **Order is kept.** Two nodes whose drawings share any horizontal span (within `gap`) keep their vertical order:
 *   the one higher in the layout stays above (ties go to the earlier one in `layout`). That covers nodes in the same
 *   column and nodes in neighbouring columns that reach into each other.
 * - **Moves are minimal.** Among positions meeting those rules, it keeps the total squared movement small: within a
 *   column it is the least possible (a run of colliding nodes spreads about its own centre, so a group of three moves
 *   the top one up and the bottom one down by the same amount and leaves the middle one where it was). This is the
 *   block-merging pass of VPSC (Dwyer, Marriott and Stuckey, "Fast node overlap removal", 2005).
 * - **A separated layout comes back unchanged**: the same object when no node moves.
 *
 * Nodes without a footprint (not measured yet) keep their positions and are ignored.
 */
export function separateLayout(
  layout: Readonly<Record<string, XY>>,
  footprints: Readonly<Record<string, Footprint>>,
  gap = SEPARATION_GAP,
): Readonly<Record<string, XY>> {
  const items: Item[] = [];
  for (const [id, position] of Object.entries(layout)) {
    const footprint = footprints[id];
    if (!footprint) continue;
    const { width, height, overhang } = footprint;
    items.push({
      id,
      index: items.length,
      x: position.x,
      y: position.y,
      above: overhang.top,
      desired: position.y - overhang.top,
      extent: overhang.top + height + overhang.bottom,
      left: position.x - overhang.left,
      right: position.x + width + overhang.right,
    });
  }
  // Top to bottom as the player laid them out; the variables are solved in this order.
  const order = [...items].sort((a, b) => a.y - b.y || a.index - b.index);

  // Every pair that shares a horizontal span must keep its order, with `gap` between the drawings.
  const incoming: Constraint[][] = items.map(() => []);
  for (let i = 0; i < order.length; i++) {
    for (let j = i + 1; j < order.length; j++) {
      const above = order[i]!;
      const below = order[j]!;
      if (above.left >= below.right + gap || below.left >= above.right + gap) continue;
      incoming[below.index]!.push({ above: above.index, below: below.index, distance: above.extent + gap });
    }
  }

  // Satisfy the constraints in order, merging each new node's block with any block it collides with. A block sits
  // at the mean of its members' wishes, which is the least-squares spot for a rigid group.
  const blockOf: Block[] = [];
  const offset: number[] = items.map(() => 0);
  const top = (index: number): number => blockOf[index]!.position + offset[index]!;
  const place = (block: Block): void => {
    block.position = block.members.reduce((sum, m) => sum + items[m]!.desired - offset[m]!, 0) / block.members.length;
  };
  for (const item of order) {
    let block: Block = { members: [item.index], position: item.desired };
    blockOf[item.index] = block;
    for (;;) {
      let worst: Constraint | null = null;
      let worstViolation = 1e-9;
      for (const member of block.members) {
        for (const c of incoming[member]!) {
          if (blockOf[c.above] === block) continue;
          const violation = top(c.above) + c.distance - top(c.below);
          if (violation > worstViolation) {
            worst = c;
            worstViolation = violation;
          }
        }
      }
      if (!worst) break;
      // Join this block onto the one above, with the violated constraint holding exactly.
      const target = blockOf[worst.above]!;
      const shift = offset[worst.above]! + worst.distance - offset[worst.below]!;
      for (const member of block.members) {
        offset[member] = offset[member]! + shift;
        blockOf[member] = target;
        target.members.push(member);
      }
      place(target);
      block = target;
    }
  }

  let moved = false;
  const result: Record<string, XY> = { ...layout };
  for (const item of items) {
    const y = top(item.index) + item.above;
    if (Math.abs(y - item.y) < 1e-6) continue;
    moved = true;
    result[item.id] = { x: item.x, y };
  }
  return moved ? result : layout;
}
