/** Services and request classes: the engine's service tier, its napkin readings and its design checks. */
import { describe, expect, it } from 'vitest';
import { evaluateDesign } from '../src/evaluate.ts';
import { LEVELS } from '../src/levels/index.ts';
import { peakLoad } from '../src/peak-load.ts';
import { LevelSchema, type Design, type Level, type NodeSpec } from '../src/schema.ts';
import { fitResponse, maxMoments, retryOutcome, withinMoments } from '../src/services.ts';
import { simulate } from '../src/simulate.ts';
import { validateDesign } from '../src/validate.ts';

/** A Saga 1 level rewritten with its one service named: the same CPU, one class, every app server running it. */
function withOneService(level: Level): { level: Level; designs: Design[] } {
  const { cpuMsPerRequest, ...workload } = level.workload;
  const raw = {
    ...level,
    workload: {
      ...workload,
      services: [{ id: 'app', label: 'the app', cpuMs: cpuMsPerRequest! }],
      classes: [{ id: 'all', label: 'requests', path: '/', share: 1, entry: 'app' }],
    },
  };
  const named = (design: Design): Design => ({
    ...design,
    nodes: design.nodes.map((node): NodeSpec => (node.kind === 'appServer' ? { ...node, services: ['app'] } : node)),
  });
  const converted = LevelSchema.parse({
    ...raw,
    solutions: level.solutions.map((s) => ({ ...s, design: named(s.design) })),
    antiSolutions: level.antiSolutions.map((s) => ({ ...s, design: named(s.design) })),
  });
  return { level: converted, designs: [...converted.solutions, ...converted.antiSolutions].map((s) => s.design) };
}

describe('one named service behaves like the single-service engine', () => {
  const plain = LEVELS.filter((level) => !level.workload.services && !level.workload.data && !level.workload.payments && (level.workload.media?.share ?? 0) < 1);
  it.each(plain.map((level) => [level.id, level] as const))('%s', (_, level) => {
    const { level: converted, designs } = withOneService(level);
    const originals = [...level.solutions, ...level.antiSolutions].map((s) => s.design);
    designs.forEach((design, i) => {
      const before = evaluateDesign(level, originals[i]!);
      const after = evaluateDesign(converted, design);
      expect(after.status).toBe(before.status);
      if (before.status !== 'graded' || after.status !== 'graded') return;
      expect(after.grade).toBe(before.grade);
      expect(after.failedChecks).toEqual(before.failedChecks);
      expect(after.simulation.availability).toBeCloseTo(before.simulation.availability, 6);
      const [p99Before, p99After] = [before.simulation.latency.p99Ms, after.simulation.latency.p99Ms];
      if (p99Before !== null && p99After !== null) expect(Math.abs(p99After - p99Before) / p99Before).toBeLessThan(0.1);
    });
  });
});

// ---------------------------------------------------------------------------- a small services level

interface LevelOptions {
  services?: unknown[];
  classes?: unknown[];
  events?: unknown[];
  rps?: number;
  monolith?: boolean;
  timeoutMs?: number;
}

function servicesLevel(options: LevelOptions = {}): Level {
  return LevelSchema.parse({
    id: '00-services',
    title: 'Services',
    concept: 'Test',
    briefing: ['Test'],
    debrief: ['Test'],
    components: ['appServer', 'loadBalancer', 'apiGateway'],
    durationSec: 60,
    seed: 7,
    workload: {
      timeoutMs: options.timeoutMs ?? 1000,
      traffic: [{ atSec: 0, rps: options.rps ?? 400 }],
      services: options.services ?? [
        { id: 'web', label: 'web', cpuMs: 10, calls: [{ service: 'profile' }] },
        { id: 'profile', label: 'profiles', cpuMs: 10 },
      ],
      classes: options.classes ?? [{ id: 'pages', label: 'pages', path: '/', share: 1, entry: 'web' }],
      ...(options.monolith ? { monolith: true } : {}),
    },
    events: options.events ?? [],
    requirements: { p99Ms: 500, budgetUsdPerMonth: 100_000 },
    solutions: [{ name: 'placeholder', explanation: 'placeholder', design: chain(), expectedGrade: 'pass' }],
  });
}

