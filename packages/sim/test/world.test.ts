/** Chapter 4's world: regions and distance, DNS routing and failover, region outages, the CDN and the bucket. */
import { describe, expect, it } from 'vitest';
import { BLOB_STORAGE, CDN, DNS, SECONDS_PER_MONTH, USER_RTT_MS } from '../src/catalog.ts';
import { designCostUsdPerMonth, nodeCostsUsdPerMonth } from '../src/cost.ts';
import { peakLoad } from '../src/peak-load.ts';
import { LevelSchema, type Design, type Level } from '../src/schema.ts';
import { simulate } from '../src/simulate.ts';
import { validateDesign } from '../src/validate.ts';
import { bucketGetMs, byDistance, edgeHitMs, edgeMissMs, userRttMs } from '../src/world.ts';
import { makeLevel } from './fixtures.ts';

const THREE_AREAS = [
  { near: 'us-east-1', share: 0.5 },
  { near: 'eu-west-1', share: 0.3 },
  { near: 'ap-southeast-1', share: 0.2 },
] as const;

/** A media-only level: 1,000 objects, users in three areas, the bucket at home in us-east-1. */
function mediaLevel(rps: number, overrides: { media?: number; durationSec?: number } = {}): Level {
  return makeLevel({
    components: ['blobStorage', 'cdn', ...(overrides.media !== undefined ? (['appServer', 'loadBalancer', 'dns'] as const) : [])],
    durationSec: overrides.durationSec ?? 60,
    workload: {
      cpuMsPerRequest: 1,
      traffic: [{ atSec: 0, rps }],
      regions: { offered: ['us-east-1', 'eu-west-1', 'ap-southeast-1'], users: [...THREE_AREAS] },
      media: { share: overrides.media ?? 1, objects: { count: 1_000, label: 'segments', zipf: 0.8, sizeKb: 1_000 } },
    },
  });
}

/** A dynamic-only level in three regions, optionally with the busiest one going dark. */
function regionLevel(outage?: { atSec: number; untilSec?: number }): Level {
  return makeLevel({
    components: ['appServer', 'loadBalancer', 'dns'],
    durationSec: 120,
    workload: {
      cpuMsPerRequest: 1,
      traffic: [{ atSec: 0, rps: 1_000 }],
      regions: { offered: ['us-east-1', 'eu-west-1', 'ap-southeast-1'], users: [...THREE_AREAS] },
    },
    events: outage ? [{ kind: 'regionOutage', target: { pick: 'busiest' }, ...outage }] : [],
  });
}

const direct: Design = { nodes: [{ id: 'bucket', kind: 'blobStorage' }], edges: [{ from: 'clients', to: 'bucket' }] };
const viaCdn = (ttlSec: number): Design => ({
  nodes: [
    { id: 'cdn', kind: 'cdn', ttlSec },
    { id: 'bucket', kind: 'blobStorage' },
  ],
  edges: [
    { from: 'clients', to: 'cdn' },
    { from: 'cdn', to: 'bucket' },
  ],
});

type RegionName = 'us-east-1' | 'eu-west-1' | 'ap-southeast-1';
/** DNS in front of one load balancer and server per listed region. */
function dnsDesign(regions: readonly RegionName[], dns: { healthCheckIntervalSec?: 10 | 30; retryOtherRegion?: boolean } = {}): Design {
  return {
    nodes: [
      { id: 'dns', kind: 'dns', healthCheckIntervalSec: dns.healthCheckIntervalSec ?? 30, retryOtherRegion: dns.retryOtherRegion ?? false },
      ...regions.flatMap((region) => [
        { id: `lb-${region}`, kind: 'loadBalancer' as const, healthCheckIntervalSec: 30, retryOnConnectFailure: false, region },
        { id: `app-${region}`, kind: 'appServer' as const, size: 'xlarge' as const, instances: 1, region },
      ]),
    ],
    edges: [
      { from: 'clients', to: 'dns' },
      ...regions.flatMap((region) => [
        { from: 'dns', to: `lb-${region}` },
        { from: `lb-${region}`, to: `app-${region}` },
      ]),
    ],
  };
}

const codes = (design: Design, level: Level) => validateDesign(design, level).map((issue) => issue.code);

