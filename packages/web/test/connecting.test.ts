/** Drawing a line: every node marked by the same rule that accepts or refuses the drop. */
import { checkConnection, CLIENTS_ID, getLevel, type Design, type Edge } from '@five-nines/sim';
import { describe, expect, it } from 'vitest';
import { acceptsConnection, classifyTargets, dragEdge, type ConnectionRule } from '../src/canvas/connecting.ts';

const level = getLevel('04-read-all-about-it')!;
const design: Design = {
  nodes: [
    { id: 'lb-1', kind: 'loadBalancer', healthCheckIntervalSec: 5, retryOnConnectFailure: true },
    { id: 'app-1', kind: 'appServer', size: 'large', instances: 2 },
    { id: 'cache-1', kind: 'cache', size: 'small', ttlSec: 60 },
    { id: 'db-1', kind: 'database', size: 'large' },
  ],
  edges: [
    { from: CLIENTS_ID, to: 'lb-1' },
    { from: 'lb-1', to: 'app-1' },
    { from: 'app-1', to: 'db-1' },
  ],
};
const rule: ConnectionRule = (edge: Edge) => checkConnection(design, level, edge)?.message ?? null;
const ids = [CLIENTS_ID, ...design.nodes.map((node) => node.id)];

describe('classifying the nodes while a line is drawn', () => {
  it("from an app server's right handle: the cache takes it, the database is already connected, the rest refuse", () => {
    const marks = classifyTargets(ids, { nodeId: 'app-1', handle: 'source' }, rule);
    expect(marks['app-1']).toEqual({ state: 'source' });
    expect(marks[CLIENTS_ID]).toEqual({ state: 'unavailable' });
    expect(marks['cache-1']).toEqual({ state: 'valid' });
    expect(marks['db-1']).toEqual({ state: 'invalid', reason: 'Already connected: app-1 sends traffic to db-1.' });
    expect(marks['lb-1']).toMatchObject({ state: 'invalid', reason: expect.stringContaining('not to a load balancer') });
  });

  it("from a cache's right handle: nothing takes it, and each says why", () => {
    const marks = classifyTargets(ids, { nodeId: 'cache-1', handle: 'source' }, rule);
    for (const id of ['lb-1', 'app-1', 'db-1']) {
      expect(marks[id]).toMatchObject({ state: 'invalid', reason: expect.stringContaining("cache-1 can't send traffic on") });
    }
  });

  it("drawn backwards from a node's left handle: the line runs into it, and the clients can start one", () => {
    const toBalancer = classifyTargets(ids, { nodeId: 'lb-1', handle: 'target' }, rule);
    expect(toBalancer[CLIENTS_ID]).toMatchObject({ state: 'invalid', reason: expect.stringMatching(/^Already connected/) });
    const toApp = classifyTargets(ids, { nodeId: 'app-1', handle: 'target' }, rule);
    expect(toApp[CLIENTS_ID]).toEqual({ state: 'valid' });
    expect(toApp['lb-1']).toMatchObject({ state: 'invalid', reason: expect.stringMatching(/^Already connected/) });
    expect(toApp['db-1']).toMatchObject({ state: 'invalid', reason: expect.stringContaining('db-1 can only copy its data to read replicas') });
    expect(dragEdge({ nodeId: 'app-1', handle: 'target' }, 'lb-1')).toEqual({ from: 'lb-1', to: 'app-1' });
  });

  it('never disagrees with the drop: a node is marked valid exactly when the canvas accepts its line', () => {
    for (const nodeId of ids) {
      for (const handle of ['source', 'target'] as const) {
        const marks = classifyTargets(ids, { nodeId, handle }, rule);
        for (const other of ids.filter((id) => id !== nodeId && !(id === CLIENTS_ID && handle === 'source'))) {
          expect(marks[other]!.state === 'valid', `${handle} ${nodeId} → ${other}`).toBe(acceptsConnection(rule, dragEdge({ nodeId, handle }, other)));
        }
      }
    }
  });

  it('refuses only self-loops on a canvas without a rule', () => {
    expect(acceptsConnection(undefined, { from: 'a', to: 'a' })).toBe(false);
    expect(acceptsConnection(undefined, { from: 'a', to: 'b' })).toBe(true);
  });
});
