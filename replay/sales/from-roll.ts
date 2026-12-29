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
  /** The roll's property class code: D, Z, A15, VA15, ... */
  propertyClass: string;
  /** The roll's number of units: a new unit's is often 0, a co-operative's its building's. */
  homes: number;
  value: number;
}

export interface Sale {
  /** The land lot. */
  lot: string;
  parcel: string;
  day: IsoDay;
  /** The roll's use code for what was sold (see useSold). */
  use: string;
  /** On the roll of the next year, when that roll shows this sale; from 2007 on. */
  value: number | null;
  /** false: the sale did not move the value, so probably not one at market. */
  moved: boolean | null;
  /** Before 2007, when only a lot's latest sale is known. */
  undercounted: boolean;
  /** The parcels of its land lot sold on that day, this one among them. */
  soldTogether: number;
}

export interface HomeSales {
  year: number;
  sales: number;
  valued: number;
  /** null when no sale of the year has a value. */
  middleValue: number | null;
}

/** The committed sales, which by-lot.ts and by-year.ts read. */
export const SALES_FOLDER = 'replay/data/sales';

const FIRST_DAY = '2007';
/** The sales of a later year have no roll to value them yet. */
const LAST_HOME_YEAR = 2024;
/**
 * So many parcels of a land lot sold on one day are a building or a block of units changing hands,
 * not homes sold one by one. Chosen on the rolls of 2007 to 2025, read 2026-12-28, from the lots
 * and days of 10 to 60 parcels with homes. Under 20 there are new buildings closing many units on a
 * day, among 10 or more days of sales on the lot within 90 days (0854011: 18 units, 11 days). At 20
 * and over none has more than 4 such days, and most have 1, with values in proportion to floor
 * area. 0330027 had 24 on 17 December 2020, left out, then 11 and 9, which stay in. 0688042 had 133
 * on 25 October 2019, left out, then 12 on 28 October and 15 on 31 October, which stay in, very
 * likely one transaction with them. The roll names no buyer: this is evidence, not proof.
 */
const SOLD_AS_A_WHOLE = 20;
/** A parcel worth less says little of the year's growth. */
const GROWTH_ABOVE = 50_000;
/** How near the year's growth a value's ratio is when nothing but the year moved it. */
const NEAR_GROWTH = 0.0015;

/*
 * The roll's class codes, as the City's dataset wv5m-vpq2 on data.sf.gov defines them
 * (property_class_code_definition, read 2026-12-28). Its use code is SRES for the home condominiums
 * and MRES for A, A5, A15 and CO.
 */

/**
 * Homes owned one by one: Z Condominium, ZBM Condominium BMR, ZEU Condominium Economic Unit, LZ
 * Live/Work Condominium, LZBM Live/Work Condominium BMR, THBM Town House BMR. Condominiums for
 * trade (BZ, CZ, GZ, IZ, OZ, PZ) are not here.
 */
const HOME_UNIT = new Set(['Z', 'ZBM', 'ZEU', 'LZ', 'LZBM', 'THBM']);
/** A Apartment 4 units or less, A5 Apartment 5 to 14 Units, A15 Apartment 15 Units or more. */
const APARTMENTS = new Set(['A', 'A5', 'A15']);
/**
 * Those and the rest a new unit is found under before it is classed: AC Apartment & Commercial
 * Store, V Vacant Lot, VA15 Vacant land, residential 15+ units, X Misc.
 */
const NOT_YET_CLASSED = new Set([...APARTMENTS, 'AC', 'V', 'VA15', 'X']);
/**
 * A lot of so many parcels has been divided into units. Measured on the sales of 2007 to 2024 of
 * apartment-class parcels of at most 1 home that no roll calls a condominium: 247 are on lots of 27
 * parcels or more, 4 on lots of 2 to 9, 143 on lots of 1. Any number from 2 to 27 changes the
 * 18-year count of homes sold by 3 or fewer.
 */