describe('distance', () => {
  it('adds the round trip between regions to the last mile', () => {
    expect(userRttMs('us-east-1', 'us-east-1')).toBe(USER_RTT_MS);
    expect(userRttMs('eu-west-1', 'us-east-1')).toBe(USER_RTT_MS + 75);
    expect(userRttMs('ap-southeast-1', 'us-east-1')).toBe(userRttMs('us-east-1', 'ap-southeast-1'));
  });

  it('orders regions nearest first, ties in the given order', () => {
    expect(byDistance('eu-west-1', ['ap-southeast-1', 'us-east-1', 'eu-west-1'], (r: RegionName) => r)).toEqual(['eu-west-1', 'us-east-1', 'ap-southeast-1']);
  });
});

describe('the level schema', () => {
  const parse = (workload: object, extra: object = {}) =>
    LevelSchema.safeParse({ ...makeLevel(), ...extra, workload: { ...makeLevel().workload, ...workload } }).success;

  it('needs user shares that add up to 1', () => {
    expect(parse({ regions: { offered: ['us-east-1'], users: [{ near: 'us-east-1', share: 1 }] } })).toBe(true);
    expect(parse({ regions: { offered: ['us-east-1'], users: [{ near: 'us-east-1', share: 0.9 }] } })).toBe(false);
  });

  it('turns media, CDNs and region outages away without regions', () => {
    const media = { share: 1, objects: { count: 10, label: 'x', zipf: 0, sizeKb: 1 } };
    expect(parse({ media })).toBe(false);
    expect(parse({}, { components: ['appServer', 'dns'] })).toBe(false);
    expect(parse({}, { events: [{ atSec: 1, kind: 'regionOutage', target: { pick: 'busiest' } }] })).toBe(false);
  });

  it('keeps regions apart from a data tier', () => {
    const data = { readShare: 0.5, keys: { count: 10, zipf: 0, valueKb: 1 } };
    expect(parse({ data, regions: { offered: ['us-east-1'], users: [{ near: 'us-east-1', share: 1 }] } })).toBe(false);
  });
});

describe('validation', () => {
  it('only places machines in regions the level offers', () => {
    const level = makeLevel();
    const placed: Design = { nodes: [{ id: 'app', kind: 'appServer', size: 'large', instances: 1, region: 'eu-west-1' }], edges: [{ from: 'clients', to: 'app' }] };
    expect(codes(placed, level)).toContain('region_not_offered');
    const twoRegions = makeLevel({
      workload: { regions: { offered: ['us-east-1', 'eu-west-1'], users: [{ near: 'us-east-1', share: 1 }] } },
    });
    expect(codes(placed, twoRegions)).toEqual([]);
    const singapore: Design = { ...placed, nodes: [{ ...placed.nodes[0]!, region: 'ap-southeast-1' } as Design['nodes'][number]] };
    expect(codes(singapore, twoRegions)).toContain('region_not_offered');
  });

  it('keeps a load balancer to its own region', () => {
    const design = dnsDesign(['us-east-1']);
    const crossed: Design = { ...design, edges: [...design.edges, { from: 'lb-us-east-1', to: 'app-eu' }], nodes: [...design.nodes, { id: 'app-eu', kind: 'appServer', size: 'large', instances: 1, region: 'eu-west-1' }] };
    expect(codes(crossed, regionLevel())).toContain('region_mismatch');
  });

  it('gives DNS one entry per region', () => {
    const design = dnsDesign(['us-east-1', 'eu-west-1']);
    const doubled: Design = {
      nodes: [...design.nodes, { id: 'app-2', kind: 'appServer', size: 'large', instances: 1, region: 'eu-west-1' }],
      edges: [...design.edges, { from: 'dns', to: 'app-2' }],
    };
    expect(codes(design, regionLevel())).toEqual([]);
    expect(codes(doubled, regionLevel())).toContain('duplicate_region');
  });

  it('needs a bucket behind the CDN, and somewhere for media to go', () => {
    const level = mediaLevel(1_000);
    expect(codes(viaCdn(3_600), level)).toEqual([]);
    expect(codes({ nodes: [{ id: 'cdn', kind: 'cdn', ttlSec: 60 }], edges: [{ from: 'clients', to: 'cdn' }] }, level)).toContain('needs_origin');
    expect(codes({ nodes: [], edges: [] }, level)).toContain('needs_media_entry');
    const two: Design = { nodes: [...direct.nodes, { id: 'b2', kind: 'blobStorage' }], edges: [...direct.edges] };
    expect(codes(two, level)).toContain('multiple_buckets');
  });

  it('sends nothing to the app tier in a media-only level, and needs both entries otherwise', () => {
    const mixed = mediaLevel(1_000, { media: 0.5 });
    const both: Design = {
      nodes: [...viaCdn(3_600).nodes, ...dnsDesign(['us-east-1']).nodes],
      edges: [...viaCdn(3_600).edges, ...dnsDesign(['us-east-1']).edges],
    };
    expect(codes(both, mixed)).toEqual([]);
    expect(codes(viaCdn(3_600), mixed)).toContain('no_entry');
    expect(codes(dnsDesign(['us-east-1']), mixed)).toContain('needs_media_entry');
  });
});

