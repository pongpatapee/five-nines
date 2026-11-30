/**
 * What the cast reacts to, worked out from real level data and engine output. Pure and theme-independent: the game
 * decides *which* situation applies, a theme's script decides how its characters say it. So no theme can make a
 * character claim something the simulation didn't do.
 */
import {
  CLIENTS_ID,
  designCostUsdPerMonth,
  DNS,
  HEALTH_CHECK,
  levelNumbers,
  LOAD_BALANCER,
  nodeCostsUsdPerMonth,
  peakLoad,
  regionOf,
  type ApiGatewaySpec,
  type AppServerSpec,
  type Chapter,
  type ComponentKind,
  type Design,
  type DesignIssue,
  type DnsSpec,
  type FailureReason,
  type Grade,
  type Level,
  type LevelNumbers,
  type LoadBalancerSpec,
  type QueueSpec,
  type ReadReplicasSpec,
  type RegionId,
  type SimEvent,
  type SimulationResult,
  type TimelineFrame,
} from '@five-nines/sim';
import { nodeCopies } from '../components/registry.ts';
import type { GradedEvaluation } from '../engine/index.ts';
import type { GuideEntryId } from '../guide/guide.ts';
import type { LevelAccess } from '../progression/index.ts';
import type { CastScript } from './contract.ts';

/**
 * The level's stress, for the troublemaker's tease. Most specific first: the first scripted event (a crash, a cache
 * restart, a hot key), then the data the level checks for freshness (read-your-writes, then a staleness limit), then
 * a traffic spike, then a traffic surge.
 */
export type LevelStress =
  | { kind: 'crash'; atSec: number }
  | { kind: 'cacheRestart'; atSec: number }
  | { kind: 'hotKey'; atSec: number; label: string; share: number }
  | { kind: 'regionOutage'; atSec: number }
  /** A bug crashes everything running one service. */
  | { kind: 'serviceCrash'; atSec: number; service: string }
  /** One kind of request surges, `factor` times its usual rate. */
  | { kind: 'classSurge'; atSec: number; classLabel: string; factor: number }
  | { kind: 'readAfterWrite'; share: number }
  | { kind: 'staleness'; limitSec: number }
  | { kind: 'spike'; atSec: number; peakRps: number }
  | { kind: 'surge'; fromRps: number; toRps: number };

/** Null when the level has none of these (flat traffic, no events, no freshness rules). */
export function levelStress(level: Level): LevelStress | null {
  const event = level.events[0];
  switch (event?.kind) {
    case 'instanceFailure':
      return { kind: 'crash', atSec: event.atSec };
    case 'cacheRestart':
      return { kind: 'cacheRestart', atSec: event.atSec };
    case 'hotKey':
      return { kind: 'hotKey', atSec: event.atSec, label: event.label, share: event.share };
    case 'regionOutage':
      return { kind: 'regionOutage', atSec: event.atSec };
    case 'serviceCrash':
      return {
        kind: 'serviceCrash',
        atSec: event.atSec,
        service: level.workload.services?.find((service) => service.id === event.service)?.label ?? event.service,
      };
    case 'surge':
      return {
        kind: 'classSurge',
        atSec: event.atSec,
        classLabel: level.workload.classes?.find((c) => c.id === event.classId)?.label ?? event.classId,
        factor: event.factor,
      };
    case undefined:
      break;
  }
  const readAfterWrite = level.workload.data?.readAfterWrite;
  if (readAfterWrite) return { kind: 'readAfterWrite', share: readAfterWrite.share };
  const staleness = level.requirements.maxStalenessSec;
  if (staleness !== undefined) return { kind: 'staleness', limitSec: staleness };
  const traffic = level.workload.traffic;
  const rates = traffic.map((point) => point.rps);
  const start = rates[0] ?? 0;
  const peak = Math.max(0, ...rates);
  const end = rates[rates.length - 1] ?? 0;
  const spike = traffic.find((point) => point.rps === peak);
  if (spike && peak > end && spike.atSec > 0) return { kind: 'spike', atSec: spike.atSec, peakRps: peak };
  if (peak > start) return { kind: 'surge', fromRps: start, toRps: peak };
  return null;
}

/**
 * The boss's verdict on a graded run. A failed run is judged on its first failed check in the engine's order
 * (availability, latency, budget), so the boss always complains about the thing that actually went wrong.
 */
export type Verdict =
  | {
      kind: 'availability';
      availability: number;
      staleReads: boolean;
      /** Whether the root cause turned paying customers' orders away (refused, or never charged in time). */
      lostOrders: boolean;
    }
  | { kind: 'latency'; p99Ms: number | null; requiredMs: number }
  | { kind: 'budget'; costUsdPerMonth: number; budgetUsdPerMonth: number }
  | { kind: 'praise'; grade: Exclude<Grade, 'fail'> };

export function verdictFor(evaluation: Pick<GradedEvaluation, 'grade' | 'checks' | 'failedChecks' | 'simulation'>): Verdict {
  const { grade, checks } = evaluation;
  if (grade !== 'fail') return { kind: 'praise', grade };
  switch (evaluation.failedChecks[0]) {
    case 'latency':
      return { kind: 'latency', p99Ms: checks.latency.p99Ms, requiredMs: checks.latency.requiredMs };
    case 'budget':
      return {
        kind: 'budget',
        costUsdPerMonth: checks.budget.costUsdPerMonth,
        budgetUsdPerMonth: checks.budget.budgetUsdPerMonth,
      };
    default:
      return {
        kind: 'availability',
        availability: checks.availability.value,
        staleReads: evaluation.simulation.causes[0]?.reason === 'stale_read',
        lostOrders: ORDER_LOSSES.has(evaluation.simulation.causes[0]?.reason ?? 'overloaded'),
      };
  }
}

const ORDER_LOSSES: ReadonlySet<FailureReason> = new Set(['rate_limited', 'queue_full', 'deadline_missed']);

/** The design checks, as the mentor sees them. */
export interface CheckSummary {
  errors: number;
  warnings: number;
}

