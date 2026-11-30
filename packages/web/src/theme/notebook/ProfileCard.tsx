import { useId, type Ref } from 'react';
import { BADGE_IDS } from '../../progression/index.ts';
import type { CareerRung, ProfileCardPanel, ProfileCardProps } from '../contract.ts';
import { badgeCount, BadgeList } from './BadgeShelf.tsx';
import { HandArrow, paint } from './ink.tsx';
import { NOTEBOOK_STORY, PROFILE_CARD } from './story.ts';

/**
 * The player's staff ID at Everything Labs, clipped to the top of the contents page's right-hand column and kept
 * slim, so the selected page's card below gets the room: the rank and only the next title up, what earns it (a button
 * that finds that page on the map) with the chapter's progress, and the nines and badges on one line. The whole career
 * ladder and the badge list open in a panel over the column below the card; the screen handles Esc, a click outside
 * and the focus, this draws it.
 */
export function ProfileCard({
  ladder,
  next,
  onSelectNext,
  nines,
  sagaNines = null,
  nextChapter,
  badges,
  levelLabel,
  panel,
  onPanel,
  panelHeadingRef,
}: ProfileCardProps) {
  const id = useId();
  const rank = ladder.find((rung) => rung.state === 'current')?.title ?? ladder[0]?.title ?? '';
  const earnedBadges = badgeCount(badges);
  const toggle = (which: ProfileCardPanel) => onPanel(panel === which ? null : which);
  const panelId = `${id}-panel`;
  return (
    <section className="id-card" aria-labelledby={`${id}-rank`}>
      <span className="id-card__clip" aria-hidden />
      <header className="id-card__band">
        <span className="id-card__company">{NOTEBOOK_STORY.company}</span>
        <span className="id-card__kind">{PROFILE_CARD.kind}</span>
      </header>

      <div className="id-card__body">
        <div className="id-card__who">
          <Portrait />
          <div className="id-card__rank-block">
            <p className="id-card__label">
              {PROFILE_CARD.rank}
              <span className="id-card__stamp">{PROFILE_CARD.stamp}</span>
            </p>
            <div className="id-card__ranks">
              <h2 id={`${id}-rank`} className="hand id-card__rank">
                {rank}
              </h2>
              {next ? (
                <p className="id-card__up">
                  <HandArrow width={18} className="id-card__up-arrow" />
                  {PROFILE_CARD.nextRank} <b>{next.title}</b>
                </p>
              ) : (
                <p className="id-card__up">{PROFILE_CARD.top}</p>
              )}
            </div>
          </div>
        </div>

        {next && (
          <div className="id-card__next">
            <button type="button" className="id-card__next-step" onClick={onSelectNext}>
              <span>{PROFILE_CARD.nextStep(next.levelTitle)}</span>
              <span className="visually-hidden">{PROFILE_CARD.nextStepRest(next.title)}</span>
              <HandArrow width={22} className="id-card__next-arrow" />
            </button>
            <div className="id-card__progress">
              <span
                className="id-card__bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={next.total}
                aria-valuenow={next.passed}
                aria-label={PROFILE_CARD.progress(next.chapterTitle, next.passed, next.total)}
              >
                <span className="id-card__bar-fill" style={{ width: `${(100 * next.passed) / Math.max(1, next.total)}%` }} />
              </span>
              <span className="id-card__progress-text" aria-hidden>
                {PROFILE_CARD.progressShort(next.passed, next.total)}
              </span>
            </div>
          </div>
        )}

        <div className="id-card__footer">
          <p className="id-card__nines">
            <b className="num id-card__count">
              {nines.earned} / {nines.total}
            </b>{' '}
            {PROFILE_CARD.nines}
            {sagaNines && (
              <span className="id-card__opens">
                {' '}
                · {sagaNines.title}: <span className="num">{sagaNines.earned} / {sagaNines.total}</span>
              </span>
            )}
            {nextChapter && (
              <span className="id-card__opens"> · {PROFILE_CARD.opens(nextChapter.number, nextChapter.needed, nextChapter.written)}</span>
            )}
          </p>
          <div className="id-card__opens-row">
            <button
              type="button"
              className="id-card__open"
              aria-expanded={panel === 'ladder'}
              aria-controls={panel === 'ladder' ? panelId : undefined}
              onClick={() => toggle('ladder')}
            >
              {PROFILE_CARD.ladder}
            </button>
            <button
              type="button"
              className="id-card__open"
              aria-expanded={panel === 'badges'}
              aria-controls={panel === 'badges' ? panelId : undefined}
              onClick={() => toggle('badges')}
            >
              <b className="num">
                {earnedBadges} / {BADGE_IDS.length}
              </b>{' '}
              {PROFILE_CARD.badges}
            </button>
          </div>
        </div>
      </div>

      {panel && (
        <section id={panelId} className="id-card__panel" role="dialog" aria-labelledby={`${panelId}-title`}>
          <header className="id-card__panel-head">
            <PanelHeading id={`${panelId}-title`} headingRef={panelHeadingRef}>
              {panel === 'ladder' ? PROFILE_CARD.ladder : PROFILE_CARD.badgesHeading}
            </PanelHeading>
            <button type="button" className="btn btn--sm" onClick={() => onPanel(null)}>
              {PROFILE_CARD.close}
            </button>
          </header>
          {panel === 'ladder' ? <Ladder ladder={ladder} /> : <BadgeList earned={badges} levelLabel={levelLabel} />}
        </section>
      )}
    </section>
  );
}

