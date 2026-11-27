import { CHAPTERS, LEVELS, type Grade, type Level } from '@five-nines/sim';
import { useRef, useState } from 'react';
import { SoundToggle } from '../audio/SoundToggle.tsx';
import { capitalize, formatMs, formatUsd, GRADE_LABELS } from '../format.ts';
import { BADGE_IDS, MAX_NINES_PER_LEVEL, NINES_FOR_GRADE, ninesForGrade, type EarnedBadges, type LevelAccess } from '../progression/index.ts';
import { tierPercent } from '../results/grading.ts';
import { navigate, routeHref } from '../routing.ts';
import { useBadges, usePeekedLevels } from '../state/index.ts';
import { CampaignMap, cast, CastLine, lockSituation, marks, ProfileCard, troublemakerTease, words } from '../theme/index.ts';
import { career, defaultSelection, nextChapterTarget, replaySuggestion, useCampaign, type CampaignState } from './campaign.ts';
import { LevelProduct } from './LevelProduct.tsx';

const { Arrow, Checkbox } = marks;

/**
 * `#/contents`: the level select screen, one notebook page. At the top, the wordmark and the player's staff ID (rank,
 * career ladder, next promotion, nines and badges). Below, the campaign map beside the selected page's card. Picking
 * a page on the map selects it; the card's Play button (or Enter, or a double-click on the map) enters it. Levels open
 * as the player passes them; chapters open with nines.
 */
export function LevelSelect() {
  const campaign = useCampaign();
  const badges = useBadges();
  const peeked = usePeekedLevels();
  const [selected, setSelected] = useState(() => defaultSelection(campaign));
  const card = useRef<HTMLElement>(null);
  const { best, nines, nextUp } = campaign;
  const { ladder, next } = career(best);

  /** Select a page, and bring its card into view when the layout has put it below the fold (narrow screens). */
  const select = (index: number) => {
    setSelected(index);
    const element = card.current;
    if (element && element.getBoundingClientRect().top > window.innerHeight - 160) {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      element.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
    }
  };
  const open = (index: number) => navigate({ name: 'level', levelId: LEVELS[index]!.id });

  return (
    <main className="contents">
      <div className="contents__page">
        <header className="contents__header">
          <div className="contents__title-block">
            <h1 className="contents__wordmark">
              <a className="contents__home" href={routeHref({ name: 'title' })} title={`Back to the ${words.cover}`}>
                <marks.Logo size={56} />
                <span className="contents__name">
                  <span className="contents__swash" aria-hidden />
                  <span className="hand">Five Nines</span>
                </span>
              </a>
            </h1>
            <p className="contents__tagline">
              {words.tagline} · <span className="contents__underline">{words.homeLong}</span>
            </p>
            <p className="contents__lede muted">
              {`Every ${words.level} is a system to design, and pays in nines: ${NINES_FOR_GRADE.pass} for a pass (${tierPercent('pass')}), ${NINES_FOR_GRADE.star} for a star (${tierPercent('star')}), ${NINES_FOR_GRADE.mastered} for mastered (${tierPercent('mastered')}). Nines open new chapters.`}
            </p>
            <SoundToggle className="contents__sound" />
          </div>
          <ProfileCard
            ladder={ladder}
            next={next}
            onSelectNext={() => next && select(next.levelIndex)}
            nines={nines}
            nextChapter={nextChapterTarget(campaign)}
            badges={badges}
            levelLabel={levelLabel}
          />
        </header>

        <div className="contents__body">
          <CampaignMap
            chapters={CHAPTERS}
            levels={LEVELS}
            best={best}
            peeked={peeked}
            nextUp={nextUp}
            access={campaign.access}
            chapterAccess={campaign.chapterAccess}
            selected={selected}
            onSelect={select}
            onOpen={open}
          />
          <aside className="contents__side" aria-label={`The selected ${words.level}`} ref={card}>
            <PageCard index={selected} campaign={campaign} badges={badges} peeked={peeked[LEVELS[selected]!.id] === true} onSelect={select} />
          </aside>
        </div>
      </div>
    </main>
  );
}

function levelLabel(levelId: string): string {
  const index = LEVELS.findIndex((level) => level.id === levelId);
  return index === -1 ? levelId : `${words.levelShort(index + 1)} ${LEVELS[index]!.title}`;
}

/** Where a page stands, in a word or two: its best grade, or that it's still to play, to pass, or closed. */
function statusText(grade: Grade | undefined, access: LevelAccess): string {
  if (grade !== undefined) return grade === 'fail' ? 'Not passed yet' : GRADE_LABELS[grade];
  return access.kind === 'open' ? 'Not played yet' : 'Locked';
}

