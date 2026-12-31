import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NO_START } from '../engines';
import { independent } from '../engines/independent';
import { officeLawOf } from '../law/office-rules';
import type { CityState, Engine, EngineState, Laws, Market, StartLot } from '../lib/form';
import { rollPages } from '../lots/roll';
import { readAskingRent } from '../market/gather';
import { readHotelsAndShops } from '../market/hotels-and-shops';
import { readOffice } from '../market/office';
import { recordedMarket } from '../market/recorded';
import { costIndexValues, readSeries, type SeriesPoint } from '../market/series';
import { datedFloor, recordFloor } from '../record/floor';
import { officeApprovals } from '../record/office';
import { readRecord } from '../record/read';
import { readSales } from '../sales/by-lot';
import { officeOpening } from '../start/office';
import { building, CONTEXT, historyOf } from '../test/make';
import { EngineFailed, runEngine, SEEDS } from './runner';

const repoRoot = resolve(import.meta.dirname, '../..');

const PRICES: SeriesPoint[] = [2003, 2004, 2025].map((year) => ({
  series: 'prices',
  period: String(year),
  value: 100,
  mark: 'recorded',
  source: 'x'
}));
const market = (): Market => recordedMarket(PRICES, '2005-01');

const lot: StartLot = {
  lot: '0001001',
  centre: null,
  outline: false,
  onRoll: true,
  use: null,
  homes: { value: 3, from: 'recorded' },
  stories: null,
  floorAreaSqft: null,
  floorUse: null,
  floor: null,
  yearBuilt: null,
  lotAreaSqft: null,
  heightLimitFt: null,
  zoning: null,
  lastSale: null
};
const start: CityState = {
  day: '2005-01-01',
  rollYear: 2007,
  lots: [lot, { ...lot, lot: '0001002', lastSale: '2003-07-30' }],
  underWay: [],
  jobsUnderWay: [],
  office: NO_START.office,
  counts: NO_START.counts
};

const record = historyOf(
  [2005, 2009, 2013, 2017].map((year) =>
    building({ homes: year - 2000, events: { authorised: `${year}-03-01` } })
  )
);

/** An engine that gives the record, after doing `with` what it is given. */
const engine = (
  act: (start: EngineState, market: Market, seed: number, laws: Laws) => void = () => {},
  history = record
): Engine => ({
  id: 'tried',
  run(start, market, _months, seed, laws) {
    act(start, market, seed, laws);
    return history;
  }
});

const ran = (of: Engine, seeds = [1, 2, 3]) =>
  runEngine({ engine: of, start, market, months: 252, seeds, context: CONTEXT });

