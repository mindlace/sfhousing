import { monthAt, yearOf } from '../lib/days';
import type { Conditions, Known, Market, Month } from '../lib/form';
import { OTHER_COUNTIES, type SeriesId, type SeriesPoint } from './series';
import { JOB_GROUPS, type JobGroup } from './space';

/**
 * The recorded market as an engine sees it: each month, of each series, the period that ends last
 * among those over before that month, the finer of two that end together.
 *
 * The rents, household income, a home's sale value and a hotel's rate are in 2025 dollars. Index
 * conditions are made real and scaled so that the mean of 2025 is 100; the construction cost is
 * already real and is only scaled. Jobs, the counties' too, are in thousands.
 *
 * Sales, hotels and shops stop before the replay does. Each of their figures is shown for a year
 * and then no more, so that none stands for a year nothing is known of.
 *
 * Four things in a month's figures come from later periods: the 2025 base; in the construction
 * cost the factor that joins the years before the cost index to its first year (series.ts); the
 * moves that join older office and shop figures to a newer series (office.ts, hotels-and-shops.ts);
 * and a year's count of sales, which comes from every later roll (sales/from-roll.ts). The moves
 * set a level, and touch the change only where two series meet. The count of a late year grows as
 * rolls are added: 2024 has only one roll after it and may be short by up to a fifth.
 */

/** A dollar or index of a period is turned into one of 2025 prices. */
const BASE_YEAR = 2025;

/** 0 for a year, 1 for a quarter, 2 for a month: the higher is the finer. */
function fineness(period: string): number {
  if (period.length === 4) return 0;
  return period[5] === 'Q' ? 1 : 2;
}

/** The last month of a period. */
function endOf(period: string): Month {
  const kind = fineness(period);
  if (kind === 2) return period;
  const month = kind === 0 ? 12 : Number(period[6]) * 3;
  return `${period.slice(0, 4)}-${String(month).padStart(2, '0')}`;
}

/** The first month that may see a period. */
export function firstSeen(period: string): Month {
  return monthAt(endOf(period), 1);
}

interface Entry {
  seen: Month;
  known: Known;
}

/** A figure is handed out every month until the next is seen: frozen, no engine can change it. */
const entry = (period: string, value: number, mark: Known['mark']): Entry => ({
  seen: firstSeen(period),
  known: Object.freeze({ value, period, mark })
});

/** The months a figure of a short series is shown: until the next year's would be. */
const SHORT = 12;

/**
 * One condition's figures as they come to be seen; `at` takes months in order. A figure is shown
 * until the next one, or for `shown` months when given.
 */
function feed(entries: Entry[], shown?: number): (at: Month) => Known | null {
  let next = 0;
  return (at) => {
    while (next < entries.length && entries[next].seen <= at) next++;
    if (next === 0) return null;
    const { seen, known } = entries[next - 1];
    return shown === undefined || at < monthAt(seen, shown) ? known : null;
  };
}

/** Periods in the order they come to be seen, the finer of two that end together last. */
const inOrderSeen = (points: SeriesPoint[]): SeriesPoint[] =>
  [...points].sort((a, b) => {
    const [x, y] = [endOf(a.period), endOf(b.period)];
    return x === y ? fineness(a.period) - fineness(b.period) : x < y ? -1 : 1;
  });

const entriesOf = (points: SeriesPoint[], value: (p: SeriesPoint) => number): Entry[] =>
  inOrderSeen(points).map((p) => entry(p.period, value(p), p.mark));

/** What a period's dollars are multiplied by to be 2025's. */
function deflator(prices: SeriesPoint[]): (period: string) => number {
  const years = new Map(prices.filter((p) => !fineness(p.period)).map((p) => [p.period, p.value]));
  const months = inOrderSeen(prices.filter((p) => fineness(p.period) === 2));
  const base = years.get(String(BASE_YEAR));
  if (base === undefined) throw new Error(`no consumer prices of ${BASE_YEAR}`);
  return (period) => {
    // A year has its average; a quarter or month, the last month published by its end.
    const end = endOf(period);
    const then =
      fineness(period) === 0 ? years.get(period) : months.findLast((p) => p.period <= end)?.value;
    if (then === undefined) throw new Error(`no consumer prices of ${period}`);
    return base / then;
  };
}

/** Each value made real and scaled so that the mean of 2025's finest periods is 100. */
function indexed(points: SeriesPoint[], real: (p: SeriesPoint) => number): Entry[] {
  if (points.length === 0) return [];
  const ofBase = points.filter((p) => yearOf(p.period) === BASE_YEAR);
  if (ofBase.length === 0) throw new Error(`${points[0].series}: no value of ${BASE_YEAR}`);
  const finest = Math.max(...ofBase.map((p) => fineness(p.period)));
  const values = ofBase.filter((p) => fineness(p.period) === finest).map(real);
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  return entriesOf(points, (p) => (real(p) * 100) / mean);
}

