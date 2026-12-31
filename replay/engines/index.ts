/**
 * The engines that test the score, by name. Each reads the record itself.
 *
 * The ids of things and projects hold the real years of their filing (`case:YYYY`,
 * `permit:YYYYMM`), also in a start moved to other years: an id is opaque, and no engine may read
 * a date from one.
 */

import { resolve } from 'node:path';
import { WINDOW } from '../lib/days';
import type { CityState, Laws, Market, ReplayedHistory } from '../lib/form';
import { theRecord } from '../record/sites';
import { averageYear } from './average-year';
import { independent } from './independent';
import type { AskedData, ListedEngine } from './listed';
import { shuffledYears } from './moved-years';
import { recordEngine } from './record';

export type { AskedData, ListedEngine, Reads } from './listed';

/** What an engine that reads neither is run with: a city with nothing in it. */
export const NO_START: CityState = {
  day: WINDOW.from,
  rollYear: 0,
  lots: [],
  underWay: [],
  jobsUnderWay: [],
  office: { day: WINDOW.from, smallSqft: 0, largeSqft: 0, lostSqft: 0, approved: [] },
  counts: {
    buildingsUnderWay: 0,
    notIssued: 0,
    carriedBack: 0,
    carriedBackHomes: 0,
    fromPlanning: 0,
    noSize: 0,
    quiet: 0,
    lotsNotOnRoll: 0,
    floor: { recorded: 0, carriedBack: 0, none: 0, plans: 0, jobs: 0, lotsByShape: 0 }
  }
};

export const NO_MARKET: Market = {
  month() {
    throw new Error('this engine is given no market');
  }
};

export const NO_LAWS: Laws = {
  officeLaw() {
    throw new Error('this engine is given no law');
  }
};

const from = (make: (record: ReplayedHistory) => ListedEngine) => async (): Promise<ListedEngine> =>
  make(theRecord(resolve(import.meta.dirname, '../..')).history);

/**
 * Today's engine, whose code and data are read only when it is asked for; `cases` as to whether it
 * is given the Planning cases that have no building yet.
 */
const today =
  (cases: boolean) =>
  async (data: AskedData = {}): Promise<ListedEngine> => {
    const { sourceOf, todayEngine } = await import('../today/engine');
    return todayEngine(sourceOf(data), { cases });
  };

export const ENGINES: Record<string, (data?: AskedData) => Promise<ListedEngine>> = {
  record: from(recordEngine),
  'shuffled-years': from(shuffledYears),
  independent: from(independent),
  'average-year': from(averageYear),
  today: today(true),
  'today-without-cases': today(false)
};
