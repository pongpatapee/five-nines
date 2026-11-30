/** The connection rule: one answer for the editor, the design checks and the guide's diagrams. */
import { describe, expect, it } from 'vitest';
import { CLIENTS_ID } from '../src/catalog.ts';
import { allowedTargets, checkConnection, connectionContext, type Endpoint } from '../src/connections.ts';
import { LEVELS } from '../src/levels/index.ts';
import { ComponentKindSchema, type ComponentKind, type Design, type NodeSpec } from '../src/schema.ts';
import { validateDesign } from '../src/validate.ts';

const SPECS: { [K in ComponentKind]: Extract<NodeSpec, { kind: K }> } = {
  appServer: { id: 'a', kind: 'appServer', size: 'small', instances: 1 },
  loadBalancer: { id: 'a', kind: 'loadBalancer', healthCheckIntervalSec: 30, retryOnConnectFailure: false },
  cache: { id: 'a', kind: 'cache', size: 'small', ttlSec: 60 },
  database: { id: 'a', kind: 'database', size: 'small' },
  readReplicas: { id: 'a', kind: 'readReplicas', size: 'small', count: 2, readYourWritesSec: 0 },
  shards: { id: 'a', kind: 'shards', size: 'small', count: 2, shardKey: 'k' },
  queue: { id: 'a', kind: 'queue', size: 'small', workers: 4 },
  paymentProvider: { id: 'a', kind: 'paymentProvider' },
  blobStorage: { id: 'a', kind: 'blobStorage' },
  cdn: { id: 'a', kind: 'cdn', ttlSec: 60 },
  dns: { id: 'a', kind: 'dns', healthCheckIntervalSec: 30, retryOtherRegion: false },
  apiGateway: { id: 'a', kind: 'apiGateway' },
};
const spec = (kind: ComponentKind, id: string): NodeSpec => ({ ...SPECS[kind], id });
const KIND_CODES = new Set(['entry_not_allowed', 'invalid_target', 'unexpected_outgoing', 'edge_into_clients']);
const ENDPOINTS: readonly Endpoint[] = ['clients', ...ComponentKindSchema.options];

/** A design holding just the two ends and the one line between them. */
function pair(from: Endpoint, to: Endpoint): Design {
  const nodes: NodeSpec[] = [];
  const id = (kind: Endpoint, name: string) => (kind === 'clients' ? CLIENTS_ID : name);
  if (from !== 'clients') nodes.push(spec(from, 'x'));
  if (to !== 'clients') nodes.push(spec(to, 'y'));
  return { nodes, edges: [{ from: id(from, 'x'), to: id(to, 'y') }] };
}

describe('the connection rule', () => {
  it.each(LEVELS.map((level) => [level.id, level] as const))(
    '%s: the editor refuses exactly the lines the design checks reject by kind',
    (_, level) => {
      for (const from of ENDPOINTS) {
        for (const to of ENDPOINTS) {
          if (from === 'clients' && to === 'clients') continue;
          const design = pair(from, to);
          const edge = design.edges[0]!;
          const refusal = checkConnection({ ...design, edges: [] }, level, edge);
          const kindIssues = validateDesign(design, level).filter((issue) => KIND_CODES.has(issue.code));
          expect(refusal === null, `${from} → ${to}`).toBe(kindIssues.length === 0);
          if (refusal) expect(kindIssues.map((issue) => issue.message), `${from} → ${to}`).toContain(refusal.message);
          expect(refusal === null, `${from} → ${to}`).toBe(to !== 'clients' && allowedTargets(from, connectionContext(level)).includes(to));
        }
      }
    },
  );

  it('refuses a self-loop, a duplicate and an unknown end, and accepts a fresh line', () => {
    const level = LEVELS[1]!;
    const design: Design = {
      nodes: [spec('loadBalancer', 'lb'), spec('appServer', 'app')],
      edges: [{ from: 'lb', to: 'app' }],
    };
    expect(checkConnection(design, level, { from: 'lb', to: 'lb' })?.code).toBe('self_loop');
    expect(checkConnection(design, level, { from: 'lb', to: 'app' })).toMatchObject({ code: 'duplicate_edge', message: expect.stringMatching(/^Already connected/) });
    expect(checkConnection(design, level, { from: 'lb', to: 'ghost' })?.code).toBe('unknown_node');
    expect(checkConnection(design, level, { from: CLIENTS_ID, to: 'lb' })).toBeNull();
    expect(checkConnection(design, level, { from: 'app', to: CLIENTS_ID })?.code).toBe('edge_into_clients');
  });

  it('leaves whole-design rules to the design checks, so a line can be rewired', () => {
    const level = LEVELS[1]!;
    const design: Design = {
      nodes: [spec('loadBalancer', 'lb'), spec('appServer', 'app')],
      edges: [{ from: CLIENTS_ID, to: 'app' }],
    };
    // The clients already have an entry: a second is a design error, but drawing it first is how one rewires.
    expect(checkConnection(design, level, { from: CLIENTS_ID, to: 'lb' })).toBeNull();
  });
});