/** Consumer prices over the same period a year before, percent: by month, or by year. */
function inflation(prices: SeriesPoint[], kind: 0 | 2): Entry[] {
  const held = prices.filter((p) => fineness(p.period) === kind);
  const byPeriod = new Map(held.map((p) => [p.period, p]));
  return inOrderSeen(held).flatMap((p) => {
    const before = byPeriod.get(`${yearOf(p.period) - 1}${p.period.slice(4)}`);
    if (!before) return [];
    const value = (p.value / before.value - 1) * 100;
    const mark = p.mark === 'recorded' ? before.mark : p.mark;
    return [entry(p.period, value, mark)];
  });
}

export function recordedMarket(points: SeriesPoint[], first: Month): Market {
  const bySeries = new Map<SeriesId, SeriesPoint[]>();
  for (const p of points) {
    const held = bySeries.get(p.series);
    if (held) held.push(p);
    else bySeries.set(p.series, [p]);
  }
  const of = (id: SeriesId): SeriesPoint[] => bySeries.get(id) ?? [];
  const prices = of('prices');
  const toBase = deflator(prices);
  const dollars = (id: SeriesId, shown?: number) =>
    feed(
      entriesOf(of(id), (p) => p.value * toBase(p.period)),
      shown
    );
  const index = (id: SeriesId) => feed(indexed(of(id), (p) => p.value * toBase(p.period)));
  const asPublished = (id: SeriesId, unit = 1, shown?: number) =>
    feed(
      entriesOf(of(id), (p) => p.value / unit),
      shown
    );

  const citywide = {
    askingRent: dollars('asking-rent'),
    tenantsRent: index('tenants-rent'),
    homePriceCounty: index('home-price-county'),
    homePriceMetro: index('home-price-metro'),
    tenYearRate: asPublished('ten-year-rate'),
    constructionCost: feed(indexed(of('construction-cost'), (p) => p.value)),
    jobs: asPublished('jobs'),
    householdIncome: dollars('household-income'),
    officeVacancy: asPublished('office-vacancy'),
    officeRent: dollars('office-rent'),
    homesVacant: asPublished('homes-vacant'),
    homesForRent: asPublished('homes-for-rent'),
    rentalVacancyMetro: asPublished('rental-vacancy-metro'),
    homeSales: asPublished('home-sales', 1, SHORT),
    homeSaleValue: dollars('home-sale-value', SHORT),
    hotelOccupancy: asPublished('hotel-occupancy', 1, SHORT),
    hotelRate: dollars('hotel-rate', SHORT),
    shopVacancy: asPublished('shop-vacancy', 1, SHORT)
  };
  const cityJobs = JOB_GROUPS.map((group) => ({
    group,
    jobs: asPublished(`city-jobs:${group}`, 1000)
  }));
  const byMonth = feed(inflation(prices, 2));
  const byYear = feed(inflation(prices, 0));
  const counties = Object.keys(OTHER_COUNTIES).map((fips) => ({
    fips,
    homesPermitted: asPublished(`homes-permitted:${fips}`),
    jobs: asPublished(`county-jobs:${fips}`, 1000),
    homePrice: index(`county-home-price:${fips}`)
  }));

  let next = first;
  return {
    month(at): Conditions {
      if (at !== next) throw new Error(`asked for ${at}, but the next month is ${next}`);
      next = monthAt(next, 1);
      return {
        at,
        askingRent: citywide.askingRent(at),
        tenantsRent: citywide.tenantsRent(at),
        homePriceCounty: citywide.homePriceCounty(at),
        homePriceMetro: citywide.homePriceMetro(at),
        tenYearRate: citywide.tenYearRate(at),
        inflation: byMonth(at) ?? byYear(at),
        constructionCost: citywide.constructionCost(at),
        jobs: citywide.jobs(at),
        householdIncome: citywide.householdIncome(at),
        officeVacancy: citywide.officeVacancy(at),
        officeRent: citywide.officeRent(at),
        cityJobs: Object.fromEntries(cityJobs.map((c) => [c.group, c.jobs(at)])) as Record<
          JobGroup,
          Known | null
        >,
        homesVacant: citywide.homesVacant(at),
        homesForRent: citywide.homesForRent(at),
        rentalVacancyMetro: citywide.rentalVacancyMetro(at),
        homeSales: citywide.homeSales(at),
        homeSaleValue: citywide.homeSaleValue(at),
        hotelOccupancy: citywide.hotelOccupancy(at),
        hotelRate: citywide.hotelRate(at),
        shopVacancy: citywide.shopVacancy(at),
        counties: Object.fromEntries(
          counties.map((c) => [
            c.fips,
            { homesPermitted: c.homesPermitted(at), jobs: c.jobs(at), homePrice: c.homePrice(at) }
          ])
        )
      };
    }
  };
}
