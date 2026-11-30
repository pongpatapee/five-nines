/**
 * The briefing cutscene (docs/design.md, "The briefing cutscene"): which beats each level plays, in order; the tool
 * beats follow the introduction schedule exactly; a level without copy still plays; and the cutscene plays by itself
 * only on a first visit, with graded levels counting as seen.
 */
import { CHAPTERS, getLevel, LEVELS, levelNumbers as levelNumbersOf, type ComponentKind, type Level } from '@five-nines/sim';
import { describe, expect, it } from 'vitest';
import { briefingIntroductions, introductionSchedule, metByPassing } from '../src/guide/intro.ts';
import { playOrder } from '../src/progression/index.ts';
import { briefingBeats, briefingPending } from '../src/screens/briefing.ts';
import { createProgressStore } from '../src/state/store.ts';
import { cast, story } from '../src/theme/index.ts';

const level = (id: string) => getLevel(id)!;
const met = (...kinds: ComponentKind[]) => Object.fromEntries(kinds.map((kind) => [kind, true as const]));
const kinds = (lvl: Level, seen = {}) => briefingBeats(lvl, seen).map((beat) => beat.kind);
const tools = (lvl: Level, seen = {}) =>
  briefingBeats(lvl, seen).flatMap((beat) => (beat.kind === 'tool' ? [beat.component] : []));

describe('the beats', () => {
  it('plays the hype, the situation, the problem, the new tools, the numbers and the goal, in that order', () => {
    expect(kinds(level('01-hello-traffic'))).toEqual(['hype', 'situation', 'problem', 'numbers', 'goal']);
    expect(kinds(level('02-scale-out'), met('appServer'))).toEqual(['hype', 'situation', 'problem', 'tool', 'numbers', 'goal']);
    expect(kinds(level('10-flash-sale'), metByPassing(playOrder(CHAPTERS).slice(0, -1)))).toEqual([
      'hype',
      'situation',
      'problem',
      'tool',
      'tool',
      'numbers',
      'goal',
    ]);
  });

  it.each(LEVELS.map((l) => [l.id, l] as const))('%s: every beat comes from the level and its story', (_, lvl) => {
    const beats = briefingBeats(lvl, {});
    const memo = story.memo(lvl.id, levelNumbersOf(lvl))!;
    expect(beats[0]).toEqual({ kind: 'hype', text: memo.hype });
    expect(beats.at(-1)).toEqual({ kind: 'goal', text: memo.goal, boss: cast.bossBrief(lvl) });
    expect(beats.find((beat) => beat.kind === 'numbers')).toEqual({ kind: 'numbers', text: memo.translation });
    const problem = beats.find((beat) => beat.kind === 'problem');
    // Smudge speaks only where something strikes during the run.
    expect(problem && problem.kind === 'problem' && problem.trouble !== null).toBe(lvl.events.length > 0);
  });

  it("gives a played-in-order player exactly the schedule's new kinds, page by page", () => {
    let seen = {};
    for (const { levelId, kinds: scheduled } of introductionSchedule()) {
      const shown = tools(level(levelId), seen);
      // Page 1 teaches its own kind, the app server, with no tool beat.
      const expected = levelId === '01-hello-traffic' ? [] : scheduled;
      expect([...shown].sort(), levelId).toEqual([...expected].sort());
      seen = { ...seen, ...met(...scheduled) };
    }
    expect(tools(level('10-flash-sale'), metByPassing(playOrder(CHAPTERS).slice(0, -1)))).toEqual(['paymentProvider', 'queue']);
  });

  it('brings chapter 4 its tools in order: the bucket, then the CDN in front of it, then DNS', () => {
    const beforeWorldwide = metByPassing(CHAPTERS.slice(0, 3).flatMap((chapter) => chapter.levelIds));
    expect(tools(level('12-around-the-world'), beforeWorldwide)).toEqual(['blobStorage', 'cdn']);
    expect(tools(level('13-closer-to-home'), { ...beforeWorldwide, ...met('blobStorage', 'cdn') })).toEqual(['dns']);
    expect(tools(level('14-lights-out'), { ...beforeWorldwide, ...met('blobStorage', 'cdn', 'dns') })).toEqual([]);
    expect(tools(level('15-everything-tube'), { ...beforeWorldwide, ...met('blobStorage', 'cdn', 'dns') })).toEqual([]);
  });

  it('still shows a page its own new kinds on a replay, once they are met', () => {
    expect(tools(level('02-scale-out'), met('appServer', 'loadBalancer'))).toEqual(['loadBalancer']);
    expect(tools(level('03-pull-the-plug'), met('appServer', 'loadBalancer'))).toEqual([]);
  });

  it('catches up a player who skipped ahead on every kind they skipped', () => {
    expect(tools(level('05-cache-miss'), {})).toEqual(['loadBalancer', 'database', 'cache', 'readReplicas']);
    expect(briefingIntroductions(level('06-bank-balance'), met('loadBalancer', 'database'))).toEqual(['readReplicas']);
  });

  it('builds a briefing for a level with no copy from its memo and numbers, and one with no story from its numbers', () => {
    const uncopied = { ...level('03-pull-the-plug'), id: 'zz-no-copy' };
    // No story at all: just the problem (the traffic and events drawn) and the goal.
    expect(kinds(uncopied, met('loadBalancer'))).toEqual(['problem', 'goal']);
    const beats = briefingBeats(uncopied, met('loadBalancer'));
    expect(beats[0]).toMatchObject({ kind: 'problem', text: null });
    expect(beats[1]).toMatchObject({ kind: 'goal', text: null });
  });
});

describe('when the briefing plays by itself', () => {
  it('plays on a first visit only', () => {
    expect(briefingPending('02-scale-out', { seenBriefings: {}, bestGrades: {} })).toBe(true);
    expect(briefingPending('02-scale-out', { seenBriefings: { '02-scale-out': true }, bestGrades: {} })).toBe(false);
    expect(briefingPending('02-scale-out', { seenBriefings: { '01-hello-traffic': true }, bestGrades: {} })).toBe(true);
  });

  it('counts a graded level as seen, passed or not', () => {
    expect(briefingPending('02-scale-out', { seenBriefings: {}, bestGrades: { '02-scale-out': 'fail' } })).toBe(false);
    expect(briefingPending('02-scale-out', { seenBriefings: {}, bestGrades: { '02-scale-out': 'mastered' } })).toBe(false);
  });

  it('records the briefing seen in the save, once', () => {
    const store = createProgressStore({ storage: null });
    expect(briefingPending('02-scale-out', store.getState())).toBe(true);
    store.getState().markBriefingSeen('02-scale-out');
    const after = store.getState().seenBriefings;
    expect(briefingPending('02-scale-out', store.getState())).toBe(false);
    store.getState().markBriefingSeen('02-scale-out');
    expect(store.getState().seenBriefings).toBe(after);
  });
});
