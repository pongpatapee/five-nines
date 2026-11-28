/**
 * Media: the requests of a level's `workload.media` share fetch static objects (video segments, thumbnails) from a
 * bucket, directly or through a CDN, and never touch the app tier.
 *
 * - **The CDN** has an edge cache in every area with users. Each holds the most popular objects that fit
 *   (`CDN.edgeCacheGb` ÷ the object size) for the TTL, and starts empty: its hit rate is the cache model's
 *   (`cacheHitRate`), fed only that area's requests, so every area warms on its own. A hit is answered at the edge; a
 *   miss is fetched from the bucket, a trip as long as the user's own to the bucket's region.
 * - **The bucket** answers each GET after its time to first byte. A level's objects share one key prefix, so it serves
 *   at most `BLOB_STORAGE.readsPerSecPerPrefix` GETs a second; it refuses the rest (`throttled`), the way S3 answers
 *   "503 Slow Down". No queue: a managed store either answers in its usual time or refuses.
 *
 * Media latency is time to first byte: the rest of a download runs at the user's bandwidth, whatever serves it.
 */
import { BLOB_STORAGE, CDN, TICK_SEC, type RegionId } from './catalog.ts';
import { cacheCapacityKeys, cacheHitRate, ZipfKeys } from './data-model.ts';
import type { Graph } from './graph.ts';
import type { Rng } from './math.ts';
import type { BlobStorageSpec, CdnSpec, Level, MediaWorkload } from './schema.ts';
import type { EdgeFrame, FailureReason, NodeFrame } from './simulate.ts';
import { bucketGetMs, edgeHitMs, edgeMissMs, regionOf, userAreas, type UserArea } from './world.ts';

export interface MediaTierSink {
  fail(nodeId: string, reason: FailureReason, requests: number, atSec: number): void;
}

/** One area's edge cache. */
interface Edge {
  area: RegionId;
  share: number;
  /** Requests that have reached it since it started empty. */
  readsSoFar: number;
  lookupRps: number;
  hitRate: number;
  servedLookups: number;
  servedHits: number;
}

export interface MediaSummary {
  /** Per CDN: hits ÷ requests over the run, all areas together. */
  cdnHitRate: Record<string, number>;
  /** Per CDN and area: hits ÷ requests over the run. */
  edgeHitRate: Record<string, Partial<Record<RegionId, number>>>;
}

export class MediaTier {
  private readonly keys: ZipfKeys;
  private readonly areas: readonly UserArea[];
  private readonly sink: MediaTierSink;
  private readonly cdn: CdnSpec | null;
  private readonly bucket: BlobStorageSpec;
  private readonly bucketRegion: RegionId;
  private readonly capacityKeys: number;
  private readonly edges = new Map<RegionId, Edge>();
  private readonly edgeFlows = new Map<string, EdgeFrame>();
  /** This tick: requests per second reaching the entry, GETs reaching the bucket, and the share it refused. */
  private requestRps = 0;
  private getRps = 0;
  private refusedShare = 0;

  constructor(level: Level, media: MediaWorkload, graph: Graph, sink: MediaTierSink) {
    this.sink = sink;
    this.keys = new ZipfKeys(media.objects.count, media.objects.zipf);
    this.areas = userAreas(level);
    const entry = graph.nodes.get(graph.mediaEntryId!)!;
    this.cdn = entry.kind === 'cdn' ? entry : null;
    const bucketId = this.cdn ? graph.children.get(this.cdn.id)!.find((id) => graph.nodes.get(id)?.kind === 'blobStorage')! : entry.id;
    this.bucket = graph.nodes.get(bucketId) as BlobStorageSpec;
    this.bucketRegion = regionOf(this.bucket, level)!;
    this.capacityKeys = cacheCapacityKeys(CDN.edgeCacheGb, media.objects.sizeKb);
    for (const area of this.areas) {
      this.edges.set(area.near, { area: area.near, share: area.share, readsSoFar: 0, lookupRps: 0, hitRate: 0, servedLookups: 0, servedHits: 0 });
    }
  }

