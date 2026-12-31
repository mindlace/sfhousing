import { resolve } from 'node:path';
import type { Io } from '../cli';
import type { Family, Line, Reading } from '../lib/form';
import { allLines, FAMILIES, measure } from '../measures';
import { theRecord } from '../record/sites';
import { countSaid, isSquareFeet, thousands, titleRows } from '../run/figures';

const NAMES = Object.keys(FAMILIES);
const USAGE = `usage: npx tsx replay/cli.ts measures [--family ${NAMES.join(' | ')}]`;

const shown = (value: number | null): string =>
  value === null ? '-' : String(Number(value.toFixed(3)));

/**
 * Each family's lines, a cell a row: its value, the record's range and the records behind it. A
 * line with a longer cell or figure has wider columns.
 */
export function tables(lines: Line[], readings: Reading[]): string[] {
  const byLine = Map.groupBy(readings, (r) => r.line);
  const out: string[] = [];
  let family = '';
  for (const line of lines) {
    if (line.family !== family) out.push(`== ${(family = line.family)}`);
    out.push(...titleRows(line));
    const say = isSquareFeet(line) ? thousands : shown;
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

/** The family asked for, null for all of them; undefined when it is none. */
function familyAsked(args: string[]): Family | null | undefined {
  if (args.length === 0) return null;
  const [flag, name, ...rest] = args;
  return flag === '--family' && NAMES.includes(name) && rest.length === 0
    ? (name as Family)
    : undefined;
}

export async function run(args: string[], io: Io): Promise<number> {
  const family = familyAsked(args);
  if (family === undefined) {
    io.err(USAGE);
    return 2;
  }
  const { history, context } = theRecord(resolve(import.meta.dirname, '../..'));
  const lines = allLines().filter((line) => family === null || line.family === family);
  for (const row of tables(lines, measure(history, context))) io.out(row);
  return 0;
}
