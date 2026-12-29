import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { hashFiles, keyOf } from '../../reference/lib/key';
import type { Io } from '../cli';
import { dataProblems, writeData } from '../lib/files';
import { lockedEntry } from '../lib/sources';
import { gather, HAND_PATH, readAskingRent, readScorecard, SOURCE_IDS } from '../market/gather';
import { HOTELS_PATH, readHotelsAndShops } from '../market/hotels-and-shops';
import { OFFICE_PATH, readOffice, scorecardYears } from '../market/office';
import {
  costIndexValues,
  FOLDER,
  readCityPermits,
  readSeries,
  type SeriesPoint
} from '../market/series';

const CODE = 'replay/market';
/** The committed files besides the code: those read by hand, and the sales of homes by year. */
const HELD = [HAND_PATH, OFFICE_PATH, HOTELS_PATH, 'replay/data/sales/by-year.ndjson.br'];

/** These read the committed series and make none of them, so they are no input of the data. */
const READERS = ['recorded.ts'];

/**
 * What the files under replay/data/market/ are made from. The cost index goes in by its hash: the
 * manifest holds these inputs, and must hold no value of the index.
 */
export function marketInputs(repoRoot: string) {
  const code = readdirSync(join(repoRoot, CODE))
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.spec.ts') && !READERS.includes(name))
    .map((name) => `${CODE}/${name}`);
  // The reports are what the hand files were read from.
  const byHand = [
    ...readAskingRent(repoRoot),
    ...readOffice(repoRoot),
    ...readHotelsAndShops(repoRoot)
  ];
  const reports = [...new Set(byHand.map((row) => row.source))];
  return {
    sources: [...SOURCE_IDS, ...reports].map((id) => ({
      id,
      files: lockedEntry(repoRoot, id).files.map((f) => f.sha256)
    })),
    costIndex: keyOf(costIndexValues(repoRoot)),
    code: hashFiles(repoRoot, [...code, 'replay/commands/market.ts', ...HELD])
  };
}

/** [] when the committed series were made from what is committed now. It needs no raw file. */
export function marketProblems(repoRoot: string): string[] {
  const dir = join(repoRoot, FOLDER);
  const again = 'run npx tsx replay/cli.ts market';
  if (!existsSync(join(dir, 'manifest.json'))) return [`${FOLDER}: nothing written; ${again}`];
  return dataProblems(dir, marketInputs(repoRoot)).map((problem) =>
    problem.endsWith('its inputs changed')
      ? `${FOLDER}: made from other sources or code; ${again}`
      : problem
  );
}

/** A period's place in its own kind of sequence, and that kind. */
function placeOf(period: string): { kind: string; at: number } {
  const year = Number(period.slice(0, 4));
  if (period.length === 4) return { kind: 'years', at: year };
  if (period[5] === 'Q') return { kind: 'quarters', at: year * 4 + Number(period[6]) };
  return { kind: 'months', at: year * 12 + Number(period.slice(5)) };
}

/** A monthly series may have a gap every other month: a few are named, the rest counted. */
function listed(gaps: string[]): string {
  if (gaps.length <= 6) return gaps.join('; ') || 'none';
  return `${gaps.slice(0, 3).join('; ')}; and ${gaps.length - 3} more, last ${gaps.at(-1)}`;
}

/** What a series holds: by kind of period, its first and last, its count and its gaps. */
function describe(points: SeriesPoint[]): string[] {
  const kinds = new Map<string, SeriesPoint[]>();
  for (const point of points) {
    // A January reading of rent stands for its year.
    const period = point.series === 'asking-rent' ? point.period.slice(0, 4) : point.period;
    const { kind } = placeOf(period);
    const held = kinds.get(kind) ?? [];
    kinds.set(kind, held);
    held.push({ ...point, period });
  }
  return [...kinds].map(([kind, held]) => {
    const gaps: string[] = [];
    for (let i = 1; i < held.length; i++) {
      const missing = placeOf(held[i].period).at - placeOf(held[i - 1].period).at - 1;
      if (missing > 0) gaps.push(`${missing} after ${held[i - 1].period}`);
    }
    const marks = (['recorded', 'filled', 'extended'] as const)
      .map((mark) => [mark, held.filter((p) => p.mark === mark).length] as const)
      .filter(([, n]) => n > 0)
      .map(([mark, n]) => `${mark} ${n}`);
    return (
      `${held[0].series} ${kind} ${held[0].period} to ${held.at(-1)!.period}, ` +
      `gaps: ${listed(gaps)}, ${marks.join(', ')}`
    );
  });
}

/** Writes replay/data/market/ from the raw cache, the hand files, the sales and the cost index. */
export async function run(args: string[], io: Io): Promise<number> {
  if (args.length > 0) {
    io.err('market takes nothing');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const inputs = marketInputs(repoRoot);
  const { series, cityPermits, nationalCost } = gather(repoRoot);
  writeData(
    join(repoRoot, FOLDER),
    { series, 'city-permits': cityPermits, 'national-cost': nationalCost },
    inputs
  );

  const written = readSeries(repoRoot);
  for (const id of [...new Set(written.map((p) => p.series))]) {
    for (const line of describe(written.filter((p) => p.series === id))) io.out(line);
    if (id !== 'asking-rent') continue;
    for (const point of written.filter((p) => p.series === id && p.note)) {
      io.out(`  ${point.period}: ${point.note}`);
    }
  }
  for (const { year, ours, city } of scorecardYears(written, readScorecard(repoRoot))) {
    const apart = (ours - city).toFixed(1);
    if (Number(apart) === 0) continue;
    io.out(
      `office vacancy ${year}: ${ours.toFixed(1)}, the City's scorecard ${city.toFixed(1)}, ` +
        `apart ${apart}`
    );
  }
  const permits = readCityPermits(repoRoot);
  io.out(`city permits ${permits[0].year} to ${permits.at(-1)!.year}, ${permits.length} years`);
  return 0;
}