  /** Pushes this tick's media requests through the CDN (if any) and the bucket. */
  step(mediaRps: number, atSec: number): void {
    this.edgeFlows.clear();
    this.requestRps = mediaRps;
    let missRps = mediaRps;
    if (this.cdn) {
      const cdn = this.cdn;
      missRps = 0;
      for (const edge of this.edges.values()) {
        edge.lookupRps = mediaRps * edge.share;
        edge.hitRate = cacheHitRate({
          keys: this.keys,
          capacityKeys: this.capacityKeys,
          readsSoFar: edge.readsSoFar,
          readRps: edge.lookupRps,
          ttlSec: cdn.ttlSec,
        });
        edge.readsSoFar += edge.lookupRps * TICK_SEC;
        missRps += edge.lookupRps * (1 - edge.hitRate);
      }
      this.addEdge(cdn.id, this.bucket.id, missRps);
    }
    this.getRps = missRps;
    this.refusedShare = missRps > BLOB_STORAGE.readsPerSecPerPrefix ? 1 - BLOB_STORAGE.readsPerSecPerPrefix / missRps : 0;
    this.sink.fail(this.bucket.id, 'throttled', missRps * this.refusedShare * TICK_SEC, atSec);
    for (const edge of this.edges.values()) {
      edge.servedLookups += edge.lookupRps * TICK_SEC;
      edge.servedHits += edge.lookupRps * TICK_SEC * edge.hitRate;
    }
  }

  /** The id of the node the clients send media to. */
  get entryId(): string {
    return this.cdn?.id ?? this.bucket.id;
  }

  /** Walks one sampled media request from users near `area`. Its time to first byte in ms, or null if it failed. */
  probe(area: RegionId, rng: Rng): number | null {
    if (this.cdn && rng() < this.edges.get(area)!.hitRate) return edgeHitMs();
    if (rng() < this.refusedShare) return null;
    return this.cdn ? edgeMissMs(area, this.bucketRegion) : bucketGetMs(area, this.bucketRegion);
  }

  /** Live stats for the timeline, without `failedRps` (the simulation keeps that). */
  frame(nodeId: string): Omit<NodeFrame, 'failedRps'> | null {
    if (this.cdn && nodeId === this.cdn.id) {
      const edgeHitRates: Partial<Record<RegionId, number>> = {};
      for (const edge of this.edges.values()) edgeHitRates[edge.area] = edge.hitRate;
      const hits = [...this.edges.values()].reduce((sum, edge) => sum + edge.share * edge.hitRate, 0);
      return { arrivalRps: this.requestRps, instances: [], hitRate: hits, edgeHitRates };
    }
    if (nodeId === this.bucket.id) {
      const limit = BLOB_STORAGE.readsPerSecPerPrefix;
      return {
        arrivalRps: this.getRps,
        // One "machine": the prefix, as busy as its share of the limit.
        instances: [{ up: true, utilization: this.getRps / limit, queued: 0 }],
        acceptedRps: this.getRps * (1 - this.refusedShare),
        rateLimitRps: limit,
      };
    }
    return null;
  }

  /** This tick's flow on the media edges inside the design (the clients' edge is the simulation's). */
  edgeFlowsNow(): ReadonlyMap<string, EdgeFrame> {
    return this.edgeFlows;
  }

  summary(): MediaSummary {
    if (!this.cdn) return { cdnHitRate: {}, edgeHitRate: {} };
    let lookups = 0;
    let hits = 0;
    const byArea: Partial<Record<RegionId, number>> = {};
    for (const edge of this.edges.values()) {
      lookups += edge.servedLookups;
      hits += edge.servedHits;
      byArea[edge.area] = edge.servedLookups > 0 ? edge.servedHits / edge.servedLookups : 0;
    }
    return { cdnHitRate: { [this.cdn.id]: lookups > 0 ? hits / lookups : 0 }, edgeHitRate: { [this.cdn.id]: byArea } };
  }

  private addEdge(from: string, to: string, rps: number): void {
    this.edgeFlows.set(`${from}->${to}`, { rps, writeRps: 0 });
  }
}
