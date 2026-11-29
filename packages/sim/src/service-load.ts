/**
 * Peak load of the app tier in a level with services (`peakLoad`): what a napkin gets from the services' CPU and calls,
 * in steady state and without failures or retries. It follows the engine's routing (`service-tier.ts`):
 *
 * - Each class's requests enter at its entry service: through the API gateway (capped by its rate limit), or at the
 *   load balancer or app server the clients (or DNS) send them to.
 * - A load balancer splits each service's calls evenly over the instances in rotation that run it.
 * - An instance's load is calls a second; its capacity is vCPUs ÷ the CPU of its mix of calls (in-process calls to
 *   services it also runs count in that CPU). Each call it serves makes the calls its service makes to other groups.
 * - A cache beside a caller takes its calls to the cacheable service; its misses go on. Its hit rate is the best it
 *   reaches in the run, as for a data cache.
 * - A queue takes a caller's async calls; its workers run the called service at `QUEUE.workerVcpu` each. Its reading is
 *   the part of the deadline (or of its room) the backlog uses, worked out over the run's traffic.
 * - Requests in flight per instance: calls a second × the time each holds a slot (its CPU, plus the response time of
 *   every remote call it waits for, each callee unqueued). Shown against the slots the instance has.
 *
 * Surges are left out: the reading is the level's ordinary peak.
 */
import { API_GATEWAY, APP_SERVER_SIZES, CACHE, CACHE_SIZES, CLIENTS_ID, HOP_LATENCY_MS, LOAD_BALANCER, QUEUE, QUEUE_SIZES } from './catalog.ts';
import { cacheCapacityKeys, cacheHitRate, ZipfKeys } from './data-model.ts';
import { topologicalOrder } from './graph.ts';
import { interpolate } from './math.ts';
import type { NodeLoad } from './peak-load.ts';
import type { Design, Level, NodeSpec } from './schema.ts';
import { inFlightLimit, localCpuMs, outgoingCalls, workOf, type ServiceModel, type Work } from './services.ts';

export interface ServiceLoadOptions {
  /** Whether an instance is out (crashed, or dark). */
  isDown(nodeId: string, index: number): boolean;
  /** Whether a node is in a dark region. */
  isDark(node: NodeSpec): boolean;
  /** Where the clients' (or DNS's) requests enter, with the share each takes. */
  entries: readonly { node: NodeSpec; share: number }[];
  /** Requests in the run ÷ the peak rate: how many seconds of peak the run is worth (for caches). */
  runSeconds: number;
}

/** The services a node takes calls for: an app server's, or those of a load balancer's app servers. */
function servesOf(node: NodeSpec, children: ReadonlyMap<string, NodeSpec[]>): Set<string> {
  if (node.kind === 'appServer') return new Set(node.services ?? []);
  if (node.kind === 'loadBalancer') return new Set((children.get(node.id) ?? []).flatMap((child) => (child.kind === 'appServer' ? (child.services ?? []) : [])));
  return new Set();
}

