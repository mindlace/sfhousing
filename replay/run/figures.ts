/** Figures and rows as the report and the tables of measures print them. */

import type { Line, Reading } from '../lib/form';
import type { MeasuredLine } from '../measures/unit';

export type Say = (value: number | null) => string;

/** No printed row is wider. */
const WIDEST = 100;

/** Large figures whole, small ones to three figures. */
export function shown(value: number | null): string {
  if (value === null) return '-';
  return String(Math.abs(value) >= 100 ? Math.round(value) : Number(value.toPrecision(3)));
}

/** Square feet in thousands, to one decimal under 100. What rounds to none is not shown as none. */
export function thousands(value: number | null): string {
  if (value === null) return '-';
  const k = value / 1000;
  if (k > 0 && k < 0.05) return '<0.1k';
  return `${Math.abs(k) >= 100 ? Math.round(k) : Number(k.toFixed(1))}k`;
}

/** How a line's figures are printed: `plain` where it has no unit. */
export const sayOf = ({ unit }: { unit?: MeasuredLine['unit'] | null }, plain: Say): Say =>
  unit === 'square feet' ? thousands : plain;

/** What the words of `countSaid` mean. */
export const COUNT_WORDS = {
  unsized:
    'counted in n; what is not known is left out of the figure and allowed for in the high ' +
    '(of a share or a ratio, in the range)',
  estimated: 'sized as others with about as many homes'
};

/** The records behind a reading, and how many of them have no size or an estimated one. */
export function countSaid({
  n,
  unsized = 0,
  estimated = 0
}: Pick<Reading, 'n' | 'unsized' | 'estimated'>): string {
  return [
    `n ${n}`,
    ...(unsized > 0 ? [`${unsized} with no size`] : []),
    ...(estimated > 0 ? [`${estimated} estimated`] : [])
  ].join(', ');
}

/** Pieces in rows of at most `WIDEST` characters, the first begun with `indent` spaces. */
export function wrapped(pieces: string[], indent: number, hanging = indent): string[] {
  const rows: string[] = [];
  let row = '';
  const margin = () => ' '.repeat(rows.length === 0 ? indent : hanging);
  for (const piece of pieces) {
    if (row && row.length + 1 + piece.length > WIDEST) {
      rows.push(row);
      row = '';
    }
    row = row ? `${row} ${piece}` : margin() + piece;
  }
  if (row) rows.push(row);
  return rows;
}

/** Words in such rows. */
export const inRows = (words: string, indent: number, hanging = indent): string[] =>
  wrapped(words.split(' '), indent, hanging);

/** A line's id and title. */
export const titleRows = ({ id, title }: Pick<Line, 'id' | 'title'>): string[] => {
  const [first, ...rest] = title.split(' ');
  return wrapped([`${id}  ${first}`, ...rest], 0, 4);
};
