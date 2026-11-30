/**
 * The service tier: the app tier of a level with services (docs/design.md, "Services and request classes"). It
 * takes over from the single-service request tier in `simulate.ts` for such levels; the simulation keeps the instances,
 * health checks, crashes, regions and DNS, and books what this tier says failed.
 *
 * Each tick:
 *
 * 1. Each class's requests reach their entry: through the API gateway (rate limits, routing by path), or straight to
 *    a load balancer or app server that runs every entry service. Load balancers split their calls as before.
 * 2. Down the call graph, in topological order, each app server instance is a station: arrivals of every kind of call
 *    add up, the mean service time is their mix, and the in-flight limit refuses what its slots can't hold. What it
 *    finishes makes its calls: to other groups (each retry another arrival), to the cache beside it, or onto a queue.
 * 3. Bottom up, every (entry, service) pair gets an outcome: the chance a call succeeds, what fails it, and the moments
 *    of its response time. A caller's timeout, retries and fallback are applied to the callee's outcome.
 * 4. Each class's requests fail by its outcome, booked once to the first thing that failed them. Best-effort classes
 *    are tallied apart.
 *
 * What a caller does now depends on how its callees did last tick: a later call in a sequence is made only if the
 * earlier ones succeeded, and a retry only if the try before failed.
 */
import {
  API_GATEWAY,
  APP_SERVER_SIZES,
  CACHE,
  CACHE_SIZES,
  CONNECT_FAIL_MS,
  HOP_LATENCY_MS,
  LOAD_BALANCER,
  QUEUE,
  QUEUE_SIZES,
  TICK_SEC,
} from './catalog.ts';
import { cacheCapacityKeys, cacheHitRate, ZipfKeys } from './data-model.ts';
import type { Graph } from './graph.ts';
import { pick, sampleExponential, type Rng } from './math.ts';
import { IDLE_TICK, newStation, probeWait, stepStation, type StationState, type StationTick } from './queue.ts';
import type { ApiGatewaySpec, AppServerSpec, CacheSpec, Level, LoadBalancerSpec, QueueSpec, ScenarioEvent, ServiceCall } from './schema.ts';
import {
  fitResponse,
  inFlightLimit,
  localCpuMs,
  maxMoments,
  retryOutcome,
  withinMoments,
  workOf,
  type ServiceModel,
  type Work,
} from './services.ts';
import type { EdgeFrame, FailureReason, NodeFrame, SimEvent } from './simulate.ts';

/** What the service tier needs from the simulation that runs it. */
export interface ServiceTierHost {
  /** Instances of every app server, shared with the simulation (crashes and health checks change them there). */
  instances: ReadonlyMap<string, StationState[]>;
  /** The instances a load balancer routes to now. */
  rotation(balancerId: string): readonly { nodeId: string; index: number }[];
  isUp(target: { nodeId: string; index: number }): boolean;
  isDark(nodeId: string): boolean;
  /** Books failed requests that count toward availability. */
  fail(nodeId: string, reason: FailureReason, requests: number, atSec: number): void;
  log(event: SimEvent): void;
}

/** Where a tick's requests enter: a share of them to one node, or refused there (a dark region nothing retried). */
export interface ServiceEntry {
  nodeId: string;
  share: number;
  refused: boolean;
}

export interface ServiceSummary {
  /** Per class: requests and failures over the run, counted or not. */
  classes: Record<string, { requests: number; failed: number; bestEffort: boolean }>;
  /** Per cache: hits ÷ lookups over the run. */
  cacheHitRate: Record<string, number>;
  /** Per queue: the most jobs it held, and the longest any waited. */
  peakQueueDepth: Record<string, number>;
  peakQueueWaitSec: Record<string, number>;
}

// ---------------------------------------------------------------------------- outcomes

/** A call's outcome: the chance it succeeds, what fails it, and how long it takes (ms). */
interface Outcome {
  ok: number;
  /** Cause key (`causeKey`) → chance the call fails there. Sums to 1 − ok. */
  fails: Map<string, number>;
  /** Mean and second moment of a successful call's response time. */
  okMean: number;
  okM2: number;
  /** Mean time until a failed call's caller learns it failed. */
  failMean: number;
}

const causeKey = (nodeId: string, reason: FailureReason) => `${nodeId}\u0000${reason}`;
const splitKey = (key: string) => key.split('\u0000') as [string, FailureReason];

function sure(meanMs: number, m2Ms2 = meanMs * meanMs): Outcome {
  return { ok: 1, fails: new Map(), okMean: meanMs, okM2: m2Ms2, failMean: 0 };
}

function failed(key: string, afterMs: number): Outcome {
  return { ok: 0, fails: new Map([[key, 1]]), okMean: 0, okM2: 0, failMean: afterMs };
}

/** Fails with chance `p` (at `key`, after `afterMs`) before `rest` begins; otherwise `rest`. */
function failFirst(p: number, key: string, afterMs: number, rest: Outcome): Outcome {
  if (!(p > 0)) return rest;
  return seq(failedPartly(p, key, afterMs), rest);
}

/** Succeeds instantly except with chance `p`, when it fails at `key` after `afterMs`. */
function failedPartly(p: number, key: string, afterMs: number): Outcome {
  return { ok: 1 - p, fails: new Map([[key, p]]), okMean: 0, okM2: 0, failMean: afterMs };
}

function addFails(into: Map<string, number>, from: ReadonlyMap<string, number>, scale: number): void {
  if (!(scale > 0)) return;
  for (const [key, p] of from) into.set(key, (into.get(key) ?? 0) + p * scale);
}

/** `a` then `b`, which runs only if `a` succeeded. */
function seq(a: Outcome, b: Outcome): Outcome {
  const ok = a.ok * b.ok;
  const fails = new Map(a.fails);
  addFails(fails, b.fails, a.ok);
  const failA = 1 - a.ok;
  const failB = a.ok * (1 - b.ok);
  return {
    ok,
    fails,
    okMean: a.okMean + b.okMean,
    okM2: a.okM2 + 2 * a.okMean * b.okMean + b.okM2,
    failMean: failA + failB > 0 ? (failA * a.failMean + failB * (a.okMean + b.failMean)) / (failA + failB) : 0,
  };
}

/** All at once: done when the slowest is. Failures are booked to the first in order that failed. */
function par(parts: readonly Outcome[]): Outcome {
  if (parts.length === 1) return parts[0]!;
  let ok = 1;
  const fails = new Map<string, number>();
  let failTime = 0;
  let failWeight = 0;
  for (const part of parts) {
    addFails(fails, part.fails, ok);
    failTime += ok * (1 - part.ok) * part.failMean;
    failWeight += ok * (1 - part.ok);
    ok *= part.ok;
  }
  const slowest = maxMoments(parts.map((part) => ({ meanMs: part.okMean, m2Ms2: part.okM2 })));
  return { ok, fails, okMean: slowest.meanMs, okM2: slowest.m2Ms2, failMean: failWeight > 0 ? failTime / failWeight : 0 };
}