const DIVIDED_LOT = 5;
/**
 * CO, Coop Units Unsegregated: a co-operative apartment on its own parcel, one home, though its use
 * is MRES (COS, Coop Units Segregated, is SRES already). Tenancy in common is left as the roll has
 * it: TIC (TIC Bldg 4 units or less), TIA (TI Apartment), TIF (TI Flats & Duplex) and TI15 are whole
 * buildings, one parcel a lot and several homes.
 */
const COOPERATIVE = 'CO';

/**
 * What was sold, from the roll that shows the sale: the next year's if it does, else the first that
 * does. (The next year's may show none of a new unit's sale and still describe the whole building:
 * MRES, A15.) A unit is a home whatever that roll calls it before it is classed: where a roll calls
 * the parcel a home condominium, or, for the units no roll ever does, where it is classed as
 * apartments on a divided land lot. A condominium for trade keeps its use. Neither a whole building
 * nor the ground under one is a unit: a parcel of more than one home, or alone on its land lot.
 * A co-operative apartment is a home, however many homes the roll gives it.
 */
function useSold(shown: RollSale, rolls: RollSale[], parcelsOnLot: number): string {
  if (parcelsOnLot < 2) return shown.use;
  if (shown.propertyClass === COOPERATIVE) return 'SRES';
  if (shown.homes > 1) return shown.use;
  const unit =
    NOT_YET_CLASSED.has(shown.propertyClass) &&
    rolls.some((r) => r.use === 'SRES' && HOME_UNIT.has(r.propertyClass));
  const dividedApartments = APARTMENTS.has(shown.propertyClass) && parcelsOnLot >= DIVIDED_LOT;
  return unit || dividedApartments ? 'SRES' : shown.use;
}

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
  const parcelsOn = new Map<string, number>();
  for (const lot of landLotOf.values()) parcelsOn.set(lot, (parcelsOn.get(lot) ?? 0) + 1);
  const sales: Sale[] = [];
  for (const [parcel, rolls] of parcels) {
    const first = new Map<IsoDay, RollSale>();
    for (const row of rolls.values()) {
      if (row.day !== null && !first.has(row.day)) first.set(row.day, row);
    }
    for (const [day, firstShown] of first) {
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
      const lot = landLotOf.get(parcel) ?? parcel;
      const shown = next?.day === day ? next : firstShown;
      sales.push({
        lot,
        parcel,
        day,
        use: useSold(shown, [...rolls.values()], parcelsOn.get(lot) ?? 1),
        value: valuing?.value ?? null,
        moved,
        undercounted,
        soldTogether: 1
      });
    }
  }
  const together = new Map<string, number>();
  const groupOf = (s: Sale) => `${s.lot} ${s.day}`;
  for (const sale of sales) together.set(groupOf(sale), (together.get(groupOf(sale)) ?? 0) + 1);
  for (const sale of sales) sale.soldTogether = together.get(groupOf(sale))!;
  return sales;
}

/** The middle of these, or the mean of the middle two, in whole dollars. */
function middleOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return Math.round(sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2);
}

/**
 * Homes only (SRES) sold one by one, 2007 to 2024, without sales that did not move the value.
 */
export function homeSales(sales: Sale[]): HomeSales[] {
  const homes = sales.filter((s) => {
    const year = Number(s.day.slice(0, 4));
    if (s.use !== 'SRES' || s.soldTogether >= SOLD_AS_A_WHOLE) return false;
    return s.moved !== false && !s.undercounted && year <= LAST_HOME_YEAR;
  });
  return [...Map.groupBy(homes, (s) => Number(s.day.slice(0, 4)))]
    .sort(([a], [b]) => a - b)
    .map(([year, held]) => {
      const values = held.flatMap((s) => (s.value === null ? [] : [s.value]));
      return { year, sales: held.length, valued: values.length, middleValue: middleOf(values) };
    });
}