/** clients → web (behind a load balancer) → profile (behind one), with the caller's settings. */
function chain(caller: Partial<Extract<NodeSpec, { kind: 'appServer' }>> = {}, profile: Partial<Extract<NodeSpec, { kind: 'appServer' }>> = {}): Design {
  return {
    nodes: [
      { id: 'lb', kind: 'loadBalancer', healthCheckIntervalSec: 5, retryOnConnectFailure: true },
      { id: 'web', kind: 'appServer', size: 'large', instances: 2, services: ['web'], ...caller },
      { id: 'lb-profile', kind: 'loadBalancer', healthCheckIntervalSec: 5, retryOnConnectFailure: true },
      { id: 'profile', kind: 'appServer', size: 'large', instances: 2, services: ['profile'], ...profile },
    ],
    edges: [
      { from: 'clients', to: 'lb' },
      { from: 'lb', to: 'web' },
      { from: 'web', to: 'lb-profile' },
      { from: 'lb-profile', to: 'profile' },
    ],
  };
}

describe('sync calls', () => {
  it('serves a healthy chain, and its latency adds up the hops', () => {
    const result = simulate(servicesLevel(), chain());
    expect(result.availability).toBeGreaterThan(0.99999);
    // Two 10 ms services and their hops: well above one service's p99, well under the timeout.
    expect(result.latency.p99Ms!).toBeGreaterThan(40);
    expect(result.latency.p99Ms!).toBeLessThan(200);
  });

  it('fails requests when the callee is overloaded, and books them to the callee', () => {
    // 400 rps × 10 ms = 4 vCPUs of profile work on one small (2 vCPU) server.
    const result = simulate(servicesLevel(), chain({}, { size: 'small', instances: 1 }));
    expect(result.availability).toBeLessThan(0.7);
    expect(result.causes[0]).toEqual(expect.objectContaining({ nodeId: 'profile' }));
  });

  it("holds the caller's slots while the callee is slow, until the caller saturates", () => {
    // The callee is just under capacity, so slow; the caller holds a slot per waiting call.
    const level = servicesLevel({
      rps: 800,
      services: [
        { id: 'web', label: 'web', cpuMs: 1, calls: [{ service: 'profile' }] },
        { id: 'profile', label: 'profiles', cpuMs: 9.8 },
      ],
    });
    const design = chain({ size: 'small', instances: 1 }, { size: 'large', instances: 1 });
    design.edges = design.edges.filter((edge) => edge.to !== 'web');
    design.edges.unshift({ from: 'clients', to: 'web' });
    design.nodes = design.nodes.filter((node) => node.id !== 'lb');
    const result = simulate(level, design);
    expect(result.causes.some((cause) => cause.nodeId === 'web' && cause.reason === 'saturated')).toBe(true);
  });

  it('a call timeout and a fallback serve the page without an optional callee', () => {
    const level = servicesLevel({
      services: [
        { id: 'web', label: 'web', cpuMs: 10, calls: [{ service: 'profile', optional: true }] },
        { id: 'profile', label: 'profiles', cpuMs: 10 },
      ],
    });
    const overloaded = { size: 'small' as const, instances: 1 };
    const without = simulate(level, chain({}, overloaded));
    const withFallback = simulate(level, chain({ callTimeoutMs: 100, fallback: true }, overloaded));
    expect(without.availability).toBeLessThan(0.7);
    expect(withFallback.availability).toBeGreaterThan(0.999);
    expect(withFallback.latency.p99Ms!).toBeLessThan(200);
  });

  it('retries recover from a flaky callee, and add its load', () => {
    const level = servicesLevel({
      services: [
        { id: 'web', label: 'web', cpuMs: 10, calls: [{ service: 'profile' }] },
        { id: 'profile', label: 'profiles', cpuMs: 10, errorRate: 0.02 },
      ],
    });
    const once = simulate(level, chain());
    const retried = simulate(level, chain({ retries: 2 }));
    expect(once.availability).toBeCloseTo(0.98, 2);
    expect(retried.availability).toBeGreaterThan(0.9999);
    const profileLoad = (result: typeof once) => result.timeline[30]!.nodes['profile']!.arrivalRps;
    expect(profileLoad(retried) / profileLoad(once)).toBeCloseTo(1.02, 2);
  });

  it('a crashed service fails only the classes that need it', () => {
    const level = servicesLevel({
      services: [
        { id: 'web', label: 'web', cpuMs: 10 },
        { id: 'export', label: 'exports', cpuMs: 10 },
      ],
      classes: [
        { id: 'pages', label: 'pages', path: '/', share: 0.9, entry: 'web' },
        { id: 'exports', label: 'exports', path: '/export', share: 0.1, entry: 'export' },
      ],
      events: [{ atSec: 30, kind: 'serviceCrash', service: 'export', label: 'a bad export' }],
      monolith: true,
    });
    const monolith: Design = {
      nodes: [
        { id: 'lb', kind: 'loadBalancer', healthCheckIntervalSec: 5, retryOnConnectFailure: true },
        { id: 'app', kind: 'appServer', size: 'large', instances: 2, services: ['web', 'export'] },
      ],
      edges: [
        { from: 'clients', to: 'lb' },
        { from: 'lb', to: 'app' },
      ],
    };
    const split: Design = {
      nodes: [
        { id: 'gw', kind: 'apiGateway' },
        { id: 'web', kind: 'appServer', size: 'large', instances: 1, services: ['web'] },
        { id: 'export', kind: 'appServer', size: 'small', instances: 1, services: ['export'] },
      ],
      edges: [
        { from: 'clients', to: 'gw' },
        { from: 'gw', to: 'web' },
        { from: 'gw', to: 'export' },
      ],
    };
    expect(simulate(level, monolith).availability).toBeLessThan(0.6);
    const isolated = simulate(level, split);
    expect(isolated.availability).toBeCloseTo(1 - 0.1 * 0.5, 2);
    expect(isolated.services.classes['pages']!.failed).toBeLessThan(1);
  });
});

