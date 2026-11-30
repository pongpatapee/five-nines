import { isWritten, sagaOf, type Grade, type Level, type SagaId } from '@five-nines/sim';
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { capitalize, GRADE_LABELS } from '../../format.ts';
import { MAX_NINES_PER_LEVEL, ninesForGrade, type ChapterAccess, type LevelAccess } from '../../progression/index.ts';
import { routeHref } from '../../routing.ts';
import type { CampaignMapProps, SagaTurn } from '../contract.ts';
import { NOTEBOOK_SCRIPT } from './cast.ts';
import { CastLine } from './Characters.tsx';
import { NinesDots, paint } from './ink.tsx';
import { NOTEBOOK_STORY } from './story.ts';
import {
  chapterLabelWidth,
  DEFAULT_RIBBON,
  MAP_SIZE,
  SAGA_MAPS,
  type ChapterLabelLayout,
  type ChapterWash,
  type LevelSlot,
  type RibbonPlace,
  type XYPoint,
} from './mapLayout.ts';

const WASH: Record<ChapterWash, string> = {
  green: 'var(--wash-green)',
  blue: 'var(--wash-blue)',
  peach: 'var(--wash-peach)',
  pink: 'var(--wash-pink)',
};

/** What a key does on a map stop: select another stop (in play order), open this one, or nothing. */
export type StopKeyAction = { kind: 'select'; index: number } | { kind: 'open' } | null;

/**
 * The map's keys, as a list in play order: the arrows step to the previous or next page (the trail winds, so play
 * order is the one order that reads sensibly in every direction), Home and End jump to the ends, Enter opens. Tab
 * leaves the map, for the selected page's card and its Play button.
 */
export function stopKeyAction(key: string, index: number, count: number): StopKeyAction {
  const to = (target: number): StopKeyAction => ({ kind: 'select', index: Math.min(count - 1, Math.max(0, target)) });
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return to(index + 1);
    case 'ArrowLeft':
    case 'ArrowUp':
      return to(index - 1);
    case 'Home':
      return to(0);
    case 'End':
      return to(count - 1);
    case ' ':
      return to(index);
    case 'Enter':
      return { kind: 'open' };
    default:
      return null;
  }
}

/**
 * The contents page as a hand-drawn trail, one saga to a page: the saga's chapters and levels, and a curled page
 * corner to turn to the saga before or after it. The trail is inked as far as the player has passed, pencilled
 * beyond. A saga still locked keeps its corner pencilled, with a padlock and what opens it.
 *
 * The stops are a list to pick from, not links: a click (or the arrow keys) selects a page, and the card beside the
 * map shows it, with its Play button. Enter or a double-click opens an open page directly. One stop is in the tab
 * order at a time: the selected one.
 *
 * The map is drawn for 880 units across and scales to fit its frame.
 */