/** A weighted mix: one of `parts`, by weight (weights add up to 1). */
function mix(parts: readonly { weight: number; outcome: Outcome }[]): Outcome {
  let ok = 0;
  let okMean = 0;
  let okM2 = 0;
  let failMean = 0;
  const fails = new Map<string, number>();
  for (const { weight, outcome } of parts) {
    ok += weight * outcome.ok;
    okMean += weight * outcome.ok * outcome.okMean;
    okM2 += weight * outcome.ok * outcome.okM2;
    failMean += weight * (1 - outcome.ok) * outcome.failMean;
    addFails(fails, outcome.fails, weight);
  }
  return {
    ok,
    fails,
    okMean: ok > 0 ? okMean / ok : 0,
    okM2: ok > 0 ? okM2 / ok : 0,
    failMean: ok < 1 ? failMean / (1 - ok) : 0,
  };
}

function repeat(outcome: Outcome, times: number): Outcome {
  let result = outcome;
  for (let i = 1; i < times; i++) result = seq(result, outcome);
  return result;
}

/** Mean time an outcome holds its caller: until it succeeds or the caller learns it failed. */
function heldMs(outcome: Outcome): number {
  return outcome.ok * outcome.okMean + (1 - outcome.ok) * outcome.failMean;
}

/** A served request's queueing wait at a station (ms): its mean and second moment, from the tick's state. */
function waitMoments(tick: StationTick, timeoutSec: number): { meanMs: number; m2Ms2: number } {
  if (!tick.up) return { meanMs: 0, m2Ms2: 0 };
  const b = tick.backlogWaitSec;
  const served = 1 - tick.lateProbability;
  if (!(served > 0)) return { meanMs: b * 1000, m2Ms2: b * b * 1e6 };
  const pNone = (1 - tick.waitProbability) / served;
  const pWait = (tick.waitProbability - tick.lateProbability) / served;
  let e1 = pNone * b;
  let e2 = pNone * b * b;
  if (pWait > 0) {
    const wait = maxWithTruncatedExponential(b, tick.decayRate, timeoutSec);
    e1 += pWait * wait.m1;
    e2 += pWait * wait.m2;
  }
  return { meanMs: e1 * 1000, m2Ms2: e2 * 1e6 };
}

/**
 * Mean and second moment of max(b, X), X exponential at rate θ truncated to [0, T] (uniform when θ is 0): a waiting
 * request's wait, as `probeWait` samples it.
 */
function maxWithTruncatedExponential(b: number, theta: number, T: number): { m1: number; m2: number } {
  if (b >= T) return { m1: b, m2: b * b };
  if (!(theta * T > 1e-9)) {
    // Uniform on [0, T].
    const below = b / T;
    return { m1: below * b + (T * T - b * b) / (2 * T), m2: below * b * b + (T ** 3 - b ** 3) / (3 * T) };
  }
  const z = -Math.expm1(-theta * T);
  const eb = Math.exp(-theta * b);
  const eT = Math.exp(-theta * T);
  const below = -Math.expm1(-theta * b) / z;
  const above1 = ((b + 1 / theta) * eb - (T + 1 / theta) * eT) / z;
  const above2 = ((b * b + (2 * b) / theta + 2 / theta ** 2) * eb - (T * T + (2 * T) / theta + 2 / theta ** 2) * eT) / z;
  return { m1: below * b + above1, m2: below * b * b + above2 };
}

// ---------------------------------------------------------------------------- nodes

interface AppNode {
  spec: AppServerSpec;
  vcpu: number;
  runs: ReadonlySet<string>;
  /** The work of one call to each service it runs. */
  works: Map<string, Work>;
  /** Per service: calls a second arriving at each instance, and the counted part of them, this tick. */
  arrivals: Map<string, number[]>;
  counted: Map<string, number[]>;
  /** Per instance this tick: the share refused for want of a slot, the share the station timed out, its state. */
  saturated: number[];
  timedOut: number[];
  ticks: StationTick[];
  /** Per instance this tick: slots in use (Little's law) and the limit. */
  inFlight: number[];
  /** Mean time a call of each service holds a slot (ms), from the last tick's outcomes. */
  held: Map<string, number>;
  /** This tick's outcome of a call to each service, all instances together. */
  outcomes: Map<string, Outcome>;
  /** Per instance, this tick's outcome per service (for load balancers in front). */
  instanceOutcomes: Map<string, Outcome>[];
  /** Where it sends each service it calls: the callee's entry node. */
  targets: Map<string, string>;
  cache: CacheNode | null;
  queue: QueueNode | null;
  /** Per callee service: the last tick's chance an attempt fails, and that a failed one is retried. */
  attempts: Map<string, { fail: number; retry: number }>;
  /** Per step (by path), the last tick's chance it succeeded: whether later calls in a sequence are made. */
  stepOk: Map<string, number>;
}

interface BalancerNode {
  spec: LoadBalancerSpec;
  arrivals: Map<string, number>;
  counted: Map<string, number>;
  /** Where this tick's calls went: each instance's share, and the share lost. */
  weights: { nodeId: string; index: number; weight: number }[];
  lost: { key: string; share: number }[];
  outcomes: Map<string, Outcome>;
}

interface GatewayNode {
  spec: ApiGatewaySpec;
  /** Per class, requests a second arriving this tick, and the share refused by its rate limit. */
  arrivals: number[];
  rateLimited: number[];
  /** The share refused because the gateway was over its capacity or dark. */
  dropped: { key: string; share: number } | null;
  /** The entry it sends each service's path to. */
  routes: Map<string, string>;
}

interface CacheNode {
  spec: CacheSpec;
  station: StationState;
  tick: StationTick;
  keys: ZipfKeys;
  capacityKeys: number;
  readsSoFar: number;
  lookupRps: number;
  lastLookupRps: number;
  hitRate: number;
  servedLookups: number;
  servedHits: number;
}

interface Chunk {
  atSec: number;
  jobs: number;
  /** Share of the jobs from counted classes. */
  counted: number;
}

interface QueueNode {
  spec: QueueSpec;
  /** The service its workers run, and how many jobs a second they finish flat out. */
  service: string;
  drainCapacity: number;
  maxDepth: number;
  chunks: Chunk[];
  head: number;
  depth: number;
  enqueueRps: number;
  enqueueCounted: number;
  drainRps: number;
  refusedShare: number;
  full: boolean;
  peakDepth: number;
  peakWaitSec: number;
}

/** A path into the call graph for `stepOk`: the service, then each step's index. */
const stepPath = (parent: string, index: number) => `${parent}/${index}`;