describe('the API gateway', () => {
  const level = servicesLevel({
    rps: 1000,
    services: [
      { id: 'web', label: 'web', cpuMs: 5 },
      { id: 'search', label: 'search', cpuMs: 20 },
    ],
    classes: [
      { id: 'pages', label: 'pages', path: '/', share: 0.8, entry: 'web' },
      { id: 'bots', label: 'scrapers', path: '/search', share: 0.2, entry: 'search', bestEffort: true },
    ],
  });
  const design = (rateLimits?: Record<string, number>): Design => ({
    nodes: [
      { id: 'gw', kind: 'apiGateway', ...(rateLimits ? { rateLimits } : {}) },
      { id: 'web', kind: 'appServer', size: 'large', instances: 1, services: ['web'] },
      { id: 'search', kind: 'appServer', size: 'small', instances: 1, services: ['search'] },
    ],
    edges: [
      { from: 'clients', to: 'gw' },
      { from: 'gw', to: 'web' },
      { from: 'gw', to: 'search' },
    ],
  });

  it('routes each path to its service, and best-effort failures never count', () => {
    // Search gets 200 rps × 20 ms = 4 vCPUs on 2: half the bots fail, and nobody minds.
    const result = simulate(level, design());
    expect(result.availability).toBeGreaterThan(0.9999);
    expect(result.services.classes['bots']!.failed / result.services.classes['bots']!.requests).toBeGreaterThan(0.3);
    expect(result.totalRequests).toBeCloseTo(800 * 60, 0);
  });

  it('refuses what a rate limit allows past, before it reaches the service', () => {
    const result = simulate(level, design({ bots: 50 }));
    expect(result.timeline[30]!.nodes['search']!.arrivalRps).toBeCloseTo(50, 0);
  });
});

