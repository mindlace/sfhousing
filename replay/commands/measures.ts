import { resolve } from 'node:path';
import type { Io } from '../cli';
import type { Family, Reading } from '../lib/form';
import { allLines, FAMILIES, measure } from '../measures';
import type { MeasuredLine } from '../measures/unit';
import { theRecord } from '../record/sites';
import { COUNT_WORDS, countSaid, inRows, sayOf, titleRows } from '../run/figures';

const NAMES = Object.keys(FAMILIES);
const USAGE = `usage: npx tsx replay/cli.ts measures [--family ${NAMES.join(' | ')}]`;

const shown = (value: number | null): string =>
  value === null ? '-' : String(Number(value.toFixed(3)));

/** What the counts of work space say, once above its lines. */
const WORK_KEY = inRows(
  `n: what is behind a figure. With no size: ${COUNT_WORDS.unsized}. ` +
    `Estimated: ${COUNT_WORDS.estimated}.`,
  2
);

/**
 * Each family's lines, a cell a row: its value, the record's range and the records behind it. A
 * line with a longer cell or figure has wider columns.
 */
export function tables(lines: MeasuredLine[], readings: Reading[]): string[] {
  const byLine = Map.groupBy(readings, (r) => r.line);
  const out: string[] = [];
  let family = '';
  for (const line of lines) {
    if (line.family !== family) {
      out.push(`== ${(family = line.family)}`);
      if (family === 'work') out.push(...WORK_KEY);
    }
    out.push(...titleRows(line));
    const say = sayOf(line, shown);
    const rows = (byLine.get(line.id) ?? []).map((r) => ({
      cells: [r.cell, say(r.value), say(r.low), say(r.high)],
      count: countSaid(r)
    }));
    const wide = (column: number, usual: number) =>
      Math.max(usual, ...rows.map(({ cells }) => cells[column].length));
    const widths = [wide(0, 12) + 2, wide(1, 6), wide(2, 5), wide(3, 7) + 2];
    for (const { cells, count } of rows)
      out.push(
        `  ${cells[0].padEnd(widths[0])}${cells[1].padStart(widths[1])}  ` +
          `${cells[2].padStart(widths[2])} to ${cells[3].padEnd(widths[3])}${count}`
      );
  }
  return out;
}

/** The family asked for, or all of them; null for what is none. */
function familyAsked(args: string[]): Family | 'all' | null {
  if (args.length === 0) return 'all';
  const [flag, name, ...rest] = args;
  return flag === '--family' && NAMES.includes(name) && rest.length === 0 ? (name as Family) : null;
}

export async function run(args: string[], io: Io): Promise<number> {
  const asked = familyAsked(args);
  if (asked === null) {
    io.err(USAGE);
    return 2;
  }
  const { history, context } = theRecord(resolve(import.meta.dirname, '../..'));
  const only = asked === 'all' ? undefined : asked;
  const lines = allLines().filter((line) => !only || line.family === only);
  for (const row of tables(lines, measure(history, context, only && [only]))) io.out(row);
  return 0;
}