export class ServiceTier {
  private readonly level: Level;
  private readonly model: ServiceModel;
  private readonly graph: Graph;
  private readonly host: ServiceTierHost;
  private readonly timeoutSec: number;
  private readonly deadlineSec: number;
  private readonly skipAuthorizers: boolean;

  private readonly apps = new Map<string, AppNode>();
  private readonly balancers = new Map<string, BalancerNode>();
  private readonly gateways = new Map<string, GatewayNode>();
  private readonly caches = new Map<string, CacheNode>();
  private readonly queues = new Map<string, QueueNode>();
  /** The services each load balancer's app servers run. */
  private readonly balancerRuns = new Map<string, ReadonlySet<string>>();
  private readonly edgeFlows = new Map<string, EdgeFrame>();
  private readonly surges: Extract<ScenarioEvent, { kind: 'surge' }>[];
  private readonly tallies: ServiceSummary['classes'] = {};
  /** This tick's success chance of each class, by where its requests entered (for probes and frames). */
  private classRatesNow: number[] = [];
  private nowSec = 0;

  constructor(level: Level, model: ServiceModel, graph: Graph, host: ServiceTierHost) {
    this.level = level;
    this.model = model;
    this.graph = graph;
    this.host = host;
    this.timeoutSec = level.workload.timeoutMs / 1000;
    this.deadlineSec = level.requirements.processWithinSec ?? Infinity;
    this.surges = level.events.filter((event): event is Extract<ScenarioEvent, { kind: 'surge' }> => event.kind === 'surge');
    this.skipAuthorizers = [...graph.nodes.values()].some((node) => node.kind === 'apiGateway' && node.tokenChecks === true);
    for (const c of model.classes) this.tallies[c.id] = { requests: 0, failed: 0, bestEffort: c.bestEffort === true };

    for (const node of graph.nodes.values()) {
      if (node.kind === 'cache') {
        const cacheable = [...model.services.values()].find((service) => service.cacheable)?.cacheable;
        this.caches.set(node.id, {
          spec: node,
          station: newStation(),
          tick: IDLE_TICK,
          keys: new ZipfKeys(cacheable?.count ?? 1, cacheable?.zipf ?? 0),
          capacityKeys: cacheCapacityKeys(CACHE_SIZES[node.size].memoryGb, cacheable?.valueKb ?? 1),
          readsSoFar: 0,
          lookupRps: 0,
          lastLookupRps: 0,
          hitRate: 0,
          servedLookups: 0,
          servedHits: 0,
        });
      }
    }
    for (const node of graph.nodes.values()) {
      if (node.kind !== 'appServer') continue;
      const runs = new Set(node.services ?? []);
      const works = new Map<string, Work>();
      for (const service of runs) if (model.services.has(service)) works.set(service, workOf(model, runs, service, this.skipAuthorizers));
      const children = graph.children.get(node.id)!;
      const count = node.instances;
      this.apps.set(node.id, {
        spec: node,
        vcpu: APP_SERVER_SIZES[node.size].vcpu,
        runs,
        works,
        arrivals: new Map(),
        counted: new Map(),
        saturated: new Array(count).fill(0),
        timedOut: new Array(count).fill(0),
        ticks: new Array(count).fill(IDLE_TICK),
        inFlight: new Array(count).fill(0),
        held: new Map(),
        outcomes: new Map(),
        instanceOutcomes: Array.from({ length: count }, () => new Map()),
        targets: new Map(),
        cache: children.map((id) => this.caches.get(id)).find((cache) => cache !== undefined) ?? null,
        queue: null,
        attempts: new Map(),
        stepOk: new Map(),
      });
    }
    for (const node of graph.nodes.values()) {
      if (node.kind !== 'loadBalancer') continue;
      const runs = new Set<string>();
      for (const child of graph.children.get(node.id)!) for (const service of this.apps.get(child)?.runs ?? []) runs.add(service);
      this.balancerRuns.set(node.id, runs);
      this.balancers.set(node.id, { spec: node, arrivals: new Map(), counted: new Map(), weights: [], lost: [], outcomes: new Map() });
    }
    // Queues: the service whose jobs their workers run is the one their callers call asynchronously.
    for (const node of graph.nodes.values()) {
      if (node.kind !== 'queue') continue;
      const callers = [...this.apps.values()].filter((app) => graph.children.get(app.spec.id)!.includes(node.id));
      const service = callers
        .flatMap((app) => [...app.works.values()].flatMap((work) => asyncCalls(work)))
        .map((call) => call.service)[0];
      if (service === undefined) continue;
      const cpuMs = model.services.get(service)!.cpuMs;
      this.queues.set(node.id, {
        spec: node,
        service,
        drainCapacity: (node.workers * QUEUE.workerVcpu * 1000) / cpuMs,
        maxDepth: QUEUE_SIZES[node.size].maxDepth,
        chunks: [],
        head: 0,
        depth: 0,
        enqueueRps: 0,
        enqueueCounted: 0,
        drainRps: 0,
        refusedShare: 0,
        full: false,
        peakDepth: 0,
        peakWaitSec: 0,
      });
    }
    for (const app of this.apps.values()) {
      for (const child of graph.children.get(app.spec.id)!) {
        const queue = this.queues.get(child);
        if (queue) app.queue = queue;
        for (const service of this.servesOf(child)) if (!app.targets.has(service)) app.targets.set(service, child);
      }
    }
    for (const node of graph.nodes.values()) {
      if (node.kind !== 'apiGateway') continue;
      const routes = new Map<string, string>();
      for (const child of graph.children.get(node.id)!) for (const service of this.servesOf(child)) if (!routes.has(service)) routes.set(service, child);
      this.gateways.set(node.id, { spec: node, arrivals: new Array(model.classes.length).fill(0), rateLimited: [], dropped: null, routes });
    }
  }

  /** The services a node takes calls for: an app server's own, or those of a load balancer's app servers. */
  private servesOf(nodeId: string): ReadonlySet<string> {
    return this.apps.get(nodeId)?.runs ?? this.balancerRuns.get(nodeId) ?? new Set();
  }

  /** Each class's requests a second now: its share of the traffic, times any surge under way. */
  classRates(offeredRps: number, atSec: number): number[] {
    return this.model.classes.map((c) => {
      const surge = this.surges.find((event) => event.classId === c.id && atSec >= event.atSec && atSec < event.untilSec);
      return offeredRps * c.share * (surge?.factor ?? 1);
    });
  }

  /** Requests a second that count toward availability. */
  countedRps(rates: readonly number[]): number {
    return this.model.classes.reduce((sum, c, i) => sum + (c.bestEffort ? 0 : rates[i]!), 0);
  }

  /** The classes a probe can be, by their counted rate now. */
  probeWeights(): number[] {
    return this.model.classes.map((c, i) => (c.bestEffort ? 0 : (this.classRatesNow[i] ?? 0)));
  }

  classId(index: number): string {
    return this.model.classes[index]!.id;
  }