export function CampaignMap({
  chapters,
  levels,
  best,
  peeked,
  nextUp,
  access,
  chapterAccess,
  selected,
  onSelect,
  onOpen,
  saga,
  onTurn,
}: CampaignMapProps) {
  const layout = SAGA_MAPS[saga.id];
  const sagaChapters = chapters.filter((chapter) => sagaOf(chapter) === saga.id);
  const written = sagaChapters.filter(isWritten);
  const planned = sagaChapters.filter((chapter) => !isWritten(chapter));
  /** The chapter's number in the whole campaign: Saga 2 carries on from Saga 1's. */
  const chapterNumber = (id: string) => chapters.filter(isWritten).findIndex((chapter) => chapter.id === id) + 1;
  /** This page's levels, by their index in the whole campaign (`levels`, `selected` and `nextUp` count that way). */
  const shown = written.flatMap((chapter) => chapter.levelIds).map((id) => levels.findIndex((level) => level.id === id));
  const stops = useRef<(SVGGElement | null)[]>([]);
  const isOpen = (i: number) => (access[levels[i]!.id] ?? { kind: 'open' }).kind === 'open';
  const onKeyDown = (event: KeyboardEvent, i: number) => {
    const local = shown.indexOf(i);
    const action = stopKeyAction(event.key, local, shown.length);
    if (!action) return;
    event.preventDefault();
    if (action.kind === 'open') {
      if (isOpen(i)) onOpen(i);
      return;
    }
    const target = shown[action.index]!;
    onSelect(target);
    stops.current[target]?.focus();
  };
  return (
    <div className="campaign-map">
      <div className="campaign-map__frame">
        <svg
          className="campaign-map__svg"
          viewBox={`0 0 ${MAP_SIZE.width} ${MAP_SIZE.height}`}
          role="group"
          aria-label={`Campaign map, ${saga.title}: ${saga.nines.earned} of ${saga.nines.total} nines. ${written.map((chapter) => `Chapter ${chapterNumber(chapter.id)}, ${chapter.title}: ${chapter.levelIds.length} pages${chapterLockText(chapterAccess[chapter.id])}.`).join(' ')}${planned.length > 0 ? ' Later chapters coming soon.' : ''}`}
        >
          {written.map((chapter, c) => (
            <ChapterLabel
              key={chapter.id}
              layout={layout.chapterLabels[c]!}
              title={chapter.title}
              lock={chapterAccess[chapter.id]}
              allHandsId={NOTEBOOK_STORY.allHands(chapter.id) ? chapter.id : null}
            >
              Ch. {chapterNumber(chapter.id)} · {chapter.title}
            </ChapterLabel>
          ))}

          <g filter="url(#nb-wobble)">
            {layout.trailSegments.map((d, k) => {
              // A segment is inked once the page it leaves is passed.
              const from = shown[k];
              const inked = from !== undefined && ninesForGrade(best[levels[from]!.id]) > 0 && (k < shown.length - 1 || saga.next !== null);
              return <path key={k} d={d} className={inked ? 'map-trail map-trail--ink' : 'map-trail'} />;
            })}
          </g>

          {layout.finale && <Finale at={layout.finale} />}

          <g role="listbox" aria-label="Pages">
            {shown.map((i, k) => {
              const level = levels[i]!;
              return (
                <LevelStop
                  key={level.id}
                  stopRef={(element) => {
                    stops.current[i] = element;
                  }}
                  level={level}
                  index={i}
                  at={layout.levelSlots[k]!}
                  capstone={written.some((chapter) => chapter.capstoneId === level.id)}
                  grade={best[level.id]}
                  peeked={peeked?.[level.id] === true}
                  current={i === nextUp}
                  selected={i === selected}
                  access={access[level.id] ?? { kind: 'open' }}
                  levelNumberOf={(id) => levels.findIndex((l) => l.id === id) + 1}
                  onClick={() => onSelect(i)}
                  onDoubleClick={() => {
                    if (isOpen(i)) onOpen(i);
                  }}
                  onKeyDown={(event) => onKeyDown(event, i)}
                />
              );
            })}
          </g>

          {saga.previous && <PageTurn side="previous" turn={saga.previous} onTurn={onTurn} />}
          {saga.next && <PageTurn side="next" turn={saga.next} onTurn={onTurn} />}
        </svg>
      </div>

      {/* The welcome opens the notebook. Later sagas' pages leave the corner it covers to the page turn back. */}
      {!saga.previous && (
        <CastLine role="mentor" className="campaign-map__mentor" size={56}>
          {NOTEBOOK_SCRIPT.mentorWelcome}
        </CastLine>
      )}
    </div>
  );
}

/**
 * A page corner, curled up, in the map's bottom corner: turning it shows the next (or previous) saga's page. A locked
 * saga's corner is pencilled and padlocked, and says what opens it.
 */
