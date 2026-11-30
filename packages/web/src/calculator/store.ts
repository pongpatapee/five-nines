/**
 * The calculator's line and its recent results, kept in memory for the session: they carry from page to page, and
 * are gone on reload. Nothing here is saved.
 */
import { useStore } from 'zustand';
import { createStore } from 'zustand/vanilla';
import { evaluate, resultAsInput } from './expression.ts';

export const HISTORY_LIMIT = 5;

export interface HistoryEntry {
  expression: string;
  value: number;
}

export interface CalculatorState {
  expression: string;
  /** Newest first. */
  history: readonly HistoryEntry[];
}

/**
 * Enter or "=": a valid line goes into the history and is replaced by its result, so the next sum can carry on from
 * it. An error or an empty line is left as it is; so is a bare number, which has nothing to record.
 */
export function commit(state: CalculatorState): CalculatorState {
  const result = evaluate(state.expression);
  if (result.kind !== 'value') return state;
  const expression = state.expression.trim();
  const answer = resultAsInput(result.value);
  if (expression === answer) return state;
  return {
    expression: answer,
    history: [{ expression, value: result.value }, ...state.history].slice(0, HISTORY_LIMIT),
  };
}

/** `text` with `insert` in place of the selection from `start` to `end`, and where the caret lands after it. */
export function insertAt(text: string, start: number, end: number, insert: string): { text: string; caret: number } {
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
}

/** Where the player dragged the calculator to, from the window's top left; null where the theme puts it. */
export interface CalculatorSession extends CalculatorState {
  position: { x: number; y: number } | null;
}

export const calculatorStore = createStore<CalculatorSession>()(() => ({ expression: '', history: [], position: null }));

export function useCalculator<T>(select: (state: CalculatorSession) => T): T {
  return useStore(calculatorStore, select);
}
