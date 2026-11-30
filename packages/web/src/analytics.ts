/**
 * Product analytics (PostHog). The only module that imports `posthog-js`, and only dynamically, so a keyless build
 * never loads or fetches it.
 *
 * `init()` runs once, from `main.tsx`. Without `VITE_POSTHOG_KEY` it does nothing and `track` stays a no-op: tests, CI
 * and keyless builds send nothing. Events tracked while posthog-js is still loading are queued and sent once it has.
 *
 * Events fire from store actions (`state/store.ts`), never from components. `EventProps` below is the tracking plan:
 * renaming or removing an event there is a compile error at every stale call site.
 */
import { getLevel, type CheckName, type Grade } from '@five-nines/sim';
import type { PostHog } from 'posthog-js';
import type { BadgeId } from './progression/index.ts';

/**
 * The tracking plan: every event and its properties. Each event also carries `build_sha` (the commit the bundle was
 * built from), `environment` (`development` from the dev server, `production` from a build: one PostHog project holds
 * both, so filter on it) and, since each has a `level_id`, that level's `level_version` (`levelVersion`).
 */
export interface EventProps {
  /**
   * A level visit began: the player reached the level's editor, after its chapter's all-hands and its briefing
   * cutscene when those play. Once per visit (one mount of the level screen; leaving and coming back is a new
   * visit), never on re-renders or a replayed briefing. A visit that leaves during the cutscene never starts.
   */
  level_started: {
    level_id: string;
    /** The level's best grade as the visit starts; null if never graded. */
    best_grade: Grade | null;
  };
  /** A napkin-math answer, or a skip (`guess` null). `close`: within the level's tolerance. */
  estimate_submitted: { level_id: string; guess: number | null; close: boolean };
  /** A run was simulated and graded (once per run; replaying its playback isn't another run). */
  run_graded: {
    level_id: string;
    /** As simulated, before any peek cap. */
    grade: Grade;
    /** In a fixed order: availability, latency, budget. Empty unless the grade is a fail. */
    failed_checks: readonly CheckName[];
    /** Badges this run earned for the first time, run and progress badges alike. */
    badges_earned: readonly BadgeId[];
    /** The level was peeked, and the run was credited less than it earned (`progression/peek.ts`). */
    capped: boolean;
  };
  /** A graded run that counts as a completion: a pass or better. Fires with its `run_graded`. */
  level_completed: {
    level_id: string;
    grade: Grade;
    /** No earlier run on this level had passed. */
    first_completion: boolean;
  };
  /** The player confirmed seeing the solution of a level they hadn't passed, which caps it (`progression/peek.ts`). */
  solution_peeked: { level_id: string };
  /** The level's briefing cutscene showed for the first time (replays aren't tracked). */
  briefing_seen: { level_id: string };
}

export type EventName = keyof EventProps;

export interface AnalyticsConfig {
  /** The PostHog project key. Unset or empty: analytics is off. */
  key?: string | undefined;
  /** The PostHog ingestion host, e.g. `https://us.i.posthog.com` or `https://eu.i.posthog.com`. Defaults to US. */
  host?: string | undefined;
}

const DEFAULT_HOST = 'https://us.i.posthog.com';
/** Events kept while posthog-js loads. Loading takes well under a second; this only bounds a load that never ends. */
const MAX_PENDING = 100;

type Properties = Record<string, unknown>;

let initialized = false;
let client: PostHog | null = null;
/** Events waiting for posthog-js to load, or null when there's nothing to wait for (off, loaded or failed). */
let pending: [EventName, Properties][] | null = null;

/** Starts analytics, once. A no-op without a key. */
export function init(config: AnalyticsConfig = { key: import.meta.env.VITE_POSTHOG_KEY, host: import.meta.env.VITE_POSTHOG_HOST }): void {
  if (initialized) return;
  initialized = true;
  const key = config.key?.trim();
  if (!key) return;
  const host = config.host?.trim() || DEFAULT_HOST;
  pending = [];
  import('posthog-js').then(
    ({ default: posthog }) => {
      posthog.init(key, {
        api_host: host,
        // A pinned snapshot of PostHog's defaults, so an SDK upgrade doesn't change behaviour unannounced.
        defaults: '2026-08-30',
        // No cookies or storage: each page load is a new anonymous visitor. No accounts, so no identify().
        persistence: 'memory',
        person_profiles: 'identified_only',
        // The tracking plan above is the only events: no autocapture, pageviews or other automatic events.
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_dead_clicks: false,
        rageclick: false,
        capture_exceptions: false,
        disable_surveys: true,
        mask_personal_data_properties: true,
        // Session replay, with PostHog's default masking (every input masked). It also needs replay switched on in the
        // project's settings.
        disable_session_recording: false,
        session_recording: { maskAllInputs: true },
      });
      posthog.register({ build_sha: __BUILD_SHA__, environment: import.meta.env.DEV ? 'development' : 'production' });
      client = posthog;
      for (const [event, properties] of pending ?? []) posthog.capture(event, properties);
      pending = null;
    },
    (error: unknown) => {
      pending = null;
      console.warn('Analytics failed to load; continuing without it.', error);
    },
  );
}

/** Records an event from the tracking plan. A no-op unless analytics is on. */
export function track<E extends EventName>(event: E, props: EventProps[E]): void {
  if (!client && !pending) return;
  const properties: Properties = { ...props, level_version: levelVersion(props.level_id) };
  if (client) client.capture(event, properties);
  else if (pending && pending.length < MAX_PENDING) pending.push([event, properties]);
}

const versions = new Map<string, string | null>();

/**
 * A short, stable fingerprint of a level's definition (FNV-1a over its JSON), so data from before and after a level
 * changed can be told apart without anyone maintaining a version number. Null for an unknown level.
 */
export function levelVersion(levelId: string): string | null {
  let version = versions.get(levelId);
  if (version === undefined) {
    const level = getLevel(levelId);
    version = level ? fnv1a(JSON.stringify(level)) : null;
    versions.set(levelId, version);
  }
  return version;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