function PageTurn({ side, turn, onTurn }: { side: 'previous' | 'next'; turn: SagaTurn; onTurn(saga: SagaId): void }) {
  const next = side === 'next';
  const { width: W, height: H } = MAP_SIZE;
  const locked = turn.lockedUntil !== null;
  const size = 64;
  // The curl: the corner folded back over the page, its underside showing.
  const curl = next
    ? `M${W},${H - size} L${W - size},${H} L${W - size + 6},${H - size + 10} Z`
    : `M0,${H - size} L${size},${H} L${size - 6},${H - size + 10} Z`;
  const corner = next ? `M${W},${H - size} L${W - size},${H} L${W},${H} Z` : `M0,${H - size} L${size},${H} L0,${H} Z`;
  const textX = next ? W - size - 12 : size + 12;
  const anchor = next ? 'end' : 'start';
  const label = next ? `${turn.title} ▸` : `◂ ${turn.title}`;
  const go = () => {
    if (!locked) onTurn(turn.id);
  };
  return (
    <g
      className="map-turn"
      data-locked={locked}
      role="button"
      tabIndex={0}
      aria-disabled={locked}
      aria-label={locked ? `${turn.title}: locked. Pass ${turn.lockedUntil} to turn the page.` : `Turn the page to ${turn.title}`}
      onClick={go}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          go();
        }
      }}
    >
      <path d={corner} className="map-turn__under" />
      <path d={curl} className="map-turn__curl" strokeLinejoin="round" />
      <text x={textX} y={H - (locked ? 30 : 16)} textAnchor={anchor} className="map-text map-turn__label">
        {label}
      </text>
      {locked && (
        <>
          <Padlock at={{ x: next ? W - 22 : 22, y: H - size - 22 }} />
          <text x={textX} y={H - 10} textAnchor={anchor} className="map-text map-text--lock-note">
            pass {turn.lockedUntil} to turn the page
          </text>
        </>
      )}
    </g>
  );
}

/** ", locked: 4 more nines needed" for the map's description, or nothing for an open chapter. */
function chapterLockText(lock: ChapterAccess | undefined): string {
  return lock?.kind === 'locked' ? `, locked until you hold ${lock.needed} nines (you have ${lock.have})` : '';
}

function ChapterLabel({
  layout,
  title,
  lock,
  allHandsId = null,
  children,
}: {
  layout: ChapterLabelLayout;
  title: string;
  lock?: ChapterAccess;
  /** The chapter whose all-hands the label links back to, once the chapter is open. Null for none. */
  allHandsId?: string | null;
  children: ReactNode;
}) {
  const { at, tilt } = layout;
  const width = chapterLabelWidth(title);
  const open = lock?.kind !== 'locked';
  return (
    <g transform={`rotate(${tilt} ${at.x + width / 2} ${at.y + 13})`}>
      <rect x={at.x} y={at.y} width={width} height={26} rx={6} style={{ fill: WASH[layout.wash], opacity: 0.9 }} />
      <text x={at.x + 8} y={at.y + 22} className="map-text map-text--chapter">
        {children}
      </text>
      {lock?.kind === 'locked' && (
        <g aria-hidden>
          <Padlock at={{ x: at.x + width + 14, y: at.y + 8 }} />
          <text x={at.x + width + 26} y={at.y + 19} className="map-text map-text--lock-note">
            needs {lock.needed} nines
          </text>
        </g>
      )}
      {open && allHandsId && (
        <a href={routeHref({ name: 'allHands', chapterId: allHandsId })} className="map-all-hands" aria-label={`${title}: the ${NOTEBOOK_STORY.words.replayAllHands} again`}>
          <text x={at.x + width + 10} y={at.y + 19} className="map-text map-text--all-hands">
            ▸ {NOTEBOOK_STORY.words.replayAllHands}
          </text>
        </a>
      )}
    </g>
  );
}

