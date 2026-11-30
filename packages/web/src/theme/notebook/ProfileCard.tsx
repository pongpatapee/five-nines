import { useId } from 'react';
import { BADGE_IDS } from '../../progression/index.ts';
import type { CareerRung, ProfileCardProps } from '../contract.ts';
import { badgeCount, BadgeList, BadgeRow } from './BadgeShelf.tsx';
import { HandArrow, paint } from './ink.tsx';
import { NOTEBOOK_STORY, PROFILE_CARD } from './story.ts';

/**
 * The player's staff ID at Everything Labs, clipped to the top of the contents page: the rank, large; the career
 * ladder with the current rung marked; what earns the next promotion, as a button that finds that page on the map,
 * with the chapter's progress; and the nines and badges held. The badge list (how to earn each) is behind the seals.
 */
export function ProfileCard({ ladder, next, onSelectNext, nines, sagaNines = null, nextChapter, badges, levelLabel }: ProfileCardProps) {
  const id = useId();
  const rank = ladder.find((rung) => rung.state === 'current')?.title ?? ladder[0]?.title ?? '';
  const earnedBadges = badgeCount(badges);
  return (
    <section className="id-card" aria-labelledby={`${id}-rank`}>
      <span className="id-card__clip" aria-hidden />
      <header className="id-card__band">
        <span className="id-card__company">{NOTEBOOK_STORY.company}</span>
        <span className="id-card__kind">{PROFILE_CARD.kind}</span>
      </header>

      <div className="id-card__grid">
        <div className="id-card__who">
          <Portrait />
          <div className="id-card__rank-block">
            <p className="id-card__label">{PROFILE_CARD.rank}</p>
            <h2 id={`${id}-rank`} className="hand id-card__rank">
              {rank}
            </h2>
            <span className="id-card__stamp">{PROFILE_CARD.stamp}</span>
          </div>
        </div>

        <div className="id-card__ladder">
          <h3 className="id-card__label">{PROFILE_CARD.ladder}</h3>
          <ol className="id-card__rungs">
            {ladder.map((rung) => (
              <li key={rung.title} className="id-card__rung" data-state={rung.state}>
                <RungMark state={rung.state} />
                <span>{rung.title}</span>
                <span className="visually-hidden">, {PROFILE_CARD.rungState[rung.state]}</span>
              </li>
            ))}
          </ol>
        </div>

        <div className="id-card__next">
          <h3 className="id-card__label">{PROFILE_CARD.next}</h3>
          {next ? (
            <>
              <button type="button" className="id-card__next-step" onClick={onSelectNext}>
                <span>{PROFILE_CARD.nextStep(next.levelTitle, next.title)}</span>
                <HandArrow width={26} className="id-card__next-arrow" />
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
                  {PROFILE_CARD.progress(next.chapterTitle, next.passed, next.total)}
                </span>
              </div>
            </>
          ) : (
            <p className="id-card__top">{PROFILE_CARD.top}</p>
          )}
        </div>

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
          <details className="id-card__badges">
            <summary className="id-card__badges-summary">
              <BadgeRow earned={badges} />
              <span className="id-card__badges-count">
                <b className="num id-card__count">
                  {earnedBadges} / {BADGE_IDS.length}
                </b>{' '}
                {PROFILE_CARD.badges}
                <span className="id-card__how"> · {PROFILE_CARD.howToEarn}</span>
              </span>
            </summary>
            <BadgeList earned={badges} levelLabel={levelLabel} />
          </details>
        </div>
      </div>
    </section>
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
    <svg className="id-card__photo" width={58} height={70} viewBox="0 0 58 70" aria-hidden>
      <rect x={1.5} y={1.5} width={55} height={67} rx={4} style={paint('var(--wash-blue)', 'var(--ink)', 1.8)} />
      <path d="M10,68 C11,52 19,46 29,46 C39,46 47,52 48,68" style={paint('var(--paper-card)', 'var(--ink)', 2)} strokeLinejoin="round" />
      <circle cx={29} cy={29} r={12} style={paint('var(--paper-card)', 'var(--ink)', 2)} />
      <path d="M24,28 l0.1,0 M34,28 l0.1,0" style={paint(null, 'var(--ink)', 3)} strokeLinecap="round" />
      <path d="M24.5,34 C27,36.5 31,36.5 33.5,34" style={paint(null, 'var(--ink)', 1.8)} strokeLinecap="round" />
      <path d="M22,52 L29,60 L36,52" style={paint(null, 'var(--blue-pen)', 2)} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
