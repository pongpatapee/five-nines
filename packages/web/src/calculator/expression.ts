/**
 * The calculator's arithmetic (docs/design.md, "Calculator"): a tokenizer and a Pratt parser that evaluates as it
 * parses. Pure, with no `eval`, so every input either gives a number or says plainly what's wrong with it.
 *
 * The language, loosest binding first:
 *   a + b, a − b       (also -, the keyboard's minus)
 *   a × b, a ÷ b       (also * and /)
 *   -a, +a             (so -2^2 is -4, as on paper)
 *   a ^ b              (right to left: 2^3^2 is 2^9)
 *   a%, a k, a M,      (suffixes: ÷100, ×1,000, ×1,000,000;
 *   a ms, a s, a min, a h   durations in seconds: 10 ms is 0.01, 2 min is 120)
 * plus brackets and ceil(…), floor(…), round(…). Numbers may group thousands with commas ("12,000") and use
 * exponents ("1.5e6").
 */

export type Evaluation =
  | { kind: 'empty' }
  | { kind: 'value'; value: number }
  /** `at` is where in the text the trouble is, as a character offset. */
  | { kind: 'error'; message: string; at: number };

type Token =
  | { type: 'number'; value: number; text: string; at: number }
  | { type: 'op'; op: '+' | '-' | '*' | '/' | '^' | '%'; text: string; at: number }
  | { type: 'word'; word: string; at: number }
  | { type: 'open' | 'close'; at: number }
  | { type: 'end'; at: number };

/** Suffixes, by the factor they multiply by. Durations are in seconds. */
export const SUFFIXES: Readonly<Record<string, number>> = {
  k: 1e3,
  K: 1e3,
  M: 1e6,
  ms: 1e-3,
  s: 1,
  min: 60,
  h: 3600,
};

const FUNCTIONS: Readonly<Record<string, (x: number) => number>> = {
  ceil: Math.ceil,
  floor: Math.floor,
  round: Math.round,
};

/** Words that are easy to mistype for a suffix, and what to say about them. */
const NEAR_MISSES: Readonly<Record<string, string>> = {
  m: 'Use M for millions, or ms or min for time',
  sec: 'Use s for seconds',
  hr: 'Use h for hours',
};

class CalcError extends Error {
  readonly at: number;

  constructor(message: string, at: number) {
    super(message);
    this.at = at;
  }
}

const OPERATORS: Readonly<Record<string, Extract<Token, { type: 'op' }>['op']>> = {
  '+': '+',
  '-': '-',
  '−': '-',
  '–': '-',
  '*': '*',
  '×': '*',
  '·': '*',
  '/': '/',
  '÷': '/',
  '^': '^',
  '%': '%',
};

/** A number: digits with optional comma-grouped thousands, a fraction and an exponent; or a bare fraction ".5". */
const NUMBER = /(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d*)?(?:e[+-]?\d+)?|\.\d+(?:e[+-]?\d+)?/y;
const WORD = /[a-zA-Z]+/y;

export function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) {
      i += 1;
      continue;
    }
    NUMBER.lastIndex = i;
    const number = NUMBER.exec(text);
    if (number) {
      const raw = number[0];
      const after = text[i + raw.length];
      // "1.2.3" or "1,2": a number that doesn't end where it should.
      if (after === '.' || (after === ',' && /\d/.test(text[i + raw.length + 1] ?? ''))) {
        const bad = /^[\d.,]+/.exec(text.slice(i))![0];
        throw new CalcError(`Can't read the number ${bad}`, i);
      }
      tokens.push({ type: 'number', value: Number(raw.replaceAll(',', '')), text: raw, at: i });
      i += raw.length;
      continue;
    }
    WORD.lastIndex = i;
    const word = WORD.exec(text);
    if (word) {
      tokens.push({ type: 'word', word: word[0], at: i });
      i += word[0].length;
      continue;
    }
    const op = OPERATORS[char];
    if (op) tokens.push({ type: 'op', op, text: char, at: i });
    else if (char === '(' || char === '[') tokens.push({ type: 'open', at: i });
    else if (char === ')' || char === ']') tokens.push({ type: 'close', at: i });
    else throw new CalcError(`Can't use "${char}" here`, i);
    i += 1;
  }
  tokens.push({ type: 'end', at: text.length });
  return tokens;
}

/** Binding powers: [left, right] for infix operators. Suffixes bind tightest. */
const INFIX: Readonly<Record<string, readonly [number, number]>> = {
  '+': [1, 2],
  '-': [1, 2],
  '*': [3, 4],
  '/': [3, 4],
  '^': [8, 7],
};
const PREFIX_POWER = 6;
const SUFFIX_POWER = 9;

const SHOWN: Readonly<Record<string, string>> = { '+': '+', '-': '−', '*': '×', '/': '÷', '^': '^', '%': '%' };

function describe(token: Token): string {
  switch (token.type) {
    case 'number':
      return token.text;
    case 'op':
      return SHOWN[token.op]!;
    case 'word':
      return token.word;
    case 'open':
      return '(';
    case 'close':
      return ')';
    case 'end':
      return 'the end';
  }
}