  // ---------------------------------------------------------------- the tick

  step(rates: readonly number[], entries: readonly ServiceEntry[], atSec: number): void {
    this.nowSec = atSec + TICK_SEC;
    this.classRatesNow = [...rates];
    for (const edge of this.edgeFlows.values()) {
      edge.rps = 0;
      edge.writeRps = 0;
    }
    for (const app of this.apps.values()) {
      app.arrivals.clear();
      app.counted.clear();
    }
    for (const lb of this.balancers.values()) {
      lb.arrivals.clear();
      lb.counted.clear();
    }
    for (const gateway of this.gateways.values()) gateway.arrivals.fill(0);
    for (const cache of this.caches.values()) cache.lookupRps = 0;
    for (const queue of this.queues.values()) {
      queue.enqueueRps = 0;
      queue.enqueueCounted = 0;
    }

    // 1. Each class to its entry.
    const classes = this.model.classes;
    for (const entry of entries) {
      if (entry.refused) continue;
      const gateway = this.gateways.get(entry.nodeId);
      classes.forEach((c, i) => {
        const rps = rates[i]! * entry.share;
        if (gateway) gateway.arrivals[i]! += rps;
        else this.deliver(entry.nodeId, c.entry, rps, c.bestEffort ? 0 : rps);
      });
    }

    // 2. Down the graph: gateways, load balancers and app servers, parents first.
    for (const id of this.graph.order) {
      if (this.gateways.has(id)) this.stepGateway(this.gateways.get(id)!, atSec);
      else if (this.balancers.has(id)) this.stepBalancer(this.balancers.get(id)!);
      else if (this.apps.has(id)) this.stepApp(this.apps.get(id)!);
    }
    for (const [id, cache] of this.caches) this.stepCache(id, cache, atSec);
    for (const [id, queue] of this.queues) this.stepQueue(id, queue, atSec);

    // 3. Outcomes, callees first.
    for (const id of [...this.graph.order].reverse()) {
      const app = this.apps.get(id);
      if (app) this.appOutcomes(app);
      const lb = this.balancers.get(id);
      if (lb) this.balancerOutcomes(lb);
    }

    // 4. Book each class's requests.
    classes.forEach((c, i) => {
      const requests = rates[i]! * TICK_SEC;
      if (!(requests > 0)) return;
      const outcome = this.classOutcome(i, entries);
      this.tallies[c.id]!.requests += requests;
      for (const [key, p] of outcome.fails) {
        const lost = requests * p;
        this.tallies[c.id]!.failed += lost;
        if (c.bestEffort) continue;
        const [nodeId, reason] = splitKey(key);
        this.host.fail(nodeId, reason, lost, atSec);
      }
    });
  }

  /** A class's outcome this tick, over where its requests entered. */
  private classOutcome(index: number, entries: readonly ServiceEntry[]): Outcome {
    const c = this.model.classes[index]!;
    return mix(
      entries.map((entry) => {
        if (entry.refused) return { weight: entry.share, outcome: failed(causeKey(entry.nodeId, 'region_down'), 0) };
        const gateway = this.gateways.get(entry.nodeId);
        if (!gateway) return { weight: entry.share, outcome: this.outcomeAt(entry.nodeId, c.entry) };
        const target = gateway.routes.get(c.entry);
        let outcome = target ? this.outcomeAt(target, c.entry) : failed(causeKey(entry.nodeId, 'no_healthy_backend'), 0);
        outcome = seq(sure(API_GATEWAY.latencyMs), outcome);
        outcome = failFirst(gateway.rateLimited[index] ?? 0, causeKey(entry.nodeId, 'rate_limited'), 0, outcome);
        if (gateway.dropped) outcome = failFirst(gateway.dropped.share, gateway.dropped.key, 0, outcome);
        return { weight: entry.share, outcome };
      }),
    );
  }

  /** The outcome of a call to `service` at `nodeId` (a load balancer or an app server) this tick. */
  private outcomeAt(nodeId: string, service: string): Outcome {
    return (
      this.apps.get(nodeId)?.outcomes.get(service) ??
      this.balancers.get(nodeId)?.outcomes.get(service) ??
      failed(causeKey(nodeId, 'no_healthy_backend'), 0)
    );
  }

  /** Calls of `service` arriving at a load balancer or an app server (a lone instance). */
  private deliver(nodeId: string, service: string, rps: number, counted: number): void {
    const lb = this.balancers.get(nodeId);
    if (lb) {
      lb.arrivals.set(service, (lb.arrivals.get(service) ?? 0) + rps);
      lb.counted.set(service, (lb.counted.get(service) ?? 0) + counted);
      return;
    }
    const app = this.apps.get(nodeId);
    if (!app) return;
    // Several instances need a load balancer in front (validation); a lone one takes it all.
    const share = 1 / app.spec.instances;
    for (let index = 0; index < app.spec.instances; index++) this.deliverInstance(app, index, service, rps * share, counted * share);
  }

  private deliverInstance(app: AppNode, index: number, service: string, rps: number, counted: number): void {
    const arrivals = app.arrivals.get(service) ?? app.arrivals.set(service, new Array(app.spec.instances).fill(0)).get(service)!;
    const countedArrivals = app.counted.get(service) ?? app.counted.set(service, new Array(app.spec.instances).fill(0)).get(service)!;
    arrivals[index]! += rps;
    countedArrivals[index]! += counted;
  }

  private stepGateway(gateway: GatewayNode, atSec: number): void {
    void atSec;
    const { spec } = gateway;
    const total = gateway.arrivals.reduce((sum, rps) => sum + rps, 0);
    gateway.dropped = null;
    if (this.host.isDark(spec.id)) gateway.dropped = { key: causeKey(spec.id, 'region_down'), share: 1 };
    const classes = this.model.classes;
    gateway.rateLimited = classes.map((c, i) => {
      const limit = spec.rateLimits?.[c.id];
      const rps = gateway.arrivals[i]!;
      return limit !== undefined && rps > limit ? 1 - limit / rps : 0;
    });
    const accepted = classes.reduce((sum, _, i) => sum + gateway.arrivals[i]! * (1 - gateway.rateLimited[i]!), 0);
    if (!gateway.dropped && accepted > API_GATEWAY.maxRps) {
      gateway.dropped = { key: causeKey(spec.id, 'overloaded'), share: 1 - API_GATEWAY.maxRps / accepted };
    }
    const pass = 1 - (gateway.dropped?.share ?? 0);
    void total;
    classes.forEach((c, i) => {
      const rps = gateway.arrivals[i]! * (1 - gateway.rateLimited[i]!) * pass;
      const target = gateway.routes.get(c.entry);
      if (!target || !(rps > 0)) return;
      this.addEdge(spec.id, target, rps);
      this.deliver(target, c.entry, rps, c.bestEffort ? 0 : rps);
    });
  }

