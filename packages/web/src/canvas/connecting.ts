/**
 * While a connection is being drawn: which nodes it could end on. Pure, and fed the same rule the canvas uses to
 * accept the drop (`DesignCanvasProps.connectionRule`), so a node marked as a target always takes the line and a node
 * marked as refusing it never does.
 */
import { CLIENTS_ID, type Edge } from '@five-nines/sim';

/** The rule for a new line: null when it's accepted, otherwise the player-facing reason it isn't. */
export type ConnectionRule = (edge: Edge) => string | null;

/**
 * A line being drawn: from which node, and from which of its handles. From the right (`source`) handle it will end
 * on another node's left handle, as `node → other`; from the left (`target`) handle it is drawn backwards, and ends
 * on another node's right handle, as `other → node`.
 */
export interface ConnectionDrag {
  nodeId: string;
  handle: 'source' | 'target';
}

/**
 * How a node reads while a line is drawn:
 * - `source`: the node it starts from;
 * - `unavailable`: a node with no handle on that side (the clients take no incoming line), shown neutral;
 * - `valid`: dropping on it makes the line;
 * - `invalid`: dropping on it is refused, and `reason` says why (the rule's own words).
 */
export type ConnectTarget =
  | { state: 'source' }
  | { state: 'unavailable' }
  | { state: 'valid' }
  | { state: 'invalid'; reason: string };

/** The line a drag would make if it ended on `otherId`. */
export function dragEdge(drag: ConnectionDrag, otherId: string): Edge {
  return drag.handle === 'source' ? { from: drag.nodeId, to: otherId } : { from: otherId, to: drag.nodeId };
}

/** Every node's reading while `drag` is in progress, by node id. */
export function classifyTargets(nodeIds: readonly string[], drag: ConnectionDrag, rule: ConnectionRule): Record<string, ConnectTarget> {
  const marks: Record<string, ConnectTarget> = {};
  for (const id of nodeIds) {
    if (id === drag.nodeId) {
      marks[id] = { state: 'source' };
    } else if (id === CLIENTS_ID && drag.handle === 'source') {
      // The clients have no left handle: nothing can end there, so they sit out rather than glare red.
      marks[id] = { state: 'unavailable' };
    } else {
      const reason = rule(dragEdge(drag, id));
      marks[id] = reason === null ? { state: 'valid' } : { state: 'invalid', reason };
    }
  }
  return marks;
}

/** Whether the drop a canvas is offered (`isValidConnection`) is accepted: the same rule, asked the same way. */
export function acceptsConnection(rule: ConnectionRule | undefined, edge: Edge): boolean {
  return rule ? rule(edge) === null : edge.from !== edge.to;
}
