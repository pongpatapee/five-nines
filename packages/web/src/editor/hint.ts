/**
 * The canvas's one hint (docs/design.md, "Teaching the first page"): on page 1 only, once something is placed but
 * nothing is connected, how to draw a line from a handle. Placing needs no hint (the component bar both drags and
 * clicks), but a line from a handle isn't discoverable the same way.
 */
import { CHAPTERS, type Chapter, type Design } from '@five-nines/sim';
import { playOrder } from '../progression/index.ts';

export function showsConnectHint(levelId: string, design: Pick<Design, 'nodes' | 'edges'>, chapters: readonly Chapter[] = CHAPTERS): boolean {
  return playOrder(chapters)[0] === levelId && design.nodes.length > 0 && design.edges.length === 0;
}