  /** Round robin over the instances in rotation, retrying a refused connection once when the balancer retries. */
  private stepBalancer(lb: BalancerNode): void {
    const { spec } = lb;
    lb.weights = [];
    lb.lost = [];
    const total = [...lb.arrivals.values()].reduce((sum, rps) => sum + rps, 0);
    if (this.host.isDark(spec.id)) {
      lb.lost.push({ key: causeKey(spec.id, 'region_down'), share: 1 });
      return;
    }
    const dropped = total > LOAD_BALANCER.maxRps ? 1 - LOAD_BALANCER.maxRps / total : 0;
    if (dropped > 0) lb.lost.push({ key: causeKey(spec.id, 'overloaded'), share: dropped });
    const rotation = this.host.rotation(spec.id);
    if (rotation.length === 0) {
      lb.lost.push({ key: causeKey(spec.id, 'no_healthy_backend'), share: 1 - dropped });
      return;
    }
    const share = (1 - dropped) / rotation.length;
    const retry = spec.retryOnConnectFailure && rotation.length > 1;
    const weights = new Map<string, { nodeId: string; index: number; weight: number }>();
    const send = (target: { nodeId: string; index: number }, weight: number) => {
      if (!this.host.isUp(target)) {
        const reason: FailureReason = this.host.isDark(target.nodeId) ? 'region_down' : 'instance_down';
        lb.lost.push({ key: causeKey(target.nodeId, reason), share: weight });
        return;
      }
      const key = `${target.nodeId}#${target.index}`;
      const entry = weights.get(key) ?? weights.set(key, { ...target, weight: 0 }).get(key)!;
      entry.weight += weight;
    };
    for (const target of rotation) {
      if (this.host.isUp(target) || !retry) send(target, share);
      else for (const other of rotation) if (other !== target) send(other, share / (rotation.length - 1));
    }
    lb.weights = [...weights.values()];
    for (const { nodeId, index, weight } of lb.weights) {
      const app = this.apps.get(nodeId)!;
      this.addEdge(spec.id, nodeId, total * weight);
      for (const [service, rps] of lb.arrivals) {
        if (!app.runs.has(service)) continue;
        this.deliverInstance(app, index, service, rps * weight, (lb.counted.get(service) ?? 0) * weight);
      }
    }
  }

  /** Steps each instance's station, then makes the calls what it finished needs. */
  private stepApp(app: AppNode): void {
    const states = this.host.instances.get(app.spec.id)!;
    const dark = this.host.isDark(app.spec.id);
    const limit = inFlightLimit(app.spec, app.vcpu);
    const outflow = new Map<string, { rps: number; counted: number }>();
    states.forEach((state, index) => {
      let total = 0;
      let work = 0;
      let slots = 0;
      for (const [service, arrivals] of app.arrivals) {
        const rps = arrivals[index]!;
        total += rps;
        work += rps * localCpuMs(app.works.get(service)!);
        slots += (rps * (app.held.get(service) ?? localCpuMs(app.works.get(service)!))) / 1000;
      }
      state.arrivalRps = total;
      app.inFlight[index] = slots;
      if (dark || !state.up) {
        state.utilization = dark ? 0 : work / 1000 / app.vcpu;
        app.ticks[index] = { ...IDLE_TICK, up: false };
        app.saturated[index] = 0;
        app.timedOut[index] = 0;
        return;
      }
      const saturated = slots > limit ? 1 - limit / slots : 0;
      const admitted = total * (1 - saturated);
      const meanServiceSec = total > 0 ? work / total / 1000 : 0.001;
      const { tick, failed } = stepStation(state, admitted, app.vcpu, meanServiceSec, this.timeoutSec);
      const timedOut = admitted > 0 ? failed / (admitted * TICK_SEC) : 0;
      app.ticks[index] = tick;
      app.saturated[index] = saturated;
      app.timedOut[index] = timedOut;
      for (const [service, arrivals] of app.arrivals) {
        const pass = (1 - saturated) * (1 - timedOut);
        const out = outflow.get(service) ?? outflow.set(service, { rps: 0, counted: 0 }).get(service)!;
        out.rps += arrivals[index]! * pass;
        out.counted += app.counted.get(service)![index]! * pass;
      }
    });
    for (const [service, { rps, counted }] of outflow) this.makeCalls(app, app.works.get(service)!, service, rps, counted);
  }

  /** The calls `rps` finished calls of `work` make: in-process, to other groups (with retries), to a cache, a queue. */
  private makeCalls(app: AppNode, work: Work, path: string, rps: number, counted: number): void {
    let reach = 1;
    work.steps.forEach((step, i) => {
      const stepId = stepPath(path, i);
      const made = rps * reach;
      const madeCounted = counted * reach;
      if (step.kind === 'local') {
        this.makeCalls(app, step.work, stepId, made * step.count, madeCounted * step.count);
      } else if (step.kind === 'async') {
        if (app.queue) {
          app.queue.enqueueRps += made;
          app.queue.enqueueCounted += madeCounted;
          this.addEdge(app.spec.id, app.queue.spec.id, made);
        }
      } else {
        let calls = made * step.count;
        let callsCounted = madeCounted * step.count;
        const cacheable = this.model.services.get(step.call.service)?.cacheable !== undefined;
        if (app.cache && cacheable) {
          app.cache.lookupRps += calls;
          this.addEdge(app.spec.id, app.cache.spec.id, calls);
          const miss = 1 - app.cache.hitRate;
          calls *= miss;
          callsCounted *= miss;
        }
        const target = app.targets.get(step.call.service);
        const tries = this.expectedAttempts(app, step.call.service);
        if (target) {
          this.addEdge(app.spec.id, target, calls * tries);
          this.deliver(target, step.call.service, calls * tries, callsCounted * tries);
        }
      }
      if (!work.parallel) reach *= app.stepOk.get(stepId) ?? 1;
    });
  }

  /** Tries per call to `service`, by how the last tick's attempts went. */
  private expectedAttempts(app: AppNode, service: string): number {
    const last = app.attempts.get(service);
    if (!last) return 1;
    return retryOutcome(last.fail, app.spec.retries ?? 0, app.spec.retryBudget === true).attempts;
  }

  private stepCache(id: string, cache: CacheNode, atSec: number): void {
    void atSec;
    const { tick } = stepStation(cache.station, cache.lookupRps, CACHE.workers, CACHE.workers / CACHE.opsPerSec, this.timeoutSec);
    cache.tick = tick;
    cache.readsSoFar += cache.lookupRps * TICK_SEC;
    cache.servedLookups += cache.lookupRps * TICK_SEC;
    cache.servedHits += cache.lookupRps * TICK_SEC * cache.hitRate;
    cache.lastLookupRps = cache.lookupRps;
    // The hit rate the next tick's lookups meet: what it has learned so far, at this rate.
    cache.hitRate =
      cache.lookupRps > 0
        ? cacheHitRate({ keys: cache.keys, capacityKeys: cache.capacityKeys, readsSoFar: cache.readsSoFar, readRps: cache.lookupRps, ttlSec: cache.spec.ttlSec })
        : cache.hitRate;
    void id;
  }

