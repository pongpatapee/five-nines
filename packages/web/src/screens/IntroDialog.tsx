import type { ComponentKind } from '@five-nines/sim';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { introDiagram } from '../guide/intro.ts';
import { ComponentIntro, componentIntro } from '../theme/index.ts';
import { useEscape, useFocusTrap, useRestoreFocus } from './escape.ts';

export interface IntroDialogProps {
  /** The kinds to introduce, one card each, in order. */
  kinds: readonly ComponentKind[];
  /** `page`: the page is introducing them as it opens. `palette`: the player asked about one. */
  reason: 'page' | 'palette';
  /** Closed: by the last card's button, Enter on it, or Esc at any card. */
  onClose(): void;
}

/**
 * Meeting a component (docs/design.md, "Meeting a component"): one card per kind, stepped through with Next and Back.
 * The focus stays inside while it's open; Enter moves on (closing after the last card) and Esc closes.
 */
export function IntroDialog({ kinds, reason, onClose }: IntroDialogProps) {
  const [index, setIndex] = useState(0);
  const kind = kinds[index]!;
  const last = index === kinds.length - 1;
  const headingId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const diagram = useMemo(() => introDiagram(kind), [kind]);
  useFocusTrap(dialogRef);
  useEscape(onClose);
  useRestoreFocus();
  // Each card's heading takes the focus as it shows, so it is read out, and Enter moves on from there.
  useEffect(() => document.getElementById(headingId)?.focus({ preventScroll: true }), [headingId, index]);

  const next = () => (last ? onClose() : setIndex(index + 1));
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.defaultPrevented) return;
    // A button handles its own Enter.
    if (event.target instanceof HTMLElement && event.target.closest('button, a, input, select, textarea')) return;
    event.preventDefault();
    next();
  };

  return (
    <div className="intro-overlay">
      <div
        ref={dialogRef}
        className="intro-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        onKeyDown={handleKeyDown}
      >
        <div className="intro-dialog__kicker">
          <span>{reason === 'page' ? componentIntro.kicker : componentIntro.explainTitle}</span>
          {kinds.length > 1 && <span className="intro-dialog__step">{componentIntro.step(index + 1, kinds.length)}</span>}
        </div>
        <ComponentIntro key={kind} kind={kind} diagram={diagram} variant="card" headingId={headingId} />
        <div className="intro-dialog__actions">
          {index > 0 && (
            <button type="button" className="btn" onClick={() => setIndex(index - 1)}>
              {componentIntro.back}
            </button>
          )}
          <button type="button" className="btn btn--primary" onClick={next}>
            {last ? componentIntro.done : componentIntro.next}
          </button>
        </div>
      </div>
    </div>
  );
}