/** Why a stop is closed, for its label. */
function lockLabel(access: LevelAccess, levelNumberOf: (levelId: string) => number): string {
  switch (access.kind) {
    case 'open':
      return '';
    case 'previousLevel':
      return ` Locked: pass page ${levelNumberOf(access.levelId)} first.`;
    case 'chapter':
      return ` Locked: the chapter needs ${access.needed} nines, you have ${access.have}.`;
  }
}

function LevelStop({
  stopRef,
  level,
  index,
  at,
  capstone,
  grade,
  peeked,
  current,
  selected,
  access,
  levelNumberOf,
  onClick,
  onDoubleClick,
  onKeyDown,
}: {
  stopRef(element: SVGGElement | null): void;
  level: Level;
  index: number;
  at: LevelSlot;
  /** The chapter's launch-day level: drawn larger, in a starburst, and marked. */
  capstone: boolean;
  grade: Grade | undefined;
  /** The solution was seen before passing: a pencil note beside the page. */
  peeked: boolean;
  /** The next page to play: a red bookmark ribbon tucked under the stop's left edge, lettered "next". */
  current: boolean;
  /** The page shown beside the map: highlighted, stop and title, and the stop in the tab order. */
  selected: boolean;
  access: LevelAccess;
  levelNumberOf(levelId: string): number;
  onClick(): void;
  onDoubleClick(): void;
  onKeyDown(event: KeyboardEvent): void;
}) {
  const nines = ninesForGrade(grade);
  const status = grade === undefined ? 'not played yet' : grade === 'fail' ? 'not passed yet' : GRADE_LABELS[grade];
  const r = (current ? 32 : 30) + (capstone ? 4 : 0);
  const locked = access.kind !== 'open';
  const launch = capstone ? ` ${capitalize(NOTEBOOK_STORY.words.capstone)}: the chapter's capstone.` : '';
  const mark = capstone ? <CapstoneMark at={at} r={r} /> : null;
  const swash = selected ? <SelectedSwash at={at} r={r} title={level.title} /> : null;
  const ribbon = current ? <NextRibbon at={at} r={r} place={at.ribbon ?? DEFAULT_RIBBON} /> : null;
  const option = {
    ref: stopRef,
    role: 'option',
    'aria-selected': selected,
    tabIndex: selected ? 0 : -1,
    onClick,
    onDoubleClick,
    onKeyDown,
  } as const;
  if (locked) {
    // Selectable like any other: the card beside the map says what opens it. But it reads as closed on the map.
    return (
      <g
        {...option}
        className="map-stop map-stop--locked"
        data-grade="locked"
        aria-label={`Page ${index + 1}: ${level.title}. ${level.concept}.${launch}${lockLabel(access, levelNumberOf)}${current ? ' You are here.' : ''}`}
      >
        {swash}
        {mark}
        <circle className="map-stop__focus" cx={at.x} cy={at.y} r={r + 8} />
        {ribbon}
        <circle className="map-locked__page" cx={at.x} cy={at.y} r={r} />
        <text x={at.x} y={at.y + 11} textAnchor="middle" className="map-text map-text--locked-number">
          {index + 1}
        </text>
        <Padlock at={{ x: at.x + r - 6, y: at.y - r - 4 }} />
        <text x={at.x} y={at.y + r + 22} textAnchor="middle" className="map-text map-text--title map-text--locked">
          {level.title}
        </text>
      </g>
    );
  }
  return (
    <g
      {...option}
      className="map-stop"
      data-grade={grade ?? 'unplayed'}
      aria-label={`Page ${index + 1}: ${level.title}. ${level.concept}.${launch} ${status}, ${nines} of ${MAX_NINES_PER_LEVEL} nines.${peeked ? ` ${capitalize(NOTEBOOK_SCRIPT.giveUp.peekedNote)}.` : ''}${current ? ' You are here.' : ''}`}
    >
      {swash}
      {mark}
      <circle className="map-stop__focus" cx={at.x} cy={at.y} r={r + 8} />
      {ribbon}
      <g filter="url(#nb-wobble)">
        <circle className="map-stop__disc" cx={at.x} cy={at.y} r={r} />
      </g>
      <text x={at.x} y={at.y + 11} textAnchor="middle" className="map-text map-text--number">
        {index + 1}
      </text>
      <text x={at.x} y={at.y + r + 22} textAnchor="middle" className="map-text map-text--title">
        {level.title}
      </text>
      <NinesDots filled={nines} total={MAX_NINES_PER_LEVEL} size="sm" x={at.x - 47} y={at.y + r + 32} />
      <GradeMark grade={grade} at={at} />
      {peeked && <PeekMark at={at} r={r} />}
    </g>
  );
}

