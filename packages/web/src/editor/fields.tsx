/**
 * The inspector's settings for each component kind. `FIELDS` has an entry for every kind in the engine's
 * `ComponentKind`; the inspector picks one by the selected node's kind.
 *
 * The fields show each option's capacity and price. The inspector shows the expected peak utilization under them
 * (`ExpectedLoad`), with the arithmetic, never a predicted latency: reading that is the run's job.
 */
import {
  API_GATEWAY,
  APP_SERVER_SIZES,
  BLOB_STORAGE,
  CACHE,
  CACHE_SIZES,
  CACHE_TTLS,
  CDN,
  CDN_TTLS,
  cacheCapacityKeys,
  DATABASE_SIZES,
  DNS,
  HEALTH_CHECK,
  QUEUE,
  QUEUE_SIZES,
  READ_YOUR_WRITES_WINDOWS,
  outgoingCalls,
  REPLICATION,
  SERVICE_CALLS,
  serviceModel,
  SHARDING,
  USER_RTT_MS,
  workOf,
  workerThroughput,
  type AppServerSize,
  type AppServerSpec,
  type BlobStorageSpec,
  type LoadBalancerSpec,
  type CacheSize,
  type ComponentKind,
  type DatabaseSize,
  type Level,
  type NodeSpec,
  type QueueSize,
  type RegionId,
} from '@five-nines/sim';
import { useCallback, useRef, type ComponentType } from 'react';
import type { SpecOf } from '../components/registry.ts';
import { formatCompact, formatCount, formatDurationShort, formatUsd } from '../format.ts';
import { HEALTH_CHECK_INTERVALS, MAX_INSTANCES, MIN_INSTANCES } from './config.ts';
import { ChoicePreview, SegmentedControl, Stepper, Toggle, type SegmentedOption } from './controls.tsx';
import { regionNames } from '../theme/index.ts';

export interface FieldsProps<K extends ComponentKind> {
  spec: SpecOf<K>;
  onChange(node: NodeSpec): void;
  level: Level;
}

export interface NodeFieldsProps {
  spec: NodeSpec;
  onChange(node: NodeSpec): void;
  /** The node a hovered option would make, or null when the hover ends (`ChoicePreview`). */
  onPreview?: (node: NodeSpec | null) => void;
  level: Level;
}

/**
 * The settings for any node, by its kind. A hovered option previews its choice: the fields make the change as usual,
 * and while previewing it goes to `onPreview` instead of `onChange`, so a preview is exactly the change a click makes.
 */
export function NodeFields({ spec, onChange, onPreview, level }: NodeFieldsProps) {
  const previewing = useRef(false);
  const route = (node: NodeSpec) => (previewing.current ? onPreview?.(node) : onChange(node));
  const preview = useCallback(
    (choose: (() => void) | null) => {
      if (!choose) return onPreview?.(null);
      previewing.current = true;
      try {
        choose();
      } finally {
        previewing.current = false;
      }
    },
    [onPreview],
  );
  // TypeScript can't relate `spec.kind` to the matching entry's props; the registry's type guarantees it.
  const Fields = FIELDS[spec.kind] as ComponentType<FieldsProps<ComponentKind>>;
  return (
    <ChoicePreview.Provider value={onPreview ? preview : null}>
      <Fields spec={spec} onChange={route} level={level} />
    </ChoicePreview.Provider>
  );
}

// ---------------------------------------------------------------------------
// App server and load balancer
// ---------------------------------------------------------------------------

const APP_SIZE_OPTIONS: SegmentedOption<AppServerSize>[] = (Object.keys(APP_SERVER_SIZES) as AppServerSize[]).map((size) => ({
  value: size,
  label: size,
  detail: (
    <>
      <span>{APP_SERVER_SIZES[size].vcpu} vCPU</span>
      <span>{formatUsd(APP_SERVER_SIZES[size].usdPerMonth)}</span>
    </>
  ),
}));

