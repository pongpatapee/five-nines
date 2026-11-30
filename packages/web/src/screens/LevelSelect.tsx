import { CHAPTERS, LEVELS, SAGAS, type Grade, type Level } from '@five-nines/sim';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { SoundToggle } from '../audio/SoundToggle.tsx';
import { capitalize, formatMs, formatUsd, GRADE_LABELS } from '../format.ts';
import { BADGE_IDS, MAX_NINES_PER_LEVEL, NINES_FOR_GRADE, ninesForGrade, type EarnedBadges, type LevelAccess } from '../progression/index.ts';
import { tierPercent } from '../results/grading.ts';
import { navigate, routeHref } from '../routing.ts';
import { useBadges, usePeekedLevels, useSeenBriefings } from '../state/index.ts';
import { CampaignMap, cast, CastLine, lockSituation, marks, ProfileCard, story, troublemakerTease, words, type ProfileCardPanel } from '../theme/index.ts';
import { briefingPending } from './briefing.ts';
import { useBackdropClose, useEscape, useRestoreFocus } from './escape.ts';
import {
  career,
  defaultSelection,
  nextChapterTarget,
  replaySuggestion,
  sagaOfIndex,
  sagaSelection,
  sagaView,
  useCampaign,
  type CampaignState,
} from './campaign.ts';
import { LevelProduct } from './LevelProduct.tsx';

const { Arrow, Checkbox } = marks;

/**
 * `#/contents`: the level select screen, one notebook page that fits the window on a desktop or laptop. On the left,
 * the wordmark over the campaign map; on the right, the player's staff ID (rank, the next one up and what earns it,
 * nines and badges; the whole ladder and the badge list behind it) over the selected page's card. Picking a page on the map selects it; the card's Play button (or Enter,
 * or a double-click on the map) enters it. Levels open as the player passes them; chapters open with nines.
 */
export function LevelSelect() {
  const campaign = useCampaign();
  const badges = useBadges();
  const peeked = usePeekedLevels();
  const [selected, setSelected] = useState(() => defaultSelection(campaign));
  // The map shows the saga of the selected page; turning the page selects a page in the other saga.
  const saga = sagaOfIndex(selected);
  const card = useRef<HTMLElement>(null);
  const [panel, setPanel] = useState<ProfileCardPanel | null>(null);
  const panelHeading = useRef<HTMLHeadingElement>(null);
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
        <div className="contents__main">
          <header className="contents__header">
            <div className="contents__title-row">
              <h1 className="contents__wordmark">
                <a className="contents__home" href={routeHref({ name: 'title' })} title={`Back to the ${words.cover}`}>
                  <marks.Logo size={48} />
                  <span className="contents__name">
                    <span className="contents__swash" aria-hidden />
                    <span className="hand">Five Nines</span>
                  </span>
                </a>
              </h1>
              <p className="contents__tagline">
                {words.tagline} · <span className="contents__underline">{words.homeLong}</span>
              </p>
              <SoundToggle className="contents__sound" />
            </div>
            <p className="contents__lede muted">
              {`Every ${words.level} is a system to design, and pays in nines: ${NINES_FOR_GRADE.pass} for a pass (${tierPercent('pass')}), ${NINES_FOR_GRADE.star} for a star (${tierPercent('star')}), ${NINES_FOR_GRADE.mastered} for mastered (${tierPercent('mastered')}). Nines open new chapters.`}
            </p>
          </header>
          <div className="contents__map">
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
              saga={sagaView(campaign, saga)}
              onTurn={(to) => setSelected(sagaSelection(campaign, to))}
            />
          </div>
        </div>

        <div className="contents__side">
          <ProfileCard
            ladder={ladder}
            next={next}
            onSelectNext={() => next && select(next.levelIndex)}
            nines={nines}
            sagaNines={SAGAS.length > 1 ? { title: sagaView(campaign, saga).title, ...campaign.sagaNines[saga] } : null}
            nextChapter={nextChapterTarget(campaign, saga)}
            badges={badges}
            levelLabel={levelLabel}
            panel={panel}
            onPanel={setPanel}
            panelHeadingRef={panelHeading}
          />
          {panel && <PanelBehaviour key={panel} headingRef={panelHeading} onClose={() => setPanel(null)} />}
          <aside className="contents__selected" aria-label={`The selected ${words.level}`} ref={card}>
            <PageCard index={selected} campaign={campaign} badges={badges} peeked={peeked[LEVELS[selected]!.id] === true} onSelect={select} />
          </aside>
        </div>
      </div>
    </main>
  );
}

