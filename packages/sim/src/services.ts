/**
 * Services and request classes (docs/design.md, "Services and request classes"): the workload model of a level with
 * services, shared by the engine (`service-tier.ts`), `peakLoad`, the numbers, the estimates and validation. Pure.
 *
 * A level lists its services (each with its own CPU per call and the services it calls) and its request classes (each
 * a share of the traffic entering at one service). An app server group runs one service, or several in a level that
 * allows a monolith; calls between services one group runs stay in-process. What one call to a service costs a group
 * is its `Work`: the CPU it spends in-process, and the calls it makes to other groups.
 *
 * A level without services is one implicit service: CPU `cpuMsPerRequest`, no calls, one class.
 */
import { SERVICE_CALLS } from './catalog.ts';
import type { AppServerSpec, Level, NodeSpec, RequestClass, Service, ServiceCall } from './schema.ts';

/** Whether a level has services (Saga 2). */
export function hasServices(level: Pick<Level, 'workload'>): boolean {
  return level.workload.services !== undefined;
}

/** CPU time one request needs, in a level without services. 0 in one with them: there it is per service. */
export function requestCpuMs(level: Pick<Level, 'workload'>): number {
  return level.workload.cpuMsPerRequest ?? 0;
}

/** The services an app server runs, in a level with services (none otherwise, or when the player hasn't picked). */
export function servicesRun(node: NodeSpec): readonly string[] {
  return node.kind === 'appServer' ? (node.services ?? []) : [];
}

export interface ServiceModel {
  services: ReadonlyMap<string, Service>;
  classes: readonly RequestClass[];
  /** Service ids, callers before callees. */
  order: readonly string[];
}

/** The level's services and classes, or null in a level without services. */
export function serviceModel(level: Pick<Level, 'workload'>): ServiceModel | null {
  const { services, classes } = level.workload;
  if (!services || !classes) return null;
  const byId = new Map(services.map((service) => [service.id, service]));
  return { services: byId, classes, order: callerOrder(services) };
}

/** Callers before callees (the schema refuses loops, so every service appears). */
function callerOrder(services: readonly Service[]): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const caller of services) if (caller.calls.some((call) => call.service === id)) visit(caller.id);
    order.push(id);
  };
  for (const service of services) visit(service.id);
  return order;
}

/** Whether any service's calls go through a queue. */
export function hasAsyncCalls(model: ServiceModel): boolean {
  return [...model.services.values()].some((service) => service.calls.some((call) => call.async));
}

/** Whether any service calls another synchronously. */
export function hasSyncCalls(model: ServiceModel): boolean {
  return [...model.services.values()].some((service) => service.calls.some((call) => !call.async));
}

/** The cacheable service, if the level has one. */
export function cacheableService(model: ServiceModel): Service | null {
  return [...model.services.values()].find((service) => service.cacheable) ?? null;
}

// ---------------------------------------------------------------------------- work

/**
 * What one call to a service costs the group it reaches: the service's own CPU and its error rate, then its calls in
 * order (or at once, when `parallel`). A call to a service the same group runs is in-process (`local`); any other is a
 * call to another group (`remote`), or to a queue (`async`).
 */
export interface Work {
  service: string;
  cpuMs: number;
  errorRate: number;
  parallel: boolean;
  steps: readonly WorkStep[];
}

export type WorkStep =
  | { kind: 'local'; count: number; work: Work }
  | { kind: 'remote'; count: number; call: ServiceCall }
  | { kind: 'async'; call: ServiceCall };

/**
 * The work of one call to `service` on a group that runs `runs`. Calls to authorizer services are skipped when the
 * gateway checks tokens (`skipAuthorizers`).
 */
