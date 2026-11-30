import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import { evaluate, formatResult, resultAsInput } from './expression.ts';
import { calculatorStore, commit, insertAt, useCalculator } from './store.ts';

export interface CalculatorProps {
  /** The dialog's id, for the button that opens it (`aria-controls`). */
  id: string;
  /** Esc or the close button. */
  onClose(): void;
  /**
   * Where the focus goes on closing when what opened it has gone (the napkin card's button, the card since closed):
   * the top bar's button.
   */
  fallbackFocus: RefObject<HTMLElement | null>;
}

type Key =
  | { label: string; insert: string; name?: string; wide?: boolean }
  | { label: string; action: 'clear' | 'back' | 'ceil' | 'equals'; name: string };

/** The pad, row by row. Operators are inserted with spaces, as they'd be written. */
const KEYS: readonly Key[] = [
  { label: 'C', action: 'clear', name: 'Clear' },
  { label: '(', insert: '(' },
  { label: ')', insert: ')' },
  { label: '%', insert: '%', name: 'Percent' },
  { label: '⌫', action: 'back', name: 'Backspace' },
  { label: '7', insert: '7' },
  { label: '8', insert: '8' },
  { label: '9', insert: '9' },
  { label: '÷', insert: ' ÷ ', name: 'Divide' },
  { label: 'k', insert: 'k', name: 'Thousand' },
  { label: '4', insert: '4' },
  { label: '5', insert: '5' },
  { label: '6', insert: '6' },
  { label: '×', insert: ' × ', name: 'Times' },
  { label: 'M', insert: 'M', name: 'Million' },
  { label: '1', insert: '1' },
  { label: '2', insert: '2' },
  { label: '3', insert: '3' },
  { label: '−', insert: ' − ', name: 'Minus' },
  { label: 'ms', insert: 'ms', name: 'Milliseconds' },
  { label: '0', insert: '0' },
  { label: '.', insert: '.', name: 'Point' },
  { label: 'ceil', action: 'ceil', name: 'Round up' },
  { label: '+', insert: ' + ', name: 'Plus' },
  { label: '=', action: 'equals', name: 'Equals' },
];

/** Text that carries on from what's before it, rather than starting a new number. */
const CARRIES_ON = /^\s*[-+*/×÷−^%)]/;
const OPERATOR_KEYS = new Set(['+', '-', '*', '/', '×', '÷', '−', '^', '%', ')']);

const setExpression = (expression: string) => calculatorStore.setState({ expression });

/**
 * A small pocket calculator (docs/design.md, "Calculator"): one line of arithmetic with its result as you type, a
 * pad for the mouse, and the last few results to reuse. It floats over the page without blocking it, so the numbers
 * it's for stay in view and usable, the napkin card's included.
 */
