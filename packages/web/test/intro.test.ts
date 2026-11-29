/** Meeting a component: the schedule derived from the levels, the popup's kinds per player, and honest diagrams. */
import {
  CHAPTERS,
  checkConnection,
  CLIENTS_ID,
  ComponentKindSchema,
  getLevel,
  LEVELS,
  validateDesign,
  type ComponentKind,
  type Design,
  type Endpoint,
  type Level,
} from '@five-nines/sim';
import { describe, expect, it } from 'vitest';
import { COMPONENTS } from '../src/components/registry.ts';
import {
  CANONICAL_PATHS,
  introDiagram,
  introductionSchedule,
  metByPassing,
  pathEdges,
  pendingIntroductions,
  selfTaught,
} from '../src/guide/intro.ts';

const level = (id: string) => getLevel(id)!;
const met = (...kinds: ComponentKind[]) => Object.fromEntries(kinds.map((kind) => [kind, true as const]));

describe('the introduction schedule', () => {
  it('introduces each kind on the first page in play order that offers it, the capstone included', () => {
    expect(introductionSchedule().map(({ levelId, kinds }) => [levelId, kinds])).toEqual([
      ['01-hello-traffic', ['appServer']],
      ['02-scale-out', ['loadBalancer']],
      ['03-pull-the-plug', []],
      // Chapter 1's capstone plays fourth, so it, not page 4, brings the database.
      ['11-everything-links', ['database']],
      ['04-read-all-about-it', ['cache']],
      ['05-cache-miss', ['readReplicas']],
      ['06-bank-balance', []],
      ['07-the-write-wall', ['shards']],
      ['08-thundering-herd', []],
      ['09-stale-prices', []],
      ['10-flash-sale', ['queue', 'paymentProvider']],
    ]);
  });

  it('follows the chapters, not the order levels were written in', () => {
    const reordered = [CHAPTERS[1]!, CHAPTERS[0]!];
    expect(introductionSchedule(reordered)[0]).toEqual({ levelId: '04-read-all-about-it', kinds: ['appServer', 'loadBalancer', 'cache', 'database'] });
  });

  it('introduces every kind some page offers exactly once', () => {
    const kinds = introductionSchedule().flatMap((entry) => entry.kinds);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect([...kinds].sort()).toEqual([...new Set(LEVELS.flatMap((l) => l.components))].sort());
  });

  it("leaves page 1's own kinds to page 1: no popup there", () => {
    expect(selfTaught()).toEqual(['appServer']);
    expect(pendingIntroductions(level('01-hello-traffic'), {})).toEqual([]);
  });
});

describe('the kinds still to introduce, per player', () => {
  it('shows each page its new kinds when played in order', () => {
    let seen = {};
    const shown: Record<string, ComponentKind[]> = {};
    for (const { levelId } of introductionSchedule()) {
      const kinds = pendingIntroductions(level(levelId), seen);
      if (kinds.length > 0) shown[levelId] = kinds;
      seen = { ...seen, ...met(...kinds) };
    }
    expect(shown).toEqual({
      '02-scale-out': ['loadBalancer'],
      '11-everything-links': ['database'],
      '04-read-all-about-it': ['cache'],
      '05-cache-miss': ['readReplicas'],
      '07-the-write-wall': ['shards'],
      // The provider first: the queue's diagram leads to it.
      '10-flash-sale': ['paymentProvider', 'queue'],
    });
  });

  it('shows each kind once', () => {
    expect(pendingIntroductions(level('03-pull-the-plug'), met('loadBalancer'))).toEqual([]);
    expect(pendingIntroductions(level('02-scale-out'), met('loadBalancer'))).toEqual([]);
  });

  it('catches up a player who skipped ahead on the kinds they skipped, as steps', () => {
    expect(pendingIntroductions(level('05-cache-miss'), met('loadBalancer', 'database'))).toEqual(['cache', 'readReplicas']);
    expect(pendingIntroductions(level('05-cache-miss'), {})).toEqual(['loadBalancer', 'database', 'cache', 'readReplicas']);
  });

  it("counts a passed page's palette as met", () => {
    expect(metByPassing(['01-hello-traffic', '02-scale-out', '11-everything-links'])).toEqual(met('appServer', 'loadBalancer', 'database'));
    expect(pendingIntroductions(level('04-read-all-about-it'), metByPassing(CHAPTERS[0]!.levelIds))).toEqual(['cache']);
  });
});

describe('the wiring diagrams', () => {
  /** Where each kind's diagram is checked: the page that introduces it, or (blob storage, on no page yet) one that offers it. */
  const schedule = introductionSchedule();
  const home = (kind: ComponentKind): Level => {
    const id = schedule.find((entry) => entry.kinds.includes(kind))?.levelId;
    if (id) return level(id);
    const base = level('02-scale-out');
    return { ...base, components: [...base.components, kind] };
  };

  /** The diagram as a design: one node per kind, made as the palette makes it, and its lines added one at a time. */
  function asDesign(kind: ComponentKind, on: Level): { design: Design; refused: string[] } {
    const diagram = introDiagram(kind);
    const ids = new Map<Endpoint, string>([['clients', CLIENTS_ID]]);
    const design: Design = { nodes: [], edges: [] };
    for (const node of diagram.nodes) {
      if (node.kind === 'clients') continue;
      const id = `${COMPONENTS[node.kind].idPrefix}-1`;
      ids.set(node.kind, id);
      design.nodes.push(COMPONENTS[node.kind].create(id, on));
    }
    const refused: string[] = [];
    for (const edge of diagram.edges) {
      const line = { from: ids.get(edge.from)!, to: ids.get(edge.to)! };
      const refusal = checkConnection(design, on, line);
      if (refusal) refused.push(`${edge.from} → ${edge.to}: ${refusal.message}`);
      design.edges.push(line);
    }
    return { design, refused };
  }

  it.each(ComponentKindSchema.options)('%s: every line is one the editor accepts', (kind) => {
    const { refused } = asDesign(kind, home(kind));
    expect(refused).toEqual([]);
    // Nothing in the canonical paths was dropped for breaking the rule.
    expect(introDiagram(kind).edges).toEqual(pathEdges(CANONICAL_PATHS[kind]));
  });

  it.each(ComponentKindSchema.options)('%s: the whole diagram is a design its page would run', (kind) => {
    const on = home(kind);
    const errors = validateDesign(asDesign(kind, on).design, on).filter((issue) => issue.severity === 'error');
    expect(errors.map((issue) => issue.message)).toEqual([]);
  });

  it.each(ComponentKindSchema.options)('%s: features its kind, reached from the users', (kind) => {
    const diagram = introDiagram(kind);
    expect(diagram.nodes.filter((node) => node.featured).map((node) => node.kind)).toEqual([kind]);
    expect(diagram.nodes[0]).toMatchObject({ kind: 'clients', column: 0 });
    // Every box is reached, and no two share a place.
    expect(new Set(diagram.nodes.map((node) => `${node.column},${node.row}`)).size).toBe(diagram.nodes.length);
    for (const node of diagram.nodes.slice(1)) expect(diagram.edges.some((edge) => edge.to === node.kind), node.kind).toBe(true);
  });

  it('puts the replicas under the primary they copy, and the database beside the cache', () => {
    const replicas = introDiagram('readReplicas');
    const at = (kind: Endpoint) => replicas.nodes.find((node) => node.kind === kind)!;
    expect(at('readReplicas').column).toBe(at('database').column);
    expect(introDiagram('cache').nodes.find((node) => node.kind === 'database')!.column).toBe(3);
  });
});
