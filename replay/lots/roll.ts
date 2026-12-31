import type { EarlierUse, IsoDay } from '../lib/form';
import { lockedEntry, lockedFile } from '../lib/sources';
import type { RollRow } from './facts';
import { landLotOf, readParcelRows } from './parcels';

/** The assessor's roll by land lot, read a page of the raw cache at a time. */

const SOURCE = 'replay-assessor-roll';

/** A row of the locked roll; a blank column is left out. */
export interface RawRoll {
  closed_roll_year: string;
  parcel_number: string;
  use_code?: string;
  property_class_code?: string;
  year_property_built?: string;
  number_of_stories?: string;
  number_of_units?: string;
  property_area?: string;
  assessed_improvement_value?: string;
  lot_area?: string;
  /** The day of the parcel's latest sale when the roll was closed, with a time. */
  current_sales_date?: string;
}

/** A land lot's parcels of one year, summed. */
export interface Tally {
  homes: number;
  floor: number | null;
  improvement: number;
  stories: number | null;
  yearBuilt: number | null;
  lotArea: number | null;
  /** Every parcel is of a class for vacant land or parking. */
  vacantClass: boolean;
  residential: boolean;
  /** The parcel with the most floor area, whose use names the lot's. */
  main: { floor: number; parcel: string; use: string };
}

const VACANT_CLASSES = new Set(['V', 'VR', 'VCI', 'VA15', 'VPUB', 'PL', 'PZ']);
const RESIDENTIAL = new Set(['SRES', 'MRES']);

const amount = (text: string | undefined): number | null => (text ? Number(text) : null);
/** A measure or year of 0 is one the roll does not have. */
const above0 = (text: string | undefined): number | null => amount(text) || null;

function tallyOf(row: RawRoll): Tally {
  const floor = amount(row.property_area);
  const use = row.use_code ?? '';
  return {
    homes: amount(row.number_of_units) ?? 0,
    floor,
    improvement: amount(row.assessed_improvement_value) ?? 0,
    stories: above0(row.number_of_stories),
    yearBuilt: above0(row.year_property_built),
    lotArea: above0(row.lot_area),
    vacantClass: VACANT_CLASSES.has(row.property_class_code ?? ''),
    residential: RESIDENTIAL.has(use),
    main: { floor: floor ?? 0, parcel: row.parcel_number, use }
  };
}

const either = (
  a: number | null,
  b: number | null,
  of: (a: number, b: number) => number
): number | null => (a === null ? b : b === null ? a : of(a, b));

function add(a: Tally, b: Tally): Tally {
  const bigger =
    b.main.floor > a.main.floor || (b.main.floor === a.main.floor && b.main.parcel < a.main.parcel);
  return {
    homes: a.homes + b.homes,
    floor: either(a.floor, b.floor, (x, y) => x + y),
    improvement: a.improvement + b.improvement,
    stories: either(a.stories, b.stories, Math.max),
    yearBuilt: either(a.yearBuilt, b.yearBuilt, Math.min),
    lotArea: either(a.lotArea, b.lotArea, Math.max),
    vacantClass: a.vacantClass && b.vacantClass,
    residential: a.residential || b.residential,
    main: bigger ? b.main : a.main
  };
}

export function joinTallies(tallies: Tally[]): Tally {
  return tallies.reduce(add);
}

export function useOf(t: Tally): EarlierUse {
  const empty = !t.floor && t.improvement === 0;
  if (t.homes === 0 && (t.vacantClass || empty)) return 'vacant-or-parking';
  if (t.homes > 0 || t.residential) return 'housing';
  if (t.main.use.startsWith('COM')) return 'commercial';
  if (t.main.use === 'IND') return 'industrial';
  return t.main.use === 'GOVT' ? 'government' : 'other';
}

export function rollRows(tallies: Map<string, Tally>): RollRow[] {
  return [...tallies]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([lot, t]) => ({
      lot,
      homes: t.homes,
      use: useOf(t),
      code: t.main.use,
      stories: t.stories,
      floorAreaSqft: t.floor,
      yearBuilt: t.yearBuilt,
      lotAreaSqft: t.lotArea
    }));
}

/**
 * The rows `keep` asks for, by year and land lot. A parcel the parcel file does not have is its
 * own lot; `unmatched` counts those rows.
 */
export function tallyRoll(
  pages: Iterable<RawRoll[]>,
  landLotOf: Map<string, string>,
  keep: (year: number, lot: string) => boolean
): { rolls: Map<number, Map<string, Tally>>; rows: number; unmatched: number } {
  const rolls = new Map<number, Map<string, Tally>>();
  let rows = 0;
  let unmatched = 0;
  for (const page of pages)
    for (const row of page) {
      rows += 1;
      const known = landLotOf.get(row.parcel_number);
      if (known === undefined) unmatched += 1;
      const lot = known ?? row.parcel_number;
      const year = Number(row.closed_roll_year);
      if (!keep(year, lot)) continue;
      let tallies = rolls.get(year);
      if (!tallies) rolls.set(year, (tallies = new Map()));
      const held = tallies.get(lot);
      const tally = tallyOf(row);
      tallies.set(lot, held ? add(held, tally) : tally);
    }
  return { rolls, rows, unmatched };
}

/**
 * By land lot, the latest sale day before `day` among its parcels on one year's roll. A parcel sold
 * again since shows only its later sale: a lot of which every parcel did is left out, and one of
 * which some did may have been sold later than the day given.
 */
export function lastSales(
  pages: Iterable<RawRoll[]>,
  landLotOf: Map<string, string>,
  rollYear: number,
  day: IsoDay
): Map<string, IsoDay> {
  const sales = new Map<string, IsoDay>();
  for (const page of pages)
    for (const row of page) {
      const sold = row.current_sales_date?.slice(0, 10);
      if (Number(row.closed_roll_year) !== rollYear || !sold || sold >= day) continue;
      const lot = landLotOf.get(row.parcel_number) ?? row.parcel_number;
      const held = sales.get(lot);
      if (!held || sold > held) sales.set(lot, sold);
    }
  return sales;
}

/** The locked roll, a page at a time. */
export function* rollPages(repoRoot: string): Generator<RawRoll[]> {
  for (const file of lockedEntry(repoRoot, SOURCE).files)
    yield JSON.parse(lockedFile(repoRoot, SOURCE, file.name).toString('utf8')) as RawRoll[];
}

/** One year's roll by land lot and its last sales before `day`, in one pass of the raw cache. */
export function rollOf(
  repoRoot: string,
  year: number,
  day: IsoDay
): { roll: RollRow[]; sales: Map<string, IsoDay> } {
  const lots = landLotOf(readParcelRows(repoRoot));
  const rows = rollPages(repoRoot)
    .flatMap((page) => page.filter((row) => Number(row.closed_roll_year) === year))
    .toArray();
  const { rolls } = tallyRoll([rows], lots, () => true);
  return {
    roll: rollRows(rolls.get(year) ?? new Map()),
    sales: lastSales([rows], lots, year, day)
  };
}
