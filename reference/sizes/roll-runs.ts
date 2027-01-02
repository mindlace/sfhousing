/** The tax roll by today's lot, as runs of years in which it says the same. */
import { canonicalJson, rawPath, type LockEntry } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { csvCannotRun, streamCsv } from '../lib/csv';
import { mapLot, type LotFile } from '../lots/map';
import type { RollFloor, RollRun } from './form';

/** One parcel on one year's roll. */
export interface RollRow {
  floor: number;
  built: number;
  stories: number;
  homes: number;
  useCode: string;
}
/** A lot's parcels, by id, on each year's roll. */
export type LotYears = Map<number, Map<string, RollRow>>;
type LotYear = Omit<RollRun, 'lot' | 'first' | 'last'>;

const floorOf = (rows: [string, RollRow][]): number =>
  rows.reduce((sum, [, r]) => sum + r.floor, 0);

/**
 * The rows of each year, each floor once. In the year a lot is split or merged the roll lists the
 * old parcel for the last time and the new ones for the first, both with the building's floor, or
 * the new ones with a part of it so far: of the two, the one that lists more floor is kept. A split
 * in the roll's last year is not seen, since no later year shows which parcels stay.
 */
function rowsOnce(years: LotYears): [year: number, rows: RollRow[]][] {
  const listed = [...years].sort((a, b) => a[0] - b[0]);
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const [year, parcels] of listed)
    for (const id of parcels.keys()) {
      if (!first.has(id)) first.set(id, year);
      last.set(id, year);
    }
  return listed.map(([year, parcels]) => {
    const rows = [...parcels];
    const comes = rows.filter(([id]) => first.get(id) === year && last.get(id)! > year);
    const goes = rows.filter(([id]) => first.get(id)! < year && last.get(id) === year);
    const twice = comes.length > 0 && goes.length > 0;
    const less = new Set(!twice ? [] : floorOf(comes) < floorOf(goes) ? comes : goes);
    return [year, rows.filter((row) => !less.has(row)).map(([, row]) => row)];
  });
}

/** The use code of a house or a condominium; of many condominiums the roll has no count of homes. */
const ONE_HOME = 'SRES';
/** The homes of a parcel. One of `ONE_HOME` with no count is a home, also with no floor or year. */
const homesIn = (r: RollRow): number => r.homes || (r.useCode === ONE_HOME ? 1 : 0);

/** The floor and homes by year built; a parcel with neither is of no year. */
function yearsOf(rows: RollRow[]): Record<string, RollFloor> {
  const out: Record<string, RollFloor> = {};
  for (const r of rows) {
    const homes = homesIn(r);
    if (r.floor === 0 && homes === 0) continue;
    const held = (out[r.built] ??= { floor: 0, homes: 0 });
    held.floor += r.floor;
    held.homes += homes;
  }
  return out;
}

function sumOf(rows: RollRow[]): LotYear {
  const years = rows.filter((r) => r.floor > 0 && r.built > 0).map((r) => r.built);
  const useCodes: Record<string, number> = {};
  for (const r of rows) useCodes[r.useCode] = (useCodes[r.useCode] ?? 0) + r.floor;
  const floor = rows.reduce((sum, r) => sum + r.floor, 0);
  const homes = rows.reduce((sum, r) => sum + r.homes, 0);
  const built = Math.max(0, ...years);
  const byYear = yearsOf(rows);
  const isSaid = Object.entries(byYear).every(
    ([year, of]) => Number(year) === built && of.floor === floor && of.homes === homes
  );
  return {
    floor,
    built,
    builtFirst: years.length > 0 ? Math.min(...years) : 0,
    ...(!isSaid && { byYear }),
    stories: Math.max(...rows.map((r) => r.stories)),
    homes,
    parcels: rows.length,
    useCodes
  };
}

/**
 * Whether a year is a gap in the roll and not floor taken away: it lists fewer parcels than the
 * years on both sides, or leaves the floor blank. Not where the year built has changed, since
 * there the old building went and another came.
 */
function isGap(before: LotYear | undefined, now: LotYear, after: LotYear | undefined): boolean {
  if (!before || !after || before.built !== after.built) return false;
  const fewer = now.parcels < before.parcels && now.parcels < after.parcels;
  const blank = now.floor === 0 && before.floor > 0 && after.floor > 0;
  return fewer || (blank && now.parcels >= before.parcels);
}

/** A lot's years as runs of the same roll; a gap stays in the run before it. */
export function runsOf(lot: string, years: LotYears): RollRun[] {
  const listed = rowsOnce(years).map(([year, rows]) => ({ year, sum: sumOf(rows) }));
  const out: RollRun[] = [];
  let state = '';
  listed.forEach(({ year, sum }, i) => {
    const same = canonicalJson(sum);
    if (out.length > 0 && (same === state || isGap(listed[i - 1]?.sum, sum, listed[i + 1]?.sum))) {
      out[out.length - 1].last = year;
      return;
    }
    state = same;
    out.push({ lot, first: year, last: year, ...sum });
  });
  return out;
}

const ROLL_COLUMNS = [
  'closed_roll_year',
  'parcel_number',
  'use_code',
  'year_property_built',
  'number_of_stories',
  'number_of_units',
  'property_area'
];

/** The runs of the lots named, each parcel on today's lot as the history's own lots are mapped. */
export async function readRollRuns(
  roll: LockEntry,
  rawDir: string,
  parcels: LotFile,
  lots: ReadonlySet<string>
): Promise<RollRun[]> {
  const currentOf = new Map<string, string>();
  const years = new Map<string, LotYears>();
  for (const f of roll.files) {
    let at: number[] = [];
    await streamCsv(rawPath(rawDir, f), (fields, i) => {
      if (i === 0) {
        at = ROLL_COLUMNS.map((c) => fields.indexOf(c));
        if (at.includes(-1)) throw new CannotRun(`${roll.id}: ${f.name} lacks a column`);
        return;
      }
      const [year, parcel, useCode, built, stories, homes, floor] = at.map((k) => fields[k] ?? '');
      if (parcel === '') return;
      let lot = currentOf.get(parcel);
      if (lot === undefined) currentOf.set(parcel, (lot = mapLot(parcel, parcels).current));
      if (!lots.has(lot)) return;
      let held = years.get(lot);
      if (!held) years.set(lot, (held = new Map()));
      let listed = held.get(Number(year));
      if (!listed) held.set(Number(year), (listed = new Map()));
      listed.set(parcel, {
        floor: Number(floor),
        built: Number(built),
        stories: Number(stories),
        homes: Number(homes),
        useCode
      });
    }).catch(csvCannotRun(roll.id, f.name));
  }
  return [...years].flatMap(([lot, held]) => runsOf(lot, held));
}
