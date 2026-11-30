/**
 * Introducing components (docs/design.md, "Meeting a component"): which page introduces each kind, which kinds a page
 * still has to introduce to this player, and the small wiring diagram each introduction draws. Pure; the theme words
 * and draws the card (`ComponentIntro` in the theme contract), the page's briefing cutscene shows it as a tool beat,
 * and the save records the kinds met.
 */
import {
  CHAPTERS,
  ComponentKindSchema,
  getLevel,
  kindRefusal,
  type Chapter,
  type ComponentKind,
  type ConnectionContext,
  type Endpoint,
  type Level,
} from '@five-nines/sim';
import { playOrder } from '../progression/index.ts';

/** The kinds a player has met, by kind. */
export type MetComponents = Readonly<Partial<Record<ComponentKind, true>>>;

/** One page's new kinds: those no earlier page (in play order) offers. */
export interface Introduction {
  levelId: string;
  kinds: readonly ComponentKind[];
}

/**
 * The introduction schedule: each page in play order (chapter order, capstones where their chapter puts them) with the
 * kinds its palette is the first to offer, in catalog order. Derived from the levels and chapters, never listed.
 */
export function introductionSchedule(chapters: readonly Chapter[] = CHAPTERS, levels: (id: string) => Level | undefined = getLevel): Introduction[] {
  const seen = new Set<ComponentKind>();
  return playOrder(chapters).map((levelId) => {
    const offered = levels(levelId)?.components ?? [];
    const kinds = ComponentKindSchema.options.filter((kind) => offered.includes(kind) && !seen.has(kind));
    for (const kind of kinds) seen.add(kind);
    return { levelId, kinds };
  });
}

/**
 * The kinds the first page introduces by itself: it is built around them (page 1 is the app server), so they get no
 * tool beat there. Their cards still open from the palette and the field guide.
 */
export function selfTaught(schedule: readonly Introduction[] = SCHEDULE): readonly ComponentKind[] {
  return schedule[0]?.kinds ?? [];
}

const SCHEDULE = introductionSchedule();

/**
 * The kinds still to introduce to this player on `level`: everything on its palette they haven't met, except what page 1
 * teaches by itself. In play order that is exactly the page's new kinds; a player who skipped ahead (`?unlock=all`)
 * also meets the kinds of the pages they skipped. Ordered so a kind comes before any whose diagram shows it (the
 * payment provider before the queue that feeds it).
 */
export function pendingIntroductions(level: Pick<Level, 'components'>, met: MetComponents, schedule: readonly Introduction[] = SCHEDULE): ComponentKind[] {
  const skip = new Set(selfTaught(schedule));
  const pending = ComponentKindSchema.options.filter((kind) => level.components.includes(kind) && !skip.has(kind) && !met[kind]);
  const ordered: ComponentKind[] = [];
  const left = [...pending];
  while (left.length > 0) {
    const index = left.findIndex((kind) => !left.some((other) => other !== kind && introDiagram(kind).nodes.some((node) => node.kind === other)));
    ordered.push(...left.splice(index === -1 ? 0 : index, 1));
  }
  return ordered;
}

/**
 * The kinds a page's briefing cutscene introduces, one tool beat each: the kinds the schedule introduces on this page
 * (always, so a replay still shows them) and any other kind on its palette the player hasn't met (catch-up for pages
 * skipped with `?unlock=all`). For a player going in play order that is exactly the page's new kinds. Ordered as
 * `pendingIntroductions` orders them.
 */
export function briefingIntroductions(
  level: Pick<Level, 'id' | 'components'>,
  met: MetComponents,
  schedule: readonly Introduction[] = SCHEDULE,
): ComponentKind[] {
  const own = new Set(schedule.find((entry) => entry.levelId === level.id)?.kinds ?? []);
  const unmetHere = Object.fromEntries(Object.entries(met).filter(([kind]) => !own.has(kind as ComponentKind))) as MetComponents;
  return pendingIntroductions(level, unmetHere, schedule);
}

/** The kinds a save has met by having passed pages: every kind on a passed page's palette. */
export function metByPassing(passedLevelIds: readonly string[], levels: (id: string) => Level | undefined = getLevel): MetComponents {
  const met: Partial<Record<ComponentKind, true>> = {};
  for (const id of passedLevelIds) for (const kind of levels(id)?.components ?? []) met[kind] = true;
  return met;
}

// ---------------------------------------------------------------------------- the wiring diagram

/** A box in the diagram: a kind, at a column (left to right, in the order traffic meets it) and a row within it. */
export interface DiagramNode {
  kind: Endpoint;
  column: number;
  row: number;
  /** The kind the card introduces, drawn highlighted. */
  featured: boolean;
}

export interface IntroDiagram {
  nodes: readonly DiagramNode[];
  edges: readonly { from: Endpoint; to: Endpoint }[];
  columns: number;
  rows: number;
}

