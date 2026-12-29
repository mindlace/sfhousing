import type { IsoDay } from '../lib/form';

/**
 * Sales as the assessor's yearly rolls show them. A roll names each parcel's latest sale, so a sale
 * is a parcel and a day, whichever roll first shows it. Before the first roll of 2007 only the last
 * of a parcel's sales is left.
 */

/** What one roll says of a parcel's latest sale. `value`: land and building, in dollars. */
export interface RollSale {
  roll: number;
  parcel: string;
  day: IsoDay | null;
  /** The roll's use code: SRES, MRES, COMO, IND, ... */
  use: string;
  value: number;
}

export interface Sale {
  /** The land lot. */
  lot: string;
  parcel: string;
  day: IsoDay;
  /** The use on the roll of the next year, else on the first roll that shows the sale. */
  use: string;
  /** On the roll of the next year, when that roll shows this sale; from 2007 on. */
  value: number | null;
  /** false: the sale did not move the value, so probably not one at market. */
  moved: boolean | null;
  /** Before 2007, when only a lot's latest sale is known. */
  undercounted: boolean;
}

export interface HomeSales {
  year: number;
  sales: number;
  valued: number;
  middleValue: number;
}

/** The committed sales, which by-lot.ts and by-year.ts read. */
export const SALES_FOLDER = 'replay/data/sales';

const FIRST_DAY = '2007';
/** The sales of a later year have no roll to value them yet. */
const LAST_HOME_YEAR = 2024;
/** A parcel worth less says little of the year's growth. */
const GROWTH_ABOVE = 50_000;
/** How near the year's growth a value's ratio is when nothing but the year moved it. */
const NEAR_GROWTH = 0.0015;

/** Each parcel's rows by roll, in the rolls' order. */
function byParcel(rows: RollSale[]): Map<string, Map<number, RollSale>> {
  const parcels = new Map<string, Map<number, RollSale>>();
  for (const row of [...rows].sort((a, b) => a.roll - b.roll)) {
    let rolls = parcels.get(row.parcel);
    if (!rolls) parcels.set(row.parcel, (rolls = new Map()));
    rolls.set(row.roll, row);
  }
  return parcels;
}

function growthOf(parcels: Map<string, Map<number, RollSale>>): Map<number, number> {
  const counts = new Map<number, Map<number, number>>();
  for (const rolls of parcels.values()) {
    for (const [year, row] of rolls) {
      const before = rolls.get(year - 1);
      if (!before || before.day !== row.day) continue;
      if (row.value <= GROWTH_ABOVE || before.value <= GROWTH_ABOVE) continue;
      const ratio = Math.round((row.value / before.value) * 1e4) / 1e4;
      let ratios = counts.get(year);
      if (!ratios) counts.set(year, (ratios = new Map()));
      ratios.set(ratio, (ratios.get(ratio) ?? 0) + 1);
    }
  }
  return new Map(
    [...counts]
      .sort(([a], [b]) => a - b)
      .map(([year, ratios]) => [
        year,
        [...ratios].reduce((best, next) => (next[1] > best[1] ? next : best))[0]
      ])
  );
}

/** The factor by which most unsold parcels' values grew from the roll before, by roll. */
export function yearlyGrowth(rows: RollSale[]): Map<number, number> {
  return growthOf(byParcel(rows));
}

export function salesOf(rows: RollSale[], landLotOf: Map<string, string>): Sale[] {
  const parcels = byParcel(rows);
  const growth = growthOf(parcels);
  const sales: Sale[] = [];
  for (const [parcel, rolls] of parcels) {
    const first = new Map<IsoDay, RollSale>();
    for (const row of rolls.values()) {
      if (row.day !== null && !first.has(row.day)) first.set(row.day, row);
    }
    for (const [day, shown] of first) {
      const undercounted = day < FIRST_DAY;
      const nextYear = Number(day.slice(0, 4)) + 1;
      const next = rolls.get(nextYear);
      const valuing = !undercounted && next?.day === day && next.value > 0 ? next : null;
      const before = rolls.get(nextYear - 1)?.value;
      let moved: boolean | null = null;
      if (valuing && before) {
        const grown = growth.get(nextYear);
        const onlyGrown =
          grown !== undefined && Math.abs(valuing.value / before - grown) <= NEAR_GROWTH;
        moved = !(onlyGrown || valuing.value === before);
      }
      sales.push({
        lot: landLotOf.get(parcel) ?? parcel,
        parcel,
        day,
        // Whether or not the next roll still shows the sale.
        use: (next ?? shown).use,
        value: valuing?.value ?? null,
        moved,
        undercounted
      });
    }
  }
  return sales;
}

/** The middle of these, or the mean of the middle two, in whole dollars. */
function middleOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return Math.round(sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2);
}

/** Homes only (SRES), 2007 to 2024, without sales that did not move the value. */
export function homeSales(sales: Sale[]): HomeSales[] {
  const homes = sales.filter((s) => {
    const year = Number(s.day.slice(0, 4));
    return s.use === 'SRES' && s.moved !== false && !s.undercounted && year <= LAST_HOME_YEAR;
  });
  return [...Map.groupBy(homes, (s) => Number(s.day.slice(0, 4)))]
    .sort(([a], [b]) => a - b)
    .map(([year, held]) => {
      const values = held.flatMap((s) => (s.value === null ? [] : [s.value]));
      return { year, sales: held.length, valued: values.length, middleValue: middleOf(values) };
    });
}