describe('media', () => {
  it('waits a round trip to the bucket plus its first byte, straight from the bucket', () => {
    const result = simulate(mediaLevel(1_000), direct);
    expect(result.availability).toBe(1);
    expect(result.latency.p99MsByArea).toEqual({
      'us-east-1': bucketGetMs('us-east-1', 'us-east-1'),
      'eu-west-1': bucketGetMs('eu-west-1', 'us-east-1'),
      'ap-southeast-1': bucketGetMs('ap-southeast-1', 'us-east-1'),
    });
  });

  it('answers hits at the edge, and sends misses the same distance as the user', () => {
    const result = simulate(mediaLevel(1_000, { durationSec: 120 }), viaCdn(86_400));
    expect(result.latency.p50Ms).toBe(edgeHitMs());
    // Each edge starts empty: its first fetch of every object is a miss.
    expect(result.media.edgeHitRate.cdn!['ap-southeast-1']).toBeLessThan(1);
    expect(result.media.edgeHitRate.cdn!['us-east-1']!).toBeGreaterThan(result.media.edgeHitRate.cdn!['ap-southeast-1']!);
    expect(edgeMissMs('eu-west-1', 'us-east-1')).toBe(CDN.edgeServeMs + bucketGetMs('eu-west-1', 'us-east-1'));
  });

  it('forgets objects sooner with a shorter TTL', () => {
    const short = simulate(mediaLevel(1_000), viaCdn(60)).media.cdnHitRate.cdn!;
    const long = simulate(mediaLevel(1_000), viaCdn(3_600)).media.cdnHitRate.cdn!;
    expect(short).toBeLessThan(long);
  });

  it('refuses GETs beyond the per-prefix limit, and only those', () => {
    const limit = BLOB_STORAGE.readsPerSecPerPrefix;
    expect(simulate(mediaLevel(limit), direct).availability).toBe(1);
    const over = simulate(mediaLevel(limit * 2), direct);
    expect(over.availability).toBeCloseTo(0.5, 9);
    expect(over.causes).toMatchObject([{ nodeId: 'bucket', reason: 'throttled' }]);
    expect(over.causes[0]!.requests).toBeCloseTo(limit * 60, 3);
    // A warm CDN takes the bucket back under its limit.
    expect(simulate(mediaLevel(limit * 2), viaCdn(3_600)).availability).toBeGreaterThan(0.99);
  });

  it('reads the bucket as busy as its share of the limit, and the CDN as unmetered', () => {
    const load = peakLoad(mediaLevel(2_750), direct).nodes.bucket!;
    expect(load).toMatchObject({ utilization: 0.5, rateLimitRps: BLOB_STORAGE.readsPerSecPerPrefix });
    const cdn = peakLoad(mediaLevel(2_750), viaCdn(3_600)).nodes;
    expect(cdn.cdn).toMatchObject({ unmetered: true, utilization: 0 });
    expect(cdn.bucket!.load).toBeCloseTo(2_750 * (1 - cdn.cdn!.hitRate!), 6);
  });
});

describe('DNS routing', () => {
  it('sends each area to the nearest region', () => {
    const result = simulate(regionLevel(), dnsDesign(['us-east-1', 'eu-west-1']));
    const load = peakLoad(regionLevel(), dnsDesign(['us-east-1', 'eu-west-1'])).nodes;
    expect(load.dns!.routes).toEqual([
      { area: 'us-east-1', share: 0.5, targetId: 'lb-us-east-1' },
      { area: 'eu-west-1', share: 0.3, targetId: 'lb-eu-west-1' },
      { area: 'ap-southeast-1', share: 0.2, targetId: 'lb-eu-west-1' },
    ]);
    expect(load['app-us-east-1']!.arrivalRps).toBeCloseTo(500, 9);
    expect(load['app-eu-west-1']!.arrivalRps).toBeCloseTo(500, 9);
    // Asia crosses to Ireland: 170 ms more than the others.
    const byArea = result.latency.p99MsByArea;
    expect(byArea['ap-southeast-1']! - byArea['eu-west-1']!).toBeGreaterThan(160);
  });

  it('prices the hosted zone and a health check per region, double for 10-second checks', () => {
    const costs = (interval: 10 | 30) => nodeCostsUsdPerMonth(dnsDesign(['us-east-1', 'eu-west-1'], { healthCheckIntervalSec: interval }), regionLevel()).dns;
    expect(costs(30)).toBe(DNS.usdPerMonth + 2 * DNS.usdPerHealthCheck);
    expect(costs(10)).toBe(DNS.usdPerMonth + 4 * DNS.usdPerHealthCheck);
  });
});