export function workOf(model: ServiceModel, runs: ReadonlySet<string>, service: string, skipAuthorizers: boolean): Work {
  const spec = model.services.get(service)!;
  const steps: WorkStep[] = [];
  for (const call of spec.calls) {
    const target = model.services.get(call.service);
    if (!target || (skipAuthorizers && target.authorizer)) continue;
    const count = call.count ?? 1;
    if (call.async) steps.push({ kind: 'async', call });
    else if (runs.has(call.service)) steps.push({ kind: 'local', count, work: workOf(model, runs, call.service, skipAuthorizers) });
    else steps.push({ kind: 'remote', count, call });
  }
  return { service, cpuMs: spec.cpuMs, errorRate: spec.errorRate ?? 0, parallel: spec.parallel === true, steps };
}

/** The CPU one call spends in-process: its own and every local call's, by how many times each is made. */
export function localCpuMs(work: Work): number {
  return work.cpuMs + work.steps.reduce((sum, step) => sum + (step.kind === 'local' ? step.count * localCpuMs(step.work) : 0), 0);
}

/** Every remote and async call one call makes, through its local calls, with how many times each is made. */
export function outgoingCalls(work: Work): { call: ServiceCall; async: boolean; count: number }[] {
  const out: { call: ServiceCall; async: boolean; count: number }[] = [];
  for (const step of work.steps) {
    if (step.kind === 'remote') out.push({ call: step.call, async: false, count: step.count });
    else if (step.kind === 'async') out.push({ call: step.call, async: true, count: 1 });
    else for (const inner of outgoingCalls(step.work)) out.push({ ...inner, count: inner.count * step.count });
  }
  return out;
}

/**
 * Calls each service gets per request of each class, at full success: the class enters at one service, which calls
 * others, and so on (a call made `count` times counts that many). Async calls count too: their jobs are calls.
 * Calls to authorizers are left out when the gateway checks tokens.
 */
export function callsPerRequest(model: ServiceModel, entry: string, skipAuthorizers = false): Map<string, number> {
  const calls = new Map<string, number>();
  const visit = (service: string, times: number) => {
    calls.set(service, (calls.get(service) ?? 0) + times);
    for (const call of model.services.get(service)!.calls) {
      const target = model.services.get(call.service);
      if (!target || (skipAuthorizers && target.authorizer)) continue;
      visit(call.service, times * (call.count ?? 1));
    }
  };
  visit(entry, 1);
  return calls;
}

/** Calls a second each service gets when `rps` requests arrive, by the classes' shares. */
export function serviceCallRates(model: ServiceModel, rps: number, skipAuthorizers = false): Map<string, number> {
  const rates = new Map<string, number>();
  for (const c of model.classes) {
    for (const [service, calls] of callsPerRequest(model, c.entry, skipAuthorizers)) {
      rates.set(service, (rates.get(service) ?? 0) + rps * c.share * calls);
    }
  }
  return rates;
}

/** The app servers' slots for requests in flight: `SERVICE_CALLS.inFlightPerVcpu` per vCPU. */
export function inFlightLimit(spec: AppServerSpec, vcpu: number): number {
  void spec;
  return vcpu * SERVICE_CALLS.inFlightPerVcpu;
}

// ---------------------------------------------------------------------------- response times

/**
 * A response time's distribution as the engine judges a caller's timeout against it: a shifted exponential with the
 * given mean and variance (ms). With more spread than an exponential allows, it is the exponential of that mean.
 */
export interface ShiftedExponential {
  /** The part every response takes. */
  shiftMs: number;
  /** The mean of the exponential tail on top. */
  tailMs: number;
}

export function fitResponse(meanMs: number, varianceMs2: number): ShiftedExponential {
  const tail = Math.sqrt(Math.max(0, varianceMs2));
  if (!(meanMs > 0)) return { shiftMs: 0, tailMs: 0 };
  if (tail >= meanMs) return { shiftMs: 0, tailMs: meanMs };
  return { shiftMs: meanMs - tail, tailMs: tail };
}