export function checkSummary(issues: readonly DesignIssue[]): CheckSummary {
  const errors = issues.filter((issue) => issue.severity === 'error').length;
  return { errors, warnings: issues.length - errors };
}

/**
 * How an event reads on the timeline and in the postmortem. The scripted events (a crashed instance, a restarted
 * cache, a hot key) are the troublemaker's doing; every other event (rotation changes, replica lag, a full queue) is
 * the system's, in the engine's words.
 */
export function eventCaption(event: SimEvent, script: CastScript): { text: string; byTroublemaker: boolean } {
  if (event.kind === 'instanceFailed' && event.instance !== undefined) {
    // A service crash (a bug in code every copy runs) carries its label; a lone instance failure doesn't.
    if (event.label !== undefined) return { text: script.troublemakerServiceCrash(event.nodeId, event.label), byTroublemaker: true };
    return { text: script.troublemakerCrash(event.nodeId, event.instance), byTroublemaker: true };
  }
  if (event.kind === 'cacheRestarted') {
    return { text: script.troublemakerCacheRestart(event.nodeId), byTroublemaker: true };
  }
  if (event.kind === 'hotKeyStarted' && event.label !== undefined) {
    return { text: script.troublemakerHotKey(event.label), byTroublemaker: true };
  }
  if (event.kind === 'regionDown' && event.region !== undefined) {
    return { text: script.troublemakerRegionOutage(event.region), byTroublemaker: true };
  }
  return { text: event.message, byTroublemaker: false };
}

/**
 * The events worth a line in a log: a service crash takes every instance running the code at once, and the engine logs
 * each; the log keeps the first per node, whose caption speaks for all of them.
 */