/**
 * How each kind is typically wired, as paths traffic takes from the clients. Each consecutive pair is a line in the
 * diagram; a kind appears once however many paths name it. Lines the connection rule refuses are never drawn
 * (`introDiagram`), and a test checks none of these is refused.
 */
export const CANONICAL_PATHS: Readonly<Record<ComponentKind, readonly (readonly Endpoint[])[]>> = {
  appServer: [['clients', 'appServer']],
  loadBalancer: [['clients', 'loadBalancer', 'appServer']],
  database: [['clients', 'loadBalancer', 'appServer', 'database']],
  cache: [['clients', 'loadBalancer', 'appServer', 'cache'], ['appServer', 'database']],
  readReplicas: [['clients', 'loadBalancer', 'appServer', 'database', 'readReplicas'], ['appServer', 'readReplicas']],
  shards: [['clients', 'loadBalancer', 'appServer', 'shards']],
  queue: [['clients', 'loadBalancer', 'appServer', 'queue', 'paymentProvider']],
  paymentProvider: [['clients', 'loadBalancer', 'appServer', 'paymentProvider']],
  // The clients fetch media from the bucket themselves; a CDN goes in front of it. The bucket's diagram doesn't show
  // the CDN, so on a page offering both the bucket is met first.
  blobStorage: [['clients', 'blobStorage']],
  cdn: [['clients', 'cdn', 'blobStorage']],
  dns: [['clients', 'dns', 'loadBalancer', 'appServer']],
  apiGateway: [['clients', 'apiGateway', 'loadBalancer', 'appServer']],
};

const DATA: readonly Endpoint[] = ['cache', 'database', 'readReplicas', 'shards'];
const PAYMENTS: readonly Endpoint[] = ['queue', 'paymentProvider'];
const DYNAMIC: readonly Endpoint[] = ['appServer', 'loadBalancer', 'dns'];
const MEDIA: readonly Endpoint[] = ['cdn', 'blobStorage'];

/**
 * The kind of level a diagram's kinds imply: data where it shows a data store, payments where it charges, dynamic
 * requests where it shows the app tier, media where it shows a bucket or a CDN.
 */
export function diagramContext(kinds: readonly Endpoint[]): ConnectionContext {
  return {
    data: kinds.some((kind) => DATA.includes(kind)),
    payments: kinds.some((kind) => PAYMENTS.includes(kind)),
    dynamic: kinds.some((kind) => DYNAMIC.includes(kind)),
    media: kinds.some((kind) => MEDIA.includes(kind)),
    // A gateway's diagram is a level with services; calls between them aren't drawn.
    services: kinds.includes('apiGateway'),
    calls: false,
    asyncCalls: false,
    cacheable: false,
  };
}

/** The lines of `paths`, each once, in the order the paths name them. */
export function pathEdges(paths: readonly (readonly Endpoint[])[]): { from: Endpoint; to: Endpoint }[] {
  const edges: { from: Endpoint; to: Endpoint }[] = [];
  for (const path of paths) {
    for (let i = 1; i < path.length; i++) {
      const edge = { from: path[i - 1]!, to: path[i]! };
      if (!edges.some((e) => e.from === edge.from && e.to === edge.to)) edges.push(edge);
    }
  }
  return edges;
}

/**
 * The diagram for `kind`: its canonical paths, minus any line the connection rule refuses, laid out by how many hops
 * each box is from the clients (so a replica fed by both the app server and the primary sits under the primary).
 */
export function introDiagram(kind: ComponentKind): IntroDiagram {
  const paths = CANONICAL_PATHS[kind];
  const kinds = [...new Set(paths.flat())];
  const context = diagramContext(kinds);
  const edges = pathEdges(paths).filter((edge) => kindRefusal({ id: edge.from, kind: edge.from }, { id: edge.to, kind: edge.to }, context) === null);

  const depth = new Map<Endpoint, number>([['clients', 0]]);
  const frontier: Endpoint[] = ['clients'];
  while (frontier.length > 0) {
    const at = frontier.shift()!;
    for (const edge of edges) {
      if (edge.from === at && !depth.has(edge.to)) {
        depth.set(edge.to, depth.get(at)! + 1);
        frontier.push(edge.to);
      }
    }
  }
  const rowsUsed = new Map<number, number>();
  const nodes = kinds.map((k) => {
    const column = depth.get(k) ?? 0;
    const row = rowsUsed.get(column) ?? 0;
    rowsUsed.set(column, row + 1);
    return { kind: k, column, row, featured: k === kind };
  });
  return {
    nodes,
    edges,
    columns: Math.max(...nodes.map((node) => node.column)) + 1,
    rows: Math.max(...nodes.map((node) => node.row)) + 1,
  };
}
