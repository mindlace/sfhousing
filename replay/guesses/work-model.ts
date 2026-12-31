/** A guess of the work space authorised: each year from the year before and the empty offices. */

import { yearOf } from '../lib/days';
import type { Conditions, Market, Month, Reading } from '../lib/form';
import { pick, seeded } from '../lib/random';
import { irregularityOf } from '../measures/irregularity';
import type { Runs } from '../score/score';
import {
  fitPace,
  januaries,
  SERIES_CELLS,
  steadiness,
  yearsRead,
  type PaceFit,
  type Point
} from './pace-model';
import { cellSetter } from './years';

const LINE = 'work/authorised-all';
const IRREGULARITY = 'work/irregular-all-authorised';

/** Added to a run's seed, so that its draws are not those of the pace of homes. */
const OWN_DRAWS = 1_000_000;

/**
 * The square root of a year's square feet from last year's and the office vacancy its January sees,
 * in points.
 */
export interface WorkFit {
  line: typeof LINE;
  constant: number;
  lastYear: number;
  officeVacancy: number;
  /** What the fit misses of each year fitted, in year order, in square roots. */
  errors: number[];
}

/** The pace model's fit takes any condition of the market; here it was given the vacancy. */
const ofVacancy = ({ constant, lastYear, priceChange, errors }: PaceFit): WorkFit => ({
  line: LINE,
  constant,
  lastYear,
  officeVacancy: priceChange,
  errors
});

const pointsOf = (readings: Reading[]): Point[] =>
  readings.flatMap(({ line, cell, value }) =>
    line === LINE && value !== null ? { year: Number(cell), value } : []
  );

/** The years guessed, those the record has, and the vacancy a January sees for all of them. */
function given(record: Reading[], market: Market, first: Month, years: number) {
  const start = yearOf(first);
  const targets = Array.from({ length: years }, (_, i) => start + i);
  const points = pointsOf(record);
  const { from, until } = yearsRead(points, start, start + years - 1);
  // The market starts a January before the first year fitted or guessed, which only a change needs.
  const vacancyOf = (c: Conditions) => c.officeVacancy;
  const vacancy = januaries(market, from, until, 'office vacancy', vacancyOf, from + 1);
  return { targets, points, vacancy };
}

/**
 * The model's terms, and those fitted again with each five years left out. `first`, `years` and
 * `market` as for `workModelCells`.
 */
export function workModelTerms(
  record: Reading[],
  market: Market,
  first: Month,
  years: number
): { fit: WorkFit; without: WorkFit[] } {
  const { points, vacancy } = given(record, market, first, years);
  return {
    fit: ofVacancy(fitPace(points, vacancy, LINE)),
    without: steadiness(points, vacancy, LINE).map(ofVacancy)
  };
}

/**
 * Cells of all work space authorised by year, and of the two measures of its irregularity that need
 * no sizes. Fitted on `record`, and run on from `before`, the readings of the year before `first`.
 * A run draws the error of one past year for each of its years. `market` is one not yet asked,
 * starting where `paceModelGuess` has it start.
 */
export function workModelCells(o: {
  record: Reading[];
  before: Reading[];
  market: Market;
  first: Month;
  years: number;
  seeds: number[];
}): Runs['cells'] {
  const { targets, points, vacancy } = given(o.record, o.market, o.first, o.years);
  const eve = targets[0] - 1;
  const from = pointsOf(o.before).find((p) => p.year === eve);
  if (!from) throw new Error(`no work space of ${eve} to start from`);
  const terms = ofVacancy(fitPace(points, vacancy, LINE));

  const cells: Runs['cells'] = new Map();
  const set = cellSetter(cells, o.seeds.length);
  o.seeds.forEach((seed, run) => {
    const draw = seeded(seed + OWN_DRAWS);
    let last = from.value;
    const values = targets.map((year) => {
      const root =
        terms.constant +
        terms.lastYear * Math.sqrt(last) +
        terms.officeVacancy * vacancy.get(year)! +
        pick(terms.errors, draw);
      last = Math.max(0, root) ** 2;
      set(LINE, String(year), run, last);
      return last;
    });
    const read = irregularityOf(values, 0);
    for (const [cell, key] of SERIES_CELLS) set(IRREGULARITY, cell, run, read[key]);
  });
  return cells;
}