/** The badges first earned on a level. */
function badgesEarnedOn(levelId: string, badges: EarnedBadges): string[] {
  return BADGE_IDS.filter((id) => badges[id]?.levelId === levelId).map((id) => cast.badges[id].name);
}

/**
 * The selected page, on an index card: what it is (title, product, concept, launch day), how the player has done
 * (best grade, nines, badges earned there), what it asks, and the way in, kept above the cast's lines so it stays in
 * view. A locked page says what opens it instead, with a way to the page that does.
 */
function PageCard({
  index,
  campaign,
  badges,
  peeked,
  onSelect,
}: {
  index: number;
  campaign: CampaignState;
  badges: EarnedBadges;
  peeked: boolean;
  onSelect(index: number): void;
}) {
  const level: Level = LEVELS[index]!;
  const access = campaign.access[level.id] ?? { kind: 'open' };
  const grade = campaign.best[level.id];
  const nextUp = index === campaign.nextUp;
  const tease = troublemakerTease(level);
  const lock = lockSituation(access, LEVELS, CHAPTERS);
  const locked = lock ? cast.lockedLevel(lock) : null;
  const earnedHere = badgesEarnedOn(level.id, badges);
  const blocker = access.kind === 'previousLevel' ? LEVELS.findIndex((l) => l.id === access.levelId) : -1;
  const replay = access.kind === 'chapter' ? replaySuggestion(campaign) : null;
  const label = `${words.level} ${index + 1}`;

  return (
    <article className="index-card" aria-labelledby="page-card-title" data-locked={locked !== null}>
      <span className="tape tape--left" aria-hidden />
      <span className="tape tape--right" aria-hidden />
      <div className="index-card__body">
        <div className="eyebrow">
          {capitalize(words.level)} {index + 1} of {LEVELS.length}
          {nextUp && ' · next up'}
        </div>
        <h2 id="page-card-title" className="hand index-card__title">
          {index + 1}. {level.title}
        </h2>
        <LevelProduct levelId={level.id} />
        <p className="index-card__concept">
          <span className="highlight">{level.concept.toLowerCase()}</span>
        </p>

        <div className="index-card__record">
          <marks.Nines filled={ninesForGrade(grade)} total={MAX_NINES_PER_LEVEL} size="sm" />
          <span className="index-card__status" data-grade={grade ?? (locked ? 'locked' : 'unplayed')}>
            {statusText(grade, access)}
          </span>
          {peeked && <span className="index-card__peeked">{capitalize(cast.giveUp.peekedNote)}</span>}
        </div>
        {earnedHere.length > 0 && (
          <p className="index-card__badges">
            <span className="index-card__badges-label">Badges earned here:</span> {earnedHere.join(', ')}
          </p>
        )}

        <p className="index-card__lede">{level.briefing[0]}</p>

        <div className="index-card__reqs">
          <h3 className="hand index-card__reqs-title">the requirements:</h3>
          <ul className="hand-list">
            <li>
              <Checkbox />
              <span>
                availability <b className="num">≥ {tierPercent('pass')}</b>
              </span>
            </li>
            <li>
              <Checkbox />
              <span>
                p99 latency <b className="num">≤ {formatMs(level.requirements.p99Ms)}</b>
              </span>
            </li>
            <li>
              <Checkbox />
              <span>
                cost <b className="num">≤ {formatUsd(level.requirements.budgetUsdPerMonth)}</b> / month
              </span>
            </li>
          </ul>
        </div>

        {locked && (
          <CastLine role={locked.role} size={80} className="index-card__boss" tone="alarm" lead="Locked">
            {locked.line}
          </CastLine>
        )}
      </div>

      {!locked ? (
        <a className="btn btn--primary index-card__start" href={routeHref({ name: 'level', levelId: level.id })}>
          {grade === undefined ? `Play ${label}` : `Replay ${label}`}
          <Arrow />
        </a>
      ) : blocker !== -1 ? (
        <button type="button" className="btn index-card__start index-card__start--secondary" onClick={() => onSelect(blocker)}>
          Show {words.level} {blocker + 1} first
          <Arrow />
        </button>
      ) : (
        replay && (
          <a className="btn btn--primary index-card__start" href={routeHref({ name: 'level', levelId: replay.level.id })}>
            Replay {words.level} {replay.index + 1} for more nines
            <Arrow />
          </a>
        )
      )}

      {!locked && (
        <div className="index-card__cast">
          <CastLine role="boss" size={80} className="index-card__boss">
            "{cast.bossBrief(level)}"
          </CastLine>
          {tease && (
            <CastLine role="troublemaker" size={60} className="index-card__troublemaker" tone="alarm">
              {tease}
            </CastLine>
          )}
        </div>
      )}
    </article>
  );
}