/** The chance a response takes longer than `ms`. */
export function lateProbability(fit: ShiftedExponential, ms: number): number {
  if (ms < fit.shiftMs) return 1;
  if (fit.tailMs <= 0) return 0;
  return Math.exp(-(ms - fit.shiftMs) / fit.tailMs);
}

/**
 * The mean and second moment of a response that came back within `ms` (the caller kept it), and the chance it did.
 * Null when none does.
 */
export function withinMoments(fit: ShiftedExponential, ms: number): { probability: number; meanMs: number; m2Ms2: number } | null {
  const { shiftMs: d, tailMs: m } = fit;
  if (ms < d) return null;
  if (m <= 0) return { probability: 1, meanMs: d, m2Ms2: d * d };
  // The tail X ~ Exp(mean m) truncated to [0, L]; the response is d + X.
  const L = ms - d;
  const p = -Math.expm1(-L / m);
  if (p <= 0) return null;
  const e = Math.exp(-L / m);
  const ex = (m - (L + m) * e) / p;
  const ex2 = (2 * m * m - (L * L + 2 * L * m + 2 * m * m) * e) / p;
  return { probability: p, meanMs: d + ex, m2Ms2: d * d + 2 * d * ex + ex2 };
}

/**
 * The longest of independent responses, each fitted from its mean and second moment: its mean and second moment, by
 * integrating the product of their distribution functions.
 */
export function maxMoments(parts: readonly { meanMs: number; m2Ms2: number }[]): { meanMs: number; m2Ms2: number } {
  if (parts.length === 0) return { meanMs: 0, m2Ms2: 0 };
  if (parts.length === 1) return parts[0]!;
  const fits = parts.map((part) => fitResponse(part.meanMs, part.m2Ms2 - part.meanMs * part.meanMs));
  const upper = Math.max(...fits.map((fit) => fit.shiftMs + 12 * fit.tailMs), 1);
  const steps = 400;
  const dt = upper / steps;
  let mean = 0;
  let m2 = 0;
  for (let k = 0; k < steps; k++) {
    const t = (k + 0.5) * dt;
    // P(max > t) = 1 − Π P(R_i ≤ t). E[max] = ∫ P(max > t) dt, E[max²] = ∫ 2t P(max > t) dt.
    const below = fits.reduce((product, fit) => product * (1 - lateProbability(fit, t)), 1);
    mean += (1 - below) * dt;
    m2 += 2 * t * (1 - below) * dt;
  }
  return { meanMs: mean, m2Ms2: m2 };
}

// ---------------------------------------------------------------------------- retries

/**
 * Retries of a call whose attempts each fail with chance `f`: up to `retries` more tries, and with a budget, only so
 * many that retries are at most `SERVICE_CALLS.retryBudgetShare` of calls. Returns the chance a failed attempt is
 * retried (`retryChance`, 1 without a budget), the chance every try fails, and the expected tries per call.
 */
export function retryOutcome(f: number, retries: number, budget: boolean): { retryChance: number; failChance: number; attempts: number } {
  if (retries <= 0 || f <= 0) return { retryChance: 1, failChance: f, attempts: 1 };
  const extra = (q: number) => {
    let sum = 0;
    let term = 1;
    for (let k = 1; k <= retries; k++) {
      term *= q * f;
      sum += term;
    }
    return sum;
  };
  let q = 1;
  if (budget && extra(1) > SERVICE_CALLS.retryBudgetShare) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 50; i++) {
      const mid = (lo + hi) / 2;
      if (extra(mid) > SERVICE_CALLS.retryBudgetShare) hi = mid;
      else lo = mid;
    }
    q = lo;
  }
  // The call fails if the k-th failure isn't retried (k < retries), or if every try fails.
  let failChance = 0;
  let reach = f;
  for (let k = 0; k < retries; k++) {
    failChance += reach * (1 - q);
    reach *= q * f;
  }
  failChance += reach;
  return { retryChance: q, failChance, attempts: 1 + extra(q) };
}