/**
 * While a staff ID panel (the career ladder, or the badges) is open: its heading takes the focus, Esc or a click
 * anywhere outside the card closes it, and the focus goes back to the button that opened it. The backdrop is
 * invisible: it only catches that click.
 */
function PanelBehaviour({ headingRef, onClose }: { headingRef: RefObject<HTMLHeadingElement | null>; onClose(): void }) {
  useEscape(onClose);
  useRestoreFocus();
  useEffect(() => headingRef.current?.focus({ preventScroll: true }), [headingRef]);
  return <div className="id-card-backdrop" aria-hidden {...useBackdropClose(onClose)} />;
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
 * (best grade, nines, badges earned there), what it asks, and the way in, pinned to the card's foot so it's always in
 * view; what's happening (the briefing cutscene's situation line) and the cast's lines take whatever room is left.
 * A locked page says what opens it instead, with a way to the page that does.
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
  // What's happening, from the briefing cutscene: never the level's older prose, which timed its events.
  const situation = story.briefing(level.id)?.situation ?? null;
  const lock = lockSituation(access, LEVELS, CHAPTERS);
  const locked = lock ? cast.lockedLevel(lock) : null;
  const earnedHere = badgesEarnedOn(level.id, badges);
  const blocker = access.kind === 'previousLevel' ? LEVELS.findIndex((l) => l.id === access.levelId) : -1;
  const replay = access.kind === 'chapter' ? replaySuggestion(campaign) : null;
  const label = `${words.level} ${index + 1}`;
  // Once the briefing has played (or the page has a grade), the card offers it again; before that, playing shows it.
  const seenBriefings = useSeenBriefings();
  const briefed = !briefingPending(level.id, { seenBriefings, bestGrades: campaign.best });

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
        <div className="index-card__about">
          <p className="index-card__concept">
            <span className="highlight">{level.concept.toLowerCase()}</span>
          </p>
          <LevelProduct levelId={level.id} />
        </div>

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

        <ul className="index-card__reqs" aria-label="The requirements">
          <li>
            <Checkbox />
            <span>
              availability <b className="num">≥ {tierPercent('pass')}</b>
            </span>
          </li>
          <li>
            <Checkbox />
            <span>
              p99 <b className="num">≤ {formatMs(level.requirements.p99Ms)}</b>
            </span>
          </li>
          <li>
            <Checkbox />
            <span>
              cost <b className="num">≤ {formatUsd(level.requirements.budgetUsdPerMonth)}</b>/mo
            </span>
          </li>
        </ul>

        {!locked && briefed && (
          <a className="index-card__briefing" href={routeHref({ name: 'briefing', levelId: level.id })}>
            {story.words.briefing.replay}
          </a>
        )}

        {locked && (
          <CastLine role={locked.role} size={64} className="index-card__lock" tone="alarm" lead="Locked">
            {locked.line}
          </CastLine>
        )}
      </div>

      {/* What's happening and the cast's lines: whatever room the window leaves, scrolling within it if short. */}
      <div className="index-card__notes">
        {situation && <p className="index-card__lede">{situation}</p>}
        {!locked && (
          <>
            {tease && (
              <CastLine role="troublemaker" size={52} className="index-card__troublemaker" tone="alarm">
                {tease}
              </CastLine>
            )}
            <CastLine role="boss" size={52} className="index-card__boss">
              "{cast.bossBrief(level)}"
            </CastLine>
          </>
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
    </article>
  );
}
