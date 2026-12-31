/** Figures and rows as the report and the tables of measures print them. */

import type { Line, Reading } from '../lib/form';

/** No printed row is wider. */
export const WIDEST = 100;

/** Large figures whole, small ones to three figures. */
export function shown(value: number | null): string {
  if (value === null) return '-';
  return String(Math.abs(value) >= 100 ? Math.round(value) : Number(value.toPrecision(3)));
}

/** Square feet in thousands. */
export const thousands = (value: number | null): string =>
  value === null ? '-' : `${shown(value / 1000)}k`;

/** Whether a line's figures are square feet: its title then begins with them. */
export const isSquareFeet = ({ title }: Pick<Line, 'title'>): boolean =>
  title.startsWith('Square feet ');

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