/** Writes the loads of the app tier (gateways, load balancers, app servers, caches, queues) into `result`. */
export function serviceLoads(
  level: Level,
  model: ServiceModel,
  design: Design,
  peak: number,
  dynamicPeak: number,
  options: ServiceLoadOptions,
  result: Record<string, NodeLoad>,
): void {
  const byId = new Map(design.nodes.map((node) => [node.id, node]));
  const children = new Map<string, NodeSpec[]>();
  const internal = design.edges.filter((edge) => edge.from !== CLIENTS_ID && edge.from !== edge.to && byId.has(edge.from) && byId.has(edge.to));
  for (const { from, to } of internal) children.set(from, [...(children.get(from) ?? []), byId.get(to)!]);
  const order = topologicalOrder([...byId.keys()], internal) ?? [...byId.keys()];
  const skipAuthorizers = design.nodes.some((node) => node.kind === 'apiGateway' && node.tokenChecks === true);

  /** Calls a second per node (load balancers) or per instance (app servers), by service. */
  const arrivals = new Map<string, Map<string, number[]>>();
  const arrive = (nodeId: string, service: string, slots: number, index: number, rps: number) => {
    const byService = arrivals.get(nodeId) ?? arrivals.set(nodeId, new Map()).get(nodeId)!;
    const row = byService.get(service) ?? byService.set(service, new Array<number>(slots).fill(0)).get(service)!;
    row[index]! += rps;
  };
  const deliver = (node: NodeSpec, service: string, rps: number) => {
    if (node.kind === 'loadBalancer') arrive(node.id, service, 1, 0, rps);
    else if (node.kind === 'appServer' && node.services?.includes(service)) {
      const up = Array.from({ length: node.instances }, (_, index) => !options.isDown(node.id, index));
      const count = up.filter(Boolean).length;
      for (let index = 0; index < node.instances; index++) {
        if (count === 0) arrive(node.id, service, node.instances, index, rps / node.instances);
        else if (up[index]) arrive(node.id, service, node.instances, index, rps / count);
      }
    }
  };
  const routeTo = (from: NodeSpec, service: string) => (children.get(from.id) ?? []).find((child) => servesOf(child, children).has(service));

  // 1. Each class to its entry.
  for (const { node, share } of options.entries) {
    if (node.kind !== 'apiGateway') continue;
    const before = result[node.id]?.load ?? 0;
    result[node.id] = machineLoad('apiGateway', before + dynamicPeak * share, API_GATEWAY.maxRps, options.isDark(node) ? 0 : 1);
    if (options.isDark(node)) result[node.id]!.utilization = Infinity;
  }
  const seed = () => {
    arrivals.clear();
    for (const { node, share } of options.entries) {
      for (const c of model.classes) {
        const rps = dynamicPeak * share * c.share;
        if (node.kind !== 'apiGateway') {
          deliver(node, c.entry, rps);
          continue;
        }
        const target = routeTo(node, c.entry);
        if (target && !options.isDark(node)) deliver(target, c.entry, Math.min(rps, node.rateLimits?.[c.id] ?? Infinity));
      }
    }
  };

  // 2. Down the graph.
  const caches = new Map<string, { lookups: number; spec: Extract<NodeSpec, { kind: 'cache' }> }>();
  const queues = new Map<string, { arrivalRps: number; service: string; spec: Extract<NodeSpec, { kind: 'queue' }> }>();
  const responseMs = new Map<string, number>();
  const cacheable = [...model.services.values()].find((service) => service.cacheable);
  const cacheHit = (spec: Extract<NodeSpec, { kind: 'cache' }>, lookups: number) =>
    cacheable?.cacheable && lookups > 0
      ? cacheHitRate({
          keys: new ZipfKeys(cacheable.cacheable.count, cacheable.cacheable.zipf),
          capacityKeys: cacheCapacityKeys(CACHE_SIZES[spec.size].memoryGb, cacheable.cacheable.valueKb),
          readsSoFar: lookups * options.runSeconds,
          readRps: lookups,
          ttlSec: spec.ttlSec,
        })
      : 0;
  // Caches see their callers' lookups before they're read; callers come first in order, so lookups add up as we go,
  // and a caller's misses are worked out with what has reached its cache so far. Two passes settle it.
  const works = new Map<string, Map<string, Work>>();
  for (const node of design.nodes) {
    if (node.kind !== 'appServer') continue;
    const runs = new Set((node.services ?? []).filter((service) => model.services.has(service)));
    works.set(node.id, new Map([...runs].map((service) => [service, workOf(model, runs, service, skipAuthorizers)])));
  }
  const hitRates = new Map<string, number>();
  for (let pass = 0; pass < 2; pass++) {
    if (pass === 1) {
      for (const [id, cache] of caches) hitRates.set(id, cacheHit(cache.spec, cache.lookups));
      caches.clear();
      queues.clear();
    }
    seed();
    for (const id of order) {
      const node = byId.get(id)!;
      const byService = arrivals.get(id);
      if (node.kind === 'loadBalancer') {
        const total = byService ? [...byService.values()].reduce((sum, row) => sum + row[0]!, 0) : 0;
        if (!byService) continue;
        if (options.isDark(node)) {
          result[id] = { ...machineLoad('loadBalancer', total, LOAD_BALANCER.maxRps, 0), utilization: Infinity };
          continue;
        }
        result[id] = machineLoad('loadBalancer', total, LOAD_BALANCER.maxRps, 1);
        for (const [service, row] of byService) {
          const rotation: { nodeId: string; index: number; slots: number }[] = [];
          for (const child of children.get(id) ?? []) {
            if (child.kind !== 'appServer' || !child.services?.includes(service)) continue;
            for (let index = 0; index < child.instances; index++) if (!options.isDown(child.id, index)) rotation.push({ nodeId: child.id, index, slots: child.instances });
          }
          const forwarded = Math.min(row[0]!, LOAD_BALANCER.maxRps * (row[0]! / Math.max(total, 1e-9)));
          for (const target of rotation) arrive(target.nodeId, service, target.slots, target.index, forwarded / rotation.length);
        }
        continue;
      }
      if (node.kind !== 'appServer' || !byService) continue;
      const nodeWorks = works.get(id)!;
      for (const [service, row] of byService) {
        const work = nodeWorks.get(service);
        if (!work) continue;
        const served = row.reduce((sum, rps, index) => sum + (options.isDown(id, index) ? 0 : rps), 0);
        for (const { call, async, count } of outgoingCalls(work)) {
          let calls = served * count;
          if (async) {
            const queue = (children.get(id) ?? []).find((child): child is Extract<NodeSpec, { kind: 'queue' }> => child.kind === 'queue');
            if (queue) {
              const entry = queues.get(queue.id) ?? queues.set(queue.id, { arrivalRps: 0, service: call.service, spec: queue }).get(queue.id)!;
              entry.arrivalRps += calls;
            }
            continue;
          }
          const cache = model.services.get(call.service)?.cacheable
            ? (children.get(id) ?? []).find((child): child is Extract<NodeSpec, { kind: 'cache' }> => child.kind === 'cache')
            : undefined;
          if (cache) {
            const entry = caches.get(cache.id) ?? caches.set(cache.id, { lookups: 0, spec: cache }).get(cache.id)!;
            entry.lookups += calls;
            calls *= 1 - (hitRates.get(cache.id) ?? 0);
          }
          const target = routeTo(node, call.service);
          if (target) deliver(target, call.service, calls);
        }
      }
    }
  }

  // 3. Readings. Response times callees first, so a caller's slots count what it waits for.
  const response = (nodeId: string, service: string): number => {
    const key = `${nodeId}\u0000${service}`;
    const known = responseMs.get(key);
    if (known !== undefined) return known;
    responseMs.set(key, 0);
    const node = byId.get(nodeId);
    let ms = 0;
    if (node?.kind === 'loadBalancer') {
      const child = (children.get(nodeId) ?? []).find((c) => c.kind === 'appServer' && c.services?.includes(service));
      ms = LOAD_BALANCER.latencyMs + HOP_LATENCY_MS + (child ? response(child.id, service) : 0);
    } else if (node?.kind === 'appServer') {
      const work = works.get(nodeId)?.get(service);
      ms = work ? workMs(nodeId, node, work) : 0;
    }
    responseMs.set(key, ms);
    return ms;
  };
  const workMs = (nodeId: string, node: NodeSpec, work: Work): number => {
    const steps = work.steps.map((step) => {
      if (step.kind === 'local') return step.count * workMs(nodeId, node, step.work);
      if (step.kind === 'async') return HOP_LATENCY_MS + QUEUE.enqueueMs;
      const target = routeTo(node, step.call.service);
      const cache = model.services.get(step.call.service)?.cacheable
        ? (children.get(nodeId) ?? []).find((child) => child.kind === 'cache')
        : undefined;
      const miss = cache ? 1 - (hitRates.get(cache.id) ?? 0) : 1;
      const callMs = HOP_LATENCY_MS + (target ? response(target.id, step.call.service) : 0);
      return step.count * ((cache ? HOP_LATENCY_MS : 0) + miss * callMs);
    });
    const waits = work.parallel ? Math.max(0, ...steps) : steps.reduce((sum, ms) => sum + ms, 0);
    return work.cpuMs + waits;
  };

  for (const node of design.nodes) {
    if (node.kind !== 'appServer') continue;
    const byService = arrivals.get(node.id);
    if (!byService) continue;
    const { vcpu } = APP_SERVER_SIZES[node.size];
    const perInstance = new Array<number>(node.instances).fill(0);
    const cpuPerInstance = new Array<number>(node.instances).fill(0);
    const slotsPerInstance = new Array<number>(node.instances).fill(0);
    for (const [service, row] of byService) {
      const work = works.get(node.id)?.get(service);
      if (!work) continue;
      const cpu = localCpuMs(work);
      const held = response(node.id, service) - work.cpuMs + cpu;
      row.forEach((rps, index) => {
        perInstance[index]! += rps;
        cpuPerInstance[index]! += rps * cpu;
        slotsPerInstance[index]! += (rps * held) / 1000;
      });
    }
    const up = perInstance.map((_, index) => !options.isDown(node.id, index));
    const upIndexes = up.flatMap((isUp, index) => (isUp ? [index] : []));
    const total = perInstance.reduce((sum, rps) => sum + rps, 0);
    const busiest = upIndexes.length > 0 ? upIndexes.reduce((a, b) => (cpuPerInstance[b]! > cpuPerInstance[a]! ? b : a)) : 0;
    const load = perInstance[busiest]!;
    const meanCpu = load > 0 ? cpuPerInstance[busiest]! / load : localCpuMs([...(works.get(node.id)?.values() ?? [])][0] ?? { service: '', cpuMs: 1, errorRate: 0, parallel: false, steps: [] });
    const capacity = (vcpu * 1000) / Math.max(meanCpu, 1e-9);
    result[node.id] = {
      ...machineLoad('appServer', load, capacity, upIndexes.length),
      arrivalRps: total,
      ...(upIndexes.length === 0 && total > 0 ? { utilization: Infinity } : {}),
      inFlight: { slots: slotsPerInstance[busiest]!, limit: inFlightLimit(node, vcpu) },
      serviceRps: Object.fromEntries([...byService].map(([service, row]) => [service, row.reduce((sum, rps) => sum + rps, 0)])),
    };
  }
  for (const [id, cache] of caches) {
    result[id] = { ...machineLoad('cache', cache.lookups, CACHE.opsPerSec, 1), unit: 'lookups', readRps: cache.lookups, hitRate: hitRates.get(id) ?? 0 };
  }
  for (const [id, queue] of queues) {
    const cpuMs = model.services.get(queue.service)!.cpuMs;
    const drainRps = (queue.spec.workers * QUEUE.workerVcpu * 1000) / cpuMs;
    const backlog = projectBacklog(level, peak > 0 ? queue.arrivalRps / peak : 0, drainRps);
    const maxDepth = QUEUE_SIZES[queue.spec.size].maxDepth;
    const deadlineSec = level.requirements.processWithinSec ?? Infinity;
    const waitShare = Number.isFinite(deadlineSec) ? backlog.maxWaitSec / deadlineSec : 0;
    const depthShare = backlog.peakBacklog / maxDepth;
    const byDeadline = waitShare >= depthShare;
    result[id] = {
      kind: 'queue',
      utilization: Math.max(waitShare, depthShare),
      machines: queue.spec.workers,
      load: byDeadline ? backlog.maxWaitSec : backlog.peakBacklog,
      capacity: byDeadline ? deadlineSec : maxDepth,
      unit: 'seconds',
      queue: { peakArrivalRps: queue.arrivalRps, drainRps, peakBacklog: backlog.peakBacklog, maxDepth, maxWaitSec: backlog.maxWaitSec, deadlineSec },
    };
  }
}

function machineLoad(kind: NodeLoad['kind'], load: number, capacity: number, machines: number): NodeLoad {
  return { kind, utilization: capacity > 0 ? load / capacity : Infinity, machines, load, capacity, unit: 'requests' };
}

/**
 * The backlog of a queue over the run, second by second: jobs arrive at `share` of the traffic and drain at
 * `drainRps`. A job waits for the backlog ahead of it, so the longest wait is the biggest backlog ÷ the drain rate
 * (Infinity when nothing drains and jobs arrive).
 */
export function projectBacklog(level: Level, share: number, drainRps: number): { peakBacklog: number; maxWaitSec: number } {
  let backlog = 0;
  let peakBacklog = 0;
  for (let t = 0; t < level.durationSec; t++) {
    const arriving = interpolate(level.workload.traffic, t + 0.5) * share;
    backlog = Math.max(0, backlog + arriving - drainRps);
    peakBacklog = Math.max(peakBacklog, backlog);
  }
  const maxWaitSec = peakBacklog > 0 ? (drainRps > 0 ? peakBacklog / drainRps : Infinity) : 0;
  return { peakBacklog, maxWaitSec };
}
