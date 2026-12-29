import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { refuseDuringRun } from '../lib/during-run';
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

const HOTEL_PUBLISHERS = [
  'San Francisco Planning, Downtown Plan report',
  'San Francisco Convention & Visitors Bureau',
  'Cushman & Wakefield',
  'San Francisco Center for Economic Development',
  'San Francisco Office of the Controller'
];
/** Who may have published each measure; a misspelled one would pass for another series. */
const PUBLISHERS: Record<ShortReading['measure'], string[]> = {
  'hotel-occupancy': HOTEL_PUBLISHERS,
  'hotel-rate': HOTEL_PUBLISHERS,
  'shop-vacancy': ['CoStar', 'Terranomics', 'Cushman & Wakefield']
};

export function readHotelsAndShops(repoRoot: string): ShortReading[] {
  refuseDuringRun(HOTELS_PATH);
  const rows = JSON.parse(readFileSync(join(repoRoot, HOTELS_PATH), 'utf8')) as ShortReading[];
  rows.forEach((row, i) => {
    const unknown = (key: 'measure' | 'series') =>
      new Error(`${HOTELS_PATH} row ${i + 1} (${row.year}): unknown ${key} '${row[key]}'`);
    if (!Object.hasOwn(PUBLISHERS, row.measure)) throw unknown('measure');
    if (!PUBLISHERS[row.measure].includes(row.series)) throw unknown('series');
  });
  return rows;
}

/** The year the reports print both CoStar's and Terranomics' shop vacancy. */
const SHOPS_JOIN_YEAR = 2009;
/** Shop vacancy is Cushman & Wakefield's from this year, Terranomics' before. */
const SHOPS_SOURCE_CHANGE_YEAR = 2013;
/**
 * The publisher of the 2012 report's hotel figures, which stand apart from the other reports'.
 * The 2013 report puts 2013's under this name too, but its level is the city's, not the wider
 * area's: the hand file takes 2013 from the 2015 report, so it stays in the main series.
 */
const HOTELS_ASIDE = 'Cushman & Wakefield';
/** The years every measure must have; a later reading may go past the last. */
const FIRST_YEAR = 2007;
const LAST_YEAR = 2018;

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
        `${reading.series}, of San Francisco and San Mateo together by its level; ` +
          `${how}, joined on ${shared.join(' and ')}`
      );
    });
  return [...[...main.values()].map((r) => pointOf(r, r.value, 'recorded')), ...moved];
}

/**
 * Shop vacancy before 2009 is CoStar's, moved by Terranomics' gap over CoStar in 2009.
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
        `${SHOPS_JOIN_YEAR}`;
      return pointOf(reading, reading.value + gap, 'extended', note);
    }
    const note =
      reading.year === SHOPS_SOURCE_CHANGE_YEAR
        ? `the source changes here, from Terranomics to ${reading.series}; not moved`
        : reading.note;
    return pointOf(reading, reading.value, 'recorded', note);
  });
}

/** Throws, naming the first year of the range a measure has no point for. */
function everyYear(points: ShortPoint[], measure: ShortReading['measure']): ShortPoint[] {
  const held = new Set(points.map((point) => Number(point.period)));
  for (let year = FIRST_YEAR; year <= Math.max(LAST_YEAR, ...held); year++) {
    if (!held.has(year)) throw new Error(`${measure}: no ${year}`);
  }
  return points.sort((a, b) => Number(a.period) - Number(b.period));
}

/** Every year from 2007 to at least 2018 once a measure. */
export function shortPoints(readings: ShortReading[]): ShortPoint[] {
  return [
    ...everyYear(hotelPoints(readings, 'hotel-occupancy'), 'hotel-occupancy'),
    ...everyYear(hotelPoints(readings, 'hotel-rate'), 'hotel-rate'),
    ...everyYear(shopPoints(readings), 'shop-vacancy')
  ];
}
