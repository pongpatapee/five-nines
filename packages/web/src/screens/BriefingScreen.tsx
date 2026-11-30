import { LEVELS, levelNumbers, type Level } from '@five-nines/sim';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { playCue } from '../audio/sfx.ts';
import { capitalize } from '../format.ts';
import { progressStore } from '../state/index.ts';
import { Briefing, story } from '../theme/index.ts';
import { briefingBeats } from './briefing.ts';
import { useEscape, useFocusTrap, useRestoreFocus } from './escape.ts';
import { LevelProduct } from './LevelProduct.tsx';

export interface BriefingScreenProps {
  level: Level;
  /** Closed: "Start building" after the last beat, or skipped. */
  onClose(): void;
}

/** Keys that belong to a focused control: a button or link handles its own Enter and Space. */
const onControl = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.closest('a, button, input, select, textarea, summary') !== null;

/**
 * A level's briefing cutscene over the whole page (docs/design.md, "The briefing cutscene"), one beat at a time:
 * Next and Back, → Enter or Space for the next beat, ← for the one before, Esc to skip to the editor, and a click
 * anywhere on the stage. It records itself as seen as soon as it shows, and each tool beat records its kind as met
 * when it shows. Each beat's heading takes the focus as it shows (unless the player is on a control), and a live
 * region says where they are.
 */
export function BriefingScreen({ level, onClose }: BriefingScreenProps) {
  // Decided once, as it opens: marking a kind met while it shows mustn't take its beat away.
  const [beats] = useState(() => briefingBeats(level, progressStore.getState().metComponents));
  const [index, setIndex] = useState(0);
  const beat = beats[index]!;
  const numbers = useMemo(() => levelNumbers(level), [level]);
  const root = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useFocusTrap(root);
  useRestoreFocus();
  useEscape(onClose);

  useEffect(() => progressStore.getState().markBriefingSeen(level.id), [level.id]);
  useEffect(() => {
    if (beat.kind === 'tool') progressStore.getState().markComponentsMet([beat.component]);
  }, [beat]);
  useEffect(() => {
    // A player stepping with Next or Back keeps their place on it; otherwise the new beat's heading is read out.
    const active = document.activeElement;
    const keep = active instanceof HTMLButtonElement && !active.disabled && root.current?.contains(active);
    if (!keep) heading.current?.focus({ preventScroll: true });
  }, [index]);

  const next = useCallback(() => {
    if (index === beats.length - 1) {
      onClose();
      return;
    }
    playCue('navigate');
    setIndex(index + 1);
  }, [beats.length, index, onClose]);
  const back = useCallback(() => {
    if (index === 0) return;
    playCue('navigate');
    setIndex(index - 1);
  }, [index]);

  const keys = useRef({ next, back });
  keys.current = { next, back };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === 'ArrowRight' || ((event.key === 'Enter' || event.key === ' ') && !onControl(event.target))) {
        event.preventDefault();
        keys.current.next();
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        keys.current.back();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const briefingWords = story.words.briefing;
  const levelNumber = LEVELS.findIndex((l) => l.id === level.id) + 1;
  return (
    <div ref={root} className="cutscene-layer" role="dialog" aria-modal="true" aria-label={`${briefingWords.name}: ${level.title}`}>
      <Briefing
        levelLabel={briefingWords.eyebrow(levelNumber)}
        title={level.title}
        product={<LevelProduct levelId={level.id} />}
        beats={beats}
        index={index}
        numbers={numbers}
        traffic={level.workload.traffic}
        onBack={back}
        onNext={next}
        onSkip={onClose}
        headingRef={heading}
      />
      <p className="visually-hidden" aria-live="polite">
        {capitalize(briefingWords.step(index + 1, beats.length))}
      </p>
    </div>
  );
}
