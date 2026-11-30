/**
 * The calculator (docs/design.md, "Calculator (built)"): its arithmetic (`calculator/expression.ts`) with precedence,
 * suffixes and a clear error for bad input; the session's history; and its word budgets.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Calculator } from '../src/calculator/Calculator.tsx';
import { evaluate, formatResult, resultAsInput } from '../src/calculator/expression.ts';
import { commit, insertAt, HISTORY_LIMIT, type CalculatorState } from '../src/calculator/store.ts';

const value = (text: string) => {
  const result = evaluate(text);
  if (result.kind !== 'value') throw new Error(`${text}: ${result.kind === 'error' ? result.message : 'empty'}`);
  return result.value;
};
const error = (text: string) => {
  const result = evaluate(text);
  if (result.kind !== 'error') throw new Error(`${text} should not evaluate`);
  return result;
};

describe('evaluate', () => {
  it('does arithmetic in the usual order', () => {
    expect(value('1 + 2 * 3')).toBe(7);
    expect(value('(1 + 2) * 3')).toBe(9);
    expect(value('10 - 4 - 3')).toBe(3);
    expect(value('100 / 10 / 5')).toBe(2);
    expect(value('2 * 3 + 4 * 5')).toBe(26);
    expect(value('12000 * 0.95 / 400')).toBeCloseTo(28.5, 10);
    expect(value('[2 + 3] * 2')).toBe(10);
  });

  it('reads the symbols on the keys as well as the keyboard', () => {
    expect(value('6 × 7')).toBe(42);
    expect(value('84 ÷ 2')).toBe(42);
    expect(value('50 − 8')).toBe(42);
  });

  it('raises powers right to left, tighter than a minus sign', () => {
    expect(value('2 ^ 10')).toBe(1024);
    expect(value('2 ^ 3 ^ 2')).toBe(512);
    expect(value('-2 ^ 2')).toBe(-4);
    expect(value('2 ^ -1')).toBe(0.5);
  });

  it('takes a minus or plus sign in front of anything', () => {
    expect(value('-5')).toBe(-5);
    expect(value('--5')).toBe(5);
    expect(value('+5')).toBe(5);
    expect(value('3 - -2')).toBe(5);
    expect(value('2 * -3')).toBe(-6);
    expect(value('-(2 + 3)')).toBe(-5);
    expect(value('-0')).toBe(0);
    expect(Object.is(value('-0'), -0)).toBe(false);
  });

  it('reads numbers as written', () => {
    expect(value('.5')).toBe(0.5);
    expect(value('3.')).toBe(3);
    expect(value('12,000')).toBe(12000);
    expect(value('1,234,567.5')).toBe(1234567.5);
    expect(value('1.5e6')).toBe(1.5e6);
    expect(value('2e-3')).toBe(0.002);
    expect(value('  42  ')).toBe(42);
  });

  it('scales by k and M, written with or without a space', () => {
    expect(value('12k')).toBe(12000);
    expect(value('12K')).toBe(12000);
    expect(value('1.5M')).toBe(1_500_000);
    expect(value('1.5 M')).toBe(1_500_000);
    expect(value('12k / 400')).toBe(30);
    expect(value('(2 + 3)k')).toBe(5000);
    expect(value('-2k')).toBe(-2000);
    expect(value('2k ^ 2')).toBe(4_000_000);
  });

  it('reads durations in seconds', () => {
    expect(value('10ms')).toBeCloseTo(0.01, 12);
    expect(value('12k * 10 ms')).toBeCloseTo(120, 9);
    expect(value('2 s')).toBe(2);
    expect(value('2 min')).toBe(120);
    expect(value('1.5h')).toBe(5400);
    expect(value('1h / 50ms')).toBeCloseTo(72000, 6);
  });

  it('reads % as hundredths', () => {
    expect(value('95%')).toBeCloseTo(0.95, 12);
    expect(value('12000 * 95%')).toBeCloseTo(11400, 9);
    expect(value('1 - 99.9%')).toBeCloseTo(0.001, 12);
    expect(value('50% * 50%')).toBe(0.25);
  });

  it('rounds with ceil, floor and round', () => {
    expect(value('ceil(28.5)')).toBe(29);
    expect(value('ceil(12000 * 0.95 / 400)')).toBe(29);
    expect(value('ceil(30)')).toBe(30);
    expect(value('floor(2.9)')).toBe(2);
    expect(value('round(2.5)')).toBe(3);
    expect(value('2 * ceil(1.2)')).toBe(4);
    expect(value('ceil(1.2)k')).toBe(2000);
  });

  it('is empty when nothing is typed', () => {
    expect(evaluate('')).toEqual({ kind: 'empty' });
    expect(evaluate('   ')).toEqual({ kind: 'empty' });
  });

  it('says what is wrong with brackets', () => {
    expect(error('(2 + 3')).toMatchObject({ message: 'Unclosed bracket', at: 0 });
    expect(error('2 * (')).toMatchObject({ message: 'Unclosed bracket', at: 4 });
    expect(error('((2)')).toMatchObject({ message: 'Unclosed bracket' });
    expect(error('2 + 3)')).toMatchObject({ message: 'This ) has no ( to close', at: 5 });
    expect(error('()')).toMatchObject({ message: 'Empty brackets' });
    expect(error('2 + )')).toMatchObject({ message: 'Missing a number before )' });
  });

  it('says where an operator or a number is missing', () => {
    expect(error('2 3')).toMatchObject({ message: 'Missing an operator before 3', at: 2 });
    expect(error('2(3)')).toMatchObject({ message: 'Missing an operator before (' });
    expect(error('2 +')).toMatchObject({ message: 'Missing a number after +' });
    expect(error('2 *')).toMatchObject({ message: 'Missing a number after ×' });
    expect(error('-')).toMatchObject({ message: 'Missing a number after −' });
    expect(error('* 2')).toMatchObject({ message: 'Missing a number before ×', at: 0 });
    expect(error('%')).toMatchObject({ message: 'Missing a number before %' });
  });

  it('refuses division by zero', () => {
    expect(error('5 / 0')).toMatchObject({ message: 'Division by zero', at: 2 });
    expect(error('5 / (1 - 1)')).toMatchObject({ message: 'Division by zero' });
    expect(error('0 / 0')).toMatchObject({ message: 'Division by zero' });
  });

  it('refuses numbers out of range and answers that are not real', () => {
    expect(error('1e999')).toMatchObject({ message: 'Too large to work with' });
    expect(error('10 ^ 400')).toMatchObject({ message: 'Too large to work with' });
    expect(error('(-8) ^ 0.5')).toMatchObject({ message: 'No real answer' });
  });

  it('names words it does not know, and the near misses', () => {
    expect(error('foo')).toMatchObject({ message: 'Unknown word "foo"', at: 0 });
    expect(error('2 foo')).toMatchObject({ message: 'Unknown word "foo"', at: 2 });
    expect(error('5m').message).toMatch(/M for millions/);
    expect(error('k')).toMatchObject({ message: 'k needs a number before it' });
    expect(error('ceil 3')).toMatchObject({ message: 'ceil needs brackets: ceil(…)' });
  });

  it('refuses junk without throwing', () => {
    expect(error('2 @ 3')).toMatchObject({ message: `Can't use "@" here`, at: 2 });
    expect(error('1.2.3')).toMatchObject({ message: "Can't read the number 1.2.3" });
    expect(error('1,2')).toMatchObject({ message: "Can't read the number 1,2" });
    expect(error('1,0000')).toMatchObject({ message: "Can't read the number 1,0000" });
    for (const junk of ['=', '2 +* 3', ')(', 'ceil()', '..', 'e5', '2 ^', '$5', '1/0k', '((((((']) {
      expect(evaluate(junk).kind, junk).toBe('error');
    }
  });
});

describe('formatting results', () => {
  it('groups thousands and hides float noise', () => {
    expect(formatResult(28500)).toBe('28,500');
    expect(formatResult(1_234_567.25)).toBe('1,234,567.25');
    expect(formatResult(0.1 + 0.2)).toBe('0.3');
    expect(formatResult(12000 * 0.95)).toBe('11,400');
    expect(formatResult(-4200)).toBe('-4,200');
    expect(formatResult(0)).toBe('0');
    expect(formatResult(1 / 3)).toBe('0.333333333333');
  });

  it('switches to an exponent where grouping stops helping', () => {
    expect(formatResult(1.5e21)).toBe('1.5e+21');
    expect(formatResult(1e-7)).toBe('1e-7');
  });

  it('reads a result back in as the same number', () => {
    for (const n of [28500, 0.1 + 0.2, -4200, 1.5e21, 1e-7, 1 / 3, 1_234_567.25]) {
      expect(value(resultAsInput(n))).toBeCloseTo(n, 9);
    }
    expect(resultAsInput(0.1 + 0.2)).toBe('0.3');
    expect(resultAsInput(28500)).toBe('28500');
  });
});

describe('the session history', () => {
  const empty: CalculatorState = { expression: '', history: [] };

  it('commits a value: the expression becomes its result, the newest first', () => {
    const one = commit({ ...empty, expression: '12k * 3' });
    expect(one).toEqual({ expression: '36000', history: [{ expression: '12k * 3', value: 36000 }] });
    const two = commit({ ...one, expression: '36000 / 400' });
    expect(two.history.map((entry) => entry.value)).toEqual([90, 36000]);
  });

  it('keeps nothing for an error, an empty line or a bare number already shown', () => {
    expect(commit({ ...empty, expression: '2 +' })).toEqual({ ...empty, expression: '2 +' });
    expect(commit(empty)).toBe(empty);
    const once = commit({ ...empty, expression: '6 * 7' });
    expect(commit(once)).toBe(once);
  });

  it(`keeps the last ${HISTORY_LIMIT}`, () => {
    let state = empty;
    for (let i = 1; i <= HISTORY_LIMIT + 3; i += 1) state = commit({ ...state, expression: `${i} * 2` });
    expect(state.history).toHaveLength(HISTORY_LIMIT);
    expect(state.history[0]!.value).toBe((HISTORY_LIMIT + 3) * 2);
  });

  it('inserts at the caret, replacing a selection', () => {
    expect(insertAt('12 * ', 5, 5, '400')).toEqual({ text: '12 * 400', caret: 8 });
    expect(insertAt('12 * 9', 5, 6, '400')).toEqual({ text: '12 * 400', caret: 8 });
    expect(insertAt('2', 0, 0, '(')).toEqual({ text: '(2', caret: 1 });
  });
});

describe('word budgets', () => {
  const words = (text: string) => text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
  const JUNK = ['(2', '2 +)', '2 3', '2 +', '* 2', '5 / 0', '1e999', '(-8) ^ 0.5', 'foo', '5m', 'k', 'ceil 3', '2 @ 3', '1.2.3', '()', '2)', '5 sec', '5 hr'];

  it('says what is wrong in at most 10 words', () => {
    for (const junk of JUNK) {
      const result = evaluate(junk);
      if (result.kind !== 'error') throw new Error(`${junk} should not evaluate`);
      expect(words(result.message), result.message).toBeLessThanOrEqual(10);
    }
  });

  it('shows one word beyond its keys, its answer and its history', () => {
    const html = renderToStaticMarkup(createElement(Calculator, { id: 'calc', onClose() {}, fallbackFocus: { current: null } }));
    const visible = html
      .replace(/<div class="calculator__pad"[\s\S]*?<\/div>/, ' ')
      .replace(/<ol class="calculator__history"[\s\S]*?<\/ol>/, ' ')
      .replace(/<output[\s\S]*?<\/output>/, ' ')
      .replace(/<[^>]+>/g, ' ');
    expect(visible.trim().replace(/\s+/g, ' ')).toBe('Calculator ×');
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-live="polite"');
  });
});
