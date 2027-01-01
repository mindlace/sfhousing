// Where people and agents who looked at an outline say that it stands:
// `pipeline/outlines/moves.tsv` (the README beside it says what the columns are).
import { join } from 'node:path';
import { byKey, lookFault, SURES, type OutlineAnswer } from './answers.js';

/** One outline and its whole move, in metres of EPSG:7131, from where it is published. */
export interface OutlineMove extends Pick<
  OutlineAnswer,
  'sure' | 'reason' | 'date' | 'reader' | 'seen'
> {
  source: 'overture' | 'city';
  /** The Overture id, or the City's sf16_bldgid. */
  outline: string;
  /** East. */
  dx: number;
  /** North. */
  dy: number;
}

const PIPELINE = join(import.meta.dirname, '../..');
export const MOVES_TSV = {
  live: join(PIPELINE, 'outlines/moves.tsv'),
  fixture: join(PIPELINE, 'test/fixtures/mini/outlines/moves.tsv')
};

/** A move over this, east or north, is a slip. */
const MOST_M = 10;

const COLUMNS = [
  'source',
  'outline',
  'dx',
  'dy',
  'sure',
  'reason',
  'date',
  'reader',
  'seen'
] as const satisfies readonly (keyof OutlineMove)[];
const HEADER = COLUMNS.join('\t');
const METRES = /^-?\d+(\.\d{1,3})?$/;

const keyOf = (m: OutlineMove): string => `${m.source}|${m.outline}`;

/** The moves of the table. Throws on the first line that is wrong, naming it. */
export function parseMoves(tsv: string): OutlineMove[] {
  const lines = tsv.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const fail = (line: number, what: string): never => {
    throw new Error(`moves.tsv line ${line}: ${what}`);
  };
  if (lines[0] !== HEADER) fail(1, `the columns are not ${COLUMNS.join(', ')}`);

  const lineOf = new Map<string, number>();
  return lines.slice(1).map((text, i) => {
    const line = i + 2;
    const cells = text.split('\t');
    if (cells.length !== COLUMNS.length) fail(line, `${cells.length} cells, not ${COLUMNS.length}`);
    const cell = Object.fromEntries(COLUMNS.map((c, k) => [c, cells[k]])) as Record<
      (typeof COLUMNS)[number],
      string
    >;
    const word = <T extends string>(column: 'source' | 'sure', values: readonly T[]): T =>
      values.find((v) => v === cell[column]) ?? fail(line, `unknown ${column} "${cell[column]}"`);
    const metres = (column: 'dx' | 'dy'): number => {
      if (!METRES.test(cell[column]))
        fail(line, `${column} "${cell[column]}" is no number of metres`);
      const m = Number(cell[column]);
      if (Math.abs(m) > MOST_M) fail(line, `${column} ${m} is over ${MOST_M} m`);
      // -0 is written as 0.000
      return m + 0;
    };
    const move: OutlineMove = {
      ...cell,
      source: word('source', ['overture', 'city']),
      dx: metres('dx'),
      dy: metres('dy'),
      sure: word('sure', SURES)
    };
    if (!/^[^,\s]+$/.test(move.outline))
      fail(line, `a row names one outline, not "${move.outline}"`);
    const fault = lookFault(move);
    if (fault) fail(line, fault);
    const key = keyOf(move);
    const first = lineOf.get(key);
    if (first !== undefined) fail(line, `${key} is moved on line ${first}`);
    lineOf.set(key, line);
    return move;
  });
}

/** The table, sorted by source and outline. White space in a reason becomes one space. */
export function formatMoves(moves: readonly OutlineMove[]): string {
  const metres = (m: number): string => m.toFixed(3).replace(/^-(0\.000)$/, '$1');
  const rows = moves.map((m) => {
    const cells = {
      ...m,
      dx: metres(m.dx),
      dy: metres(m.dy),
      reason: m.reason.replace(/\s+/g, ' ').trim()
    };
    return { key: keyOf(m), text: COLUMNS.map((c) => cells[c]).join('\t') };
  });
  return [HEADER, ...rows.sort(byKey).map((r) => r.text), ''].join('\n');
}
