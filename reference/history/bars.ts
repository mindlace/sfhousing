import { atOrAbove } from './new-structure';

/** The bars swept against hand-read cases, by the square feet each case stands for. */

/** Bars swept: 0.05 to 0.95 by 0.05. */
const BARS = Array.from({ length: 19 }, (_, i) => ((i + 1) * 5) / 100);

/** One hand-read answer: the chance Jev gave, the reader's answer, and the square feet it stands for. */
export interface BarCase {
  chance: number;
  right: 'yes' | 'no' | 'unsure';
  squareFeet: number;
}
export interface BarRow {
  bar: number;
  /** Square feet at or above the bar that the reader found wrong. */
  letIn: number;
  /** Square feet under it that the reader found right. */
  leftOut: number;
}

/** In millionths: the weights are fractions, and sums of equal cases may differ in the last bit. */
const millionths = (squareFeet: number): number => Math.round(squareFeet * 1e6);

function rowsOf(cases: BarCase[]): BarRow[] {
  return BARS.map((bar) => {
    let letIn = 0;
    let leftOut = 0;
    for (const c of cases) {
      const passes = atOrAbove(c.chance, bar);
      if (c.right === 'no' && passes) letIn += c.squareFeet;
      if (c.right === 'yes' && !passes) leftOut += c.squareFeet;
    }
    return { bar, letIn, leftOut };
  });
}

/**
 * The square feet wrongly let in and wrongly left out at each bar, and a chosen bar; none with no
 * case read yes or no. `nearest` chooses the bar where the two are nearest, the higher of two
 * equal: what is let in and left out then cancel in a total. `least-wrong` chooses the bar with the
 * least of both together, the lowest of a tie: for a use, where what is left out cancels nothing.
 */
export function sweepBars(
  cases: BarCase[],
  choose: 'nearest' | 'least-wrong' = 'nearest'
): { rows: BarRow[]; chosen: number | null } {
  const rows = rowsOf(cases);
  const gap = (r: BarRow): number => millionths(Math.abs(r.letIn - r.leftOut));
  const wrong = (r: BarRow): number => millionths(r.letIn + r.leftOut);
  const [best] = [...rows].sort(
    choose === 'nearest'
      ? (a, b) => gap(a) - gap(b) || b.bar - a.bar
      : (a, b) => wrong(a) - wrong(b) || a.bar - b.bar
  );
  return { rows, chosen: cases.some((c) => c.right !== 'unsure') ? best.bar : null };
}

/** The most of the square feet read yes that may lie under what is called unsure. */
const UNDER_UNSURE = 0.05;

/**
 * Where an answer is unsure from: the highest bar swept, not above `bar`, under which lies at most
 * 5% of the square feet read yes; 0 where every one leaves more, null with no bar.
 */
export function unsureFromOf(cases: BarCase[], bar: number | null): number | null {
  if (bar === null) return null;
  const yes = cases.reduce((sum, c) => sum + (c.right === 'yes' ? c.squareFeet : 0), 0);
  const most = millionths(UNDER_UNSURE * yes);
  const under = rowsOf(cases).filter((r) => r.bar <= bar && millionths(r.leftOut) <= most);
  return under.at(-1)?.bar ?? 0;
}
