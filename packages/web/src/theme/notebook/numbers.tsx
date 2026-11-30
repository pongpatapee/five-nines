/**
 * "The numbers" on a sticky note: every figure the level gives the player, worded from `levelNumbers` (the game reads
 * them from the level's data; this file only says them). Scheduled events are named, never timed.
 */
import type { LevelNumbers, Popularity, RunSurprise, ShardKeyNumbers } from '@five-nines/sim';
import { useId } from 'react';
import { capitalize, formatCount, formatDuration, formatMs, formatPercent, formatUsdPerMonth, GRADE_LABELS } from '../../format.ts';
import { tierPercent } from '../../results/grading.ts';
import type { NumbersBoxProps, NumbersText } from '../contract.ts';
import { COMPONENT_NAMES, REGION_NAMES } from './names.ts';

/** "100 million", "2 million", "1 billion", "50,000": big round counts the way people say them. */
export function bigCount(n: number): string {
  if (n >= 1e9 && n % 1e8 === 0) return `${n / 1e9} billion`;
  if (n >= 1e6 && n % 1e5 === 0) return `${n / 1e6} million`;
  return formatCount(n);
}

export const POPULARITY: Record<Popularity, string> = {
  uniform: 'all equally likely',
  mild: 'some more popular than others',
  skewed: 'a few are very popular',
};

/** "50%", "99.8%", "95%": a share as the numbers box writes it. */
export const shareText = (fraction: number) => `${Number((fraction * 100).toFixed(1))}%`;
const share = shareText;

export function shardKey(key: ShardKeyNumbers): { label: string; value: string } {
  return key.spread === 'sequential'
    ? { label: key.label, value: 'only grows: new data always has the newest value' }
    : { label: key.label, value: `${bigCount(key.count)} values, ${POPULARITY[key.popularity]}` };
}

function surprise(s: RunSurprise): string {
  switch (s.kind) {
    case 'crash':
      return `an ${COMPONENT_NAMES.appServer.phrase} will crash`;
    case 'cacheRestart':
      return `the ${COMPONENT_NAMES.cache.phrase} will restart`;
    case 'hotKey':
      return `a hot key: ${s.label}`;
    case 'rateLimit':
      return `the ${COMPONENT_NAMES.paymentProvider.phrase} refuses calls over its rate limit`;
    case 'regionOutage':
      return 'the busiest region will go dark';
    case 'serviceCrash':
      return `a bug (${s.label}) will crash whatever runs ${s.label}`;
    case 'surge':
      return `${s.classLabel} will surge: ${s.label}`;
  }
}

/** "1 in 200": a small failure rate the way people say it. */
function oneIn(rate: number): string {
  return `1 in ${formatCount(Math.round(1 / rate))}`;
}

/** Each kind of request: its share, where it enters, and its own promise. */
function classRows(services: NonNullable<LevelNumbers['services']>): { label: string; value: string }[] {
  return services.classes.map((c) => ({
    label: `${capitalize(c.label)} (${c.path})`,
    value: [
      `${share(c.share)} of requests, handled by ${c.entryLabel}`,
      c.p99Ms !== null && `p99 ≤ ${formatMs(c.p99Ms)}`,
      c.bestEffort && 'best effort: failures don\'t count',
    ]
      .filter(Boolean)
      .join('; '),
  }));
}

/** Each service: its CPU per call, what it calls, and how it misbehaves. */
function serviceRows(services: NonNullable<LevelNumbers['services']>): { label: string; value: string }[] {
  return services.services.map((s) => {
    const calls = s.calls.map((call) =>
      [
        call.count > 1 ? `${call.label} ×${call.count}` : call.label,
        call.optional && '(optional)',
        call.async && '(a background job)',
      ]
        .filter(Boolean)
        .join(' '),
    );
    return {
      label: capitalize(s.label),
      value: [
        `${formatMs(s.cpuMs)} CPU a call`,
        calls.length > 0 && `calls ${calls.join(s.parallel ? ' and ' : ', then ')}${s.parallel && calls.length > 1 ? ', all at once' : ''}`,
        s.errorRate > 0 && `fails ${oneIn(s.errorRate)} calls`,
        s.authorizer && 'checks who the user is',
        s.cacheable && `answers cacheable: ${bigCount(s.cacheable.count)} ${s.cacheable.label}, ${POPULARITY[s.cacheable.popularity]}`,
      ]
        .filter(Boolean)
        .join('; '),
    };
  });
}

/** Where the users are: each area's share, and its round trip to the home region. */
function usersRows(regions: NonNullable<LevelNumbers['regions']>): { label: string; value: string }[] {
  const home = REGION_NAMES[regions.home].place;
  return [
    ...regions.users.map((user) => ({
      label: `From ${REGION_NAMES[user.near].area}`,
      value: `${share(user.share)}, ${formatMs(user.rttToHomeMs)} round trip to ${home}`,
    })),
    {
      label: 'Regions you can use',
      value: regions.offered.map((region) => `${region} (${REGION_NAMES[region].place})`).join(', '),
    },
  ];
}