  /** Jobs join the queue unless it's full; workers take them in order; jobs past the deadline expire. */
  private stepQueue(id: string, queue: QueueNode, atSec: number): void {
    const endSec = atSec + TICK_SEC;
    const arriving = queue.enqueueRps * TICK_SEC;
    const accepted = Math.min(arriving, Math.max(0, queue.maxDepth - queue.depth));
    queue.refusedShare = arriving > 0 ? (arriving - accepted) / arriving : 0;
    if (accepted > 0) {
      queue.chunks.push({ atSec: atSec + TICK_SEC / 2, jobs: accepted, counted: queue.enqueueRps > 0 ? queue.enqueueCounted / queue.enqueueRps : 0 });
      queue.depth += accepted;
    }
    if (!queue.full && arriving - accepted >= 1) {
      queue.full = true;
      this.host.log({ atSec, kind: 'queueFull', nodeId: id, message: `${id} is full: new jobs refused.` });
    } else if (queue.full && queue.depth < queue.maxDepth * 0.9) {
      queue.full = false;
    }
    queue.drainRps = Math.min(queue.drainCapacity, queue.depth / TICK_SEC);
    let toDrain = queue.drainRps * TICK_SEC;
    while (toDrain > 0 && queue.head < queue.chunks.length) {
      const chunk = queue.chunks[queue.head]!;
      const taken = Math.min(chunk.jobs, toDrain);
      chunk.jobs -= taken;
      toDrain -= taken;
      queue.depth -= taken;
      if (taken > 0) queue.peakWaitSec = Math.max(queue.peakWaitSec, Math.min(endSec - chunk.atSec, this.deadlineSec));
      if (chunk.jobs <= 1e-9) queue.head++;
    }
    while (queue.head < queue.chunks.length && endSec - queue.chunks[queue.head]!.atSec > this.deadlineSec) {
      const chunk = queue.chunks[queue.head]!;
      this.expire(id, chunk, atSec);
      queue.depth = Math.max(0, queue.depth - chunk.jobs);
      queue.head++;
      queue.peakWaitSec = this.deadlineSec;
    }
    if (queue.depth <= 1e-9) queue.depth = 0;
    queue.peakDepth = Math.max(queue.peakDepth, queue.depth);
    if (queue.head > 256 && queue.head * 2 > queue.chunks.length) {
      queue.chunks = queue.chunks.slice(queue.head);
      queue.head = 0;
    }
  }

  private expire(queueId: string, chunk: Chunk, atSec: number): void {
    if (!(chunk.jobs > 0)) return;
    this.host.fail(queueId, 'deadline_missed', chunk.jobs * chunk.counted, atSec);
  }

  /** At the end of the run, jobs still queued fail if the workers, flat out, would reach them after their deadline. */
  finish(endSec: number): void {
    if (!Number.isFinite(this.deadlineSec)) return;
    for (const [id, queue] of this.queues) {
      let ahead = 0;
      for (let i = queue.head; i < queue.chunks.length; i++) {
        const chunk = queue.chunks[i]!;
        const doneAtSec = queue.drainCapacity > 0 ? endSec + (ahead + chunk.jobs) / queue.drainCapacity : Infinity;
        ahead += chunk.jobs;
        if (doneAtSec - chunk.atSec > this.deadlineSec) this.expire(id, chunk, endSec - TICK_SEC);
      }
    }
  }

  // ---------------------------------------------------------------- outcomes

  private appOutcomes(app: AppNode): void {
    const states = this.host.instances.get(app.spec.id)!;
    const dark = this.host.isDark(app.spec.id);
    app.outcomes = new Map();
    // The callee outcomes this caller sees through its settings, once per callee service.
    const calls = new Map<string, Outcome>();
    const callOutcome = (call: ServiceCall) => {
      const cached = calls.get(call.service);
      if (cached) return cached;
      const outcome = this.callOutcome(app, call);
      calls.set(call.service, outcome);
      return outcome;
    };
    for (const [service, work] of app.works) {
      const workOutcome = this.workOutcome(app, work, service, callOutcome);
      app.held.set(service, heldMs(workOutcome));
      const perInstance = states.map((state, index) => {
        if (dark) return failed(causeKey(app.spec.id, 'region_down'), 0);
        if (!state.up) return failed(causeKey(app.spec.id, 'instance_down'), CONNECT_FAIL_MS);
        const wait = waitMoments(app.ticks[index]!, this.timeoutSec);
        let outcome = seq(sure(wait.meanMs, wait.m2Ms2), workOutcome);
        outcome = failFirst(app.timedOut[index]!, causeKey(app.spec.id, 'timeout'), this.timeoutSec * 1000, outcome);
        outcome = failFirst(app.saturated[index]!, causeKey(app.spec.id, 'saturated'), 0, outcome);
        app.instanceOutcomes[index]!.set(service, outcome);
        return outcome;
      });
      const arrivals = app.arrivals.get(service);
      const total = arrivals ? arrivals.reduce((sum, rps) => sum + rps, 0) : 0;
      app.outcomes.set(
        service,
        mix(perInstance.map((outcome, index) => ({ weight: total > 0 ? arrivals![index]! / total : 1 / perInstance.length, outcome }))),
      );
    }
  }

  /** One call of `work` once it has a CPU: its own CPU and errors, then its calls. Records each step's success. */
  private workOutcome(app: AppNode, work: Work, path: string, callOutcome: (call: ServiceCall) => Outcome): Outcome {
    let own = sure(work.cpuMs, 2 * work.cpuMs * work.cpuMs);
    if (work.errorRate > 0) own = seq(own, failedPartly(work.errorRate, causeKey(app.spec.id, 'service_error'), 0));
    const steps = work.steps.map((step, i) => {
      const stepId = stepPath(path, i);
      let outcome: Outcome;
      if (step.kind === 'local') outcome = repeat(this.workOutcome(app, step.work, stepId, callOutcome), step.count);
      else if (step.kind === 'async') outcome = this.enqueueOutcome(app);
      else outcome = repeat(callOutcome(step.call), step.count);
      app.stepOk.set(stepId, outcome.ok);
      return outcome;
    });
    if (steps.length === 0) return own;
    return seq(own, work.parallel ? par(steps) : steps.reduce(seq));
  }

  private enqueueOutcome(app: AppNode): Outcome {
    const queue = app.queue;
    const time = HOP_LATENCY_MS + QUEUE.enqueueMs;
    if (!queue) return failed(causeKey(app.spec.id, 'queue_full'), 0);
    return seq(failedPartly(queue.refusedShare, causeKey(queue.spec.id, 'queue_full'), HOP_LATENCY_MS), sure(time));
  }

