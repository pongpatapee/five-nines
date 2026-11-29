/**
 * The world a level with regions plays in: where its users are, where each machine runs, and how far apart they are.
 * Pure functions over the level and the catalog, shared by the engine, `peakLoad`, the cost and the estimates.
 */
import { BLOB_STORAGE, CDN, REGION_RTT_MS, USER_RTT_MS, type RegionId } from './catalog.ts';
import type { ComponentKind, Level, NodeSpec } from './schema.ts';

/** The kinds that run in a region: everything else is global (the CDN, DNS) or has no place (a level without regions). */
export const REGIONAL_KINDS: readonly ComponentKind[] = ['appServer', 'loadBalancer', 'blobStorage', 'apiGateway'];

/** The kinds the clients send media requests to. */
export const MEDIA_ENTRY_KINDS: readonly ComponentKind[] = ['cdn', 'blobStorage'];

/** One area's users: the region they are near, and their share of all requests. */
export interface UserArea {
  near: RegionId;
  share: number;
}

/** The level's home region: its first offered one, where an unplaced machine runs. Null in a level without regions. */
export function homeRegion(level: Pick<Level, 'workload'>): RegionId | null {
  return level.workload.regions?.offered[0] ?? null;
}

/** Where a node runs: its region, or the level's home region. Null for global kinds and in levels without regions. */
export function regionOf(node: NodeSpec, level: Pick<Level, 'workload'>): RegionId | null {
  if (!REGIONAL_KINDS.includes(node.kind)) return null;
  const region = 'region' in node ? node.region : undefined;
  return region ?? homeRegion(level);
}

/** The level's users by area, in the level's order. Empty in a level without regions. */
export function userAreas(level: Pick<Level, 'workload'>): readonly UserArea[] {
  return level.workload.regions?.users ?? [];
}

/** Share of requests that fetch media objects (0 without media). */
export function mediaShare(level: Pick<Level, 'workload'>): number {
  return level.workload.media?.share ?? 0;
}

/** Share of requests that are dynamic: served by the app tier. */
export function dynamicShare(level: Pick<Level, 'workload'>): number {
  return 1 - mediaShare(level);
}

/** The round trip from the users near `area` to `region`. */
export function userRttMs(area: RegionId, region: RegionId): number {
  return USER_RTT_MS + REGION_RTT_MS[area][region];
}

/**
 * The regions in order of distance from an area's users: nearest first, ties in the given order. Used by DNS routing
 * and failover, so the engine and the napkin pick the same way.
 */
export function byDistance<T>(area: RegionId, items: readonly T[], regionOfItem: (item: T) => RegionId): T[] {
  return items
    .map((item, index) => ({ item, index, rtt: REGION_RTT_MS[area][regionOfItem(item)] }))
    .sort((a, b) => a.rtt - b.rtt || a.index - b.index)
    .map(({ item }) => item);
}

// ---------------------------------------------------------------------------- media latency (time to first byte)

/** A media request a CDN edge answers from its cache. */
export function edgeHitMs(): number {
  return CDN.edgeRttMs + CDN.edgeServeMs;
}

/** A media request fetched from a bucket in `bucketRegion` by users near `area`, straight from the clients. */
export function bucketGetMs(area: RegionId, bucketRegion: RegionId): number {
  return userRttMs(area, bucketRegion) + BLOB_STORAGE.firstByteMs;
}

/** A media request an edge doesn't have: the edge passes it on to the bucket, a trip as long as the user's own. */
export function edgeMissMs(area: RegionId, bucketRegion: RegionId): number {
  return CDN.edgeServeMs + bucketGetMs(area, bucketRegion);
}