describe('the response-time model', () => {
  it('fits a shifted exponential to mean and variance', () => {
    expect(fitResponse(10, 100)).toEqual({ shiftMs: 0, tailMs: 10 });
    expect(fitResponse(10, 16)).toEqual({ shiftMs: 6, tailMs: 4 });
  });

  it('keeps the responses within a timeout, and their mean', () => {
    const within = withinMoments({ shiftMs: 0, tailMs: 100 }, 100)!;
    expect(within.probability).toBeCloseTo(1 - Math.exp(-1), 6);
    expect(within.meanMs).toBeLessThan(50);
  });

  it('makes the slowest of many slower than one', () => {
    const one = { meanMs: 10, m2Ms2: 200 };
    expect(maxMoments([one, one, one, one, one]).meanMs).toBeCloseTo(10 * (1 + 1 / 2 + 1 / 3 + 1 / 4 + 1 / 5), 0);
  });

  it('caps retries at the budget', () => {
    expect(retryOutcome(0.5, 3, false).attempts).toBeCloseTo(1.875, 6);
    expect(retryOutcome(0.5, 3, true).attempts).toBeCloseTo(1.1, 6);
    expect(retryOutcome(0.01, 1, true).failChance).toBeCloseTo(0.0001, 8);
  });
});

describe('peak load with services', () => {
  it("counts each service's calls and the slots a caller holds", () => {
    const loads = peakLoad(servicesLevel(), chain()).nodes;
    expect(loads['web']!.load).toBeCloseTo(200, 6);
    expect(loads['profile']!.load).toBeCloseTo(200, 6);
    // large: 8 vCPUs at 10 ms = 800 calls a second.
    expect(loads['profile']!.utilization).toBeCloseTo(0.25, 6);
    expect(loads['web']!.inFlight!.slots).toBeGreaterThan(loads['profile']!.inFlight!.slots);
  });
});

describe('design checks with services', () => {
  const codes = (level: Level, design: Design) => validateDesign(design, level).filter((issue) => issue.severity === 'error').map((issue) => issue.code);

  it('accepts the chain', () => {
    expect(codes(servicesLevel(), chain())).toEqual([]);
  });

  it('asks which service a server runs', () => {
    expect(codes(servicesLevel(), chain({ services: undefined }))).toContain('needs_service');
  });

  it('refuses two services on one server unless the level allows a monolith', () => {
    const design = chain({ services: ['web', 'profile'] });
    expect(codes(servicesLevel(), design)).toContain('monolith_not_allowed');
  });

  it('wants every call to reach the service it calls', () => {
    const design = chain();
    design.edges = design.edges.filter((edge) => edge.from !== 'web');
    expect(codes(servicesLevel(), design)).toContain('route_missing');
  });

  it('wants a gateway in front of two entry services', () => {
    const level = servicesLevel({
      services: [
        { id: 'web', label: 'web', cpuMs: 10 },
        { id: 'profile', label: 'profiles', cpuMs: 10 },
      ],
      classes: [
        { id: 'a', label: 'a', path: '/', share: 0.5, entry: 'web' },
        { id: 'b', label: 'b', path: '/b', share: 0.5, entry: 'profile' },
      ],
    });
    const design: Design = {
      nodes: [{ id: 'web', kind: 'appServer', size: 'large', instances: 1, services: ['web'] }],
      edges: [{ from: 'clients', to: 'web' }],
    };
    expect(codes(level, design)).toContain('route_missing');
  });

  it('turns service settings away in a level with one service', () => {
    const level = LEVELS[0]!;
    const design: Design = {
      nodes: [{ id: 'app', kind: 'appServer', size: 'large', instances: 1, services: ['app'] }],
      edges: [{ from: 'clients', to: 'app' }],
    };
    expect(codes(level, design)).toContain('service_not_allowed');
  });
});