function AppServerFields({ spec, onChange, level }: FieldsProps<'appServer'>) {
  const { vcpu, usdPerMonth } = APP_SERVER_SIZES[spec.size];
  return (
    <>
      <RegionField spec={spec} onChange={onChange} level={level} />
      <ServicesField spec={spec} onChange={onChange} level={level} />
      <div className="field">
        <div className="field__label">Size</div>
        <SegmentedControl label="Size" options={APP_SIZE_OPTIONS} value={spec.size} onChange={(size) => onChange({ ...spec, size })} />
        <p className="field__help">Each vCPU works on one request at a time. Prices are per instance per month.</p>
      </div>
      <div className="field">
        <div className="field__label">Instances</div>
        <div className="field__row">
          <Stepper
            label="Instances"
            value={spec.instances}
            min={MIN_INSTANCES}
            max={MAX_INSTANCES}
            onChange={(instances) => onChange({ ...spec, instances })}
          />
          <span className="field__aside num">{vcpu * spec.instances} vCPU total</span>
        </div>
        <p className="field__help">
          {spec.instances} × {formatUsd(usdPerMonth)}. More than one instance needs a load balancer in front.
        </p>
      </div>
      <CallFields spec={spec} onChange={onChange} level={level} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Services: what an app server runs, and how it calls the others
// ---------------------------------------------------------------------------

/** Which services this group runs, in a level with services: one, or several where the level allows a monolith. */
function ServicesField({ spec, onChange, level }: FieldsProps<'appServer'>) {
  const services = level.workload.services;
  if (!services) return null;
  const monolith = level.workload.monolith === true;
  const runs = spec.services ?? [];
  const set = (id: string, on: boolean) => {
    const next = monolith ? services.map((s) => s.id).filter((s) => (s === id ? on : runs.includes(s))) : on ? [id] : [];
    onChange(next.length > 0 ? { ...spec, services: next } : withoutServices(spec));
  };
  return (
    <div className="field">
      <div className="field__label">Runs</div>
      <div className="field__toggles">
        {services.map((service) => (
          <Toggle key={service.id} label={`${service.label} · ${formatCount(service.cpuMs)} ms`} checked={runs.includes(service.id)} onChange={(on) => set(service.id, on)} />
        ))}
      </div>
      <p className="field__help">
        {monolith
          ? 'One program can run several services: their calls to each other stay in-process, with no network trip. They also share every crash.'
          : 'Each group of servers runs one service. CPU is per call to it.'}
      </p>
    </div>
  );
}

function withoutServices(spec: AppServerSpec): AppServerSpec {
  const { services: _services, ...rest } = spec;
  return rest;
}

const CALL_TIMEOUT_OPTIONS: SegmentedOption<number>[] = [
  { value: 0, label: 'none' },
  ...SERVICE_CALLS.timeoutsMs.map((ms) => ({ value: ms, label: `${formatCount(ms)} ms` })),
];
const RETRY_OPTIONS: SegmentedOption<number>[] = Array.from({ length: SERVICE_CALLS.maxRetries + 1 }, (_, n) => ({ value: n, label: String(n) }));

/**
 * How this group calls services on other servers: shown only when it makes such calls. Fallback only when one of
 * them is optional; the retry budget only once it retries.
 */
function CallFields({ spec, onChange, level }: FieldsProps<'appServer'>) {
  const model = serviceModel(level);
  if (!model) return null;
  const runs = new Set((spec.services ?? []).filter((id) => model.services.has(id)));
  const remote = [...runs]
    .flatMap((id) => outgoingCalls(workOf(model, runs, id, false)))
    .filter((call) => !call.async);
  if (remote.length === 0) return null;
  const optional = remote.some((call) => call.call.optional);
  const retries = spec.retries ?? 0;
  const set = (patch: Partial<AppServerSpec>) => {
    const next: AppServerSpec = { ...spec, ...patch };
    for (const key of ['callTimeoutMs', 'retries', 'retryBudget', 'fallback'] as const) {
      if (next[key] === undefined || next[key] === false || next[key] === 0) delete next[key];
    }
    if (!next.retries) delete next.retryBudget;
    onChange(next);
  };
  return (
    <>
      <div className="field">
        <div className="field__label">Call timeout</div>
        <SegmentedControl
          label="Call timeout"
          options={CALL_TIMEOUT_OPTIONS}
          value={spec.callTimeoutMs ?? 0}
          onChange={(ms) => set({ callTimeoutMs: ms === 0 ? undefined : (ms as AppServerSpec['callTimeoutMs']) })}
        />
        <p className="field__help">
          How long it waits for another service before giving up on the call. None waits as long as the callee takes,
          holding one of its {SERVICE_CALLS.inFlightPerVcpu} in-flight slots per vCPU all the while.
        </p>
      </div>
      <div className="field">
        <div className="field__label">Retries</div>
        <SegmentedControl label="Retries" options={RETRY_OPTIONS} value={retries} onChange={(n) => set({ retries: n })} />
        <p className="field__help">Tries a failed or timed-out call again, up to this many times. Each retry is another call for the callee.</p>
        {retries > 0 && (
          <Toggle
            label={`Retry budget: at most ${formatCount(SERVICE_CALLS.retryBudgetShare * 100)}% extra`}
            checked={spec.retryBudget === true}
            onChange={(retryBudget) => set({ retryBudget })}
          />
        )}
      </div>
      {optional && (
        <div className="field">
          <Toggle label="Fallback for optional calls" checked={spec.fallback === true} onChange={(fallback) => set({ fallback })} />
          <p className="field__help">
            When an optional call fails or times out, answer without it (no recommendations, a default widget) instead of
            failing the request.
          </p>
        </div>
      )}
    </>
  );
}

const INTERVAL_OPTIONS: SegmentedOption<number>[] = HEALTH_CHECK_INTERVALS.map((sec) => ({ value: sec, label: `${sec} s` }));

function LoadBalancerFields({ spec, onChange, level }: FieldsProps<'loadBalancer'>) {
  const detectSec = spec.healthCheckIntervalSec * HEALTH_CHECK.unhealthyThreshold;
  return (
    <>
      <RegionField spec={spec} onChange={onChange} level={level} />
      <div className="field">
        <div className="field__label">Health-check interval</div>
        <SegmentedControl
          label="Health-check interval"
          options={INTERVAL_OPTIONS}
          value={spec.healthCheckIntervalSec}
          onChange={(healthCheckIntervalSec) => onChange({ ...spec, healthCheckIntervalSec })}
        />
        <p className="field__help">
          How often the balancer probes each instance. After {HEALTH_CHECK.unhealthyThreshold} failed checks (about{' '}
          {detectSec} s here) a dead instance leaves rotation.
        </p>
      </div>
      <div className="field">
        <Toggle
          label="Retry on connection failure"
          checked={spec.retryOnConnectFailure}
          onChange={(retryOnConnectFailure) => onChange({ ...spec, retryOnConnectFailure })}
        />
        <p className="field__help">
          When an instance refuses the connection (it has crashed), send the request to another instance instead of
          failing it. Safe because the request never started.
        </p>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Data tier
// ---------------------------------------------------------------------------

const CACHE_SIZE_OPTIONS: SegmentedOption<CacheSize>[] = (Object.keys(CACHE_SIZES) as CacheSize[]).map((size) => ({
  value: size,
  label: size,
  detail: (
    <>
      <span>{CACHE_SIZES[size].memoryGb} GB</span>
      <span>{formatUsd(CACHE_SIZES[size].usdPerMonth)}</span>
    </>
  ),
}));

const TTL_OPTIONS: SegmentedOption<number>[] = CACHE_TTLS.map((sec) => ({ value: sec, label: formatDurationShort(sec) }));

function CacheFields({ spec, onChange, level }: FieldsProps<'cache'>) {
  const valueKb = level.workload.data?.keys.valueKb;
  const holds = valueKb === undefined ? null : cacheCapacityKeys(CACHE_SIZES[spec.size].memoryGb, valueKb);
  return (
    <>
      <div className="field">
        <div className="field__label">Memory</div>
        <SegmentedControl label="Memory" options={CACHE_SIZE_OPTIONS} value={spec.size} onChange={(size) => onChange({ ...spec, size })} />
        <p className="field__help">
          {holds !== null && (
            <>
              Holds {formatCount(holds)} values of {formatCount(valueKb!)} KB, the most popular ones.{' '}
            </>
          )}
          Every size serves {formatCompact(CACHE.opsPerSec)} lookups a second. It starts empty and fills as data is read.
        </p>
      </div>
      <div className="field">
        <div className="field__label">Expiry (TTL)</div>
        <SegmentedControl
          label="Expiry"
          options={TTL_OPTIONS}
          value={spec.ttlSec}
          onChange={(ttlSec) => onChange({ ...spec, ttlSec })}
        />
        <p className="field__help">
          How long a cached value lives before the next read fetches it again. Longer keeps more reads in the cache;
          shorter keeps the data fresher, since a cached value can be up to this old.
        </p>
      </div>
      <div className="field">
        <Toggle
          label="Invalidate on write"
          checked={spec.invalidateOnWrite ?? false}
          onChange={(invalidateOnWrite) => onChange({ ...spec, invalidateOnWrite })}
        />
        <p className="field__help">
          Every write deletes its key from the cache, so the next read fetches the new value. Each write costs the cache
          one more operation.
        </p>
      </div>
      <div className="field">
        <Toggle
          label="Coalesce misses"
          checked={spec.coalesceMisses ?? false}
          onChange={(coalesceMisses) => onChange({ ...spec, coalesceMisses })}
        />
        <p className="field__help">
          When many reads miss on the same key at once, one goes to the database and the rest wait for its answer.
        </p>
      </div>
      <div className="field">
        <Toggle
          label="Replicated"
          checked={spec.replicated ?? false}
          onChange={(replicated) => onChange({ ...spec, replicated })}
        />
        <p className="field__help">
          A standby copy takes over, contents intact, if the cache node restarts. Costs {CACHE.replicatedCostFactor}× the
          memory price.
        </p>
      </div>
    </>
  );
}

const DATABASE_SIZE_OPTIONS: SegmentedOption<DatabaseSize>[] = (Object.keys(DATABASE_SIZES) as DatabaseSize[]).map((size) => ({
  value: size,
  label: size,
  detail: (
    <>
      <span>{formatCompact(DATABASE_SIZES[size].readsPerSec)} r/s</span>
      <span>{formatCompact(DATABASE_SIZES[size].writesPerSec)} w/s</span>
      <span>{formatUsd(DATABASE_SIZES[size].usdPerMonth)}</span>
    </>
  ),
}));

function DatabaseFields({ spec, onChange }: FieldsProps<'database'>) {
  const { readsPerSec, writesPerSec } = DATABASE_SIZES[spec.size];
  return (
    <div className="field">
      <div className="field__label">Size</div>
      <SegmentedControl label="Size" options={DATABASE_SIZE_OPTIONS} value={spec.size} onChange={(size) => onChange({ ...spec, size })} />
      <p className="field__help">
        Reads per second, or writes per second: they share the machine, so one write costs as much as{' '}
        {readsPerSec / writesPerSec} reads. Every write goes to this primary.
      </p>
    </div>
  );
}

const PIN_OPTIONS: SegmentedOption<number>[] = READ_YOUR_WRITES_WINDOWS.map((sec) => ({
  value: sec,
  label: sec === 0 ? 'Off' : `${sec} s`,
}));

function ReadReplicasFields({ spec, onChange }: FieldsProps<'readReplicas'>) {
  return (
    <>
      <div className="field">
        <div className="field__label">Size</div>
        <SegmentedControl label="Size" options={DATABASE_SIZE_OPTIONS} value={spec.size} onChange={(size) => onChange({ ...spec, size })} />
        <p className="field__help">
          Each replica is a full copy: it serves an equal share of the reads and replays every write, at{' '}
          {REPLICATION.replayCost * 100}% of what the write cost the primary. Prices are per replica.
        </p>
      </div>
      <div className="field">
        <div className="field__label">Replicas</div>
        <div className="field__row">
          <Stepper
            label="Replicas"
            value={spec.count}
            min={1}
            max={REPLICATION.maxCount}
            onChange={(count) => onChange({ ...spec, count })}
          />
          <span className="field__aside num">{formatUsd(DATABASE_SIZES[spec.size].usdPerMonth * spec.count)}</span>
        </div>
        <p className="field__help">
          Replicas lag behind the primary: {REPLICATION.baseLagSec} s when idle, {REPLICATION.baseLagSec} s ÷ (1 − busy)
          when not, and further every second they're overloaded.
        </p>
      </div>
      <div className="field">
        <div className="field__label">Read-your-writes window</div>
        <SegmentedControl
          label="Read-your-writes window"
          options={PIN_OPTIONS}
          value={spec.readYourWritesSec}
          onChange={(readYourWritesSec) => onChange({ ...spec, readYourWritesSec })}
        />
        <p className="field__help">
          For this long after a user writes, send that user's reads to the primary instead, so they always see their
          own write. The primary has to handle those reads too.
        </p>
      </div>
    </>
  );
}

function ShardsFields({ spec, onChange, level }: FieldsProps<'shards'>) {
  const keys = level.workload.data?.shardKeys ?? [];
  return (
    <>
      <div className="field">
        <div className="field__label">Shard key</div>
        {keys.length > 0 ? (
          <SegmentedControl
            label="Shard key"
            options={keys.map((key) => ({ value: key.id, label: key.label }))}
            value={spec.shardKey}
            onChange={(shardKey) => onChange({ ...spec, shardKey })}
          />
        ) : (
          <p className="field__help">This level's data has no shard keys to choose from.</p>
        )}
        <p className="field__help">
          Which part of each record decides its shard. Every read and write of a record goes to that one shard, so a key
          that lumps the busy records together loads one shard and idles the rest.
        </p>
      </div>
      <div className="field">
        <div className="field__label">Size of each shard</div>
        <SegmentedControl label="Size of each shard" options={DATABASE_SIZE_OPTIONS} value={spec.size} onChange={(size) => onChange({ ...spec, size })} />
        <p className="field__help">Each shard is a database of its own, with this capacity and price.</p>
      </div>
      <div className="field">
        <div className="field__label">Shards</div>
        <div className="field__row">
          <Stepper
            label="Shards"
            value={spec.count}
            min={SHARDING.minCount}
            max={SHARDING.maxCount}
            onChange={(count) => onChange({ ...spec, count })}
          />
          <span className="field__aside num">{formatUsd(DATABASE_SIZES[spec.size].usdPerMonth * spec.count)}</span>
        </div>
        <p className="field__help">
          {spec.count} × {formatCompact(DATABASE_SIZES[spec.size].writesPerSec)} writes a second, if the key spreads them
          evenly.
        </p>
      </div>
    </>
  );
}

const QUEUE_SIZE_OPTIONS: SegmentedOption<QueueSize>[] = (Object.keys(QUEUE_SIZES) as QueueSize[]).map((size) => ({
  value: size,
  label: size,
  detail: (
    <>
      <span>{formatCompact(QUEUE_SIZES[size].maxDepth)}</span>
      <span>{formatUsd(QUEUE_SIZES[size].usdPerMonth)}</span>
    </>
  ),
}));

function QueueFields({ spec, onChange, level }: FieldsProps<'queue'>) {
  const payments = level.workload.payments;
  const perWorker = payments ? workerThroughput(payments) : null;
  return (
    <>
      <div className="field">
        <div className="field__label">Holds</div>
        <SegmentedControl label="Holds" options={QUEUE_SIZE_OPTIONS} value={spec.size} onChange={(size) => onChange({ ...spec, size })} />
        <p className="field__help">
          The most orders it can hold waiting. App servers answer as soon as an order is on the queue; when it is full,
          new orders are turned away.
        </p>
      </div>
      <div className="field">
        <div className="field__label">Workers</div>
        <div className="field__row">
          <Stepper
            label="Workers"
            value={spec.workers}
            min={1}
            max={QUEUE.maxWorkers}
            onChange={(workers) => onChange({ ...spec, workers })}
          />
          <span className="field__aside num">{formatUsd(QUEUE.workerUsdPerMonth * spec.workers)}</span>
        </div>
        <p className="field__help">
          Each worker keeps {QUEUE.workerConcurrency} charges in flight
          {perWorker !== null && payments && (
            <>
              {' '}
              and, at the provider's {formatCount(payments.latencyMs)} ms a charge, makes {formatCompact(perWorker)} a
              second; {spec.workers} make {formatCompact(perWorker * spec.workers)} a second
            </>
          )}
          . {formatUsd(QUEUE.workerUsdPerMonth)} a month each.
        </p>
      </div>
    </>
  );
}

function PaymentProviderFields({ level }: FieldsProps<'paymentProvider'>) {
  const payments = level.workload.payments;
  return (
    <div className="field">
      <div className="field__label">Payment provider</div>
      <p className="field__help">
        Someone else's service: nothing to configure.
        {payments && (
          <>
            {' '}
            Each charge takes {formatCount(payments.latencyMs)} ms, and it accepts at most{' '}
            {formatCount(payments.rateLimitRps)} calls a second. Calls over that are refused.
          </>
        )}
      </p>
    </div>
  );
}

function BlobStorageFields({ spec, onChange, level }: FieldsProps<'blobStorage'>) {
  return (
    <>
      <RegionField spec={spec} onChange={onChange} level={level} />
      <div className="field">
        <div className="field__label">Blob storage</div>
        <p className="field__help">
          Nothing to size: it holds every object. Each GET waits {formatCount(BLOB_STORAGE.firstByteMs)} ms for its first
          byte, plus the trip there, and it serves {formatCount(BLOB_STORAGE.readsPerSecPerPrefix)} GETs a second: it
          refuses the rest. You pay per GET and per GB stored.
        </p>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Worldwide: regions, the CDN, DNS routing
// ---------------------------------------------------------------------------

/** Where a machine runs, in a level that offers more than one region. Nothing elsewhere. */
function RegionField({ spec, onChange, level }: { spec: AppServerSpec | LoadBalancerSpec | BlobStorageSpec; onChange(node: NodeSpec): void; level: Level }) {
  const offered = level.workload.regions?.offered ?? [];
  if (offered.length < 2) return null;
  const options: SegmentedOption<RegionId>[] = offered.map((region) => ({
    value: region,
    label: region,
    detail: <span>{regionNames[region].place}</span>,
  }));
  return (
    <div className="field">
      <div className="field__label">Region</div>
      <SegmentedControl
        label="Region"
        options={options}
        value={spec.region ?? offered[0]!}
        onChange={(region) => onChange({ ...spec, region } as NodeSpec)}
      />
      <p className="field__help">
        Users near a region reach it in {formatCount(USER_RTT_MS)} ms; a farther one adds the trip between regions.
      </p>
    </div>
  );
}

const EDGE_TTL_OPTIONS: SegmentedOption<number>[] = CDN_TTLS.map((sec) => ({ value: sec, label: formatDurationShort(sec) }));

function CdnFields({ spec, onChange }: FieldsProps<'cdn'>) {
  return (
    <div className="field">
      <div className="field__label">Edge expiry (TTL)</div>
      <SegmentedControl
        label="Edge expiry (TTL)"
        options={EDGE_TTL_OPTIONS}
        value={spec.ttlSec}
        onChange={(ttlSec) => onChange({ ...spec, ttlSec })}
      />
      <p className="field__help">
        How long an edge keeps a copy before fetching it again. A hit answers in{' '}
        {formatCount(CDN.edgeRttMs + CDN.edgeServeMs)} ms from anywhere; a miss goes all the way to the bucket. Every
        area's edges start empty.
      </p>
    </div>
  );
}

const DNS_INTERVAL_OPTIONS: SegmentedOption<number>[] = DNS.healthCheckIntervalsSec.map((sec) => ({
  value: sec,
  label: `${sec} s`,
  detail: <span>{formatUsd(DNS.usdPerHealthCheck * (sec === 10 ? 2 : 1))}/region</span>,
}));

function DnsFields({ spec, onChange }: FieldsProps<'dns'>) {
  return (
    <>
      <div className="field">
        <div className="field__label">Health-check interval</div>
        <SegmentedControl
          label="Health-check interval"
          options={DNS_INTERVAL_OPTIONS}
          value={spec.healthCheckIntervalSec}
          onChange={(sec) => onChange({ ...spec, healthCheckIntervalSec: sec === 10 ? 10 : 30 })}
        />
        <p className="field__help">
          Each user goes to the nearest region in rotation. After {DNS.failureThreshold} failed checks (about{' '}
          {spec.healthCheckIntervalSec * DNS.failureThreshold} s here) a dark region leaves it.
        </p>
      </div>
      <div className="field">
        <Toggle
          label="Retry in another region"
          checked={spec.retryOtherRegion}
          onChange={(retryOtherRegion) => onChange({ ...spec, retryOtherRegion })}
        />
        <p className="field__help">
          When a region refuses the connection, the user's app tries the next-nearest region once, at the price of the
          longer trip.
        </p>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// The API gateway
// ---------------------------------------------------------------------------

const RATE_LIMIT_OPTIONS: SegmentedOption<number>[] = [
  { value: 0, label: 'off' },
  ...API_GATEWAY.rateLimitsRps.map((rps) => ({ value: rps, label: formatCompact(rps) })),
];

function ApiGatewayFields({ spec, onChange, level }: FieldsProps<'apiGateway'>) {
  const classes = level.workload.classes ?? [];
  const authorizers = (level.workload.services ?? []).filter((service) => service.authorizer);
  const setLimit = (classId: string, rps: number) => {
    const rateLimits = { ...spec.rateLimits };
    if (rps === 0) delete rateLimits[classId];
    else rateLimits[classId] = rps;
    const { rateLimits: _old, ...rest } = spec;
    onChange(Object.keys(rateLimits).length > 0 ? { ...rest, rateLimits } : rest);
  };
  return (
    <>
      <div className="field">
        <div className="field__label">Routes</div>
        <p className="field__help">
          {classes.map((c) => `${c.path} → ${level.workload.services?.find((s) => s.id === c.entry)?.label ?? c.entry}`).join(' · ')}.
          Connect it to the servers (or load balancer) running each service. It adds {formatCount(API_GATEWAY.latencyMs)} ms.
        </p>
      </div>
      {classes.map((c) => (
        <div className="field" key={c.id}>
          <div className="field__label">Rate limit: {c.label}</div>
          <SegmentedControl
            label={`Rate limit for ${c.label}`}
            options={RATE_LIMIT_OPTIONS}
            value={spec.rateLimits?.[c.id] ?? 0}
            onChange={(rps) => setLimit(c.id, rps)}
          />
        </div>
      ))}
      {classes.length > 0 && (
        <p className="field__help">Requests a second each kind may send. Over the limit, the gateway answers "slow down" at once: they fail, but cheaply.</p>
      )}
      {authorizers.length > 0 && (
        <div className="field">
          <Toggle
            label="Check tokens here"
            checked={spec.tokenChecks === true}
            onChange={(tokenChecks) => {
              const { tokenChecks: _old, ...rest } = spec;
              onChange(tokenChecks ? { ...rest, tokenChecks } : rest);
            }}
          />
          <p className="field__help">
            The gateway verifies each request's signed token itself, so no service needs to call{' '}
            {authorizers.map((service) => service.label).join(' or ')} to ask who the user is.
          </p>
        </div>
      )}
    </>
  );
}

const FIELDS: { [K in ComponentKind]: ComponentType<FieldsProps<K>> } = {
  appServer: AppServerFields,
  loadBalancer: LoadBalancerFields,
  cache: CacheFields,
  database: DatabaseFields,
  readReplicas: ReadReplicasFields,
  shards: ShardsFields,
  queue: QueueFields,
  paymentProvider: PaymentProviderFields,
  blobStorage: BlobStorageFields,
  cdn: CdnFields,
  dns: DnsFields,
  apiGateway: ApiGatewayFields,
};
