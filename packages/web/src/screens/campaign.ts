/** The campaign's state for screens: best grades, what's open, and where the player is. */
import { CHAPTERS, isWritten, LEVELS, SAGAS, sagaChapters, sagaOf, type Chapter, type Grade, type Level, type SagaId } from '@five-nines/sim';
import { useMemo } from 'react';
import {
  chapterAccess,
  currentPromotionId,
  devUnlockAll,
  chapterThreshold,
  levelAccess,
  nextPromotion,
  nextUpLevelId,
  promotionLevelId,
  ninesTotal,
  sagaAccess,
  sagaOfLevel,
  type ChapterAccess,
  type SagaAccess,
  type LevelAccess,
  type NinesTotal,
} from '../progression/index.ts';
import { useBestGrades } from '../state/index.ts';
import { story, type CareerRung, type ProfileCardProps, type SagaView } from '../theme/index.ts';

/** Read once: the address's query string doesn't change while the game runs (routes live in the hash). */
export const UNLOCK_ALL = devUnlockAll();

export interface CampaignState {
  best: Readonly<Record<string, Grade>>;
  nines: NinesTotal;
  access: Readonly<Record<string, LevelAccess>>;
  chapterAccess: Readonly<Record<string, ChapterAccess>>;
  sagaAccess: Readonly<Record<SagaId, SagaAccess>>;
  /** Nines in each saga. */
  sagaNines: Readonly<Record<SagaId, NinesTotal>>;
  /** Index into `LEVELS` of the first level not passed, or null when every level is passed. */
  nextUp: number | null;
}

export function campaignState(best: Readonly<Record<string, Grade>>, unlockAll = UNLOCK_ALL): CampaignState {
  const progress = { best, unlockAll };
  const next = nextUpLevelId(CHAPTERS, best);
  return {
    best,
    nines: ninesTotal(
      LEVELS.map((level) => level.id),
      best,
    ),
    access: Object.fromEntries(LEVELS.map((level) => [level.id, levelAccess(CHAPTERS, progress, level.id)])),
    chapterAccess: Object.fromEntries(CHAPTERS.map((chapter) => [chapter.id, chapterAccess(CHAPTERS, progress, chapter.id)])),
    sagaAccess: Object.fromEntries(SAGAS.map((saga) => [saga.id, sagaAccess(CHAPTERS, progress, saga.id)])) as Record<SagaId, SagaAccess>,
    sagaNines: Object.fromEntries(SAGAS.map((saga) => [saga.id, ninesTotal(sagaLevelIds(saga.id), best)])) as Record<SagaId, NinesTotal>,
    nextUp: next === null ? null : LEVELS.findIndex((level) => level.id === next),
  };
}

export function useCampaign(): CampaignState {
  const best = useBestGrades();
  return useMemo(() => campaignState(best), [best]);
}

/** Whether a level may be opened now. */
export function useLevelAccess(levelId: string): LevelAccess {
  return useCampaign().access[levelId] ?? { kind: 'open' };
}

/** The player's title: the latest promotion earned (`progression/promotion.ts`), or where everyone starts. */
export function playerTitle(best: Readonly<Record<string, Grade>>): string {
  const promoted = currentPromotionId(CHAPTERS, best);
  return (promoted ? story.promotions[promoted]?.title : undefined) ?? story.startingTitle;
}

/**
 * Whether the player has begun the campaign: graded a run or sat through an all-hands. The title page offers a new
 * player "Start" (into chapter 1's all-hands, then its first level) and anyone else "Continue" (to the contents).
 */
export function hasStarted(best: Readonly<Record<string, Grade>>, seenAllHands: Readonly<Record<string, true>>): boolean {
  return Object.keys(best).length > 0 || Object.keys(seenAllHands).length > 0;
}

/** The earliest open level not yet mastered: where more nines are waiting. Null when there's none. */
export function replaySuggestion({ access, best }: CampaignState): { level: Level; index: number } | null {
  const index = LEVELS.findIndex((level) => access[level.id]?.kind === 'open' && best[level.id] !== undefined && best[level.id] !== 'mastered');
  return index === -1 ? null : { level: LEVELS[index]!, index };
}

/**
 * The page selected when the contents opens: the next to play; once every page is passed, the earliest with nines
 * still waiting; else the first.
 */
export function defaultSelection(campaign: CampaignState): number {
  return campaign.nextUp ?? replaySuggestion(campaign)?.index ?? 0;
}

/** The player's career for the profile card: every title with where the player stands, and what earns the next. */
export interface Career {
  ladder: CareerRung[];
  /** The next promotion, with the index into `LEVELS` of the level that earns it. Null at the top of the ladder. */
  next: (NonNullable<ProfileCardProps['next']> & { levelIndex: number }) | null;
}

