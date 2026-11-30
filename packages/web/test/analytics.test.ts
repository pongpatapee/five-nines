/**
 * The analytics wrapper (src/analytics.ts). posthog-js is replaced by a fake throughout: tests never load the real
 * one. Each test imports a fresh copy of the module, since `init` runs once per page.
 */
import { LEVELS } from '@five-nines/sim';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const posthog = vi.hoisted(() => ({ loaded: vi.fn(), init: vi.fn(), register: vi.fn(), capture: vi.fn() }));
vi.mock('posthog-js', () => {
  posthog.loaded();
  return { default: { init: posthog.init, register: posthog.register, capture: posthog.capture } };
});

const analytics = () => import('../src/analytics.ts');
/** Lets posthog-js's dynamic import settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

describe('analytics without a key', () => {
  it('never loads posthog-js, and track is a no-op', async () => {
    const { init, track } = await analytics();
    init({ key: undefined });
    track('level_started', { level_id: LEVELS[0]!.id, best_grade: null });
    await settle();
    expect(posthog.loaded).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it('reads the key from the environment, which tests leave empty', async () => {
    expect(import.meta.env.VITE_POSTHOG_KEY ?? '').toBe('');
    const { init } = await analytics();
    init();
    await settle();
    expect(posthog.loaded).not.toHaveBeenCalled();
  });

  it('treats a blank key as no key', async () => {
    const { init } = await analytics();
    init({ key: '  ' });
    await settle();
    expect(posthog.loaded).not.toHaveBeenCalled();
  });

  it('is a no-op before init', async () => {
    const { track } = await analytics();
    track('briefing_seen', { level_id: LEVELS[0]!.id });
    await settle();
    expect(posthog.loaded).not.toHaveBeenCalled();
  });
});

describe('analytics with a key (a fake posthog-js)', () => {
  it('starts PostHog once, cookieless, with session replay and masked inputs, and the build SHA on every event', async () => {
    const { init } = await analytics();
    init({ key: 'phc_test', host: 'https://eu.i.posthog.com' });
    init({ key: 'phc_test' });
    await settle();
    expect(posthog.init).toHaveBeenCalledTimes(1);
    expect(posthog.init).toHaveBeenCalledWith(
      'phc_test',
      expect.objectContaining({
        api_host: 'https://eu.i.posthog.com',
        persistence: 'memory',
        autocapture: false,
        capture_pageview: false,
        disable_session_recording: false,
        session_recording: expect.objectContaining({ maskAllInputs: true }),
      }),
    );
    expect(posthog.register).toHaveBeenCalledWith({ build_sha: __BUILD_SHA__, environment: expect.stringMatching(/^(development|production)$/) });
    expect(__BUILD_SHA__).toMatch(/^([0-9a-f]{40}|unknown)$/);
  });

  it('defaults to the US host', async () => {
    const { init } = await analytics();
    init({ key: 'phc_test' });
    await settle();
    expect(posthog.init).toHaveBeenCalledWith('phc_test', expect.objectContaining({ api_host: 'https://us.i.posthog.com' }));
  });

  it("queues events until posthog-js has loaded, then sends them in order with the level's version", async () => {
    const { init, track, levelVersion } = await analytics();
    const level = LEVELS[0]!.id;
    init({ key: 'phc_test' });
    track('level_started', { level_id: level, best_grade: null });
    track('estimate_submitted', { level_id: level, guess: 120, close: true });
    expect(posthog.capture).not.toHaveBeenCalled();
    await settle();
    track('briefing_seen', { level_id: level });
    expect(posthog.capture.mock.calls).toEqual([
      ['level_started', { level_id: level, best_grade: null, level_version: levelVersion(level) }],
      ['estimate_submitted', { level_id: level, guess: 120, close: true, level_version: levelVersion(level) }],
      ['briefing_seen', { level_id: level, level_version: levelVersion(level) }],
    ]);
  });
});

describe('levelVersion', () => {
  it('is a short hash of the level, stable and distinct per level', async () => {
    const { levelVersion } = await analytics();
    const versions = LEVELS.map((level) => levelVersion(level.id));
    for (const version of versions) expect(version).toMatch(/^[0-9a-f]{8}$/);
    expect(new Set(versions).size).toBe(LEVELS.length);
    expect(levelVersion(LEVELS[0]!.id)).toBe(versions[0]);
    expect(levelVersion('no-such-level')).toBeNull();
  });
});