describe('running an engine', () => {
  it('has the seeds 1 to 100', () => {
    expect([SEEDS.length, SEEDS[0], SEEDS[99]]).toEqual([100, 1, 100]);
  });

  it('gives each seed a market that starts again', () => {
    const asked: string[] = [];
    ran(engine((_, market) => asked.push(market.month('2005-01', NOTHING).at)));
    expect(asked).toEqual(['2005-01', '2005-01', '2005-01']);
  });

  it('gives the same runs for the same seed, start and market', () => {
    const first = ran(independent(record));
    expect(ran(independent(record))).toEqual(first);
    // The seeds draw differently: some cell tells the first two runs apart.
    expect([...first.cells.values()].some(([one, two]) => one !== two)).toBe(true);
  });

  it('keeps from an engine what tells which lots are retired later', () => {
    let seen: EngineState | null = null;
    ran(engine((given) => (seen = given)));
    const [given] = seen!.lots;
    expect(Object.keys(given)).not.toContain('outline');
    // A lot off the first roll, of 2007, was most often redrawn in 2005 or 2006.
    expect(Object.keys(given)).not.toContain('onRoll');
    // @ts-expect-error: the type an engine receives has no such field
    expect(given.outline).toBeUndefined();
    // @ts-expect-error: nor this one
    expect(given.onRoll).toBeUndefined();
    expect(given.homes).toEqual({ value: 3, from: 'recorded' });
    // The counts say how much is known only from later, which an engine is not to know.
    expect(Object.keys(seen!)).not.toContain('counts');
    // @ts-expect-error: nor has the type
    expect(seen!.counts).toBeUndefined();
    expect(start.lots[0]).toMatchObject({ outline: false, onRoll: true });
  });

  it('does not let one seed change the start of the next', () => {
    const change = engine((given) => {
      given.lots[0].homes!.value += 1;
    });
    expect(() => ran(change)).toThrow('tried, seed 1');
    expect(start.lots[0].homes!.value).toBe(3);
  });

  it('stops when an engine asks for a later month', () => {
    const early = engine((_, market, seed) => {
      market.month('2005-01', NOTHING);
      if (seed === 2) market.month('2007-01', NOTHING);
    });
    expect(() => ran(early)).toThrow(
      'engine tried, seed 2, last month asked for 2007-01: ' +
        'asked for 2007-01, but the next month is 2005-02'
    );
  });

  it('names no month when the engine asked for none', () => {
    const broken = engine(() => {
      throw new Error('broke');
    });
    expect(() => ran(broken)).toThrow('engine tried, seed 1: broke');
  });

  it('stops an engine that opens a sale by lot, the record or the whole market', () => {
    for (const read of [
      () => readSales(repoRoot),
      () => readRecord(repoRoot),
      () => readSeries(repoRoot),
      () => costIndexValues(repoRoot),
      () => readAskingRent(repoRoot),
      () => readOffice(repoRoot),
      () => readHotelsAndShops(repoRoot),
      () => [...rollPages(repoRoot)]
    ]) {
      expect(() => ran(engine(() => void read()))).toThrow(
        /engine tried, seed 1: .*an engine may not read this as it runs/
      );
    }
  });

  it('stops an engine that asks for the floor of the record or for what the City approved', () => {
    for (const read of [
      () => recordFloor(repoRoot),
      () => datedFloor(repoRoot),
      () => officeApprovals(repoRoot, record),
      () => officeOpening(repoRoot, [])
    ]) {
      expect(() => ran(engine(() => void read()))).toThrow(
        /engine tried, seed 1: .*an engine may not read this as it runs/
      );
    }
  });

  it('fails a run that catches a refusal, of a file or of a later law', () => {
    const catching = (read: (laws: Laws) => void) =>
      engine((_, market, __, laws) => {
        market.month('2005-01', NOTHING);
        try {
          read(laws);
        } catch {
          // Goes on without it.
        }
      });
    expect(() => ran(catching(() => readSales(repoRoot)))).toThrow(
      /seed 1.*an engine may not read this as it runs/
    );
    expect(() => ran(catching((laws) => laws.officeLaw('2016-12')))).toThrow(
      'asked for the law of 2016-12, but the market has been asked only to 2005-01'
    );
  });

  it('says so of a run that is async', () => {
    const late = { id: 'tried', run: async () => record } as unknown as Engine;
    expect(() => ran(late)).toThrow('engine tried, seed 1: its run may not be async');
  });

  it('lets the same files be read again after a run, also one that failed', () => {
    const broken = engine(() => {
      throw new Error('broke');
    });
    expect(() => ran(broken)).toThrow('broke');
    expect(readSeries(repoRoot).length).toBeGreaterThan(0);
  });

  it('gives the law of a month the market was asked for, and no later one', () => {
    const asking = (at: string) =>
      engine((_, market, __, laws) => {
        market.month('2005-01', NOTHING);
        expect(laws.officeLaw(at)).toEqual(officeLawOf(at));
      });
    expect(() => ran(asking('2005-01'))).not.toThrow();
    expect(() => ran(asking('2004-06'))).not.toThrow();
    expect(() => ran(asking('2016-12'))).toThrow(
      'asked for the law of 2016-12, but the market has been asked only to 2005-01'
    );
  });

  it('gives no law before the market is asked, in each run anew', () => {
    const early = engine((_, market, seed, laws) => {
      if (seed === 1) market.month('2005-01', NOTHING);
      laws.officeLaw('2005-01');
    });
    expect(() => ran(early)).toThrow(
      'engine tried, seed 2: asked for the law of 2005-01, but the market has not been asked'
    );
  });

  it('gives no law of a month the market refused', () => {
    const skipping = engine((_, market, __, laws) => {
      market.month('2005-01', NOTHING);
      expect(() => market.month('2016-12', NOTHING)).toThrow('the next month is 2005-02');
      laws.officeLaw('2016-12');
    });
    expect(() => ran(skipping)).toThrow('the market has been asked only to 2005-01');
  });

  it('says when there was no limit yet', () => {
    const old = engine((_, market, __, laws) => {
      market.month('2005-01', NOTHING);
      laws.officeLaw('1985-09');
    });
    expect(() => ran(old)).toThrow('there was no limit on offices in 1985-09');
  });

  it('gives an engine no sale after the start', () => {
    let seen: EngineState | null = null;
    ran(engine((given) => (seen = given)));
    expect(seen!.lots.map((l) => l.lastSale)).toEqual([null, '2003-07-30']);
    expect(seen!.lots.every((l) => l.lastSale === null || l.lastSale < seen!.day)).toBe(true);
  });

  it('refuses a history that does not cover the window', () => {
    for (const over of [{ until: '2024-12-31' }, { from: '2006-01-01' }])
      expect(() => ran(engine(undefined, { ...record, ...over }))).toThrow(
        'engine tried, seed 1: its history'
      );
  });

  it('names the engine and the seed of a history that cannot be measured', () => {
    const unreadable = { ...record, projects: null as never };
    const second: Engine = {
      id: 'tried',
      run: (_start, _market, _months, seed) => (seed === 2 ? unreadable : record)
    };
    expect(() => ran(second)).toThrow(/^engine tried, seed 2: /);
    expect(() => ran(second)).toThrow(EngineFailed);
  });

  it('refuses a seed that differs from an engine marked the same every run', () => {
    const other = historyOf([building({ homes: 9, events: { authorised: '2006-03-01' } })]);
    const marked: Engine = {
      id: 'tried',
      sameEveryRun: true,
      run: (_start, _market, _months, seed) => (seed === 2 ? other : record)
    };
    expect(() => ran(marked)).toThrow('engine tried, seed 2: tried is marked');
  });

  it('says when every run of an engine is the same', () => {
    expect(ran({ ...engine(), sameEveryRun: true }).sameEveryRun).toBe(true);
    expect(ran(engine()).sameEveryRun).toBeUndefined();
  });
});

const NOTHING = { homesAuthorised: 0, homesCompleted: 0, homesRemoved: 0 };