class Parser {
  private index = 0;
  private readonly tokens: Token[];

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token {
    return this.tokens[this.index]!;
  }

  private next(): Token {
    return this.tokens[this.index++]!;
  }

  parse(): number {
    const value = this.expression(0);
    const token = this.peek();
    if (token.type === 'close') throw new CalcError('This ) has no ( to close', token.at);
    if (token.type !== 'end') throw unexpected(token);
    return value;
  }

  private expression(minPower: number): number {
    let left = this.operand();
    for (;;) {
      const token = this.peek();
      const suffix = this.suffixOf(token);
      if (suffix !== null) {
        if (SUFFIX_POWER < minPower) break;
        this.next();
        left = check(left * suffix, token.at);
        continue;
      }
      if (token.type !== 'op' || token.op === '%') break;
      const [leftPower, rightPower] = INFIX[token.op]!;
      if (leftPower < minPower) break;
      this.next();
      if (this.peek().type === 'end') throw new CalcError(`Missing a number after ${describe(token)}`, token.at);
      const right = this.expression(rightPower);
      left = apply(token.op, left, right, token.at);
    }
    return left;
  }

  /** The factor a suffix token multiplies by, or null when the token isn't a suffix. */
  private suffixOf(token: Token): number | null {
    if (token.type === 'op' && token.op === '%') return 0.01;
    if (token.type === 'word' && token.word in SUFFIXES) return SUFFIXES[token.word]!;
    return null;
  }

  private operand(): number {
    const token = this.next();
    switch (token.type) {
      case 'number':
        return check(token.value, token.at);
      case 'open': {
        if (this.peek().type === 'close') throw new CalcError('Empty brackets', token.at);
        if (this.peek().type === 'end') throw new CalcError('Unclosed bracket', token.at);
        const value = this.expression(0);
        const close = this.next();
        if (close.type === 'end') throw new CalcError('Unclosed bracket', token.at);
        if (close.type !== 'close') throw unexpected(close);
        return value;
      }
      case 'op':
        if (token.op === '-' || token.op === '+') {
          if (this.peek().type === 'end') throw new CalcError(`Missing a number after ${describe(token)}`, token.at);
          const value = this.expression(PREFIX_POWER);
          return token.op === '-' ? check(-value, token.at) : value;
        }
        throw new CalcError(`Missing a number before ${describe(token)}`, token.at);
      case 'word': {
        const fn = FUNCTIONS[token.word];
        if (fn) {
          const open = this.peek();
          if (open.type !== 'open') throw new CalcError(`${token.word} needs brackets: ${token.word}(…)`, token.at);
          return check(fn(this.operand()), token.at);
        }
        if (token.word in SUFFIXES) throw new CalcError(`${token.word} needs a number before it`, token.at);
        throw unknownWord(token.word, token.at);
      }
      case 'close':
        throw new CalcError('Missing a number before )', token.at);
      case 'end':
        throw new CalcError('Missing a number at the end', token.at);
    }
  }
}

/** A token where an operator should be: a word the calculator doesn't know, or a second value with nothing between. */
function unexpected(token: Token): CalcError {
  if (token.type === 'word' && !(token.word in FUNCTIONS)) return unknownWord(token.word, token.at);
  return new CalcError(`Missing an operator before ${describe(token)}`, token.at);
}

function unknownWord(word: string, at: number): CalcError {
  return new CalcError(NEAR_MISSES[word] ?? `Unknown word "${word}"`, at);
}

function apply(op: '+' | '-' | '*' | '/' | '^', a: number, b: number, at: number): number {
  switch (op) {
    case '+':
      return check(a + b, at);
    case '-':
      return check(a - b, at);
    case '*':
      return check(a * b, at);
    case '/':
      if (b === 0) throw new CalcError('Division by zero', at);
      return check(a / b, at);
    case '^': {
      const value = a ** b;
      if (Number.isNaN(value)) throw new CalcError('No real answer', at);
      return check(value, at);
    }
  }
}

function check(value: number, at: number): number {
  if (!Number.isFinite(value)) throw new CalcError('Too large to work with', at);
  // No "-0" in the answer.
  return value === 0 ? 0 : value;
}

/** Evaluates what the player typed. Never throws. */
export function evaluate(text: string): Evaluation {
  if (text.trim() === '') return { kind: 'empty' };
  try {
    return { kind: 'value', value: new Parser(tokenize(text)).parse() };
  } catch (error) {
    if (error instanceof CalcError) return { kind: 'error', message: error.message, at: error.at };
    throw error;
  }
}

/** Twelve significant digits hide float noise (0.1 + 0.2) and still show any number a napkin needs. */
const SIGNIFICANT = 12;
const readable = new Intl.NumberFormat('en-US', { maximumSignificantDigits: SIGNIFICANT });

/** A result for reading: "28,500", "0.3", "1.5e+21" past what grouping can show. */
export function formatResult(value: number): string {
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-6)) return value.toPrecision(6).replace(/\.?0+e/, 'e');
  return readable.format(value);
}

/** A result as the calculator reads it back in: no grouping, so it pastes into the expression ("28500", "1.5e+21"). */
export function resultAsInput(value: number): string {
  return String(Number(value.toPrecision(SIGNIFICANT)));
}
