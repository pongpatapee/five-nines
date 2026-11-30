import { levelNumbers, type Level } from '@five-nines/sim';
import { useMemo } from 'react';
import { capitalize } from '../format.ts';
import { BriefingCard, cast, marks, story, words } from '../theme/index.ts';
import { LevelProduct } from './LevelProduct.tsx';

export interface BriefingPanelProps {
  level: Level;
  levelNumber: number;
  collapsed: boolean;
  onToggle(): void;
  /** Opens the napkin-math working again; null when there's none to show yet, or it can't open now. */
  onShowEstimateWorking?: (() => void) | null;
  /** Opens the opt-in napkin-math question; null when the level has none, or it can't open now. */
  onOpenEstimate?: (() => void) | null;
  /** Whether the napkin bonus is already earned on this level. */
  estimateBonus?: boolean;
  /** Plays the briefing cutscene again; null when it can't open now (during a run). */
  onReplayBriefing?: (() => void) | null;
}

/**
 * Left side panel, in every mode: the player's reference while designing (docs/design.md, "The briefing sidebar"). The
 * level's title and product, then the theme's briefing card: the goal line and the numbers drawn (traffic, the work
 * per request and the data, the events, the requirements), the opt-in napkin challenge and its working, and the way
 * back to the briefing cutscene, where the story lives.
 */
export function BriefingPanel({
  level,
  levelNumber,
  collapsed,
  onToggle,
  onShowEstimateWorking,
  onOpenEstimate,
  estimateBonus = false,
  onReplayBriefing,
}: BriefingPanelProps) {
  const numbers = useMemo(() => levelNumbers(level), [level]);
  const goal = useMemo(() => story.memo(level.id, numbers)?.goal ?? null, [level.id, numbers]);
  if (collapsed) {
    return (
      <aside className="briefing briefing--collapsed" aria-label="Briefing (collapsed)">
        <button type="button" className="btn btn--ghost btn--sm briefing__toggle" onClick={onToggle} title="Show briefing">
          »
        </button>
      </aside>
    );
  }

  return (
    <aside className="briefing" aria-label="Briefing">
      <div className="briefing__head">
        <div>
          <div className="eyebrow">
            {capitalize(words.level)} {levelNumber} · {level.concept}
          </div>
          <h1 className="briefing__title hand">{level.title}</h1>
          <LevelProduct levelId={level.id} />
        </div>
        <button type="button" className="btn btn--ghost btn--sm briefing__toggle" onClick={onToggle} title="Hide briefing">
          «
        </button>
      </div>

      <div className="briefing__scroll">
        <BriefingCard
          goal={goal}
          numbers={numbers}
          traffic={level.workload.traffic}
          actions={
            <>
              {onOpenEstimate && (
                <button type="button" className="btn btn--sm briefing__challenge" data-earned={estimateBonus} onClick={onOpenEstimate}>
                  {estimateBonus ? (
                    <>
                      <marks.Met /> {cast.mentorEstimate.challengeEarned}
                    </>
                  ) : (
                    cast.mentorEstimate.challenge
                  )}
                </button>
              )}
              {onShowEstimateWorking && (
                <button type="button" className="btn btn--sm btn--ghost briefing__napkin" onClick={onShowEstimateWorking}>
                  {cast.mentorEstimate.revisit}
                </button>
              )}
              {onReplayBriefing && (
                <button type="button" className="btn btn--sm btn--ghost briefing__replay" onClick={onReplayBriefing}>
                  {story.words.briefing.replay}
                </button>
              )}
            </>
          }
        />
      </div>
    </aside>
  );
}
