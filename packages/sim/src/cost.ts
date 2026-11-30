/**
 * What a design costs a month. Machines have a monthly price. Managed services bill by use: the CDN per request, a
 * bucket per GET and per GB stored, DNS per hosted zone and health check. Use is priced for a 30-day month at the
 * run's average request rate, so a level's budget compares like with like. Data leaving the provider (egress) isn't
 * billed: every design moves the same bytes to the same users.
 */
import {
  API_GATEWAY,
  APP_SERVER_SIZES,
  BLOB_STORAGE,
  CACHE,
  CACHE_SIZES,
  CDN,
  DATABASE_SIZES,
  DNS,
  LOAD_BALANCER,
  PAYMENT_PROVIDER,
  QUEUE,
  QUEUE_SIZES,
  SECONDS_PER_MONTH,
} from './catalog.ts';
import { peakLoad, peakRps, totalRequests } from './peak-load.ts';
import type { Design, Level, NodeSpec } from './schema.ts';
import { mediaShare } from './world.ts';

/** The kinds billed by use: their price depends on the level's traffic, not just on the node. */
export const USE_BILLED_KINDS = ['cdn', 'blobStorage'] as const;

/**
 * A node's fixed monthly price: everything a machine costs, and a managed service's price before any use (a bucket
 * and a CDN cost nothing until used; DNS pays per region it checks).
 */
export function nodeCostUsdPerMonth(node: NodeSpec, design?: Design): number {
  switch (node.kind) {
    case 'appServer':
      return APP_SERVER_SIZES[node.size].usdPerMonth * node.instances;
    case 'loadBalancer':
      return LOAD_BALANCER.usdPerMonth;
    case 'cache':
      return CACHE_SIZES[node.size].usdPerMonth * (node.replicated ? CACHE.replicatedCostFactor : 1);
    case 'database':
      return DATABASE_SIZES[node.size].usdPerMonth;
    case 'readReplicas':
      return DATABASE_SIZES[node.size].usdPerMonth * node.count;
    case 'shards':
      return DATABASE_SIZES[node.size].usdPerMonth * node.count;
    case 'queue':
      return QUEUE_SIZES[node.size].usdPerMonth + QUEUE.workerUsdPerMonth * node.workers;
    case 'paymentProvider':
      return PAYMENT_PROVIDER.usdPerMonth;
    case 'blobStorage':
      return BLOB_STORAGE.usdPerMonth;
    case 'cdn':
      return CDN.usdPerMonth;
    case 'apiGateway':
      return API_GATEWAY.usdPerMonth;
    case 'dns': {
      const checked = design ? design.edges.filter((edge) => edge.from === node.id).length : 0;
      const perCheck = DNS.usdPerHealthCheck * (node.healthCheckIntervalSec === 10 ? 2 : 1);
      return DNS.usdPerMonth + checked * perCheck;
    }
  }
}

/** Requests a 30-day month brings at the run's average rate. */
export function requestsPerMonth(level: Level): number {
  return level.durationSec > 0 ? (totalRequests(level) / level.durationSec) * SECONDS_PER_MONTH : 0;
}

/** Each node's monthly cost in this level: its fixed price plus its use. */
export function nodeCostsUsdPerMonth(design: Design, level: Level): Record<string, number> {
  const costs: Record<string, number> = {};
  for (const node of design.nodes) costs[node.id] = nodeCostUsdPerMonth(node, design);
  const media = level.workload.media;
  if (!media || !design.nodes.some((node) => (USE_BILLED_KINDS as readonly string[]).includes(node.kind))) return costs;

  // Each use-billed node's share of the media requests, at the peak: all of them for the CDN or a bucket the clients
  // fetch from, the edges' misses for a bucket behind a CDN.
  const mediaPeak = peakRps(level) * mediaShare(level);
  const loads = peakLoad(level, design).nodes;
  const mediaMonth = requestsPerMonth(level) * mediaShare(level);
  for (const node of design.nodes) {
    const share = mediaPeak > 0 ? (loads[node.id]?.load ?? 0) / mediaPeak : 0;
    if (node.kind === 'cdn') {
      costs[node.id]! += (share * mediaMonth * CDN.usdPerMillionRequests) / 1e6;
    } else if (node.kind === 'blobStorage') {
      const storedGb = (media.objects.count * media.objects.sizeKb) / 1e6;
      costs[node.id]! += (share * mediaMonth * BLOB_STORAGE.usdPerMillionReads) / 1e6 + storedGb * BLOB_STORAGE.usdPerGbMonth;
    }
  }
  return costs;
}

export function designCostUsdPerMonth(design: Design, level: Level): number {
  return Object.values(nodeCostsUsdPerMonth(design, level)).reduce((sum, cost) => sum + cost, 0);
}
