import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { SIDES } from '../sides/label';
import type { Population } from '../population/types';
import {
  SHEET_LOTS,
  SIDE_LABELS,
  parseSidesReading,
  type SidesReadingLine,
  type SidesSheet
} from '../sides/sheet';
import type { LotPattern } from '../sides/patterns';
import { CannotRun } from './cannot-run';

/** A sheet named by path, or by its file name in `dir`. */
export function findSheet(name: string, dir: string): string {
  for (const candidate of [resolve(name), join(dir, name)])
    if (existsSync(candidate) && candidate.endsWith('-sheet.json')) return candidate;
  throw new CannotRun(`no sides sheet named ${name}`);
}

export const readingFile = (sheetFile: string, reader: string): string =>
  sheetFile.replace(/\.json$/, `.reading-${reader}.json`);

export function checkReaderName(reader: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(reader))
    throw new CannotRun(`${reader} is not a reader name: letters, digits, '.', '_' and '-'`);
}

/** Refuses a sheet short of SHEET_LOTS, naming the patterns and bands that ran short. */
export function checkSheetFull(
  picked: readonly { lotId: string; pattern: LotPattern }[],
  pop: Population
): void {
  if (picked.length >= SHEET_LOTS) return;
  const bandOf = new Map(pop.buildings.map((b) => [b.lot.id, b.band]));
  const tally = (keys: string[]): string => {
    const counts = new Map<string, number>();
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    return [...counts]
      .sort()
      .map(([key, n]) => `${key} ${n}`)
      .join(', ');
  };
  throw new CannotRun(
    `only ${picked.length} of ${SHEET_LOTS} lots found for a sheet; by pattern: ` +
      `${tally(picked.map((p) => p.pattern))}; by band: ` +
      `${tally(picked.map((p) => `band ${bandOf.get(p.lotId)}`))}`
  );
}

/** parseSidesReading with its refusals as CannotRun (exit 2). */
export function parseReadingOrStop(text: string, sheet: SidesSheet): SidesReadingLine[] {
  try {
    return parseSidesReading(text, sheet);
  } catch (e) {
    throw new CannotRun((e as Error).message);
  }
}

/** A kept reading's lines, held to the sheet as a fresh reading is; names the lot at fault. */
export function checkKeptReading(sheet: SidesSheet, lines: unknown): SidesReadingLine[] {
  if (!Array.isArray(lines) || lines.length !== sheet.lots.length)
    throw new CannotRun(`the reading does not give each of the sheet's ${sheet.lots.length} lots`);
  return lines.map((raw, k) => {
    const lot = `lot-${k + 1}`;
    const line = raw as Partial<SidesReadingLine> | null;
    if (!line || line.lot !== lot || !Array.isArray(line.wrong) || typeof line.note !== 'string')
      throw new CannotRun(`the reading's line ${k + 1} is not ${lot}`);
    const seen = new Set<number>();
    for (const w of line.wrong) {
      const side = w?.side;
      if (!Number.isInteger(side) || side < 1 || side > sheet.lots[k].sides.length)
        throw new CannotRun(`${lot} has no side S${side}`);
      if (!SIDE_LABELS.includes(w.label))
        throw new CannotRun(`${lot}: ${String(w.label)} is not street, side or rear`);
      if (sheet.lots[k].sides[side - 1] === w.label)
        throw new CannotRun(`${lot}: S${side} is ${w.label} on the sheet already`);
      if (seen.has(side)) throw new CannotRun(`${lot}: S${side} is given twice`);
      seen.add(side);
    }
    return line as SidesReadingLine;
  });
}

/** Writes a sheet once; an existing file is refused. */
export function writeSheetOnce(file: string, sheet: SidesSheet): void {
  if (existsSync(file)) throw new CannotRun(`${file} is kept already: it is never written again`);
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, JSON.stringify(sheet, null, 2) + '\n');
}

/** Keeps a reader's reading once, through a temp file and a rename; returns its path. */
export function takeSidesReading(
  sheetFile: string,
  reader: string,
  model: string | null,
  text: string,
  now: Date = new Date()
): string {
  checkReaderName(reader);
  const sheet = JSON.parse(readFileSync(sheetFile, 'utf8')) as SidesSheet;
  const path = readingFile(sheetFile, reader);
  if (existsSync(path)) throw new CannotRun(`${path} is kept already: it is never written again`);
  const lots = parseReadingOrStop(text, sheet);
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(
    temp,
    JSON.stringify(
      { sheet: basename(sheetFile), reader, model, read: now.toISOString(), lots },
      null,
      2
    ) + '\n'
  );
  renameSync(temp, path);
  return path;
}

/** The report of a kept reading, after holding it to the sheet; `pass` is the exit decision. */
export function sidesReportOf(
  sheetFile: string,
  reader: string,
  report: (sheet: SidesSheet, lines: SidesReadingLine[]) => string
): { text: string; pass: boolean } {
  checkReaderName(reader);
  const sheet = JSON.parse(readFileSync(sheetFile, 'utf8')) as SidesSheet;
  const path = readingFile(sheetFile, reader);
  if (!existsSync(path)) throw new CannotRun(`no reading by ${reader} of ${basename(sheetFile)}`);
  const kept = JSON.parse(readFileSync(path, 'utf8')) as { sheet?: string; lots?: unknown };
  if (kept.sheet !== basename(sheetFile))
    throw new CannotRun(`the reading in ${path} is not of ${basename(sheetFile)}`);
  const text = report(sheet, checkKeptReading(sheet, kept.lots));
  const differing = differingRules(sheet.rules as unknown);
  if (differing.length === 0) return { text, pass: text.endsWith('PASS') };
  const body = text.split('\n').slice(0, -1);
  return {
    text: [
      `this sheet was drawn under other rules: ${differing.join('; ')}`,
      ...body,
      'the reading is of the older labelling: draw the sheet again (sides sheet)'
    ].join('\n'),
    pass: false
  };
}

/** Each key whose value the sheet stored differs from the current SIDES, old value and current. */
export function differingRules(stored: unknown): string[] {
  const old = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : null;
  if (!old) return ['no rules stored (an older sheet)'];
  const current = SIDES as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(old), ...Object.keys(current)])].sort();
  return keys
    .filter((key) => JSON.stringify(old[key]) !== JSON.stringify(current[key]))
    .map(
      (key) =>
        `${key} was ${old[key] === undefined ? 'absent' : JSON.stringify(old[key])}, ` +
        `now ${current[key] === undefined ? 'absent' : JSON.stringify(current[key])}`
    );
}

/** The day, and `-seed<n>` when the seed is not 0: seed 0 keeps the plain day's name. */
export const sheetName = (made: string, seed: number): string =>
  seed === 0 ? made : `${made}-seed${seed}`;

/** `<dir>/<sheetName>-sheet.json`; a reading follows it as `<…>-sheet.reading-<reader>.json`. */
export const sheetFilePath = (dir: string, made: string, seed: number): string =>
  join(dir, `${sheetName(made, seed)}-sheet.json`);

/** `<cache>/sides/<sheetName>`: where the sheet's pictures go. */
export const sheetPicturesDir = (cacheDir: string, made: string, seed: number): string =>
  join(cacheDir, 'sides', sheetName(made, seed));
