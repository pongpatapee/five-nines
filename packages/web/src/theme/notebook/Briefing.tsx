/**
 * A level's briefing cutscene (docs/design.md, "The briefing cutscene"): one beat at a time over the whole page, the
 * cast doodles speaking. Chad's hype, what's happening, the problem with the traffic drawn, a card per new tool,
 * Erasmus's numbers, and the goal. The game picks the beats and handles the keys and the focus
 * (`screens/BriefingScreen.tsx`); this file only draws them. The words are in `story.ts` and `briefings.ts`.
 */
import type { MouseEvent } from 'react';
import type { BriefingBeat, BriefingProps } from '../contract.ts';
import { CastLine } from './Characters.tsx';
import { ComponentIntro } from './ComponentIntro.tsx';
import { HandArrow, HandBox } from './ink.tsx';
import { numbersText } from './numbers.tsx';
import { DataFacts, RunEvents, TrafficSpark, WorkChips } from './NumbersCard.tsx';
import { NOTEBOOK_STORY } from './story.ts';
import type { LevelNumbers } from '@five-nines/sim';

const WORDS = NOTEBOOK_STORY.words.briefing;

/** A click that should advance: not on a control, and not the end of selecting some text. */
function advances(event: MouseEvent): boolean {
  if (event.target instanceof Element && event.target.closest('a, button, input, select, textarea, summary')) return false;
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  return !selection || selection.isCollapsed;
}

export function Briefing({ levelLabel, title, product, beats, index, numbers, traffic, onBack, onNext, onSkip, headingRef }: BriefingProps) {
  const beat = beats[index]!;
  const last = index === beats.length - 1;
  return (
    <div className="cutscene graph-paper" data-kind={beat.kind}>
      <header className="cutscene__head">
        <div className="cutscene__level">
          <p className="eyebrow">{levelLabel}</p>
          <p className="hand cutscene__title">{title}</p>
          {product}
        </div>
        <button type="button" className="btn btn--ghost btn--sm cutscene__skip" onClick={onSkip}>
          {WORDS.skip}
        </button>
      </header>

      <div className="cutscene__stage" onClick={(event) => advances(event) && onNext()}>
        <article key={index} className="cutscene__beat" data-kind={beat.kind}>
          <BeatView beat={beat} numbers={numbers} traffic={traffic} headingRef={headingRef} />
        </article>
      </div>

      <footer className="cutscene__controls">
        <button type="button" className="btn cutscene__back" onClick={onBack} disabled={index === 0}>
          {WORDS.back}
        </button>
        <div className="cutscene__progress">
          <ol className="cutscene__dots" aria-hidden>
            {beats.map((b, i) => (
              <li key={i} className="cutscene__dot" data-state={i < index ? 'done' : i === index ? 'current' : 'ahead'} data-kind={b.kind} />
            ))}
          </ol>
          <span className="cutscene__step">{WORDS.step(index + 1, beats.length)}</span>
        </div>
        <button type="button" className="btn btn--primary cutscene__next" onClick={onNext}>
          {last ? WORDS.start : WORDS.next}
          <HandArrow width={28} />
        </button>
        <p className="cutscene__keys">{WORDS.keys}</p>
      </footer>
    </div>
  );
}

function Heading({ text, headingRef }: { text: string; headingRef: BriefingProps['headingRef'] }) {
  return (
    <h2 ref={headingRef} tabIndex={-1} className="hand cutscene__heading">
      {text}
    </h2>
  );
}

function BeatView({
  beat,
  numbers,
  traffic,
  headingRef,
}: {
  beat: BriefingBeat;
  numbers: LevelNumbers;
  traffic: BriefingProps['traffic'];
  headingRef: BriefingProps['headingRef'];
}) {
  switch (beat.kind) {
    case 'hype':
      return (
        <>
          <Heading text={WORDS.headings.hype} headingRef={headingRef} />
          <CastLine role="founder" size={150} mood="pleased" className="cutscene__line cutscene__line--founder">
            “{beat.text}”
          </CastLine>
        </>
      );
    case 'situation':
      return (
        <>
          <Heading text={WORDS.headings.situation} headingRef={headingRef} />
          <p className="cutscene__text">{beat.text}</p>
          {beat.sticky && (
            <aside className="memo__sticky cutscene__sticky" aria-label={`Sticky note from ${beat.sticky.from}`}>
              <p className="memo__sticky-text">{beat.sticky.text}</p>
              <p className="memo__sticky-from">—{beat.sticky.from}</p>
            </aside>
          )}
        </>
      );
    case 'problem':
      return (
        <>
          <Heading text={WORDS.headings.problem} headingRef={headingRef} />
          {beat.text && <p className="cutscene__text">{beat.text}</p>}
          <div className="numbers-card cutscene__numbers">
            <TrafficSpark numbers={numbers} traffic={traffic} scale={2} />
            <RunEvents numbers={numbers} />
          </div>
          {beat.trouble && (
            <CastLine role="troublemaker" size={84} tone="alarm" className="cutscene__line cutscene__line--trouble">
              {beat.trouble}
            </CastLine>
          )}
        </>
      );
    case 'tool':
      return (
        <>
          <p className="cutscene__kicker">{WORDS.tool}</p>
          <ComponentIntro kind={beat.component} diagram={beat.diagram} variant="card" headingRef={headingRef} />
        </>
      );
    case 'numbers':
      return (
        <>
          <Heading text={WORDS.headings.numbers} headingRef={headingRef} />
          <CastLine role="mentor" size={96} className="cutscene__line cutscene__line--mentor">
            {beat.text}
          </CastLine>
          <div className="numbers-card cutscene__numbers">
            <WorkChips numbers={numbers} />
            <DataFacts numbers={numbers} />
          </div>
        </>
      );
    case 'goal': {
      const toPass = numbersText(numbers).groups.find((group) => group.heading === 'To pass')?.rows ?? [];
      return (
        <>
          <Heading text={WORDS.headings.goal} headingRef={headingRef} />
          {beat.text && <p className="cutscene__goal">{beat.text}</p>}
          <ul className="cutscene__reqs" aria-label="To pass">
            {toPass.map((row) => (
              <li key={row.label} className="cutscene__req">
                <HandBox />
                <span className="cutscene__req-label">{row.label}</span>
                <span className="cutscene__req-value num">{row.value}</span>
              </li>
            ))}
          </ul>
          <CastLine role="boss" size={84} className="cutscene__line cutscene__line--boss">
            “{beat.boss}”
          </CastLine>
        </>
      );
    }
  }
}
