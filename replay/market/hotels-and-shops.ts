import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SeriesPoint } from './series';

/**
 * The city's hotel occupancy, hotel rate and shop vacancy for the years the Downtown Plan reports
 * print them, read by hand. Where two publishers' figures meet, the odd one out is moved to the
 * level of the other: the 2012 report's hotel figures, and the shops' years before 2009.
 */

export const HOTELS_PATH = 'replay/hand/hotels-and-shops.json';

export interface ShortReading {
  year: number;
  /** Percent; dollars of the day a night; percent. */
  measure: 'hotel-occupancy' | 'hotel-rate' | 'shop-vacancy';
  value: number;
  /** The second reading. */
  second: number;
  /** Who published it. */
  series: string;
  source: 'replay-downtown-plan';
  file: string;
  page: string;
  note?: string;
}

export type ShortPoint = Omit<SeriesPoint, 'series'> & { series: ShortReading['measure'] };

export function readHotelsAndShops(repoRoot: string): ShortReading[] {
  return JSON.parse(readFileSync(join(repoRoot, HOTELS_PATH), 'utf8')) as ShortReading[];
}

/** The year the reports print both CoStar's and Terranomics' shop vacancy. */
const SHOPS_JOIN_YEAR = 2009;
/** The publisher of the 2012 report's hotel figures, which stand apart from the other reports'. */
const HOTELS_ASIDE = 'Cushman & Wakefield';

/** A year once: two readings of it are a fault. */
function byYear(readings: ShortReading[]): Map<number, ShortReading> {
  const years = new Map<number, ShortReading>();
  for (const reading of readings) {
    if (years.has(reading.year)) {
      throw new Error(`${reading.measure}: two values of ${reading.year}`);
    }
    years.set(reading.year, reading);
  }
  return years;
}

function pointOf(
  reading: ShortReading,
  value: number,
  mark: ShortPoint['mark'],
  note = reading.note
): ShortPoint {
  return {
    series: reading.measure,
    period: String(reading.year),
    value,
    mark,
    source: reading.source,
    ...(note && { note })
  };
}

/**
 * The hotel years of the other reports as printed; a year only the 2012 report has, moved by the
 * years both have: the rate by the geometric mean of the ratios, occupancy by the mean gap.
 */
function hotelPoints(
  readings: ShortReading[],
  measure: 'hotel-occupancy' | 'hotel-rate'
): ShortPoint[] {
  const held = readings.filter((r) => r.measure === measure);
  const main = byYear(held.filter((r) => r.series !== HOTELS_ASIDE));
  const aside = byYear(held.filter((r) => r.series === HOTELS_ASIDE));
  const shared = [...aside.keys()].filter((year) => main.has(year));
  const mean = (of: (main: number, aside: number) => number) =>
    shared.reduce((sum, year) => sum + of(main.get(year)!.value, aside.get(year)!.value), 0) /
    shared.length;
  const rate = measure === 'hotel-rate';
  const by = rate
    ? Math.exp(mean((to, from) => Math.log(to / from)))
    : mean((to, from) => to - from);
  const moved = [...aside.values()]
    .filter((reading) => !main.has(reading.year))
    .map((reading) => {
      if (!shared.length) throw new Error(`${measure}: ${HOTELS_ASIDE} shares no year`);
      const how = rate ? `times ${by.toFixed(3)}` : `plus ${by.toFixed(1)}`;
      return pointOf(
        reading,
        rate ? reading.value * by : reading.value + by,
        'extended',
        `${reading.series}; ${how}, joined on ${shared.join(' and ')}`
      );
    });
  return [...[...main.values()].map((r) => pointOf(r, r.value, 'recorded')), ...moved];
}

/**
 * Shop vacancy before 2009 is CoStar's and NAIBT's, moved by Terranomics' gap over CoStar in 2009.
 * Cushman & Wakefield's name is on the reports from 2013, and the 2013 figure is the one the 2013
 * report gives from Terranomics, so nothing is moved there.
 */
function shopPoints(readings: ShortReading[]): ShortPoint[] {
  const held = readings.filter((r) => r.measure === 'shop-vacancy');
  const joinOf = (series: string): number => {
    const found = held.find((r) => r.year === SHOPS_JOIN_YEAR && r.series === series);
    if (!found) throw new Error(`shop-vacancy: no ${SHOPS_JOIN_YEAR} from ${series}`);
    return found.value;
  };
  const gap = joinOf('Terranomics') - joinOf('CoStar');
  // CoStar's 2009 only measures the gap.
  const years = byYear(held.filter((r) => !(r.year === SHOPS_JOIN_YEAR && r.series === 'CoStar')));
  return [...years.values()].map((reading) => {
    if (reading.year < SHOPS_JOIN_YEAR) {
      const note =
        `${reading.series}; plus ${gap.toFixed(1)}, the gap of Terranomics and CoStar in ` +
        `${SHOPS_JOIN_YEAR}${reading.series === 'NAIBT' ? ', given to NAIBT too' : ''}`;
      return pointOf(reading, reading.value + gap, 'extended', note);
    }
    const note =
      reading.year === 2013
        ? `the source changes here, from Terranomics to ${reading.series}; not moved`
        : reading.note;
    return pointOf(reading, reading.value, 'recorded', note);
  });
}

/** Every year once a measure. */
export function shortPoints(readings: ShortReading[]): ShortPoint[] {
  return [
    hotelPoints(readings, 'hotel-occupancy'),
    hotelPoints(readings, 'hotel-rate'),
    shopPoints(readings)
  ].flatMap((points) => points.sort((a, b) => Number(a.period) - Number(b.period)));
}
