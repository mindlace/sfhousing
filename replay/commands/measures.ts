import { resolve } from 'node:path';
import type { Io } from '../cli';
import { WINDOW } from '../lib/days';
import type { Line, Reading } from '../lib/form';
import { allLines, measure } from '../measures';
import { readRecord } from '../record/read';

const shown = (value: number | null): string =>
  value === null ? '-' : String(Number(value.toFixed(3)));

/** Each family's lines, a cell a row: its value, the record's range and the records behind it. */
export function tables(lines: Line[], readings: Reading[]): string[] {
  const byLine = Map.groupBy(readings, (r) => r.line);
  const out: string[] = [];
  let family = '';
  for (const line of lines) {
    if (line.family !== family) out.push(`== ${(family = line.family)}`);
    out.push(`${line.id}  ${line.title}`);
    for (const r of byLine.get(line.id) ?? [])
      out.push(
        `  ${r.cell.padEnd(14)}${shown(r.value).padStart(6)}  ` +
          `${shown(r.low).padStart(5)} to ${shown(r.high).padEnd(9)}n ${r.n}`
      );
  }
  return out;
}

export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('measures takes nothing');
    return 2;
  }
  const record = readRecord(resolve(import.meta.dirname, '../..'));
  for (const line of tables(allLines(), measure(record, { ...WINDOW, blocks: 0 }))) io.out(line);
  return 0;
}