  /**
   * A call from `app` to another group, as the caller sees it: the callee's outcome plus the hop, cut short by the
   * caller's timeout, retried, served from the cache, or fallen back from. Records the attempts for next tick's load.
   */
  private callOutcome(app: AppNode, call: ServiceCall): Outcome {
    const { spec } = app;
    const target = app.targets.get(call.service);
    let attempt = target ? seq(sure(HOP_LATENCY_MS), this.outcomeAt(target, call.service)) : failed(causeKey(spec.id, 'no_healthy_backend'), 0);
    const timeout = spec.callTimeoutMs;
    if (timeout !== undefined && target) attempt = cutAt(attempt, timeout, causeKey(target, 'call_timeout'));
    const f = 1 - attempt.ok;
    const retries = spec.retries ?? 0;
    const tries = retryOutcome(f, retries, spec.retryBudget === true);
    app.attempts.set(call.service, { fail: f, retry: tries.retryChance });
    let outcome = attempt;
    if (retries > 0 && f > 0) {
      // Each failed try costs its time; a success after k failures took k failures' time first.
      const q = tries.retryChance;
      let successAfter = 0;
      let successWeight = 0;
      let reach = 1;
      for (let k = 0; k <= retries; k++) {
        successWeight += reach * (1 - f);
        successAfter += reach * (1 - f) * k;
        reach *= f * q;
      }
      const extra = successWeight > 0 ? (successAfter / successWeight) * attempt.failMean : 0;
      const fails = new Map<string, number>();
      addFails(fails, attempt.fails, tries.failChance / f);
      outcome = {
        ok: 1 - tries.failChance,
        fails,
        okMean: attempt.okMean + extra,
        okM2: attempt.okM2 + 2 * attempt.okMean * extra + extra * extra,
        failMean: attempt.failMean * tries.attempts,
      };
    }
    if (call.optional && spec.fallback) {
      // Served without it: a failure costs only the time to learn of it.
      outcome = { ok: 1, fails: new Map(), okMean: heldMs(outcome), okM2: outcome.ok * outcome.okM2 + (1 - outcome.ok) * outcome.failMean ** 2, failMean: 0 };
    }
    const cache = app.cache;
    if (cache && this.model.services.get(call.service)?.cacheable) {
      const wait = waitMoments(cache.tick, this.timeoutSec);
      const lookup = sure(HOP_LATENCY_MS + wait.meanMs, wait.m2Ms2);
      outcome = seq(lookup, mix([
        { weight: cache.hitRate, outcome: sure(0) },
        { weight: 1 - cache.hitRate, outcome },
      ]));
    }
    return outcome;
  }

  /** A load balancer's outcome: its instances' by the share each got, and what it lost. */
  private balancerOutcomes(lb: BalancerNode): void {
    lb.outcomes = new Map();
    for (const service of this.balancerRuns.get(lb.spec.id) ?? []) {
      const parts: { weight: number; outcome: Outcome }[] = lb.lost.map(({ key, share }) => ({ weight: share, outcome: failed(key, CONNECT_FAIL_MS) }));
      for (const { nodeId, index, weight } of lb.weights) {
        const outcome = this.apps.get(nodeId)!.instanceOutcomes[index]!.get(service);
        if (outcome) parts.push({ weight, outcome });
      }
      const total = parts.reduce((sum, part) => sum + part.weight, 0);
      const outcome = total > 0 ? mix(parts.map((part) => ({ weight: part.weight / total, outcome: part.outcome }))) : failed(causeKey(lb.spec.id, 'no_healthy_backend'), 0);
      lb.outcomes.set(service, seq(sure(LOAD_BALANCER.latencyMs + HOP_LATENCY_MS), outcome));
    }
  }

  // ---------------------------------------------------------------- probes

  /**
   * Walks one sampled request of class `index` from the node it entered at. Returns its latency (ms), or null if it
   * failed. The caller adds the user's round trip.
   */
  probe(index: number, entryId: string, rng: Rng): number | null {
    const c = this.model.classes[index]!;
    const gateway = this.gateways.get(entryId);
    if (!gateway) return this.probeEntry(entryId, c.entry, rng);
    if (rng() < (gateway.dropped?.share ?? 0) || rng() < (gateway.rateLimited[index] ?? 0)) return null;
    const target = gateway.routes.get(c.entry);
    if (!target) return null;
    const rest = this.probeEntry(target, c.entry, rng);
    return rest === null ? null : API_GATEWAY.latencyMs + HOP_LATENCY_MS + rest;
  }

  private probeEntry(nodeId: string, service: string, rng: Rng): number | null {
    const lb = this.balancers.get(nodeId);
    if (lb) {
      const lost = lb.lost.reduce((sum, part) => sum + part.share, 0);
      if (lb.weights.length === 0 || rng() < lost) return null;
      let u = rng() * lb.weights.reduce((sum, w) => sum + w.weight, 0);
      let target = lb.weights[lb.weights.length - 1]!;
      for (const w of lb.weights) {
        u -= w.weight;
        if (u < 0) {
          target = w;
          break;
        }
      }
      const rest = this.probeInstance(this.apps.get(target.nodeId)!, target.index, service, rng);
      return rest === null ? null : LOAD_BALANCER.latencyMs + HOP_LATENCY_MS + rest;
    }
    const app = this.apps.get(nodeId);
    if (!app) return null;
    return this.probeInstance(app, app.spec.instances > 1 ? Math.floor(rng() * app.spec.instances) : 0, service, rng);
  }

  private probeInstance(app: AppNode, index: number, service: string, rng: Rng): number | null {
    const tick = app.ticks[index]!;
    if (!tick.up || rng() < app.saturated[index]!) return null;
    const waitSec = probeWait(tick, rng, this.timeoutSec);
    if (waitSec === null) return null;
    const work = app.works.get(service);
    if (!work) return null;
    const rest = this.probeWork(app, work, rng);
    return rest === null ? null : waitSec * 1000 + rest;
  }

  private probeWork(app: AppNode, work: Work, rng: Rng): number | null {
    let ms = sampleExponential(rng, 1 / work.cpuMs);
    if (work.errorRate > 0 && rng() < work.errorRate) return null;
    let slowest = 0;
    for (const step of work.steps) {
      let stepMs = 0;
      const times = step.kind === 'async' ? 1 : step.count;
      for (let k = 0; k < times; k++) {
        const one =
          step.kind === 'local' ? this.probeWork(app, step.work, rng) : step.kind === 'async' ? this.probeEnqueue(app, rng) : this.probeCall(app, step.call, rng);
        if (one === null) return null;
        stepMs += one;
      }
      if (work.parallel) slowest = Math.max(slowest, stepMs);
      else ms += stepMs;
    }
    return ms + slowest;
  }