export function Calculator({ id, onClose, fallbackFocus }: CalculatorProps) {
  const expression = useCalculator((state) => state.expression);
  const history = useCalculator((state) => state.history);
  const position = useCalculator((state) => state.position);
  const result = useMemo(() => evaluate(expression), [expression]);
  const rootRef = useRef<HTMLElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const resultId = useId();
  // The selection to put on the line once React has written its new value.
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);
  // After "=", the result is selected: a number replaces it, an operator carries on from it.
  const fresh = useRef(false);

  // Read while rendering, before the line takes the focus: the button that opened the calculator.
  const [opener] = useState(() =>
    typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  useEffect(() => {
    const root = rootRef.current;
    const input = inputRef.current;
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
    return () => {
      // Closed with the focus inside it (now gone to the body): back to what opened it, or the top bar's button.
      const active = document.activeElement;
      if (active && active !== document.body && !root?.contains(active)) return;
      (opener?.isConnected ? opener : fallbackFocus.current)?.focus({ preventScroll: true });
    };
  }, [opener, fallbackFocus]);

  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    const input = inputRef.current;
    if (!selection || !input) return;
    pendingSelection.current = null;
    input.setSelectionRange(selection.start, selection.end);
  }, [expression]);

  /** The caret's place, or the end of a fresh result when what comes next carries on from it. */
  const selection = (carriesOn: boolean) => {
    const input = inputRef.current;
    const length = expression.length;
    if (!input || (fresh.current && carriesOn)) return { start: length, end: length };
    return { start: input.selectionStart ?? length, end: input.selectionEnd ?? length };
  };

  const write = (text: string, start: number, end = start) => {
    fresh.current = false;
    pendingSelection.current = { start, end };
    setExpression(text);
    inputRef.current?.focus({ preventScroll: true });
  };

  const insert = (text: string) => {
    const { start, end } = selection(CARRIES_ON.test(text));
    const next = insertAt(expression, start, end, text);
    write(next.text, next.caret);
  };

  const equals = () => {
    const state = calculatorStore.getState();
    const next = commit(state);
    if (next === state) return;
    calculatorStore.setState(next);
    fresh.current = true;
    pendingSelection.current = { start: 0, end: next.expression.length };
    inputRef.current?.focus({ preventScroll: true });
  };

  const press = (key: Key) => {
    if ('insert' in key) return insert(key.insert);
    switch (key.action) {
      case 'clear':
        return write('', 0);
      case 'back': {
        const { start, end } = selection(false);
        if (start !== end) return write(insertAt(expression, start, end, '').text, start);
        if (start === 0) return;
        return write(expression.slice(0, start - 1) + expression.slice(start), start - 1);
      }
      case 'ceil': {
        // Rounds up the whole line: "how many servers" is always a whole number.
        const text = expression.trim() === '' ? 'ceil(' : `ceil(${expression.trim()})`;
        return write(text, text.length);
      }
      case 'equals':
        return equals();
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    equals();
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === '=') {
      event.preventDefault();
      equals();
    } else if (fresh.current && OPERATOR_KEYS.has(event.key)) {
      // Carry on from the selected result rather than typing over it.
      const end = event.currentTarget.value.length;
      event.currentTarget.setSelectionRange(end, end);
      fresh.current = false;
    }
  };

  // Esc while the calculator has the focus closes it, and only it: an overlay under it (the napkin card) stays.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  const drag = useDrag(rootRef);

  return (
    <section
      ref={rootRef}
      id={id}
      className="calculator"
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      data-placed={position ? 'moved' : undefined}
      style={position ? { left: position.x, top: position.y } : undefined}
      onKeyDown={onKeyDown}
    >
      <header className="calculator__head" onPointerDown={drag} title="Drag to move">
        <h2 id={titleId} className="calculator__title hand">
          Calculator
        </h2>
        <button type="button" className="calculator__close" aria-label="Close the calculator" onClick={onClose}>
          ×
        </button>
      </header>
      <form className="calculator__line" onSubmit={onSubmit} noValidate>
        <input
          ref={inputRef}
          className="calculator__input num"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          aria-label="Sum"
          aria-describedby={resultId}
          aria-invalid={result.kind === 'error'}
          placeholder="12k × 95% ÷ 400"
          value={expression}
          onChange={(event) => {
            fresh.current = false;
            setExpression(event.target.value);
          }}
          onKeyDown={onInputKeyDown}
        />
        <output id={resultId} className="calculator__result" aria-live="polite" data-kind={result.kind}>
          {result.kind === 'value' ? (
            <span className="num">= {formatResult(result.value)}</span>
          ) : result.kind === 'error' ? (
            result.message
          ) : null}
        </output>
      </form>
      <div className="calculator__pad" role="group" aria-label="Keys">
        {KEYS.map((key) => (
          <button
            key={key.label}
            type="button"
            className="calculator__key"
            data-kind={'action' in key ? key.action : /^[\d.]$/.test(key.label) ? 'digit' : 'operator'}
            aria-label={key.name}
            // One tab stop for the calculator's line, which takes every key typed; the pad is for the mouse.
            tabIndex={-1}
            // Keep the caret in the line.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => press(key)}
          >
            {key.label}
          </button>
        ))}
      </div>
      {history.length > 0 && (
        <ol className="calculator__history" aria-label="Recent results">
          {history.map((entry, index) => (
            <li key={`${index}:${entry.expression}`}>
              <button
                type="button"
                className="calculator__past"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => insert(resultAsInput(entry.value))}
                aria-label={`Use ${formatResult(entry.value)}, from ${entry.expression}`}
              >
                <span className="calculator__past-sum">{entry.expression}</span>
                <span className="calculator__past-value num">{formatResult(entry.value)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Drags the calculator by its head, kept inside the window. Where it's put lasts the session. */
function useDrag(rootRef: { readonly current: HTMLElement | null }) {
  // Back inside the window when the window shrinks.
  useEffect(() => {
    const onResize = () => {
      const root = rootRef.current;
      const { position } = calculatorStore.getState();
      if (root && position) calculatorStore.setState({ position: clamp(position, root) });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [rootRef]);

  return (event: PointerEvent<HTMLElement>) => {
    const root = rootRef.current;
    if (!root || event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const box = root.getBoundingClientRect();
    const offset = { x: event.clientX - box.left, y: event.clientY - box.top };
    handle.setPointerCapture(event.pointerId);
    const move = (moved: globalThis.PointerEvent) =>
      calculatorStore.setState({ position: clamp({ x: moved.clientX - offset.x, y: moved.clientY - offset.y }, root) });
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };
}

function clamp(position: { x: number; y: number }, root: HTMLElement): { x: number; y: number } {
  const { width, height } = root.getBoundingClientRect();
  return {
    x: Math.round(Math.min(Math.max(0, position.x), Math.max(0, window.innerWidth - width))),
    y: Math.round(Math.min(Math.max(0, position.y), Math.max(0, window.innerHeight - height))),
  };
}