describe('region outages', () => {
  it('darkens the busiest region, and DNS takes it out after enough failed checks', () => {
    const result = simulate(regionLevel({ atSec: 20 }), dnsDesign(['us-east-1', 'eu-west-1']));
    const events = result.events.map((event) => [event.atSec, event.kind, event.region]);
    expect(events).toContainEqual([20, 'regionDown', 'us-east-1']);
    // Checks every 30 s: failed at 30, 60 and 90.
    expect(events).toContainEqual([90, 'removedFromRotation', 'us-east-1']);
    // Until then, North America's half of the requests fails.
    const failed = result.causes.reduce((sum, cause) => sum + cause.requests, 0);
    expect(failed).toBeCloseTo(1_000 * 0.5 * 70, -2);
    expect(result.causes.every((cause) => cause.reason === 'region_down')).toBe(true);
  });

  it('notices sooner with 10-second checks', () => {
    const result = simulate(regionLevel({ atSec: 20 }), dnsDesign(['us-east-1', 'eu-west-1'], { healthCheckIntervalSec: DNS.healthCheckIntervalsSec[0] }));
    expect(result.events.find((event) => event.kind === 'removedFromRotation')?.atSec).toBe(40);
  });

  it('loses nothing when clients retry in another region, at the price of the trip', () => {
    const level = regionLevel({ atSec: 20 });
    const result = simulate(level, dnsDesign(['us-east-1', 'eu-west-1'], { retryOtherRegion: true }));
    expect(result.availability).toBe(1);
    expect(result.latency.p99MsByArea['us-east-1']!).toBeGreaterThan(userRttMs('us-east-1', 'us-east-1') + userRttMs('us-east-1', 'eu-west-1'));
  });

  it('brings the region back when the outage ends', () => {
    const result = simulate(regionLevel({ atSec: 20, untilSec: 40 }), dnsDesign(['us-east-1', 'eu-west-1']));
    const kinds = result.events.map((event) => `${event.atSec} ${event.kind}`);
    expect(kinds).toContain('40 regionRestored');
    expect(kinds.some((kind) => kind.endsWith('removedFromRotation'))).toBe(false);
  });

  it('fails everything after the outage without a second region', () => {
    const level = regionLevel({ atSec: 30 });
    const one: Design = {
      nodes: [{ id: 'app', kind: 'appServer', size: 'xlarge', instances: 1 }],
      edges: [{ from: 'clients', to: 'app' }],
    };
    expect(simulate(level, one).availability).toBeCloseTo(30 / 120, 6);
  });

  it('reads the survivor carrying the dark region after the outage', () => {
    const reading = peakLoad(regionLevel({ atSec: 20 }), dnsDesign(['us-east-1', 'eu-west-1'])).afterRegionOutage!;
    expect(reading.region).toBe('us-east-1');
    expect(reading.nodes['app-eu-west-1']!.arrivalRps).toBeCloseTo(1_000, 9);
    expect(reading.nodes['app-us-east-1']).toBeUndefined();
  });
});

describe('use-billed cost', () => {
  it('prices requests for a 30-day month at the run average, and the data stored', () => {
    const level = mediaLevel(1_000);
    const month = 1_000 * SECONDS_PER_MONTH;
    const storedGb = (1_000 * 1_000) / 1e6;
    expect(designCostUsdPerMonth(direct, level)).toBeCloseTo((month * BLOB_STORAGE.usdPerMillionReads) / 1e6 + storedGb * BLOB_STORAGE.usdPerGbMonth, 6);
    const costs = nodeCostsUsdPerMonth(viaCdn(3_600), level);
    expect(costs.cdn).toBeCloseTo((month * CDN.usdPerMillionRequests) / 1e6, 6);
    // Behind the CDN the bucket only pays for the edges' misses.
    expect(costs.bucket!).toBeLessThan(designCostUsdPerMonth(direct, level) / 10);
  });
});

describe('levels without regions', () => {
  it('report no areas', () => {
    expect(simulate(makeLevel(), { nodes: [{ id: 'app', kind: 'appServer', size: 'large', instances: 1 }], edges: [{ from: 'clients', to: 'app' }] }).latency.p99MsByArea).toEqual({});
  });
});
