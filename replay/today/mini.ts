/** What the specs of this folder start from: the fixture city, and starts written by hand on it. */

import { resolve } from 'node:path';
import type { DataSource } from '../../scripts/lib/engine-runner';
import { openWorlds } from '../../scripts/record-check';
import type {
  Conditions,
  EngineLot,
  EngineState,
  Known,
  Market,
  Sourced,
  Thing,
  UnderWay
} from '../lib/form';
import { NO_START } from '../engines';
import { recordsOf } from './engine';

export const FIXTURE: DataSource = {
  dir: resolve(import.meta.dirname, '../../e2e/fixtures/data/fixture-0')
};

export async function miniCity() {
  const { ds } = await openWorlds(FIXTURE);
  return { ds, today: ds.loaded.fzp, records: await recordsOf(FIXTURE, ds) };
}

const known = <T>(value: T | null): Sourced<T> | null =>
  value === null ? null : { value, from: 'recorded' };

interface LotValues {
  use: NonNullable<EngineLot['use']>['value'] | null;
  homes: number | null;
  stories: number | null;
  floorAreaSqft: number | null;
  yearBuilt: number | null;
  lotAreaSqft: number | null;
}

/** An old house of two homes, but for what is given. */
export function lotOf(lot: string, given: Partial<LotValues> = {}): EngineLot {
  const v = {
    use: 'housing' as const,
    homes: 2,
    stories: 2,
    floorAreaSqft: 2000,
    yearBuilt: 1910,
    lotAreaSqft: 2500,
    ...given
  };
  return {
    lot,
    centre: null,
    use: known(v.use),
    homes: known(v.homes),
    stories: known(v.stories),
    floorAreaSqft: known(v.floorAreaSqft),
    floorUse: null,
    floor: null,
    yearBuilt: known(v.yearBuilt),
    lotAreaSqft: known(v.lotAreaSqft),
    heightLimitFt: null,
    zoning: null,
    lastSale: null
  };
}

export const emptyLot = (lot: string): EngineLot =>
  lotOf(lot, {
    use: 'vacant-or-parking',
    homes: 0,
    stories: null,
    floorAreaSqft: 0,
    yearBuilt: null
  });

export const startOf = (lots: EngineLot[], underWay: UnderWay[] = []): EngineState => ({
  ...NO_START,
  rollYear: 2007,
  lots,
  underWay
});

export function thingOf(
  kind: Thing['kind'],
  id: string,
  lots: string[],
  events: Partial<Record<Thing['events'][number]['name'], string>>,
  figures: Partial<Record<Thing['figures'][number]['name'], number>> = {}
): Thing {
  return {
    id,
    kind,
    lots,
    events: Object.entries(events).map(([name, when]) => ({
      name,
      when,
      also: []
    })) as Thing['events'],
    figures: Object.entries(figures).map(([name, value]) => ({
      name,
      value,
      when: null
    })) as Thing['figures'],
    site: null
  };
}

/** `sizes` as the start has them: the homes of each building named. */
export const underWayOf = (
  id: string,
  things: Thing[],
  sizes: Record<string, number | null> = {}
): UnderWay => ({
  project: { id, things },
  quiet: false,
  sizes: Object.entries(sizes).map(([building, homes]) => ({
    building,
    homes: known(homes),
    floor: null
  })),
  plan: null
});

const figure = (value: number): Known => ({ value, period: '2005', mark: 'recorded' });

/** Conditions of a month with nothing known in them but a cost index and a home price. */
export const conditionsOf = (at: string, cost: number, price: number): Conditions => ({
  at,
  askingRent: null,
  tenantsRent: null,
  homePriceCounty: figure(price),
  homePriceMetro: null,
  tenYearRate: null,
  inflation: null,
  constructionCost: figure(cost),
  jobs: null,
  householdIncome: null,
  officeVacancy: null,
  officeRent: null,
  cityJobs: {
    office: null,
    retail: null,
    hotel: null,
    industrial: null,
    medical: null,
    institutional: null,
    government: null,
    unplaced: null
  },
  homesVacant: null,
  homesForRent: null,
  rentalVacancyMetro: null,
  homeSales: null,
  homeSaleValue: null,
  hotelOccupancy: null,
  hotelRate: null,
  shopVacancy: null,
  counties: {}
});

export const steadyMarket: Market = { month: (at) => conditionsOf(at, 90, 70) };