/**
 * The selected page: one highlighter swash behind its stop and title, as if the player had highlighted the line they
 * are reading. Sized from the title's length (the map's 17-unit titles run about 8.3 units a letter). Decorative: the
 * listbox's `aria-selected` says it.
 */
function SelectedSwash({ at, r, title }: { at: XYPoint; r: number; title: string }) {
  const half = Math.max(r + 10, (8.4 * title.length + 4) / 2 + 10);
  const [left, right] = [at.x - half, at.x + half];
  const [top, bottom] = [at.y - r - 9, at.y + r + 31];
  const middle = (top + bottom) / 2;
  return (
    <path
      aria-hidden
      className="map-stop__swash"
      d={`M${left + 6},${top + 3} L${right + 2},${top} Q${right + 6},${middle - 4} ${right - 4},${bottom - 2} L${left - 2},${bottom + 1} Q${left - 6},${middle + 4} ${left + 6},${top + 3} Z`}
    />
  );
}

/**
 * The next page to play: a short red bookmark ribbon tucked under the stop's edge, lettered "next" and tilted up, away
 * from the row below. Its place (left or right edge, and how high) is the slot's (`mapLayout.ts`), chosen clear of
 * every other mark. Drawn before the disc, so the disc covers its tucked end. Decorative: the stop's label says
 * "You are here".
 */
function NextRibbon({ at, r, place }: { at: XYPoint; r: number; place: RibbonPlace }) {
  const out = place.side === 'left' ? -1 : 1;
  const y = at.y - place.lift;
  const edge = at.x + out * Math.sqrt(r * r - place.lift * place.lift);
  const tuck = edge - out * 10;
  const end = edge + out * 42;
  const notch = end - out * 8;
  return (
    <g aria-hidden className="map-stop__ribbon" transform={`rotate(${-out * place.tilt} ${edge} ${y})`}>
      <path
        d={`M${tuck},${y - 11} L${end},${y - 11} L${notch},${y} L${end},${y + 11} L${tuck},${y + 11} Z`}
        className="map-stop__ribbon-band"
        strokeLinejoin="round"
      />
      <text x={(notch + edge) / 2} y={y + 6} textAnchor="middle" className="map-text map-text--ribbon">
        next
      </text>
    </g>
  );
}

/** A capstone's starburst behind its disc, and "launch day" lettered above. Decorative (the link says it). */
function CapstoneMark({ at, r }: { at: XYPoint; r: number }) {
  const points = Array.from({ length: 24 }, (_, k) => {
    const radius = k % 2 === 0 ? r + 14 : r + 5;
    const angle = (Math.PI * 2 * k) / 24 - Math.PI / 2;
    return `${(at.x + radius * Math.cos(angle)).toFixed(1)},${(at.y + radius * Math.sin(angle)).toFixed(1)}`;
  });
  return (
    <g aria-hidden>
      <polygon points={points.join(' ')} className="map-capstone__burst" strokeLinejoin="round" />
      <text x={at.x} y={at.y - r - 20} textAnchor="middle" className="map-text map-text--capstone">
        {NOTEBOOK_STORY.words.capstone}
      </text>
    </g>
  );
}

