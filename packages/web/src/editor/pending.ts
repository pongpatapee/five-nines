/** What the player is reaching for, as the design it would make: the top bar's cost meter previews it. */
import type { ComponentKind, Design, Level, NodeSpec } from '@five-nines/sim';
import { addNode, createNodeSpec, nextNodeId, replaceNode } from '../canvas/draft.ts';
import type { Draft } from '../canvas/types.ts';

export interface Pending {
  /** A kind hovered or picked on the component bar: one would be added, as a click adds it. */
  kind: ComponentKind | null;
  /** The selected node as a hovered option would leave it. Ignored unless it is still in the draft. */
  node: NodeSpec | null;
}

/**
 * The design a pending choice would make, built with the same draft operations as the choice itself, or null when
 * nothing is pending. A kind on the bar wins over an inspector option.
 */
export function pendingDesign(draft: Draft, level: Level, { kind, node }: Pending): Design | null {
  if (kind) return addNode(draft, createNodeSpec(kind, nextNodeId(draft, kind), level), { x: 0, y: 0 }).design;
  if (node && draft.design.nodes.some((n) => n.id === node.id)) return replaceNode(draft, node).design;
  return null;
}
