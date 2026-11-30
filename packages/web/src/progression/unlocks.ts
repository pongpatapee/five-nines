/**
 * Which levels the player may open (docs/design.md, "Progression"). Pure.
 *
 * - A level opens when the level before it (in play order) is passed.
 * - A chapter opens once the player holds enough nines in total (`CHAPTER_UNLOCK_NINES`). Its first level also needs
 *   the previous chapter's last level passed, like any other level.
 * - A level the player already has a grade on stays open, whatever else is true. Saves from builds where every level
 *   was open keep everything they played, and changing a threshold later can never lock a player out of their work.
 * - `unlockAll` (the developer escape hatch, `?unlock=all`) opens everything.
 */
import { isWritten, SAGAS, sagaChapters, sagaOf, type Chapter, type Grade, type SagaId } from '@five-nines/sim';
import { isPassingGrade } from '../format.ts';
import { ninesTotal } from './nines.ts';

/**
 * Nines needed to open each chapter, by chapter id. A pass on every level pays 3 each, so the bar asks for a few
 * stars or masteries on top: chapter 1 (four pages, with its capstone) pays at most 20 (12 for passes), chapters 1–2
 * at most 35 (21), chapters 1–3 at most 55 (33). Each bar is the passes before it plus a fixed number of tiers above
 * a pass, so a chapter that gains a page moves its later bars by 3.
 *
 * - Getting Online: open from the start.
 * - Growing Pains: 13, every chapter 1 page passed plus one star.
 * - Hypergrowth: 25, every page so far passed plus four tiers above a pass.
 * - Worldwide: 39, every page so far passed plus six tiers above a pass.
 *
 * Saga 2 counts its own nines from zero (`chapterAccess`), so the bars read the same way within it:
 *
 * - Breaking Up: open with the saga (which opens when Everything Tube is passed).
 * - Dependencies: 13, every Breaking Up page passed plus one star.
 * - Platform: 31, every page of the saga so far passed plus four tiers above a pass.
 */
export const CHAPTER_UNLOCK_NINES: Readonly<Record<string, number>> = {
  'getting-online': 0,
  'growing-pains': 13,
  hypergrowth: 25,
  worldwide: 39,
  'breaking-up': 0,
  dependencies: 13,
  platform: 31,
};

export interface Progress {
  best: Readonly<Record<string, Grade>>;
  /** Open everything (the developer escape hatch). */
  unlockAll?: boolean;
}

/** Why a level is closed, or that it's open. */
export type LevelAccess =
  | { kind: 'open' }
  /** Pass `levelId` first. */
  | { kind: 'previousLevel'; levelId: string }
  /** The level's chapter needs `needed` nines; the player holds `have`. */
  | { kind: 'chapter'; chapterId: string; needed: number; have: number };

export type ChapterAccess = { kind: 'open' } | { kind: 'locked'; needed: number; have: number };

/** Nines a chapter asks for. Unknown chapters (a chapter added without a threshold) ask for none. */
export function chapterThreshold(chapterId: string): number {
  return CHAPTER_UNLOCK_NINES[chapterId] ?? 0;
}

/** Every written chapter's levels, in play order. */
export function playOrder(chapters: readonly Chapter[]): string[] {
  return chapters.filter(isWritten).flatMap((chapter) => chapter.levelIds);
}

/**
 * Whether the player holds enough nines for a chapter, counting the nines of its own saga only: a saga's bars are its
 * own, whatever the player banked before it. Ignores the levels inside the chapter.
 */
export function chapterAccess(chapters: readonly Chapter[], progress: Progress, chapterId: string): ChapterAccess {
  const needed = chapterThreshold(chapterId);
  const chapter = chapters.find((c) => c.id === chapterId);
  const saga = chapter ? sagaOf(chapter) : 1;
  const have = ninesTotal(playOrder(sagaChapters(chapters, saga)), progress.best).earned;
  return progress.unlockAll || have >= needed ? { kind: 'open' } : { kind: 'locked', needed, have };
}

export function levelAccess(chapters: readonly Chapter[], progress: Progress, levelId: string): LevelAccess {
  const order = playOrder(chapters);
  const index = order.indexOf(levelId);
  if (progress.unlockAll || index === -1 || progress.best[levelId] !== undefined) return { kind: 'open' };

  const previous = order[index - 1];
  if (previous !== undefined && !isPassingGrade(progress.best[previous])) {
    return { kind: 'previousLevel', levelId: previous };
  }
  const chapter = chapters.find((c) => c.levelIds.includes(levelId))!;
  const access = chapterAccess(chapters, progress, chapter.id);
  if (access.kind === 'locked') return { kind: 'chapter', chapterId: chapter.id, needed: access.needed, have: access.have };
  return { kind: 'open' };
}

export function isLevelOpen(chapters: readonly Chapter[], progress: Progress, levelId: string): boolean {
  return levelAccess(chapters, progress, levelId).kind === 'open';
}

/** Ids of the chapters the player holds enough nines for. */
export function openChapterIds(chapters: readonly Chapter[], progress: Progress): string[] {
  return chapters.filter((chapter) => chapterAccess(chapters, progress, chapter.id).kind === 'open').map((c) => c.id);
}

/**
 * The level to play next: the first level not yet passed, open or not (the map shows why it's closed). Null once every
 * level is passed; the player can still replay any of them for more nines.
 */
export function nextUpLevelId(chapters: readonly Chapter[], best: Readonly<Record<string, Grade>>): string | null {
  return playOrder(chapters).find((id) => !isPassingGrade(best[id])) ?? null;
}

/** Whether a saga is open: the first always; a later one once the level that opens it is passed. */
export type SagaAccess = { kind: 'open' } | { kind: 'locked'; levelId: string };

export function sagaAccess(chapters: readonly Chapter[], progress: Progress, saga: SagaId): SagaAccess {
  const unlockedBy = SAGAS.find((s) => s.id === saga)?.unlockedBy;
  if (progress.unlockAll || unlockedBy === undefined || isPassingGrade(progress.best[unlockedBy])) return { kind: 'open' };
  // A saga the player already has a grade in stays open, like any level they played.
  const played = playOrder(sagaChapters(chapters, saga)).some((id) => progress.best[id] !== undefined);
  return played ? { kind: 'open' } : { kind: 'locked', levelId: unlockedBy };
}

/** The saga a level belongs to. */
export function sagaOfLevel(chapters: readonly Chapter[], levelId: string): SagaId {
  const chapter = chapters.find((c) => c.levelIds.includes(levelId));
  return chapter ? sagaOf(chapter) : 1;
}
