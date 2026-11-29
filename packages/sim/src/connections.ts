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
import { dynamicShare, MEDIA_ENTRY_KINDS } from './world.ts';

/** Either end of a connection: a component kind, or the clients. */
export type Endpoint = ComponentKind | 'clients';

/** What a level's workload makes of an app server's outgoing calls. */
export interface ConnectionContext {
  /** Requests read and write data: app servers call caches, databases, replicas and shards. */
  data: boolean;
  /** Requests charge a payment: app servers call a queue or the payment provider. */
  payments: boolean;
  /** Some requests are dynamic: the clients send them to the app tier (an app server, a load balancer or DNS). */
  dynamic: boolean;
  /** Some requests fetch media: the clients send them to a CDN or straight to the bucket. */
  media: boolean;
  /**
   * The level has services: an API gateway can route to them. Some call others (`calls`: app servers call a load
   * balancer or app server running the callee), through a queue (`asyncCalls`), or one is cacheable (`cacheable`: the
   * caller can put a cache in front of it).
   */
  services: boolean;
  calls: boolean;
  asyncCalls: boolean;
  cacheable: boolean;
}

export function connectionContext(level: Pick<Level, 'workload'>): ConnectionContext {
  const services = level.workload.services;
  return {
    data: level.workload.data !== undefined,
    payments: level.workload.payments !== undefined,
    dynamic: dynamicShare(level) > 0,
    media: level.workload.media !== undefined,
    services: services !== undefined,
    calls: services?.some((service) => service.calls.some((call) => !call.async)) ?? false,
    asyncCalls: services?.some((service) => service.calls.some((call) => call.async)) ?? false,
    cacheable: services?.some((service) => service.cacheable !== undefined) ?? false,
  };
}

export const DATA_KINDS: readonly ComponentKind[] = ['cache', 'database', 'readReplicas', 'shards'];
export const PAYMENT_KINDS: readonly ComponentKind[] = ['queue', 'paymentProvider'];
/** The kinds the clients send dynamic requests to. */
export const DYNAMIC_ENTRY_KINDS: readonly ComponentKind[] = ['appServer', 'loadBalancer', 'dns'];

/** The kinds `from` may send traffic to, in a level like `context`. */
export function allowedTargets(from: Endpoint, context: ConnectionContext): readonly ComponentKind[] {
  switch (from) {
    case 'clients':
      return [
        ...(context.dynamic ? DYNAMIC_ENTRY_KINDS : []),
        ...(context.dynamic && context.services ? (['apiGateway'] as const) : []),
        ...(context.media ? MEDIA_ENTRY_KINDS : []),
      ];
    case 'loadBalancer':
      return ['appServer'];
    case 'dns':
      return ['loadBalancer', 'appServer', ...(context.services ? (['apiGateway'] as const) : [])];
    case 'apiGateway':
      return ['loadBalancer', 'appServer'];
    case 'cdn':
      return ['blobStorage'];
    case 'appServer':
      return [
        ...(context.data ? DATA_KINDS : []),
        ...(context.payments ? PAYMENT_KINDS : []),
        ...(context.calls ? (['loadBalancer', 'appServer'] as const) : []),
        ...(context.asyncCalls ? (['queue'] as const) : []),
        ...(context.cacheable ? (['cache'] as const) : []),
      ];
    case 'database':
      return ['readReplicas'];
    case 'queue':
      // In a level with services, the queue's own workers run the job: it sends nothing on.
      return context.services ? [] : ['paymentProvider'];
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
      if (!context.dynamic && DYNAMIC_ENTRY_KINDS.includes(to.kind)) {
        return {
          code: 'entry_not_allowed',
          message: `Every request here fetches media, so nothing goes to ${to.id}. Send the clients to the CDN or the bucket.`,
        };
      }
      return {
        code: 'entry_not_allowed',
        message: `The clients can't talk to ${target} directly. Requests go to an app server (or a load balancer) first.`,
      };
    case 'dns':
      return {
        code: 'invalid_target',
        message: `${from.id} sends users to a region's ${context.services ? 'API gateway, ' : ''}load balancer or app server, not to ${target}.`,
      };
    case 'apiGateway':
      return { code: 'invalid_target', message: `${from.id} routes each request to the load balancer or app server running its service, not to ${target}.` };
    case 'cdn':
      return { code: 'invalid_target', message: `${from.id} fetches its misses from a bucket, not from ${target}.` };
    case 'loadBalancer':
      return { code: 'invalid_target', message: `${from.id} can only balance traffic across app servers, not ${target}.` };
    case 'appServer':
      if (context.services) {
        const can = [
          context.calls ? 'the load balancer or app server running a service it calls' : null,
          context.asyncCalls ? 'a queue' : null,
          context.cacheable ? 'a cache' : null,
        ].filter((part) => part !== null);
        if (can.length === 0) {
          return { code: 'unexpected_outgoing', message: `${from.id} can't forward traffic: no service here calls another.` };
        }
        return { code: 'invalid_target', message: `${from.id} can only call ${can.join(', or ')}, not ${target}.` };
      }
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
      return {
        code: 'unexpected_outgoing',
        message: `${from.id} can't forward traffic: app servers handle each request themselves for now.`,
      };
    case 'database':
      return { code: 'invalid_target', message: `${from.id} can only copy its data to read replicas, not to ${target}.` };
    case 'queue':
      if (context.services) {
        return { code: 'unexpected_outgoing', message: `${from.id}'s own workers run each job; it sends nothing on.` };
      }
      return {
        code: 'invalid_target',
        message: `${from.id}'s workers can only send orders to the payment provider, not to ${target}.`,
      };
    case 'cache':
      return {
        code: 'unexpected_outgoing',
        message: context.services
          ? `${from.id} can't send traffic on. On a miss, the app server calls the service itself: connect it to that service too.`
          : `${from.id} can't send traffic on. On a cache miss, the app server reads the database itself: connect the app server to the database too.`,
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
      return { code: 'unexpected_outgoing', message: `${from.id} only answers requests for its objects; it can't send traffic on.` };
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

/** "a cache", "a database", "read replicas", "an app server", "a CDN"… for messages. */
export function withArticle(kind: Endpoint): string {
  if (kind === 'clients') return 'the clients';
  if (kind === 'cdn') return 'a CDN';
  if (kind === 'dns') return 'DNS routing';
  const name = COMPONENT_LABELS[kind].toLowerCase();
  if (kind === 'readReplicas' || kind === 'shards' || kind === 'blobStorage') return name;
  return /^[aeiou]/.test(name) ? `an ${name}` : `a ${name}`;
}