/**
 * The ladder the card shows is the current saga's: the saga of the next promotion (or, at the top, of the last one).
 * It starts from the title the player brings into that saga (the starting title in Saga 1, the last saga's top title
 * after it), then each of the saga's written chapters' promotions. The current rung is the latest promotion earned
 * (`progression/promotion.ts`); rungs below it are earned.
 */
export function career(best: Readonly<Record<string, Grade>>): Career {
  const promoting = CHAPTERS.filter((chapter) => isWritten(chapter) && story.promotions[chapter.id]);
  const promoted = currentPromotionId(CHAPTERS, best);
  const step = nextPromotion(CHAPTERS, best);
  const anchor = promoting.find((chapter) => chapter.id === (step?.chapterId ?? promoted));
  const saga = anchor ? sagaOf(anchor) : 1;
  const chapters = promoting.filter((chapter) => sagaOf(chapter) === saga);
  const before = promoting.filter((chapter) => sagaOf(chapter) < saga).at(-1);
  const current = promoted === null || promoted === before?.id ? 0 : chapters.findIndex((chapter) => chapter.id === promoted) + 1;
  /** A chapter's promotion, and the page whose pass earns it. */
  const rungOf = (chapter: Chapter) => {
    const levelId = promotionLevelId(chapter);
    const index = LEVELS.findIndex((level) => level.id === levelId);
    return {
      title: story.promotions[chapter.id]!.title,
      earnedBy: index === -1 ? null : { levelTitle: LEVELS[index]!.title, levelNumber: index + 1 },
    };
  };
  // A later saga's ladder starts from the title the last saga ended on, earned where that saga earned it.
  const rungs = [before ? rungOf(before) : { title: story.startingTitle, earnedBy: null }, ...chapters.map(rungOf)];
  const ladder = rungs.map((rung, i): CareerRung => ({
    ...rung,
    state: i < current ? 'earned' : i === current ? 'current' : 'ahead',
  }));

  const promotion = step ? story.promotions[step.chapterId] : undefined;
  const levelIndex = step ? LEVELS.findIndex((level) => level.id === step.levelId) : -1;
  if (!step || !promotion || levelIndex === -1) return { ladder, next: null };
  return {
    ladder,
    next: {
      title: promotion.title,
      levelTitle: LEVELS[levelIndex]!.title,
      levelNumber: levelIndex + 1,
      chapterTitle: CHAPTERS.find((chapter) => chapter.id === step.chapterId)!.title,
      passed: step.passed,
      total: step.total,
      levelIndex,
    },
  };
}

/**
 * The next chapter still closed by nines, and what opens it: within `saga` when given (a saga's chapters open with its
 * own nines). Null when every such chapter is open.
 */
export function nextChapterTarget({ chapterAccess }: CampaignState, saga?: SagaId): ProfileCardProps['nextChapter'] {
  const inSaga = saga === undefined ? null : new Set(sagaChapters(CHAPTERS, saga).map((chapter) => chapter.id));
  const index = CHAPTERS.findIndex((chapter) => (inSaga === null || inSaga.has(chapter.id)) && chapterAccess[chapter.id]?.kind === 'locked');
  if (index === -1) return null;
  const chapter = CHAPTERS[index]!;
  return { number: index + 1, title: chapter.title, needed: chapterThreshold(chapter.id), written: isWritten(chapter) };
}

/** A saga's levels, in play order. */
export function sagaLevelIds(saga: SagaId): string[] {
  return sagaChapters(CHAPTERS, saga)
    .filter(isWritten)
    .flatMap((chapter) => chapter.levelIds);
}

/** The saga a level (by index into `LEVELS`) is in. */
export function sagaOfIndex(index: number): SagaId {
  return sagaOfLevel(CHAPTERS, LEVELS[index]!.id);
}

/** A saga's page of the map, with its nines and the sagas either side (locked ones say what opens them). */
export function sagaView(campaign: CampaignState, saga: SagaId): SagaView {
  const at = SAGAS.findIndex((s) => s.id === saga);
  const turn = (index: number): SagaView['next'] => {
    const other = SAGAS[index];
    if (!other) return null;
    const access = campaign.sagaAccess[other.id];
    const lockedUntil = access?.kind === 'locked' ? (LEVELS.find((level) => level.id === access.levelId)?.title ?? access.levelId) : null;
    return { id: other.id, title: other.title, lockedUntil };
  };
  return { id: saga, title: SAGAS[at]!.title, nines: campaign.sagaNines[saga], previous: turn(at - 1), next: turn(at + 1) };
}

/** The page to select on turning to a saga: its next to play, else its first. */
export function sagaSelection(campaign: CampaignState, saga: SagaId): number {
  const ids = sagaLevelIds(saga);
  const next = campaign.nextUp !== null && ids.includes(LEVELS[campaign.nextUp]!.id) ? campaign.nextUp : null;
  return next ?? LEVELS.findIndex((level) => level.id === ids[0]);
}
