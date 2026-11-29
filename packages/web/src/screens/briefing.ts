/**
 * A level's briefing cutscene (docs/design.md, "The briefing cutscene"): which beats it plays, and when it plays by
 * itself. Pure: the theme words and draws the beats, `BriefingScreen` steps through them, and the save records the
 * levels whose briefing the player has seen.
 */
import { levelNumbers, type Grade, type Level } from '@five-nines/sim';
import { briefingIntroductions, introDiagram, type MetComponents } from '../guide/intro.ts';
import { cast, story, type BriefingBeat } from '../theme/index.ts';

/**
 * The beats, in order: the founder's hype, what's happening, the problem (always: the traffic and the events drawn),
 * one tool beat per kind the page introduces (`briefingIntroductions`), the mentor's numbers, and the goal (always).
 * A level whose story has no situation and problem copy still plays, built from its memo and numbers; one with no
 * memo either plays just the problem and the goal.
 */
export function briefingBeats(level: Level, met: MetComponents): BriefingBeat[] {
  const numbers = levelNumbers(level);
  const memo = story.memo(level.id, numbers);
  const copy = story.briefing(level.id);
  return [
    ...(memo ? [{ kind: 'hype' as const, text: memo.hype }] : []),
    ...(copy ? [{ kind: 'situation' as const, text: copy.situation, sticky: memo?.sticky ?? null }] : []),
    { kind: 'problem', text: copy?.problem ?? null, trouble: story.trouble(numbers) },
    ...briefingIntroductions(level, met).map((kind) => ({ kind: 'tool' as const, component: kind, diagram: introDiagram(kind) })),
    ...(memo ? [{ kind: 'numbers' as const, text: memo.translation }] : []),
    { kind: 'goal', text: memo?.goal ?? null, boss: cast.bossBrief(level) },
  ];
}

/** What decides whether a level's briefing plays by itself: the briefings seen and the grades. */
export interface BriefingRecord {
  seenBriefings: Readonly<Record<string, true>>;
  bestGrades: Readonly<Record<string, Grade>>;
}

/**
 * Whether the briefing plays by itself as the level opens: on the player's first visit only. A level the player has
 * graded counts as seen (a returning player from before the cutscene isn't shown every briefing again); the briefing
 * sidebar and the contents card replay it any time.
 */
export function briefingPending(levelId: string, { seenBriefings, bestGrades }: BriefingRecord): boolean {
  return seenBriefings[levelId] !== true && bestGrades[levelId] === undefined;
}
