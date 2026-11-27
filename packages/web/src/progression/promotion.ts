/**
 * Promotions (docs/story/everything-labs.md, "The promotion ladder"): one per chapter, handed out when the chapter's
 * launch ships. Derived from saved best grades, so nothing new is saved and old saves get the titles they earned.
 * Pure; the theme names the titles and words the moment.
 */
import { isWritten, type Chapter, type Grade } from '@five-nines/sim';
import { isPassingGrade } from '../format.ts';

/**
 * THE PROMOTION RULE. A chapter's promotion is earned by passing its capstone (`capstoneId` in the sim's
 * chapters.ts). A chapter without a capstone yet promotes on passing its last level instead. So giving a chapter a
 * capstone moves its promotion there with a data change, and no code change.
 */
export function promotionLevelId(chapter: Chapter): string | null {
  return chapter.capstoneId ?? chapter.levelIds.at(-1) ?? null;
}

/** The chapters whose promotion the player has earned, in campaign order. */
export function earnedPromotionIds(chapters: readonly Chapter[], best: Readonly<Record<string, Grade>>): string[] {
  return chapters
    .filter(isWritten)
    .filter((chapter) => {
      const levelId = promotionLevelId(chapter);
      return levelId !== null && isPassingGrade(best[levelId]);
    })
    .map((chapter) => chapter.id);
}

/** The latest promotion earned, by chapter id: the player's current title. Null before the first one. */
export function currentPromotionId(chapters: readonly Chapter[], best: Readonly<Record<string, Grade>>): string | null {
  return earnedPromotionIds(chapters, best).at(-1) ?? null;
}

/** The promotion the player is working toward: the chapter that hands it out, the level that earns it, and how far in. */
export interface NextPromotion {
  chapterId: string;
  /** The level whose pass earns it (`promotionLevelId`). */
  levelId: string;
  /** Levels of the chapter passed so far, and how many it has. */
  passed: number;
  total: number;
}

/**
 * The next rung up: the first written chapter after the current title's chapter (or the first chapter, before any
 * promotion) that hands one out. Null at the top of the ladder. Always after the current title, so the ladder only
 * ever climbs, even for a save that passed chapters out of order.
 */
export function nextPromotion(chapters: readonly Chapter[], best: Readonly<Record<string, Grade>>): NextPromotion | null {
  const ladder = chapters.filter(isWritten).filter((chapter) => promotionLevelId(chapter) !== null);
  const current = currentPromotionId(chapters, best);
  const chapter = ladder[current === null ? 0 : ladder.findIndex((c) => c.id === current) + 1];
  if (!chapter) return null;
  return {
    chapterId: chapter.id,
    levelId: promotionLevelId(chapter)!,
    passed: chapter.levelIds.filter((id) => isPassingGrade(best[id])).length,
    total: chapter.levelIds.length,
  };
}