export function loggedEvents(events: readonly SimEvent[]): SimEvent[] {
  const seen = new Set<string>();
  return events.filter((event) => {
    if (event.kind !== 'instanceFailed' || event.label === undefined) return true;
    const key = `${event.atSec}|${event.nodeId}|${event.label}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A scripted event the troublemaker caused, pinned to the node it struck, for its note on the canvas. */
export type Strike =
  /** `bug`: the service crash that took it, as the level words it, when a bug rather than a lone failure did. */
  | { kind: 'crash'; nodeId: string; instance: number; atSec: number; bug?: string }
  | { kind: 'cacheRestart'; nodeId: string; atSec: number }
  | { kind: 'hotKey'; nodeId: string; label: string; atSec: number }
  | { kind: 'regionOutage'; nodeId: string; region: RegionId; atSec: number };

/** How long a strike's note stays pinned to its node during playback, in simulated seconds. */
export const STRIKE_NOTE_SEC = 12;

/**
 * The troublemaker's strikes still worth a note at `timeSec`: struck within the last `STRIKE_NOTE_SEC`, the latest
 * per node. A hot key concerns the whole data set rather than one node, so its note goes on the design's shards (or,
 * failing that, its database). A region outage goes on the dark region's first load balancer (or app server): `level`
 * says where unplaced machines run.
 */
export function recentStrikes(events: readonly SimEvent[], timeSec: number, design: Design, level?: Level): Strike[] {
  const byNode = new Map<string, Strike>();
  const dataNode = design.nodes.find((node) => node.kind === 'shards') ?? design.nodes.find((node) => node.kind === 'database');
  const regionEntry = (region: RegionId) => {
    const inRegion = design.nodes.filter((node) => level !== undefined && regionOf(node, level) === region);
    return inRegion.find((node) => node.kind === 'loadBalancer') ?? inRegion.find((node) => node.kind === 'appServer');
  };
  for (const event of events) {
    if (event.atSec > timeSec || timeSec - event.atSec > STRIKE_NOTE_SEC) continue;
    let strike: Strike | null = null;
    if (event.kind === 'instanceFailed' && event.instance !== undefined) {
      strike = { kind: 'crash', nodeId: event.nodeId, instance: event.instance, atSec: event.atSec, ...(event.label ? { bug: event.label } : {}) };
    } else if (event.kind === 'cacheRestarted') {
      strike = { kind: 'cacheRestart', nodeId: event.nodeId, atSec: event.atSec };
    } else if (event.kind === 'hotKeyStarted' && event.label !== undefined && dataNode) {
      strike = { kind: 'hotKey', nodeId: dataNode.id, label: event.label, atSec: event.atSec };
    } else if (event.kind === 'regionDown' && event.region !== undefined) {
      const entry = regionEntry(event.region);
      if (entry) strike = { kind: 'regionOutage', nodeId: entry.id, region: event.region, atSec: event.atSec };
    }
    if (strike) byNode.set(strike.nodeId, strike);
  }
  return [...byNode.values()];
}

/** The mentor's hint for a failure reason, or the sign-off when there's none. */
export function mentorHint(reason: FailureReason | null | undefined, script: CastScript): string {
  return reason ? script.mentorHints[reason] : script.mentorSignOff;
}

/** The troublemaker's tease for a level, or null when it has no stress to tease. */
export function troublemakerTease(level: Level, script: CastScript): string | null {
  const stress = levelStress(level);
  return stress ? script.troublemakerTease(stress) : null;
}

// ---------------------------------------------------------------------------- latency

/** The busiest machine in a second of the run: the up instance with the highest utilization, by node. */
export interface Busiest {
  nodeId: string;
  utilization: number;
}

/** Why p99 was where it was in one second of the run: the requirement, and the busiest machine then. */
export interface LatencySituation {
  atSec: number;
  p99Ms: number;
  requiredMs: number;
  /** Null when no machine was measurably busy (nothing to blame but the route itself). */
  busiest: Busiest | null;
}

/** Below this, a machine isn't busy enough to explain a latency problem. */
const NOTABLY_BUSY = 0.05;

export function busiestAt(frame: Pick<TimelineFrame, 'nodes'>): Busiest | null {
  let best: Busiest | null = null;
  for (const [nodeId, node] of Object.entries(frame.nodes)) {
    for (const instance of node.instances) {
      if (instance.up && (best === null || instance.utilization > best.utilization)) {
        best = { nodeId, utilization: instance.utilization };
      }
    }
  }
  return best && best.utilization >= NOTABLY_BUSY ? best : null;
}

/** The latency situation in one second of the run. Null when no request succeeded that second. */
export function latencyAt(frame: TimelineFrame, requiredMs: number): LatencySituation | null {
  if (frame.p99Ms === null) return null;
  return { atSec: frame.atSec, p99Ms: frame.p99Ms, requiredMs, busiest: busiestAt(frame) };
}

/** The second with the worst p99 in the run, and why. */
export function worstLatency(timeline: readonly TimelineFrame[], requiredMs: number): LatencySituation | null {
  let worst: TimelineFrame | null = null;
  for (const frame of timeline) {
    if (frame.p99Ms !== null && (worst === null || frame.p99Ms > worst.p99Ms!)) worst = frame;
  }
  return worst ? latencyAt(worst, requiredMs) : null;
}

/** p99 within this share of the limit counts as climbing towards it. */
export const LATENCY_WARNING_SHARE = 0.8;

/** Whether p99 is worth a word during playback: over the limit, or climbing close to it. */
export function latencyWorthNoting(situation: LatencySituation | null): situation is LatencySituation {
  return situation !== null && situation.p99Ms > situation.requiredMs * LATENCY_WARNING_SHARE;
}

// ---------------------------------------------------------------------------- failover

/** What happened around a crashed instance: when it died, when the load balancer noticed, and what it cost. */
export interface FailoverSituation {
  crashedAtSec: number;
  nodeId: string;
  instance: number;
  /** The load balancer in front of the instance; null when there is none. */
  balancerId: string | null;
  healthCheckIntervalSec: number | null;
  /** Failed checks in a row before an instance leaves rotation. */
  checksToRemove: number;
  /** When the balancer took the instance out of rotation, or null if it never did. */
  removedAtSec: number | null;
  /** Whether the balancer retries refused connections on another instance. */
  retries: boolean;
  /** Instances in rotation before the crash: the dead one got 1 in this many of the balancer's requests. */
  rotationSize: number;
  /** Requests that failed at the crashed instance's server, up to `asOfSec`. */
  lostRequests: number;
  /** `lostRequests` over all requests up to `asOfSec`. */
  lostShare: number;
  /** The moment this describes: the freeze-frame, or the end of the run. */
  asOfSec: number;
  /**
   * The bug that crashed it, as the level words it, when a service crash took every instance running that code
   * rather than one instance failing. A spare or a retry can't route around that.
   */
  bug: string | null;
  /** Whether this describes the whole run (the grade card) rather than a moment in it (the freeze-frame). */
  wholeRun: boolean;
}

/**
 * The run's first crash and the failover around it, counting losses up to `asOfSec` (default: the whole run). Null when
 * nothing crashed.
 */
export function failoverSituation(
  design: Design,
  simulation: Pick<SimulationResult, 'events' | 'causes' | 'timeline' | 'totalRequests'>,
  asOfSec?: number,
): FailoverSituation | null {
  const crash = simulation.events.find((event) => event.kind === 'instanceFailed');
  if (!crash || crash.instance === undefined) return null;
  const balancer = design.nodes.find(
    (node): node is LoadBalancerSpec =>
      node.kind === 'loadBalancer' && design.edges.some((edge) => edge.from === node.id && edge.to === crash.nodeId),
  );
  const removed = simulation.events.find(
    (event) =>
      event.kind === 'removedFromRotation' &&
      event.nodeId === crash.nodeId &&
      event.instance === crash.instance &&
      event.atSec >= crash.atSec,
  );
  const rotationSize = balancer
    ? design.edges
        .filter((edge) => edge.from === balancer.id)
        .reduce((sum, edge) => {
          const target = design.nodes.find((node) => node.id === edge.to);
          return sum + (target?.kind === 'appServer' ? target.instances : 0);
        }, 0)
    : 1;

  const end = simulation.timeline.length;
  const until = asOfSec === undefined ? end : Math.min(end, asOfSec);
  let lostRequests: number;
  let offered: number;
  // A service crash downs every instance at once: what is lost is also what found none left behind the balancer.
  const bug = crash.label !== undefined;
  if (asOfSec === undefined) {
    lostRequests = simulation.causes
      .filter(
        (cause) =>
          (cause.nodeId === crash.nodeId && cause.reason === 'instance_down') || (bug && cause.reason === 'no_healthy_backend'),
      )
      .reduce((sum, cause) => sum + cause.requests, 0);
    offered = simulation.totalRequests;
  } else {
    lostRequests = 0;
    offered = 0;
    for (const frame of simulation.timeline) {
      if (frame.atSec >= until) break;
      offered += frame.offeredRps;
      if (frame.atSec < Math.floor(crash.atSec)) continue;
      lostRequests += bug ? frame.failedRps : (frame.nodes[crash.nodeId]?.failedRps ?? 0);
    }
  }

  return {
    crashedAtSec: crash.atSec,
    nodeId: crash.nodeId,
    instance: crash.instance,
    balancerId: balancer?.id ?? null,
    healthCheckIntervalSec: balancer?.healthCheckIntervalSec ?? null,
    checksToRemove: HEALTH_CHECK.unhealthyThreshold,
    removedAtSec: removed?.atSec ?? null,
    retries: balancer?.retryOnConnectFailure ?? false,
    rotationSize,
    lostRequests,
    lostShare: offered > 0 ? lostRequests / offered : 0,
    asOfSec: asOfSec === undefined ? end : until,
    wholeRun: asOfSec === undefined,
    bug: crash.label ?? null,
  };
}

// ---------------------------------------------------------------------------- the hint ladder

/** What kind of failure a run had, for the mentor's hints. */
export type HintTopic =
  | 'overload'
  | 'crash'
  | 'stale'
  | 'rateLimit'
  | 'queueFull'
  | 'deadline'
  | 'regionDown'
  | 'throttled'
  | 'saturated'
  | 'serviceError'
  | 'callTimeout'
  | 'gatewayLimit'
  | 'latency'
  | 'budget';

export const HINT_TOPICS: readonly HintTopic[] = [
  'overload',
  'crash',
  'stale',
  'rateLimit',
  'queueFull',
  'deadline',
  'regionDown',
  'throttled',
  'saturated',
  'serviceError',
  'callTimeout',
  'gatewayLimit',
  'latency',
  'budget',
];

/** The rungs of the hint ladder, in the order the mentor offers them (docs/design.md, "Hints and iteration"). */
export const HINT_STEPS = ['where', 'why', 'concept', 'fix'] as const;
export type HintStep = (typeof HINT_STEPS)[number];

/** What went wrong in a failed run, with the numbers the mentor's hints quote. Derived from the first failed check. */
export type FailureStory =
  | {
      topic: 'overload';
      nodeId: string;
      kind: ComponentKind;
      firstAtSec: number;
      /** The node's highest utilization in the run, from the timeline. Null if it reported none. */
      peakUtilization: number | null;
      timeoutMs: number;
      /** Sharded databases: the shard that carried the most when things started failing, and its share. */
      hotShard: { index: number; share: number; count: number } | null;
      /** When the cache restarted, if that happened before things started failing. */
      cacheRestartAtSec: number | null;
    }
  | {
      topic: 'crash';
      nodeId: string;
      firstAtSec: number;
      /** True when the load balancer had nothing left in rotation at all. */
      noneLeft: boolean;
      failover: FailoverSituation | null;
    }
  | {
      topic: 'stale';
      nodeId: string;
      kind: ComponentKind;
      firstAtSec: number;
      /** Highest replication lag of the replicas that served the stale reads, if they were replicas. */
      peakLagSec: number | null;
      limitSec: number | null;
      /** Whether readers must see their own writes (read-after-write traffic). */
      readAfterWrite: boolean;
      /** The read-your-writes window on the design's replicas, 0 when off. */
      pinnedSec: number;
    }
  | {
      topic: 'rateLimit';
      nodeId: string;
      firstAtSec: number;
      /** The most calls a second the provider was sent, and its limit. */
      peakCallsRps: number;
      rateLimitRps: number;
    }
  | {
      topic: 'queueFull' | 'deadline';
      nodeId: string;
      firstAtSec: number;
      maxDepth: number;
      /** How long the longest-waiting order waited (capped at the deadline), and the deadline (null if none). */
      peakWaitSec: number;
      deadlineSec: number | null;
      /** What the workers could charge a second at most. */
      workerRps: number;
      workers: number;
    }
  | {
      topic: 'regionDown';
      /** Where the requests died: the dark region's entry. */
      nodeId: string;
      region: RegionId | null;
      firstAtSec: number;
      /** DNS in front, its check interval, and when it took the dark region out (null if it never did). */
      dns: { id: string; healthCheckIntervalSec: number; checksToRemove: number; removedAtSec: number | null; retries: boolean } | null;
      /** Requests lost to the dark region, over all requests. */
      lostShare: number;
    }
  | {
      topic: 'throttled';
      nodeId: string;
      firstAtSec: number;
      /** The most GETs a second the bucket was sent, and its limit. */
      peakGetsRps: number;
      limitRps: number;
      /** Whether a CDN was in front of it. */
      behindCdn: boolean;
    }
  | {
      /** An app server refused requests: its in-flight slots were all held by requests waiting on other services. */
      topic: 'saturated';
      nodeId: string;
      firstAtSec: number;
      /** The most requests in flight on its busiest instance, and its slots. */
      peakInFlight: number;
      slots: number;
      /** Its call timeout, or null when it waits as long as the callee takes. */
      callTimeoutMs: number | null;
    }
  | {
      /** A service's own failures reached the users: nothing retried them or did without. */
      topic: 'serviceError';
      nodeId: string;
      firstAtSec: number;
      /** Retries its callers make (the most of any caller), and whether one that can do without it falls back. */
      retries: number;
      lostShare: number;
    }
  | {
      /** Callers gave up on calls to a service after their call timeout. */
      topic: 'callTimeout';
      /** The service whose calls timed out. */
      nodeId: string;
      firstAtSec: number;
      /** The shortest timeout a caller set on it. */
      timeoutMs: number | null;
      lostShare: number;
    }
  | {
      /** The gateway turned requests away at a rate limit, and they counted. */
      topic: 'gatewayLimit';
      nodeId: string;
      firstAtSec: number;
      limits: readonly { classId: string; rps: number }[];
      lostShare: number;
    }
  | {
      topic: 'latency';
      p99Ms: number | null;
      requiredMs: number;
      worst: LatencySituation | null;
      /** In a level with regions: the users with the worst p99, and that p99. Null elsewhere. */
      slowestArea: { area: RegionId; p99Ms: number } | null;
    }
  | {
      topic: 'budget';
      costUsdPerMonth: number;
      budgetUsdPerMonth: number;
      /** The most expensive component in the design. */
      priciest: { nodeId: string; usdPerMonth: number } | null;
    };

/** The story of a failed run, or null when it passed. */
export function failureStory(level: Level, design: Design, evaluation: GradedEvaluation): FailureStory | null {
  if (evaluation.grade !== 'fail') return null;
  const { checks, simulation } = evaluation;
  switch (evaluation.failedChecks[0]) {
    case 'latency':
      return {
        topic: 'latency',
        p99Ms: checks.latency.p99Ms,
        requiredMs: checks.latency.requiredMs,
        worst: worstLatency(simulation.timeline, checks.latency.requiredMs),
        slowestArea: slowestArea(simulation),
      };
    case 'budget': {
      const costs = nodeCostsUsdPerMonth(design, level);
      const priciest = design.nodes
        .map((node) => ({ nodeId: node.id, usdPerMonth: costs[node.id] ?? 0 }))
        .reduce<{ nodeId: string; usdPerMonth: number } | null>((best, n) => (best && best.usdPerMonth >= n.usdPerMonth ? best : n), null);
      return {
        topic: 'budget',
        costUsdPerMonth: checks.budget.costUsdPerMonth,
        budgetUsdPerMonth: checks.budget.budgetUsdPerMonth,
        priciest,
      };
    }
    default:
      break;
  }

  const cause = simulation.causes[0];
  const kindOf = (id: string): ComponentKind => design.nodes.find((node) => node.id === id)?.kind ?? 'appServer';
  if (!cause) {
    // Availability failed without a recorded cause can't happen; fall back to latency so the ladder still helps.
    return { topic: 'latency', p99Ms: checks.latency.p99Ms, requiredMs: checks.latency.requiredMs, worst: null, slowestArea: null };
  }
  switch (cause.reason) {
    case 'region_down': {
      const down = simulation.events.find((event) => event.kind === 'regionDown');
      const dns = design.nodes.find((node): node is DnsSpec => node.kind === 'dns');
      const removed = simulation.events.find(
        (event) => event.kind === 'removedFromRotation' && event.balancerId === dns?.id && event.region === down?.region,
      );
      const lost = simulation.causes.filter((c) => c.reason === 'region_down').reduce((sum, c) => sum + c.requests, 0);
      return {
        topic: 'regionDown',
        nodeId: cause.nodeId,
        region: down?.region ?? null,
        firstAtSec: cause.firstAtSec,
        dns: dns
          ? {
              id: dns.id,
              healthCheckIntervalSec: dns.healthCheckIntervalSec,
              checksToRemove: DNS.failureThreshold,
              removedAtSec: removed?.atSec ?? null,
              retries: dns.retryOtherRegion,
            }
          : null,
        lostShare: simulation.totalRequests > 0 ? lost / simulation.totalRequests : 0,
      };
    }
    case 'throttled': {
      let peakGetsRps = 0;
      for (const frame of simulation.timeline) peakGetsRps = Math.max(peakGetsRps, frame.nodes[cause.nodeId]?.arrivalRps ?? 0);
      return {
        topic: 'throttled',
        nodeId: cause.nodeId,
        firstAtSec: cause.firstAtSec,
        peakGetsRps,
        limitRps: simulation.timeline.find((frame) => frame.nodes[cause.nodeId]?.rateLimitRps)?.nodes[cause.nodeId]?.rateLimitRps ?? 0,
        behindCdn: design.nodes.some((node) => node.kind === 'cdn'),
      };
    }
    case 'instance_down':
    case 'no_healthy_backend':
      return {
        topic: 'crash',
        nodeId: cause.nodeId,
        firstAtSec: cause.firstAtSec,
        noneLeft: cause.reason === 'no_healthy_backend',
        failover: failoverSituation(design, simulation),
      };
    case 'stale_read': {
      const replicas = design.nodes.find((node): node is ReadReplicasSpec => node.kind === 'readReplicas');
      return {
        topic: 'stale',
        nodeId: cause.nodeId,
        kind: kindOf(cause.nodeId),
        firstAtSec: cause.firstAtSec,
        peakLagSec: simulation.dataTier.peakReplicationLagSec[cause.nodeId] ?? null,
        limitSec: level.requirements.maxStalenessSec ?? null,
        readAfterWrite: level.workload.data?.readAfterWrite !== undefined,
        pinnedSec: replicas?.readYourWritesSec ?? 0,
      };
    }
    case 'timeout':
    case 'overloaded': {
      const restart = simulation.events.find((event) => event.kind === 'cacheRestarted' && event.atSec <= cause.firstAtSec);
      return {
        topic: 'overload',
        nodeId: cause.nodeId,
        kind: kindOf(cause.nodeId),
        firstAtSec: cause.firstAtSec,
        peakUtilization: peakUtilization(simulation.timeline, cause.nodeId, design),
        timeoutMs: level.workload.timeoutMs,
        hotShard: hotShardAt(simulation.timeline, cause.nodeId, cause.firstAtSec),
        cacheRestartAtSec: restart?.atSec ?? null,
      };
    }
    case 'saturated': {
      let peakInFlight = 0;
      let slots = 0;
      for (const frame of simulation.timeline) {
        const node = frame.nodes[cause.nodeId];
        if (!node?.inFlight) continue;
        if (node.inFlight >= peakInFlight) {
          peakInFlight = node.inFlight;
          slots = node.inFlightLimit ?? slots;
        }
      }
      const spec = design.nodes.find((node): node is AppServerSpec => node.id === cause.nodeId && node.kind === 'appServer');
      return { topic: 'saturated', nodeId: cause.nodeId, firstAtSec: cause.firstAtSec, peakInFlight, slots, callTimeoutMs: spec?.callTimeoutMs ?? null };
    }
    case 'service_error': {
      const callers = callersOf(design, cause.nodeId);
      return {
        topic: 'serviceError',
        nodeId: cause.nodeId,
        firstAtSec: cause.firstAtSec,
        retries: Math.max(0, ...callers.map((caller) => caller.retries ?? 0)),
        lostShare: lostShare(simulation, 'service_error'),
      };
    }
    case 'call_timeout': {
      const timeouts = callersOf(design, cause.nodeId).flatMap((caller) => (caller.callTimeoutMs === undefined ? [] : [caller.callTimeoutMs]));
      return {
        topic: 'callTimeout',
        nodeId: cause.nodeId,
        firstAtSec: cause.firstAtSec,
        timeoutMs: timeouts.length > 0 ? Math.min(...timeouts) : null,
        lostShare: lostShare(simulation, 'call_timeout'),
      };
    }
    case 'rate_limited': {
      const gateway = design.nodes.find((node): node is ApiGatewaySpec => node.id === cause.nodeId && node.kind === 'apiGateway');
      if (gateway) {
        return {
          topic: 'gatewayLimit',
          nodeId: cause.nodeId,
          firstAtSec: cause.firstAtSec,
          limits: Object.entries(gateway.rateLimits ?? {}).map(([classId, rps]) => ({ classId, rps })),
          lostShare: lostShare(simulation, 'rate_limited'),
        };
      }
      let peakCallsRps = 0;
      for (const frame of simulation.timeline) peakCallsRps = Math.max(peakCallsRps, frame.nodes[cause.nodeId]?.arrivalRps ?? 0);
      return {
        topic: 'rateLimit',
        nodeId: cause.nodeId,
        firstAtSec: cause.firstAtSec,
        peakCallsRps,
        rateLimitRps: level.workload.payments?.rateLimitRps ?? 0,
      };
    }
    case 'queue_full':
    case 'deadline_missed': {
      const queue = design.nodes.find((node): node is QueueSpec => node.id === cause.nodeId && node.kind === 'queue');
      const frame = simulation.timeline.find((f) => f.nodes[cause.nodeId]?.maxQueueDepth !== undefined)?.nodes[cause.nodeId];
      return {
        topic: cause.reason === 'queue_full' ? 'queueFull' : 'deadline',
        nodeId: cause.nodeId,
        firstAtSec: cause.firstAtSec,
        maxDepth: frame?.maxQueueDepth ?? 0,
        peakWaitSec: simulation.payments.peakQueueWaitSec[cause.nodeId] ?? 0,
        deadlineSec: level.requirements.processWithinSec ?? null,
        workerRps: frame?.workerRps ?? 0,
        workers: queue?.workers ?? 0,
      };
    }
  }
}

/** The app servers that call `nodeId`'s services: connected to it, or to a load balancer in front of it. */
function callersOf(design: Design, nodeId: string): AppServerSpec[] {
  const fronts = new Set([nodeId, ...design.edges.filter((edge) => edge.to === nodeId).map((edge) => edge.from)]);
  const callerIds = new Set(design.edges.filter((edge) => fronts.has(edge.to)).map((edge) => edge.from));
  return design.nodes.filter((node): node is AppServerSpec => node.kind === 'appServer' && node.id !== nodeId && callerIds.has(node.id));
}

/** Requests that failed for one reason, over all requests. */
function lostShare(simulation: SimulationResult, reason: FailureReason): number {
  const lost = simulation.causes.filter((c) => c.reason === reason).reduce((sum, c) => sum + c.requests, 0);
  return simulation.totalRequests > 0 ? lost / simulation.totalRequests : 0;
}

/** The area whose users had the worst p99, in a level with regions. */
function slowestArea(simulation: Pick<SimulationResult, 'latency'>): { area: RegionId; p99Ms: number } | null {
  let worst: { area: RegionId; p99Ms: number } | null = null;
  for (const [area, p99Ms] of Object.entries(simulation.latency.p99MsByArea) as [RegionId, number | null][]) {
    if (p99Ms !== null && (worst === null || p99Ms > worst.p99Ms)) worst = { area, p99Ms };
  }
  return worst;
}

/** A sharded database's busiest shard in the second things started failing, if it carried clearly more than its share. */
function hotShardAt(
  timeline: readonly TimelineFrame[],
  nodeId: string,
  atSec: number,
): { index: number; share: number; count: number } | null {
  const shares = timeline[Math.min(timeline.length - 1, Math.max(0, Math.floor(atSec)))]?.nodes[nodeId]?.shardShares ?? [];
  const hottest = hottestShard(shares);
  return hottest?.hot ? { index: hottest.index, share: hottest.share, count: shares.length } : null;
}

/** A shard carrying this many times an even split counts as hot. */
const HOT_SHARD_FACTOR = 1.25;

/** The shard with the largest share, and whether it is hot: carrying clearly more than an even split. */
export function hottestShard(shares: readonly number[]): { index: number; share: number; hot: boolean } | null {
  if (shares.length === 0) return null;
  let index = 0;
  for (let k = 1; k < shares.length; k++) if (shares[k]! > shares[index]!) index = k;
  const share = shares[index]!;
  return { index, share, hot: share >= HOT_SHARD_FACTOR / shares.length };
}

/** A node's highest utilization over the run: its busiest machine, or a load balancer's share of its limit. */
function peakUtilization(timeline: readonly TimelineFrame[], nodeId: string, design: Design): number | null {
  const isBalancer = design.nodes.some((node) => node.id === nodeId && node.kind === 'loadBalancer');
  let peak: number | null = null;
  for (const frame of timeline) {
    const node = frame.nodes[nodeId];
    if (!node) continue;
    const values = isBalancer
      ? [node.arrivalRps / LOAD_BALANCER.maxRps]
      : node.instances.filter((instance) => instance.up).map((instance) => instance.utilization);
    for (const value of values) peak = peak === null ? value : Math.max(peak, value);
  }
  return peak;
}

/** One rung of the ladder, worded. */
export interface HintRung {
  step: HintStep;
  text: string;
}

export interface HintLadder {
  /** `level`: before any failed run, about the level's main trap. `run`: about what went wrong in a failed run. */
  kind: 'level' | 'run';
  topic: HintTopic;
  rungs: readonly HintRung[];
  /** The field-guide entry that explains the idea, or null when none does. */
  guide: GuideEntryId | null;
}

/** The mentor's four hints for a failed run, in order: where it broke, why, the concept, the fix. */
export function hintLadder(level: Level, story: FailureStory, script: CastScript): HintLadder {
  const words = script.mentorLadder;
  return {
    kind: 'run',
    topic: story.topic,
    rungs: [
      { step: 'where', text: words.where(story) },
      { step: 'why', text: words.why(story) },
      { step: 'concept', text: words.concept(level.id, story.topic) },
      { step: 'fix', text: words.fix(level.id, story.topic) },
    ],
    guide: storyGuideEntry(story),
  };
}

function storyGuideEntry(story: FailureStory): GuideEntryId | null {
  switch (story.topic) {
    case 'overload':
    case 'stale':
      return story.kind;
    case 'crash':
      return 'loadBalancer';
    case 'rateLimit':
    case 'queueFull':
    case 'deadline':
      return 'queue';
    case 'regionDown':
      return 'dns';
    case 'throttled':
      return 'cdn';
    case 'saturated':
    case 'callTimeout':
      return 'callTimeouts';
    case 'serviceError':
      return 'retries';
    case 'gatewayLimit':
      return 'apiGateway';
    case 'latency':
      return story.slowestArea ? 'distance' : 'p99';
    case 'budget':
      return null;
  }
}

/**
 * Each level's main trap: the kind of failure a first design most likely runs into, and the field-guide entry for
 * the idea that avoids it. The hints before any failed run are about this (docs/design.md, "Hints and iteration").
 */
export const LEVEL_TRAPS: Readonly<Record<string, { topic: HintTopic; guide: GuideEntryId }>> = {
  '01-hello-traffic': { topic: 'overload', guide: 'appServer' },
  '02-scale-out': { topic: 'overload', guide: 'loadBalancer' },
  '03-pull-the-plug': { topic: 'crash', guide: 'loadBalancer' },
  '11-everything-links': { topic: 'overload', guide: 'database' },
  '04-read-all-about-it': { topic: 'overload', guide: 'cache' },
  '05-cache-miss': { topic: 'overload', guide: 'readReplicas' },
  '06-bank-balance': { topic: 'stale', guide: 'readReplicas' },
  '07-the-write-wall': { topic: 'overload', guide: 'shards' },
  '08-thundering-herd': { topic: 'overload', guide: 'cache' },
  '09-stale-prices': { topic: 'stale', guide: 'cache' },
  '10-flash-sale': { topic: 'rateLimit', guide: 'queue' },
  '12-around-the-world': { topic: 'latency', guide: 'cdn' },
  '13-closer-to-home': { topic: 'latency', guide: 'dns' },
  '14-lights-out': { topic: 'regionDown', guide: 'dns' },
  '15-everything-tube': { topic: 'throttled', guide: 'cdn' },
  '16-the-monolith': { topic: 'crash', guide: 'services' },
  '17-many-doors': { topic: 'overload', guide: 'services' },
  '18-chatty-services': { topic: 'latency', guide: 'services' },
  '19-everything-app': { topic: 'crash', guide: 'services' },
  '20-slow-lane': { topic: 'saturated', guide: 'callTimeouts' },
  '21-single-sign-on': { topic: 'crash', guide: 'apiGateway' },
  '22-fan-out': { topic: 'latency', guide: 'fanOut' },
  '23-retry-storm': { topic: 'serviceError', guide: 'retries' },
  '24-everything-feed': { topic: 'saturated', guide: 'callTimeouts' },
  '25-rate-limited': { topic: 'overload', guide: 'apiGateway' },
  '26-hot-profiles': { topic: 'saturated', guide: 'cache' },
  '27-background-jobs': { topic: 'deadline', guide: 'queue' },
  '28-everything-api': { topic: 'overload', guide: 'apiGateway' },
};

/** A level's main trap, with the numbers the mentor's hints quote. */
export interface LevelTrap {
  levelId: string;
  topic: HintTopic;
  numbers: LevelNumbers;
  stress: LevelStress | null;
}

export function levelTrap(level: Level): LevelTrap | null {
  const trap = LEVEL_TRAPS[level.id];
  return trap ? { levelId: level.id, topic: trap.topic, numbers: levelNumbers(level), stress: levelStress(level) } : null;
}

/** The mentor's four hints before any failed run: where to look, why it's hard, the concept, the fix. */
export function levelHintLadder(level: Level, script: CastScript): HintLadder | null {
  const trap = levelTrap(level);
  if (!trap) return null;
  const words = script.mentorLadder;
  return {
    kind: 'level',
    topic: trap.topic,
    rungs: [
      { step: 'where', text: words.beforeRun.where(trap) },
      { step: 'why', text: words.beforeRun.why(trap) },
      { step: 'concept', text: words.concept(level.id, trap.topic) },
      { step: 'fix', text: words.fix(level.id, trap.topic) },
    ],
    guide: LEVEL_TRAPS[level.id]!.guide,
  };
}

/**
 * Money left under the budget: the second score (docs/ideas.md, "Cost as a second score"). Null when the design went
 * over budget (the boss's verdict already covers that).
 */
export interface SavingsSituation {
  savedUsdPerMonth: number;
  costUsdPerMonth: number;
  budgetUsdPerMonth: number;
  /** Saved ÷ budget, 0…1. */
  share: number;
  grade: Grade;
}

export function savingsSituation(evaluation: Pick<GradedEvaluation, 'grade' | 'checks'>): SavingsSituation | null {
  const { costUsdPerMonth, budgetUsdPerMonth, ok } = evaluation.checks.budget;
  if (!ok || budgetUsdPerMonth <= 0) return null;
  const savedUsdPerMonth = budgetUsdPerMonth - costUsdPerMonth;
  return { savedUsdPerMonth, costUsdPerMonth, budgetUsdPerMonth, share: savedUsdPerMonth / budgetUsdPerMonth, grade: evaluation.grade };
}

// ---------------------------------------------------------------------------- design trade-offs

/** One part of a design, as the trade-off line counts it: "6 medium app servers". */
export interface DesignPart {
  kind: ComponentKind;
  /** The size option, where the kind has one. */
  size: string | null;
  /** Machines it stands for (`nodeCopies`); a replicated cache counts once, with `replicated` among its options. */
  count: number;
  /** The switches that change how it behaves, where it has them. */
  options: readonly DesignOption[];
  /** Where it runs, in a level that offers more than one region. Null elsewhere, and for global parts. */
  region: RegionId | null;
  /** A CDN's edge expiry. Null for every other kind. */
  ttlSec: number | null;
  /** In a level with services: the services an app server group runs, by label. Empty elsewhere. */
  services: readonly string[];
  /** An app server's call settings, when it sets any: how it calls other services. Null otherwise. */
  calls: DesignCalls | null;
  /** A queue's workers. Null for every other kind. */
  workers: number | null;
  /** An API gateway's rate limits, by request class label. Empty for every other kind. */
  rateLimits: readonly { label: string; rps: number }[];
}

/** How an app server group calls other services. */
export interface DesignCalls {
  timeoutMs: number | null;
  retries: number;
  retryBudget: boolean;
  fallback: boolean;
}

/** A design choice beyond size and count. */
export type DesignOption =
  | 'replicated'
  | 'coalescing'
  | 'invalidates'
  | 'readYourWrites'
  | 'regionRetries'
  | 'fastChecks'
  /** An API gateway checks tokens itself. */
  | 'tokenChecks';

function designOptions(node: Design['nodes'][number]): DesignOption[] {
  if (node.kind === 'dns') {
    const options: DesignOption[] = [];
    if (node.retryOtherRegion) options.push('regionRetries');
    if (node.healthCheckIntervalSec === 10) options.push('fastChecks');
    return options;
  }
  if (node.kind === 'cache') {
    return [
      ...(node.replicated ? (['replicated'] as const) : []),
      ...(node.coalesceMisses ? (['coalescing'] as const) : []),
      ...(node.invalidateOnWrite ? (['invalidates'] as const) : []),
    ];
  }
  if (node.kind === 'readReplicas' && (node.readYourWritesSec ?? 0) > 0) return ['readYourWrites'];
  if (node.kind === 'apiGateway' && node.tokenChecks) return ['tokenChecks'];
  return [];
}

function designCalls(node: Design['nodes'][number]): DesignCalls | null {
  if (node.kind !== 'appServer') return null;
  const calls = {
    timeoutMs: node.callTimeoutMs ?? null,
    retries: node.retries ?? 0,
    retryBudget: (node.retries ?? 0) > 0 && node.retryBudget === true,
    fallback: node.fallback === true,
  };
  return calls.timeoutMs === null && calls.retries === 0 && !calls.fallback ? null : calls;
}

/** A design boiled down to the choices it made, for comparing it with others. */
export interface DesignSketch {
  /** The parts, in design order, the load balancer left out (it shows as `retries`). */
  parts: readonly DesignPart[];
  /** Whether it has a load balancer. */
  balanced: boolean;
  /** Whether its load balancer retries refused connections. */
  retries: boolean;
  /**
   * In a level with a crash: whether its app servers still keep up (at most 100% busy at the peak) after losing the
   * busiest one, worked out on paper (`peakLoad`). In a level with a region outage, the same after losing the busiest
   * region. Always false in a level with neither.
   */
  spare: boolean;
  costUsdPerMonth: number;
}

export function designSketch(level: Level, design: Design): DesignSketch {
  const balancers = design.nodes.filter((node): node is LoadBalancerSpec => node.kind === 'loadBalancer');
  const load = peakLoad(level, design);
  const after = load.afterCrash ?? load.afterRegionOutage?.nodes ?? null;
  const appServers = design.nodes.filter((node) => node.kind === 'appServer');
  const spare =
    after !== null &&
    appServers.length > 0 &&
    appServers.every((node) => {
      const reading = after[node.id];
      return reading === undefined || reading.utilization <= 1;
    });
  const placed = (level.workload.regions?.offered.length ?? 0) > 1;
  const serviceLabel = (id: string) => level.workload.services?.find((service) => service.id === id)?.label ?? id;
  const classLabel = (id: string) => level.workload.classes?.find((c) => c.id === id)?.label ?? id;
  return {
    parts: design.nodes
      .filter((node) => node.id !== CLIENTS_ID && node.kind !== 'loadBalancer')
      .map((node) => ({
        kind: node.kind,
        size: 'size' in node && typeof node.size === 'string' ? node.size : null,
        count: node.kind === 'cache' ? 1 : nodeCopies(node),
        options: designOptions(node),
        region: placed ? regionOf(node, level) : null,
        ttlSec: node.kind === 'cdn' ? node.ttlSec : null,
        services: node.kind === 'appServer' ? (node.services ?? []).map(serviceLabel) : [],
        calls: designCalls(node),
        workers: node.kind === 'queue' ? node.workers : null,
        rateLimits:
          node.kind === 'apiGateway'
            ? Object.entries(node.rateLimits ?? {}).map(([id, rps]) => ({ label: classLabel(id), rps }))
            : [],
      })),
    balanced: balancers.length > 0,
    retries: balancers.some((node) => node.retryOnConnectFailure === true),
    spare,
    costUsdPerMonth: designCostUsdPerMonth(design, level),
  };
}

/** Two sketches make the same choices: the same parts, sizes and counts, the same flags. Cost follows from those. */
function sameChoices(a: DesignSketch, b: DesignSketch): boolean {
  const key = (s: DesignSketch) =>
    JSON.stringify([
      s.parts.map((p) => JSON.stringify([p.kind, p.size, p.count, p.region, p.ttlSec, p.options, p.services, p.calls, p.workers, p.rateLimits])).sort(),
      s.balanced,
      s.retries,
      s.spare,
    ]);
  return key(a) === key(b);
}

/**
 * The player's passing design beside the level's reference solutions: what they chose and what it cost, and the other
 * designs that also pass. Only after a pass, so it never spoils a level still to solve.
 */
export interface DesignComparison {
  yours: DesignSketch;
  /** Whether the player's design makes the same choices as one of the references. */
  matchesReference: boolean;
  /** The references that choose differently, cheapest first. */
  others: readonly DesignSketch[];
}

export function designComparison(
  level: Level,
  design: Design,
  evaluation: Pick<GradedEvaluation, 'grade'>,
): DesignComparison | null {
  if (evaluation.grade === 'fail') return null;
  const yours = designSketch(level, design);
  const references = level.solutions.map((solution) => designSketch(level, solution.design));
  return {
    yours,
    matchesReference: references.some((reference) => sameChoices(reference, yours)),
    others: references
      .filter((reference) => !sameChoices(reference, yours))
      .sort((a, b) => a.costUsdPerMonth - b.costUsdPerMonth),
  };
}

/** Why a level is closed, with what the cast needs to say it. */
export type LockSituation =
  | { kind: 'previousLevel'; levelNumber: number; title: string }
  | { kind: 'chapter'; chapterNumber: number; chapterTitle: string; needed: number; have: number };

/** Null for an open level. */
export function lockSituation(
  access: LevelAccess,
  levels: readonly Pick<Level, 'id' | 'title'>[],
  chapters: readonly Chapter[],
): LockSituation | null {
  switch (access.kind) {
    case 'open':
      return null;
    case 'previousLevel': {
      const index = levels.findIndex((level) => level.id === access.levelId);
      return { kind: 'previousLevel', levelNumber: index + 1, title: levels[index]?.title ?? access.levelId };
    }
    case 'chapter': {
      const index = chapters.findIndex((chapter) => chapter.id === access.chapterId);
      return {
        kind: 'chapter',
        chapterNumber: index + 1,
        chapterTitle: chapters[index]?.title ?? access.chapterId,
        needed: access.needed,
        have: access.have,
      };
    }
  }
}
