import { CLIENTS_ID } from './catalog.ts';
import type { Design, Edge, NodeSpec } from './schema.ts';
import { MEDIA_ENTRY_KINDS } from './world.ts';

export interface Graph {
  nodes: ReadonlyMap<string, NodeSpec>;
  children: ReadonlyMap<string, readonly string[]>;
  /** The node the clients send dynamic requests to. Null in a media-only level. */
  entryId: string | null;
  /** The node the clients send media requests to (a CDN or a bucket). Null in a level without media. */
  mediaEntryId: string | null;
  /** Every node, parents before children, ties broken by design order. */
  order: readonly string[];
}

/** A stable id for an edge, used to key per-edge data. Node ids can't contain ">", so it is unambiguous. */
export function edgeKey(edge: Edge): string {
  return `${edge.from}->${edge.to}`;
}

/** Kahn's algorithm. Returns null if the edges contain a cycle. */
export function topologicalOrder(ids: readonly string[], edges: readonly Edge[]): string[] | null {
  const indegree = new Map(ids.map((id) => [id, 0]));
  const children = new Map(ids.map((id) => [id, [] as string[]]));
  for (const { from, to } of edges) {
    children.get(from)?.push(to);
    indegree.set(to, (indegree.get(to) ?? 0) + 1);
  }
  const order: string[] = [];
  const ready = ids.filter((id) => indegree.get(id) === 0);
  while (ready.length > 0) {
    const id = ready.shift()!;
    order.push(id);
    for (const child of children.get(id) ?? []) {
      const remaining = indegree.get(child)! - 1;
      indegree.set(child, remaining);
      if (remaining === 0) ready.push(child);
    }
  }
  return order.length === ids.length ? order : null;
}

/** The clients' two kinds of entry: where media requests go, and where everything else does. */
export function entries(design: Design): { entryId: string | null; mediaEntryId: string | null } {
  const kinds = new Map(design.nodes.map((node) => [node.id, node.kind]));
  const targets = design.edges.filter((edge) => edge.from === CLIENTS_ID && kinds.has(edge.to)).map((edge) => edge.to);
  const isMedia = (id: string) => MEDIA_ENTRY_KINDS.includes(kinds.get(id)!);
  return {
    entryId: targets.find((id) => !isMedia(id)) ?? null,
    mediaEntryId: targets.find(isMedia) ?? null,
  };
}

/** Builds the runtime graph of a design. The design must already have passed validation. */
export function buildGraph(design: Design): Graph {
  const nodes = new Map(design.nodes.map((node) => [node.id, node]));
  const children = new Map(design.nodes.map((node) => [node.id, [] as string[]]));
  const internal = design.edges.filter((edge) => edge.from !== CLIENTS_ID);
  for (const { from, to } of internal) children.get(from)!.push(to);

  const { entryId, mediaEntryId } = entries(design);
  const order = topologicalOrder([...nodes.keys()], internal);
  if ((entryId === null && mediaEntryId === null) || order === null) {
    throw new Error('buildGraph needs a design that passed validateDesign.');
  }
  return { nodes, children, entryId, mediaEntryId, order };
}
