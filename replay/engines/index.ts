/**
 * The engines that test the score, by name. Each reads the record itself.
 *
 * The ids of things and projects hold the real years of their filing (`case:YYYY`,
 * `permit:YYYYMM`), also in a start moved to other years: an id is opaque, and no engine may read
 * a date from one.
 */

import { resolve } from 'node:path';
import { WINDOW } from '../lib/days';
import type { CityState, Engine, Market, ReplayedHistory } from '../lib/form';
import { theRecord } from '../record/sites';
import { averageYear } from './average-year';
import { independent } from './independent';
import { shuffledYears } from './moved-years';
import { recordEngine } from './record';

/** What an engine reads of what it is given. */
export interface Reads {
  /** Of the start state: nothing, the day it is of, or the city in it. */
  start: 'nothing' | 'day' | 'city';
  /** What of the market, in plain words; null for none of it. */
  market: string | null;
}

export interface ListedEngine extends Engine {
  reads: Reads;
  /** Set by an engine whose history is of the record's own years whatever the start's day. */
  ownYearsOnly?: boolean;
}

/** What an engine that reads neither is run with: a city with nothing in it. */
export const NO_START: CityState = {
  day: WINDOW.from,
  rollYear: 0,
  lots: [],
  underWay: [],
  counts: {
    buildingsUnderWay: 0,
    notIssued: 0,
    carriedBack: 0,
    carriedBackHomes: 0,
    fromPlanning: 0,
    noSize: 0,
    quiet: 0,
    lotsNotOnRoll: 0
  }
};

export const NO_MARKET: Market = {
  month() {
    throw new Error('this engine is given no market');
  }
};

const from = (make: (record: ReplayedHistory) => ListedEngine) => async (): Promise<ListedEngine> =>
  make(theRecord(resolve(import.meta.dirname, '../..')).history);

export const ENGINES: Record<string, () => Promise<ListedEngine>> = {
  record: from(recordEngine),
  'shuffled-years': from(shuffledYears),
  independent: from(independent),
  'average-year': from(averageYear)
};