function PanelHeading({ id, headingRef, children }: { id: string; headingRef?: Ref<HTMLHeadingElement>; children: string }) {
  return (
    <h3 id={id} ref={headingRef} tabIndex={-1} className="hand id-card__panel-title">
      {children}
    </h3>
  );
}

/** Every rung, first title first: ticked when earned, the rank in a highlighter ring, the rest in pencil; and what earns each. */
function Ladder({ ladder }: { ladder: readonly CareerRung[] }) {
  return (
    <ol className="id-card__rungs">
      {ladder.map((rung) => (
        <li key={rung.title} className="id-card__rung" data-state={rung.state}>
          <RungMark state={rung.state} />
          <span className="id-card__rung-text">
            <span className="id-card__rung-title">
              {rung.title}
              {rung.state === 'current' ? (
                <span className="id-card__rung-you"> · {PROFILE_CARD.rungState.current}</span>
              ) : (
                <span className="visually-hidden">, {PROFILE_CARD.rungState[rung.state]}</span>
              )}
            </span>
            <span className="id-card__rung-by">
              {rung.earnedBy ? PROFILE_CARD.earnedBy(rung.earnedBy.levelTitle, rung.earnedBy.levelNumber) : PROFILE_CARD.startingRung}
            </span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** A rung's mark: a green tick when earned, an inked dot in a highlighter ring for the rank, a pencil circle ahead. */
function RungMark({ state }: { state: CareerRung['state'] }) {
  return (
    <svg className="id-card__rung-mark" width={18} height={18} viewBox="0 0 18 18" aria-hidden>
      {state === 'earned' && <path d="M3,9.5 L7.5,14 L15.5,3.5" style={paint(null, 'var(--green-pen)', 2.6)} strokeLinecap="round" strokeLinejoin="round" />}
      {state === 'current' && (
        <>
          <circle cx={9} cy={9} r={8} style={paint('var(--highlighter)')} />
          <circle cx={9} cy={9} r={4} style={paint('var(--ink)')} />
        </>
      )}
      {state === 'ahead' && <circle cx={9} cy={9} r={5.5} style={paint('var(--paper-card)', 'var(--pencil)', 1.6)} strokeDasharray="3 2" />}
    </svg>
  );
}

/** The ID photo: a doodled head and shoulders in a pencilled frame. Decorative. */
function Portrait() {
  return (
    <svg className="id-card__photo" width={40} height={48} viewBox="0 0 58 70" aria-hidden>
      <rect x={1.5} y={1.5} width={55} height={67} rx={4} style={paint('var(--wash-blue)', 'var(--ink)', 1.8)} />
      <path d="M10,68 C11,52 19,46 29,46 C39,46 47,52 48,68" style={paint('var(--paper-card)', 'var(--ink)', 2)} strokeLinejoin="round" />
      <circle cx={29} cy={29} r={12} style={paint('var(--paper-card)', 'var(--ink)', 2)} />
      <path d="M24,28 l0.1,0 M34,28 l0.1,0" style={paint(null, 'var(--ink)', 3)} strokeLinecap="round" />
      <path d="M24.5,34 C27,36.5 31,36.5 33.5,34" style={paint(null, 'var(--ink)', 1.8)} strokeLinecap="round" />
      <path d="M22,52 L29,60 L36,52" style={paint(null, 'var(--blue-pen)', 2)} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
