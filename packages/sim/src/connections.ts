/**
 * Which component may send traffic to which: the one rule the editor applies as a connection is drawn, `validateDesign`
 * applies to the finished design, and the field guide's wiring diagrams are checked against. Phrased for the player.
 *
 * A connection the editor refuses is one no other edit could make right: a pair of kinds that never talk in this
 * level, an edge into the clients, a self-loop or a duplicate. Rules about the design as a whole (one entry, one
 * database, a load balancer in front of several instances) are left to `validateDesign`, so the player can build
 * through intermediate states, e.g. wire the clients to a new load balancer before deleting their old line.
 */
import { CLIENTS_ID, COMPONENT_LABELS } from './catalog.ts';
import type { ComponentKind, Design, Edge, Level } from './schema.ts';
import type { IssueCode } from './validate.ts';

/** Either end of a connection: a component kind, or the clients. */
export type Endpoint = ComponentKind | 'clients';

/** What a level's workload makes of an app server's outgoing calls. */
export interface ConnectionContext {
  /** Requests read and write data: app servers call caches, databases, replicas and shards. */
  data: boolean;
  /** Requests charge a payment: app servers call a queue or the payment provider. */
  payments: boolean;
  /** The level offers blob storage: app servers keep files in it. */
  blobs: boolean;
}

export function connectionContext(level: Pick<Level, 'workload' | 'components'>): ConnectionContext {
  return {
    data: level.workload.data !== undefined,
    payments: level.workload.payments !== undefined,
    blobs: level.components.includes('blobStorage'),
  };
}

export const DATA_KINDS: readonly ComponentKind[] = ['cache', 'database', 'readReplicas', 'shards'];
export const PAYMENT_KINDS: readonly ComponentKind[] = ['queue', 'paymentProvider'];

/** The kinds `from` may send traffic to, in a level like `context`. */
export function allowedTargets(from: Endpoint, context: ConnectionContext): readonly ComponentKind[] {
  switch (from) {
    case 'clients':
      return ['appServer', 'loadBalancer'];
    case 'loadBalancer':
      return ['appServer'];
    case 'appServer':
      return [
        ...(context.data ? DATA_KINDS : []),
        ...(context.payments ? PAYMENT_KINDS : []),
        ...(context.blobs ? (['blobStorage'] as const) : []),
      ];
    case 'database':
      return ['readReplicas'];
    case 'queue':
      return ['paymentProvider'];
    case 'cache':
    case 'readReplicas':
    case 'shards':
    case 'paymentProvider':
    case 'blobStorage':
      return [];
  }
}

/** Why a connection is refused: the validation code and the player's message. */
export interface ConnectionRefusal {
  code: IssueCode;
  message: string;
}

interface End {
  id: string;
  kind: Endpoint;
}

/**
 * Why `from` can't send traffic to `to` given only their kinds, or null when it can. Worded with the node ids, as
 * the design checks are.
 */
export function kindRefusal(from: End, to: End, context: ConnectionContext): ConnectionRefusal | null {
  if (to.kind === 'clients') {
    return { code: 'edge_into_clients', message: `Nothing can send traffic back to the clients (${from.id} → ${to.id}).` };
  }
  if (allowedTargets(from.kind, context).includes(to.kind)) return null;
  const target = withArticle(to.kind);
  switch (from.kind) {
    case 'clients':
      return {
        code: 'entry_not_allowed',
        message: `The clients can't talk to ${target} directly. Requests go to an app server (or a load balancer) first.`,
      };
    case 'loadBalancer':
      return { code: 'invalid_target', message: `${from.id} can only balance traffic across app servers, not ${target}.` };
    case 'appServer':
      if (context.data) {
        return {
          code: 'invalid_target',
          message: `${from.id} can only send its reads and writes to a cache, a database, shards or read replicas, not to ${target}.`,
        };
      }
      if (context.payments) {
        return {
          code: 'invalid_target',
          message: `${from.id} can only send orders to a queue or to the payment provider, not to ${target}.`,
        };
      }
      if (context.blobs) {
        return { code: 'invalid_target', message: `${from.id} can only keep files in blob storage, not in ${target}.` };
      }
      return {
        code: 'unexpected_outgoing',
        message: `${from.id} can't forward traffic: app servers handle each request themselves for now.`,
      };
    case 'database':
      return { code: 'invalid_target', message: `${from.id} can only copy its data to read replicas, not to ${target}.` };
    case 'queue':
      return {
        code: 'invalid_target',
        message: `${from.id}'s workers can only send orders to the payment provider, not to ${target}.`,
      };
    case 'cache':
      return {
        code: 'unexpected_outgoing',
        message: `${from.id} can't send traffic on. On a cache miss, the app server reads the database itself: connect the app server to the database too.`,
      };
    case 'readReplicas':
      return { code: 'unexpected_outgoing', message: `${from.id} only answers reads; it can't send traffic on.` };
    case 'shards':
      return {
        code: 'unexpected_outgoing',
        message: `${from.id} only answers reads and writes; it can't send traffic on. (Each shard is its own primary.)`,
      };
    case 'paymentProvider':
      return { code: 'unexpected_outgoing', message: `${from.id} is outside your system; it can't send traffic on.` };
    case 'blobStorage':
      return { code: 'unexpected_outgoing', message: `${from.id} only stores files; it can't send traffic on.` };
  }
}

/**
 * Whether the editor accepts a new connection `edge` in `design`: null when it does, else why not. The canvas asks
 * this both to accept a drop and to mark every node while a connection is being drawn, so the two never disagree.
 */
export function checkConnection(design: Design, level: Level, edge: Edge): ConnectionRefusal | null {
  if (edge.from === edge.to) return { code: 'self_loop', message: `${edge.from} can't send traffic to itself.` };
  const kindOf = (id: string): Endpoint | undefined =>
    id === CLIENTS_ID ? 'clients' : design.nodes.find((node) => node.id === id)?.kind;
  const from = kindOf(edge.from);
  const to = kindOf(edge.to);
  if (from === undefined || to === undefined) {
    return { code: 'unknown_node', message: `The connection ${edge.from} → ${edge.to} refers to a component that doesn't exist.` };
  }
  const refusal = kindRefusal({ id: edge.from, kind: from }, { id: edge.to, kind: to }, connectionContext(level));
  if (refusal) return refusal;
  if (design.edges.some((e) => e.from === edge.from && e.to === edge.to)) {
    return { code: 'duplicate_edge', message: `Already connected: ${edge.from} sends traffic to ${edge.to}.` };
  }
  return null;
}

/** "a cache", "a database", "read replicas", "an app server"… for messages. */
export function withArticle(kind: Endpoint): string {
  if (kind === 'clients') return 'the clients';
  const name = COMPONENT_LABELS[kind].toLowerCase();
  if (kind === 'readReplicas' || kind === 'shards' || kind === 'blobStorage') return name;
  return /^[aeiou]/.test(name) ? `an ${name}` : `a ${name}`;
}