/** A pencil note beside a page whose solution was seen before passing: it pays at most a pass. Decorative (the link says it). */
function PeekMark({ at, r }: { at: XYPoint; r: number }) {
  const x = at.x - r - 10;
  const y = at.y - r + 2;
  return (
    <g aria-hidden>
      <path
        d={`M${x - 6},${y + 4} l14,-14 l4,4 l-14,14 z M${x - 6},${y + 4} l-3,7 l7,-3`}
        style={paint(null, 'var(--pencil)', 1.6)}
        strokeLinejoin="round"
      />
      <text x={x - 12} y={y + 2} textAnchor="end" className="map-text map-text--peek" transform={`rotate(-6 ${x - 12} ${y + 2})`}>
        peeked
      </text>
    </g>
  );
}

/** The teacher's mark beside a played page. */
function GradeMark({ grade, at }: { grade: Grade | undefined; at: XYPoint }) {
  const x = at.x + 22;
  const y = at.y - 32;
  switch (grade) {
    case 'mastered':
      return (
        <g>
          <path d={`M${x},${y} L${x + 8},${y + 10} L${x + 26},${y - 14}`} style={paint(null, 'var(--red-pen)', 3)} strokeLinecap="round" strokeLinejoin="round" />
          <text x={x + 30} y={y - 6} className="map-text map-text--pen map-text--small" transform={`rotate(-8 ${x + 30} ${y - 6})`}>
            mastered!
          </text>
        </g>
      );
    case 'star':
      return (
        <path
          transform={`translate(${x + 12},${y - 6})`}
          d="M0,-18 L5,-6 L18,-5 L8,3 L12,16 L0,8 L-11,16 L-8,3 L-18,-5 L-5,-6 Z"
          style={paint('var(--star-gold)', 'var(--ink)', 2)}
          strokeLinejoin="round"
        />
      );
    case 'pass':
      return <path d={`M${x},${y} L${x + 8},${y + 10} L${x + 26},${y - 14}`} style={paint(null, 'var(--green-pen)', 3)} strokeLinecap="round" strokeLinejoin="round" />;
    case 'fail':
      return (
        <text x={x + 4} y={y} className="map-text map-text--pen map-text--small" transform={`rotate(-8 ${x + 4} ${y})`}>
          try again
        </text>
      );
    default:
      return null;
  }
}

/** The finale at the end of the last saga's trail: locked, still to be written. Decorative. */
function Finale({ at }: { at: XYPoint }) {
  return (
    <g className="map-locked" aria-hidden>
      <path
        transform={`translate(${at.x},${at.y})`}
        d="M0,-54 L12,-32 L36,-40 L32,-16 L56,-6 L36,10 L50,32 L24,32 L18,56 L0,40 L-18,56 L-24,32 L-50,32 L-36,10 L-56,-6 L-32,-16 L-36,-40 L-12,-32 Z"
        className="map-locked__page"
        strokeLinejoin="round"
      />
      <text x={at.x} y={at.y + 10} textAnchor="middle" className="map-text map-text--locked-number">
        ?
      </text>
      <Padlock at={{ x: at.x + 40, y: at.y - 50 }} />
      <text x={at.x} y={at.y + 84} textAnchor="middle" className="map-text map-text--locked map-text--bold">
        The finale
      </text>
      <text x={at.x} y={at.y + 104} textAnchor="middle" className="map-text map-text--locked">
        ({NOTEBOOK_SCRIPT.members.boss.name} grades it)
      </text>
    </g>
  );
}

function Padlock({ at }: { at: XYPoint }) {
  return (
    <g transform={`translate(${at.x},${at.y})`}>
      <path d="M-4,0 V-4 A4,4 0 0 1 4,-4 V0" style={paint(null, 'var(--pencil)', 1.8)} />
      <rect x={-6} y={0} width={12} height={9} rx={1.5} style={paint('var(--paper)', 'var(--pencil)', 1.8)} />
    </g>
  );
}
