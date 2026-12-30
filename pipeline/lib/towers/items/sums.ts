// The short sums that may stand for a number, and the heights of floors.
import { toMillionth } from './place.js';
import type { Floors, Num } from './types.js';

/** Characters a sum may have. */
export const MOST_SUM = 200;
/** Floors there may be. */
export const MOST_FLOORS = 1000;

/** What the names in a sum stand for. */
export interface Names {
  /** The heights of the floors, f1 on, then the top. */
  floors?: number[];
  /** The height of the floor, in a repeat by floor. */
  storey?: number;
}

/** What is wrong with a sum or with floors. */
export class SumError extends Error {}

/** What a number that will not do is, as it is written and as it comes to: `"5 / 2" comes to 2.5,`. */
export const saidOf = (v: Num, value: number): string =>
  typeof v === 'string' ? `${JSON.stringify(v)} comes to ${value},` : `${v} is`;

/** A number, a name, or any other character. */
const TOKEN = /\s*(?:((?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|([A-Za-z_]\w*)|(\S))/y;

interface Token {
  text: string;
  number?: number;
  name?: string;
}

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  TOKEN.lastIndex = 0;
  for (let found = TOKEN.exec(text); found; found = TOKEN.exec(text)) {
    const [, number, name, other] = found;
    tokens.push({
      text: number ?? name ?? other,
      ...(number !== undefined && { number: Number(number) }),
      ...(name !== undefined && { name })
    });
  }
  return tokens;
}

/** What is wrong with a name that stands for nothing. */
function noName(name: string, { floors, storey }: Names): string {
  if (name === 'storey') return 'storey is only for a repeat by floor';
  const last = floors ? floors.length - 1 : 0;
  const there = [
    ...(floors ? [last === 1 ? 'f1' : `f1 to f${last}`, 'top', 'last'] : []),
    ...(storey !== undefined ? ['storey'] : [])
  ];
  const which = there.length ? `the names are ${there.join(', ')}` : 'there are no floors here';
  return `no name "${name}": ${which}`;
}

function valueOfName(name: string, { floors, storey }: Names): number | undefined {
  if (name === 'storey') return storey;
  if (!floors) return undefined;
  const last = floors.length - 1;
  if (name === 'top') return floors[last];
  if (name === 'last') return last;
  const floor = /^f([1-9]\d*)$/.exec(name);
  return floor && Number(floor[1]) <= last ? floors[Number(floor[1]) - 1] : undefined;
}

/**
 * What the sum comes to, to a millionth: numbers, names, + - * /, a minus before a value and
 * brackets. Throws a SumError with what is wrong.
 */
export function sumOf(text: string, names: Names): number {
  // before it is read, which also bounds how deep the reading goes
  if (text.length > MOST_SUM)
    throw new SumError(`a sum of ${text.length} characters, ${MOST_SUM} at most`);
  const wrong = (why: string) => new SumError(`the sum ${JSON.stringify(text)}: ${why}`);
  const tokens = tokensOf(text);
  let at = 0;
  const take = (...texts: string[]): string | null =>
    texts.includes(tokens[at]?.text) ? tokens[at++].text : null;

  const value = (): number => {
    if (take('-')) return -value();
    if (take('(')) {
      const inside = sum();
      if (!take(')')) throw wrong('a bracket is not closed');
      return inside;
    }
    const token = tokens[at++];
    if (!token) throw wrong('ends where a number is expected');
    if (token.number !== undefined) return token.number;
    if (token.name === undefined) throw wrong(`cannot be read at "${token.text}"`);
    const named = valueOfName(token.name, names);
    if (named === undefined) throw wrong(noName(token.name, names));
    return named;
  };
  const product = (): number => {
    let result = value();
    for (let op = take('*', '/'); op; op = take('*', '/')) {
      const next = value();
      if (op === '/' && next === 0) throw wrong('divides by zero');
      result = op === '*' ? result * next : result / next;
    }
    return result;
  };
  const sum = (): number => {
    let result = product();
    for (let op = take('+', '-'); op; op = take('+', '-'))
      result = op === '+' ? result + product() : result - product();
    return result;
  };

  const result = sum();
  if (at < tokens.length) throw wrong(`cannot be read at "${tokens[at].text}"`);
  const rounded = toMillionth(result);
  if (!Number.isFinite(rounded)) throw wrong('comes to no finite number');
  return rounded;
}

/** The number, worked out when it is a sum. */
export const numberOf = (v: Num, names: Names): number =>
  typeof v === 'number' ? v : sumOf(v, names);

/**
 * The heights of the floors, f1 on, then the top; their sums are worked out by the names outside.
 * Throws a SumError when there are too many or they do not rise.
 */
export function floorHeights(floors: Floors, outer: Names): number[] {
  const at = (v: Num) => numberOf(v, outer);
  let heights: number[];
  if ('z' in floors) heights = floors.z.map(at);
  else {
    const [from, ground, height, count] = [floors.from, floors.ground, floors.height, floors.count].map(at); // prettier-ignore
    if (!Number.isInteger(count) || count < 1 || count > MOST_FLOORS)
      throw new SumError(
        `the count ${saidOf(floors.count, count)} not a whole number from 1 to ${MOST_FLOORS}`
      );
    const above = Array.from({ length: count }, (_, n) => toMillionth(from + ground + n * height));
    heights = [from, ...above];
  }
  const last = heights.length - 1;
  if (last > MOST_FLOORS) throw new SumError(`${last} floors, ${MOST_FLOORS} at most`);
  const named = (i: number) => (i === last ? 'top' : `f${i + 1}`);
  for (let i = 1; i <= last; i++)
    if (!(heights[i] > heights[i - 1] && Number.isFinite(heights[i])))
      throw new SumError(
        `the floors do not rise: ${named(i)} is ${heights[i]}, ` +
          `not above ${named(i - 1)} at ${heights[i - 1]}`
      );
  return heights;
}
