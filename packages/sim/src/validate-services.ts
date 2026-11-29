/**
 * The design checks of a level with services (`validateDesign`): each app server runs a service the level has, calls
 * reach a group running the callee, and the clients' requests reach every class's entry service. Phrased for the
 * player, as the other checks are.
 */
import { CLIENTS_ID } from './catalog.ts';
import type { Design, Edge, Level, NodeSpec } from './schema.ts';
import { outgoingCalls, serviceModel, workOf, type ServiceModel } from './services.ts';
import type { DesignIssue, IssueCode } from './validate.ts';
import { regionOf } from './world.ts';

type Report = (severity: DesignIssue['severity'], code: IssueCode, message: string, nodeId?: string) => void;

/** Settings only a level with services gives meaning to. */
export function checkServiceSettingsOutside(design: Design, report: Report): void {
  for (const node of design.nodes) {
    if (node.kind !== 'appServer') continue;
    const set = node.services ?? node.callTimeoutMs ?? node.retries ?? node.retryBudget ?? node.fallback;
    if (set !== undefined) report('error', 'service_not_allowed', `${node.id} names services or call settings, but this level has one service.`, node.id);
  }
}

export function checkServiceDesign(design: Design, level: Level, byId: ReadonlyMap<string, NodeSpec>, edges: readonly Edge[], report: Report): void {
  const model = serviceModel(level)!;
  const internal = edges.filter((edge) => edge.from !== CLIENTS_ID);
  const children = (id: string) => internal.filter((edge) => edge.from === id).map((edge) => byId.get(edge.to)!);
  const label = (service: string) => model.services.get(service)?.label ?? service;
  const skipAuthorizers = design.nodes.some((node) => node.kind === 'apiGateway' && node.tokenChecks === true);

  // Each app server runs services the level has: one, unless it allows a monolith.
  for (const node of byId.values()) {
    if (node.kind !== 'appServer') continue;
    const runs = node.services ?? [];
    if (runs.length === 0) {
      report('error', 'needs_service', `${node.id} doesn't run anything yet. Pick the service it runs.`, node.id);
      continue;
    }
    for (const service of runs) {
      if (!model.services.has(service)) report('error', 'unknown_service', `${node.id} runs "${service}", which isn't a service here.`, node.id);
    }
    if (runs.length > 1 && !level.workload.monolith) {
      report('error', 'monolith_not_allowed', `${node.id} runs ${runs.length} services. Here each service gets its own servers.`, node.id);
    }
    if (new Set(runs).size !== runs.length) report('error', 'unknown_service', `${node.id} lists a service twice.`, node.id);
  }

  /** The services a node takes calls for: an app server's, or every service of a load balancer's app servers. */
  const serves = (node: NodeSpec): Set<string> => {
    if (node.kind === 'appServer') return new Set(node.services ?? []);
    if (node.kind === 'loadBalancer') return new Set(children(node.id).flatMap((child) => (child.kind === 'appServer' ? (child.services ?? []) : [])));
    return new Set();
  };

  // A load balancer's app servers all run the same services: it can't tell which request is for which.
  for (const node of byId.values()) {
    if (node.kind !== 'loadBalancer') continue;
    const groups = children(node.id).filter((child) => child.kind === 'appServer');
    const key = (child: NodeSpec) => [...serves(child)].sort().join(',');
    if (groups.length > 1 && new Set(groups.map(key)).size > 1) {
      report('error', 'mixed_services', `${node.id} spreads traffic over servers running different services. Give each service its own load balancer.`, node.id);
    }
  }

  /** Where `from` sends calls to `service`: complains unless exactly one of its connections serves it. */
  const route = (from: NodeSpec, service: string, missing: string): NodeSpec | null => {
    const targets = children(from.id).filter((child) => (child.kind === 'loadBalancer' || child.kind === 'appServer') && serves(child).has(service));
    if (targets.length === 0) {
      report('error', 'route_missing', missing, from.id);
      return null;
    }
    if (targets.length > 1) {
      report('error', 'duplicate_route', `${from.id} reaches ${label(service)} two ways (${targets.map((t) => t.id).join(', ')}). Connect it to one.`, from.id);
    }
    const target = targets[0]!;
    if (regionOf(target, level) !== regionOf(from, level)) {
      report('error', 'region_mismatch', `${from.id} calls ${target.id} in another region. Calls between services stay in their region.`, from.id);
    }
    return target;
  };

  // The clients' requests reach every class's entry service: through the gateway, or at the entry itself.
  const entryEdges = edges.filter((edge) => edge.from === CLIENTS_ID && byId.has(edge.to));
  const entry = entryEdges.map((edge) => byId.get(edge.to)!).find((node) => node.kind === 'apiGateway' || node.kind === 'loadBalancer' || node.kind === 'appServer' || node.kind === 'dns');
  const regionalEntries = entry?.kind === 'dns' ? children(entry.id) : entry ? [entry] : [];
  const entryServices = [...new Set(model.classes.map((c) => c.entry))];
  for (const front of regionalEntries) {
    if (front.kind === 'apiGateway') {
      for (const service of entryServices) {
        route(front, service, `${front.id} has nowhere to send ${classPaths(model, service)}. Connect it to the servers running ${label(service)}.`);
      }
      for (const id of Object.keys(front.rateLimits ?? {})) {
        if (!model.classes.some((c) => c.id === id)) report('error', 'unknown_service', `${front.id} limits "${id}", which isn't a kind of request here.`, front.id);
      }
      continue;
    }
    const missing = entryServices.filter((service) => !serves(front).has(service));
    if (missing.length > 0 && (front.kind === 'loadBalancer' || front.kind === 'appServer')) {
      report(
        'error',
        'route_missing',
        `Requests for ${missing.map((service) => label(service)).join(' and ')} reach ${front.id}, which doesn't run ${missing.length > 1 ? 'them' : 'it'}. ` +
          'Put an API gateway in front to send each path to its service.',
        front.id,
      );
    }
  }

  // Every call an app server's services make to another group reaches it; async calls go on a queue; a cache is only
  // for the cacheable service.
  for (const node of byId.values()) {
    if (node.kind !== 'appServer') continue;
    const runs = new Set((node.services ?? []).filter((service) => model.services.has(service)));
    const calls = [...runs].flatMap((service) => outgoingCalls(workOf(model, runs, service, skipAuthorizers)));
    const called = new Set<string>();
    let needsQueue = false;
    let callsCacheable = false;
    for (const { call, async } of calls) {
      if (async) {
        needsQueue = true;
        continue;
      }
      if (called.has(call.service)) continue;
      called.add(call.service);
      if (model.services.get(call.service)?.cacheable) callsCacheable = true;
      route(node, call.service, `${node.id}'s ${[...runs].map(label).join(' and ')} calls ${label(call.service)}. Connect ${node.id} to the servers running it.`);
    }
    const targets = children(node.id);
    const queues = targets.filter((target) => target.kind === 'queue');
    if (needsQueue && queues.length === 0) {
      report('error', 'needs_queue', `${node.id} hands some work to a queue. Connect it to one, so its workers can do the work.`, node.id);
    }
    if (!needsQueue && queues.length > 0) {
      report('error', 'invalid_target', `${node.id} has nothing to put on ${queues[0]!.id}: none of its calls go through a queue.`, node.id);
    }
    if (queues.length > 1) report('error', 'duplicate_data_target', `${node.id} is connected to more than one queue. Connect it to one.`, node.id);
    const caches = targets.filter((target) => target.kind === 'cache');
    if (caches.length > 0 && !callsCacheable) {
      const cacheable = [...model.services.values()].find((service) => service.cacheable);
      report('error', 'invalid_target', `${caches[0]!.id} holds ${cacheable ? label(cacheable.id) : "a service's"} answers, and ${node.id} doesn't call ${cacheable ? 'it' : 'one'}.`, node.id);
    }
    if (caches.length > 1) report('error', 'duplicate_data_target', `${node.id} is connected to more than one cache. Connect it to one.`, node.id);
    for (const target of targets) {
      if (target.kind !== 'loadBalancer' && target.kind !== 'appServer') continue;
      if (![...serves(target)].some((service) => called.has(service))) {
        report('error', 'invalid_target', `${node.id} doesn't call anything ${target.id} runs.`, node.id);
      }
    }
  }

  // A queue's jobs come from a caller's async calls.
  for (const node of byId.values()) {
    if (node.kind !== 'queue') continue;
    if (!internal.some((edge) => edge.to === node.id)) {
      report('error', 'needs_queue', `${node.id} has no work coming in. Connect the server that hands it jobs.`, node.id);
    }
  }
}

/** "/search and /suggest": the paths of the classes that enter at a service. */
function classPaths(model: ServiceModel, service: string): string {
  return model.classes
    .filter((c) => c.entry === service)
    .map((c) => c.path)
    .join(' and ');
}
