/**
 * The tracking plan's events, fired by the progress store's actions (src/state/store.ts). The analytics module is
 * mocked, so this checks each action's payload without posthog-js.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { track } from '../src/analytics.ts';
import { createProgressStore } from '../src/state/store.ts';

vi.mock('../src/analytics.ts', () => ({ track: vi.fn() }));

const L1 = '01-hello-traffic';
const tracked = vi.mocked(track);

beforeEach(() => tracked.mockClear());

describe('analytics events from the store', () => {
  it('level_started: once per visit, with the best grade so far', () => {
    const store = createProgressStore({ storage: null });
    const visit = {};
    store.getState().startLevel(L1, visit);
    store.getState().startLevel(L1, visit);
    expect(tracked.mock.calls).toEqual([['level_started', { level_id: L1, best_grade: null }]]);

    store.getState().recordRun(L1, { grade: 'star', failedChecks: [] }, []);
    tracked.mockClear();
    store.getState().startLevel(L1, {});
    expect(tracked.mock.calls).toEqual([['level_started', { level_id: L1, best_grade: 'star' }]]);
  });

  it('estimate_submitted: every answer and skip, even one that changes nothing', () => {
    const store = createProgressStore({ storage: null });
    store.getState().recordEstimate(L1, 120, true);
    store.getState().recordEstimate(L1, 120, true);
    store.getState().recordEstimate(L1, null, false);
    expect(tracked.mock.calls).toEqual([
      ['estimate_submitted', { level_id: L1, guess: 120, close: true }],
      ['estimate_submitted', { level_id: L1, guess: 120, close: true }],
      ['estimate_submitted', { level_id: L1, guess: null, close: false }],
    ]);
  });

  it('run_graded: a failed run, with its failed checks and no completion', () => {
    const store = createProgressStore({ storage: null });
    store.getState().recordRun(L1, { grade: 'fail', failedChecks: ['availability', 'latency'] }, []);
    expect(tracked.mock.calls).toEqual([
      ['run_graded', { level_id: L1, grade: 'fail', failed_checks: ['availability', 'latency'], badges_earned: [], capped: false }],
    ]);
  });

  it('run_graded and level_completed: a pass or better, first completion only the first time', () => {
    const store = createProgressStore({ storage: null });
    store.getState().recordRun(L1, { grade: 'pass', failedChecks: [] }, []);
    store.getState().recordRun(L1, { grade: 'mastered', failedChecks: [] }, []);
    expect(tracked.mock.calls).toEqual([
      ['run_graded', expect.objectContaining({ level_id: L1, grade: 'pass', failed_checks: [] })],
      ['level_completed', { level_id: L1, grade: 'pass', first_completion: true }],
      ['run_graded', expect.objectContaining({ level_id: L1, grade: 'mastered' })],
      ['level_completed', { level_id: L1, grade: 'mastered', first_completion: false }],
    ]);
  });

  it('run_graded: the badges earned for the first time, and a peeked run capped', () => {
    const store = createProgressStore({ storage: null });
    store.getState().recordRun('02-scale-out', { grade: 'pass', failedChecks: [] }, ['rightSized']);
    expect(tracked.mock.calls[0]).toEqual([
      'run_graded',
      { level_id: '02-scale-out', grade: 'pass', failed_checks: [], badges_earned: ['rightSized'], capped: false },
    ]);

    tracked.mockClear();
    store.getState().recordPeek(L1);
    store.getState().recordRun(L1, { grade: 'mastered', failedChecks: [] }, ['nPlusOne']);
    expect(tracked.mock.calls).toEqual([
      ['solution_peeked', { level_id: L1 }],
      ['run_graded', expect.objectContaining({ level_id: L1, grade: 'mastered', capped: true })],
      ['level_completed', { level_id: L1, grade: 'mastered', first_completion: true }],
    ]);
  });

  it('solution_peeked: only a peek that costs, before the level is passed', () => {
    const store = createProgressStore({ storage: null });
    store.getState().recordPeek(L1);
    store.getState().recordPeek(L1);
    store.getState().recordRun('02-scale-out', { grade: 'pass', failedChecks: [] }, []);
    tracked.mockClear();
    store.getState().recordPeek('02-scale-out');
    expect(tracked).not.toHaveBeenCalled();
    expect(store.getState().peeked).toEqual({ [L1]: true });
  });

  it('briefing_seen: the first showing only', () => {
    const store = createProgressStore({ storage: null });
    store.getState().markBriefingSeen(L1);
    store.getState().markBriefingSeen(L1);
    expect(tracked.mock.calls).toEqual([['briefing_seen', { level_id: L1 }]]);
    expect(store.getState().seenBriefings).toEqual({ [L1]: true });
  });

  it('actions that are not in the tracking plan send nothing', () => {
    const store = createProgressStore({ storage: null });
    store.getState().markAllHandsSeen('foundations');
    store.getState().markComponentsMet(['appServer']);
    store.getState().resetDraft(L1);
    expect(tracked).not.toHaveBeenCalled();
  });
});