  private probeEnqueue(app: AppNode, rng: Rng): number | null {
    if (!app.queue || rng() < app.queue.refusedShare) return null;
    return HOP_LATENCY_MS + QUEUE.enqueueMs;
  }

  private probeCall(app: AppNode, call: ServiceCall, rng: Rng): number | null {
    const { spec } = app;
    let ms = 0;
    const cache = app.cache;
    if (cache && this.model.services.get(call.service)?.cacheable) {
      const wait = probeWait(cache.tick, rng, this.timeoutSec);
      if (wait === null) return null;
      ms += HOP_LATENCY_MS + wait * 1000;
      if (rng() < cache.hitRate) return ms;
    }
    const target = app.targets.get(call.service);
    if (!target) return null;
    const retries = spec.retries ?? 0;
    const retryChance = app.attempts.get(call.service)?.retry ?? 1;
    const timeout = spec.callTimeoutMs ?? Infinity;
    for (let k = 0; k <= retries; k++) {
      const one = this.probeEntry(target, call.service, rng);
      const attempt = one === null ? null : HOP_LATENCY_MS + one;
      if (attempt !== null && attempt <= timeout) return ms + attempt;
      ms += attempt === null ? Math.min(timeout, this.outcomeAt(target, call.service).failMean) : timeout;
      if (k < retries && rng() >= retryChance) break;
    }
    return call.optional && spec.fallback ? ms : null;
  }

  // ---------------------------------------------------------------- playback

  frame(nodeId: string): Omit<NodeFrame, 'failedRps'> | null {
    const lb = this.balancers.get(nodeId);
    if (lb) {
      return {
        arrivalRps: [...lb.arrivals.values()].reduce((sum, rps) => sum + rps, 0),
        instances: [],
        inRotation: this.host.isDark(nodeId) ? 0 : this.host.rotation(nodeId).length,
        ...(this.host.isDark(nodeId) ? { dark: true } : {}),
      };
    }
    const gateway = this.gateways.get(nodeId);
    if (gateway) {
      const arrivalRps = gateway.arrivals.reduce((sum, rps) => sum + rps, 0);
      const limited = gateway.arrivals.reduce((sum, rps, i) => sum + rps * (gateway.rateLimited[i] ?? 0), 0);
      return { arrivalRps, instances: [], rateLimitedRps: limited, ...(this.host.isDark(nodeId) ? { dark: true } : {}) };
    }
    const cache = this.caches.get(nodeId);
    if (cache) {
      return {
        arrivalRps: cache.lastLookupRps,
        instances: [{ up: true, utilization: cache.station.utilization, queued: cache.station.backlog }],
        readRps: cache.lastLookupRps,
        hitRate: cache.hitRate,
      };
    }
    const queue = this.queues.get(nodeId);
    if (queue) {
      const oldest = queue.chunks[queue.head];
      return {
        arrivalRps: queue.enqueueRps,
        instances: [{ up: true, utilization: queue.drainCapacity > 0 ? queue.drainRps / queue.drainCapacity : 0, queued: queue.depth }],
        queueDepth: queue.depth,
        maxQueueDepth: queue.maxDepth,
        oldestWaitSec: oldest ? Math.max(0, this.nowSec - oldest.atSec) : 0,
        ...(Number.isFinite(this.deadlineSec) ? { deadlineSec: this.deadlineSec } : {}),
        drainRps: queue.drainRps,
        workerRps: queue.drainCapacity,
      };
    }
    return null;
  }

  /** An app server's slots in use this tick, its busiest instance's, against the limit. */
  inFlight(nodeId: string): { inFlight: number; limit: number; saturatedShare: number } | null {
    const app = this.apps.get(nodeId);
    if (!app) return null;
    const busiest = app.inFlight.indexOf(Math.max(...app.inFlight));
    return { inFlight: app.inFlight[busiest] ?? 0, limit: inFlightLimit(app.spec, app.vcpu), saturatedShare: app.saturated[busiest] ?? 0 };
  }

  /** The share of the calls reaching an app server last tick that came from counted classes. */
  countedShare(nodeId: string): number {
    const app = this.apps.get(nodeId);
    if (!app) return 1;
    let total = 0;
    let counted = 0;
    for (const [service, arrivals] of app.arrivals) {
      total += arrivals.reduce((sum, rps) => sum + rps, 0);
      counted += app.counted.get(service)!.reduce((sum, rps) => sum + rps, 0);
    }
    return total > 0 ? counted / total : 1;
  }

  edges(): ReadonlyMap<string, EdgeFrame> {
    return this.edgeFlows;
  }

  summary(): ServiceSummary {
    const cacheHitRateSummary: Record<string, number> = {};
    for (const [id, cache] of this.caches) cacheHitRateSummary[id] = cache.servedLookups > 0 ? cache.servedHits / cache.servedLookups : 0;
    const peakQueueDepth: Record<string, number> = {};
    const peakQueueWaitSec: Record<string, number> = {};
    for (const [id, queue] of this.queues) {
      peakQueueDepth[id] = queue.peakDepth;
      peakQueueWaitSec[id] = queue.peakWaitSec;
    }
    return { classes: structuredClone(this.tallies), cacheHitRate: cacheHitRateSummary, peakQueueDepth, peakQueueWaitSec };
  }

  private addEdge(from: string, to: string, rps: number): void {
    const key = `${from}->${to}`;
    const edge = this.edgeFlows.get(key);
    if (edge) edge.rps += rps;
    else this.edgeFlows.set(key, { rps, writeRps: 0 });
  }
}

/**
 * An attempt cut short by the caller's timeout: of its successes, those slower than `timeoutMs` (judged by a shifted
 * exponential fitted to their mean and variance) fail at `key` after the timeout; failures take at most the timeout.
 */
function cutAt(attempt: Outcome, timeoutMs: number, key: string): Outcome {
  const fit = fitResponse(attempt.okMean, attempt.okM2 - attempt.okMean * attempt.okMean);
  const within = withinMoments(fit, timeoutMs);
  const keep = within?.probability ?? 0;
  const fails = new Map(attempt.fails);
  const late = attempt.ok * (1 - keep);
  if (late > 0) fails.set(key, (fails.get(key) ?? 0) + late);
  const ok = attempt.ok * keep;
  const earlyFail = 1 - attempt.ok;
  return {
    ok,
    fails,
    okMean: within?.meanMs ?? 0,
    okM2: within?.m2Ms2 ?? 0,
    failMean: earlyFail + late > 0 ? (earlyFail * Math.min(attempt.failMean, timeoutMs) + late * timeoutMs) / (earlyFail + late) : 0,
  };
}

/** The async calls a call of `work` makes, through its local calls. */
function asyncCalls(work: Work): ServiceCall[] {
  return work.steps.flatMap((step) => (step.kind === 'async' ? [step.call] : step.kind === 'local' ? asyncCalls(step.work) : []));
}

void pick;