export function numbersText(n: LevelNumbers): NumbersText {
  const per = n.unit === 'orders' ? 'orders a second' : 'requests a second';
  const { startRps, sustainedRps, spikes } = n.traffic;
  const traffic = [
    {
      label: 'Traffic',
      value: startRps === sustainedRps ? `${formatCount(sustainedRps)} ${per}` : `${formatCount(startRps)} → ${formatCount(sustainedRps)} ${per}`,
    },
    ...spikes.map((spike) => ({ label: 'Spike', value: `${formatCount(spike.rps)} for ${spike.durationSec} s` })),
    ...(n.services || n.media?.share === 1 || n.cpuMsPerRequest === null
      ? []
      : [{ label: n.media ? 'CPU per page request' : 'CPU per request', value: formatMs(n.cpuMsPerRequest) }]),
    { label: 'Request timeout', value: formatMs(n.timeoutMs) },
  ];

  const data: { label: string; value: string }[] = [];
  if (n.data) {
    const { readShare, readAfterWrite, keys, itemKb, shardKeys } = n.data;
    data.push({
      label: 'Reads and writes',
      value: readShare === 0 ? 'every request is a write' : `${share(readShare)} reads, ${share(1 - readShare)} writes`,
    });
    if (readAfterWrite) {
      data.push({
        label: 'Reading own writes',
        value: `${share(readAfterWrite.share)} of reads, about ${readAfterWrite.meanGapSec} s after the write`,
      });
    }
    if (keys) data.push({ label: 'Data', value: `${bigCount(keys.count)} ${keys.label}, ${POPULARITY[keys.popularity]}` });
    if (itemKb !== null) data.push({ label: 'Item size', value: `${formatCount(itemKb)} KB each` });
    for (const key of shardKeys ?? []) {
      const row = shardKey(key);
      data.push({ label: `Shard by ${row.label}`, value: row.value });
    }
  }
  if (n.media) {
    const { share: mediaShare, count, label, popularity, sizeKb } = n.media;
    data.push({
      label: 'Media',
      value: mediaShare === 1 ? `every request is for ${label}` : `${share(mediaShare)} of requests are for ${label}`,
    });
    data.push({ label: capitalize(label), value: `${bigCount(count)}, ${POPULARITY[popularity]}, ${formatCount(sizeKb)} KB each` });
  }
  if (n.payments) {
    data.push({
      label: `${COMPONENT_NAMES.paymentProvider.product} (${COMPONENT_NAMES.paymentProvider.concept})`,
      value: `at most ${formatCount(n.payments.rateLimitRps)} charges a second, ${formatMs(n.payments.latencyMs)} each`,
    });
  }

  const r = n.requirements;
  const requirements = [
    {
      label: 'Availability',
      value: `≥ ${formatPercent(r.availability, 1)} (${GRADE_LABELS.star} ${tierPercent('star')}, ${GRADE_LABELS.mastered} ${tierPercent('mastered')})`,
    },
    { label: 'p99 latency', value: `≤ ${formatMs(r.p99Ms)}` },
    ...(r.maxStalenessSec !== null ? [{ label: 'Staleness', value: `reads ≤ ${r.maxStalenessSec} s out of date` }] : []),
    ...(r.ownWrites ? [{ label: 'Consistency', value: 'users always see their own writes' }] : []),
    ...(r.processWithinSec !== null
      ? [
          n.services
            ? { label: 'Background jobs', value: `each done within ${formatDuration(r.processWithinSec)} of its request` }
            : { label: 'Charging', value: `every order within ${formatDuration(r.processWithinSec)}` },
        ]
      : []),
    { label: 'Budget', value: `≤ ${formatUsdPerMonth(r.budgetUsdPerMonth)}` },
    { label: 'Run length', value: formatDuration(n.durationSec) },
  ];

  return {
    title: 'The numbers',
    groups: [
      { heading: 'Traffic', rows: traffic },
      ...(n.regions ? [{ heading: 'Users', rows: usersRows(n.regions) }] : []),
      ...(n.services
        ? [
            { heading: 'Requests', rows: classRows(n.services) },
            { heading: n.services.monolith ? 'Services (one program may run several)' : 'Services (one per server group)', rows: serviceRows(n.services) },
          ]
        : []),
      ...(data.length > 0 ? [{ heading: 'Data', rows: data }] : []),
      { heading: 'To pass', rows: requirements },
    ],
    during: n.surprises.length > 0 ? { lead: 'During the run:', items: n.surprises.map(surprise) } : null,
  };
}

/** The numbers, on a sticky note stuck to the page. */
export function NumbersBox({ numbers, variant }: NumbersBoxProps) {
  const headingId = useId();
  const text = numbersText(numbers);
  return (
    <section className="numbers-box" data-variant={variant} aria-labelledby={headingId}>
      <h2 id={headingId} className="numbers-box__title hand">
        {text.title}
      </h2>
      {text.groups.map((group) => (
        <div key={group.heading} className="numbers-box__group">
          <h3 className="numbers-box__heading">{group.heading}</h3>
          <dl className="numbers-box__rows">
            {group.rows.map((row, i) => (
              <div key={`${row.label}:${i}`} className="numbers-box__row">
                <dt>{row.label}</dt>
                <dd className="num">{row.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {text.during && (
        <div className="numbers-box__during">
          <p className="numbers-box__during-lead">
            <span aria-hidden>⚠ </span>
            {text.during.lead}
          </p>
          <ul>
            {text.during.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
