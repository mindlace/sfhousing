import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { fixtureRecord } from '../../pipeline/lib/fzp-cal/ctcac';
import { isoToDay as day } from '../../pipeline/project-records/multiphase';
import { dayOf } from '../../src/lib/sim/world/dates';
import { monthOfDay } from '../../src/lib/sim/world/months';
import type { Statics } from '../../src/lib/sim/world/statics';
import {
  BACKING_CITY,
  BACKING_OWN,
  ORIGIN_PHASE,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type LedgerEvent,
  type World,
  type WorldEvent
} from '../../src/lib/sim/world/types';
import { MONTH_DAYS, type Day } from '../../src/lib/timelapse/time';
import type { Calibration, FundingRecord } from '../../src/lib/timelapse/types';
import { DEFAULT_POLICY4 } from '../../src/lib/timeline/policy4';
import {
  formatLine,
  openWorlds,
  RECORD_MONTHS,
  recordExit,
  type CheckLine,
  type WorldRun
} from '../record-check';
import { FUNDING_LINE, fundingCheckLines, fundingWindow, quantile } from './funding-checks';

const AS_OF = day('2026-11-27');
const THIRD_DECEMBER = monthOfDay(AS_OF, day('2029-12-31'));

const LIVE_PROVENANCE = {
  tier: 2,
  label: 'CTCAC awards 2018 to 2025',
  sources: [],
  method: 'test',
  n: 41
};

/** Today's fields only: no K1 field. */
const OLD_RECORD = {
  federalHomesPerYear: 729,
  federalHomesThreeYearRange: [1420 / 3, 836],
  waitingHomes: [{ homes: 3883, projects: 26, asOf: '2023-09-30' }],
  provenance: [LIVE_PROVENANCE]
} as unknown as FundingRecord;

const RECORD: FundingRecord = {
  ...OLD_RECORD,
  awardedHomesPerYear: 95,
  awardedHomesThreeYearRange: [80, 110],
  firstTryShare: { awarded: 40, first: 10 },
  ownShare: { homes: 1000, own: 200 },
  stateMoneyShare: { awards: 30, withState: 20 },
  pipelineHomes: [
    { homes: 3000, asOf: '2023-09-30' },
    { homes: 5000, asOf: '2025-12-01' }
  ],
  monthsSiteToConstruction: { low: 18, high: 60 }
};

const pool = (id: string, kind: string) => ({
  id,
  kind,
  inflows: [{ kind: 'yearly', from: AS_OF, to: null, dollarsPerYear: 20e6 }]
});

const rounds = (
  pool: string,
  closes: boolean,
  rides: { on: string; how: 'with' | 'behind' } | null,
  startWithin: { days: number; extension: number } | null = null
) => ({ pool, closes, rides, startWithin });

const CAL = {
  asOf: AS_OF,
  baselineFunding: {
    pools: [
      pool('federal-tax-credits', 'federal'),
      pool('state-ahsc', 'state'),
      pool('state-tax-credits', 'state'),
      pool('state-prop-1-2026', 'state')
    ],
    programmes: [
      { id: 'fed-g', pool: 'federal-tax-credits' },
      { id: 'state-ahsc-g', pool: 'state-ahsc' },
      { id: 'state-tc-g', pool: 'state-tax-credits' },
      { id: 'prop1-g', pool: 'state-prop-1-2026' }
    ],
    check: { record: RECORD }
  },
  rounds: {
    programmes: [
      rounds('federal-tax-credits', true, null, { days: 222, extension: 0 }),
      rounds('state-tax-credits', false, { on: 'federal-tax-credits', how: 'with' }),
      rounds('state-ahsc', false, null),
      rounds('state-prop-1-2026', false, null)
    ]
  }
} as unknown as Calibration;

const withRecord = (record: FundingRecord): Calibration =>
  ({
    ...CAL,
    baselineFunding: { ...CAL.baselineFunding, check: { record } }
  }) as unknown as Calibration;

interface Row {
  origin: number;
  backing: number;
  homes: number;
  lost: number;
  programmes: string;
  src?: number;
  start?: string;
  award?: string;
  build?: string;
}

const ROWS: Row[] = [
  {
    origin: ORIGIN_SIM,
    backing: BACKING_CITY,
    homes: 100,
    lost: 0,
    programmes: 'fed-g,state-ahsc-g',
    start: '2027-02-01',
    award: '2027-06-01',
    build: '2027-10-01'
  },
  {
    origin: ORIGIN_SIM,
    backing: BACKING_OWN,
    homes: 60,
    lost: 1,
    programmes: 'fed-g',
    start: '2027-03-01',
    award: '2028-03-15',
    build: '2028-09-01'
  },
  {
    origin: ORIGIN_SIM,
    backing: BACKING_CITY,
    homes: 40,
    lost: 0,
    programmes: 'fed-g',
    start: '2027-01-10',
    award: '2030-03-15',
    build: '2030-08-01'
  },
  {
    origin: ORIGIN_PIPELINE,
    backing: BACKING_CITY,
    homes: 80,
    lost: 2,
    programmes: '',
    src: 0,
    award: '2029-12-31'
  },
  {
    origin: ORIGIN_SIM,
    backing: BACKING_CITY,
    homes: 50,
    lost: 0,
    programmes: 'fed-g,state-tc-g',
    start: '2026-12-01',
    award: '2028-03-15',
    build: '2028-10-15'
  }
];

const STATICS = {
  asOf: AS_OF,
  projects: [{ affordable: { awarded: ['state-prop-1-2026'] } }]
} as unknown as Statics;

const commit = (on: string, pool: string, dollars: number): LedgerEvent => ({
  day: day(on),
  pool,
  programme: null,
  kind: 'commit',
  dollars
});

const LEDGER: LedgerEvent[] = [
  commit('2026-11-27', 'federal-tax-credits', 7e6),
  commit('2027-06-01', 'federal-tax-credits', 10e6),
  commit('2027-06-01', 'state-ahsc', 2e6),
  { ...commit('2027-10-01', 'federal-tax-credits', 3e6), kind: 'spend' },
  commit('2028-03-15', 'federal-tax-credits', 5e6)
];

/** The first day of each calendar month from asOf's, one per row through `last`. */
function monthStarts(last: number): Day[] {
  const out: Day[] = [];
  for (let i = 0; i <= last; i++) out.push(dayOf(2026, 11 + i, 1));
  return out;
}

function eventsOf(rows: readonly Row[]): WorldEvent[] {
  const out: WorldEvent[] = [];
  rows.forEach((r, row) => {
    if (r.start) out.push({ kind: 'start', row, day: day(r.start) });
    if (r.award) out.push({ kind: 'award', row, day: day(r.award) });
    if (r.build) out.push({ kind: 'enter', row, day: day(r.build), stage: 'construction' });
  });
  return out;
}

function runWith(
  rows: readonly Row[] = ROWS,
  opts: { month?: number; events?: WorldEvent[]; ledger?: LedgerEvent[] } = {}
): WorldRun {
  const n = rows.length;
  const month = opts.month ?? THIRD_DECEMBER + 12;
  const world = {
    month,
    projects: {
      n,
      origin: Uint8Array.from(rows, (r) => r.origin),
      kind: new Uint8Array(n).fill(1),
      units: Int32Array.from(rows, (r) => r.homes),
      backing: Uint8Array.from(rows, (r) => r.backing),
      lost: Uint8Array.from(rows, (r) => r.lost),
      programmes: rows.map((r) => r.programmes),
      src: Int32Array.from(rows, (r) => r.src ?? 0)
    }
  } as unknown as World;
  const months = monthStarts(month);
  const zeros = months.map(() => 0);
  const pipeline = months.map((d) => (d === dayOf(2029, 12, 1) ? 1234 : 0));
  return {
    world,
    rows: [],
    months,
    money: { funded: zeros, affordable: zeros, waiting: zeros, pipeline },
    events: opts.events ?? eventsOf(rows),
    ledger: opts.ledger ?? LEDGER,
    statics: STATICS
  };
}

const line = (ls: CheckLine[], c: string): CheckLine => {
  const found = ls.find((l) => l.check === c);
  if (!found) throw new Error(`no line ${c}`);
  return found;
};
const months = (from: string, to: string): number => (day(to) - day(from)) / MONTH_DAYS;
const days = (from: string, to: string): number => day(to) - day(from);
const ROUND_POOLS = ['federal-tax-credits', 'state-tax-credits', 'state-ahsc', 'state-prop-1-2026'];
const roundKey = (pool: string, year: number): string =>
  `${FUNDING_LINE.roundDollars}, ${pool}, ${year}`;

describe('fundingCheckLines', () => {
  it('the window is the first three calendar years after the dataset date', () => {
    expect(fundingWindow(day('2026-11-27'))).toEqual({
      years: [2027, 2028, 2029],
      from: day('2027-01-01'),
      to: day('2029-12-31')
    });
    expect(fundingWindow(day('2026-12-31')).years).toEqual([2027, 2028, 2029]);
    expect(fundingWindow(day('2027-01-01')).years).toEqual([2028, 2029, 2030]);
  });

  it('each line in tbl-lines order', () => {
    const ls = fundingCheckLines(runWith(), CAL);
    expect(ls.map((l) => l.check)).toEqual([
      FUNDING_LINE.awarded,
      FUNDING_LINE.firstTry,
      FUNDING_LINE.own,
      FUNDING_LINE.state,
      `${FUNDING_LINE.pipeline}, against 2023-09-30`,
      `${FUNDING_LINE.pipeline}, against 2025-12-01`,
      FUNDING_LINE.siteLow,
      FUNDING_LINE.siteHigh,
      FUNDING_LINE.awardLongest,
      FUNDING_LINE.awardMedian,
      ...ROUND_POOLS.flatMap((p) => [2027, 2028, 2029].map((y) => roundKey(p, y))),
      FUNDING_LINE.siteHomes
    ]);
  });

  it("the City's sites' homes beside the median of call.homes", () => {
    const at = (origin: number, backing: number, homes: number, start: string): Row => ({
      origin,
      backing,
      homes,
      lost: 0,
      programmes: '',
      start
    });
    const rows = [
      at(ORIGIN_SIM, BACKING_CITY, 40, '2027-02-01'),
      at(ORIGIN_SIM, BACKING_CITY, 100, '2027-05-01'),
      at(ORIGIN_SIM, BACKING_CITY, 160, '2028-01-01'),
      at(ORIGIN_SIM, BACKING_CITY, 900, '2026-12-01'), // before the window
      at(ORIGIN_PIPELINE, BACKING_CITY, 500, '2027-03-01'), // a recorded row
      at(ORIGIN_PHASE, BACKING_CITY, 300, '2027-04-01'), // a phase
      at(ORIGIN_SIM, BACKING_OWN, 10, '2027-06-01') // a sponsor's own
    ];
    const cal = {
      ...CAL,
      affordable: { call: { minHomes: 60, maxHomes: 200, homes: [60, 110, 130, 200] } }
    } as unknown as Calibration;
    const l = line(fundingCheckLines(runWith(rows), cal), FUNDING_LINE.siteHomes);
    expect(l).toEqual({
      check: FUNDING_LINE.siteHomes,
      status: 'report',
      sim: 100,
      simN: 3,
      target: 120,
      tol: null,
      n: 4
    });
    const none = line(fundingCheckLines(runWith(rows), CAL), FUNDING_LINE.siteHomes);
    expect(none).toMatchObject({ sim: 100, noRecord: true, status: 'report' });
  });

  it('the gate counts awards by their award event', () => {
    const gate = line(fundingCheckLines(runWith(), CAL), FUNDING_LINE.awarded);
    expect(gate).toEqual({
      check: FUNDING_LINE.awarded,
      status: 'pass',
      sim: 290 / 3,
      simN: 4,
      target: 95,
      tol: 15,
      n: 41
    });
    for (const range of [
      [100, 110],
      [60, 90]
    ] as [number, number][]) {
      const cal = withRecord({ ...RECORD, awardedHomesThreeYearRange: range });
      const miss = line(fundingCheckLines(runWith(), cal), FUNDING_LINE.awarded);
      expect(miss.status).toBe('miss');
      const printed = formatLine(miss);
      expect(printed).toContain('sim 96.7');
      expect(printed).toContain(
        `records ${(range[0] + range[1]) / 2} ± ${(range[1] - range[0]) / 2}`
      );
    }
  });

  it('first try, own and State shares', () => {
    const ls = fundingCheckLines(runWith(), CAL);
    expect(line(ls, FUNDING_LINE.firstTry)).toMatchObject({
      status: 'report',
      sim: 2 / 4,
      simN: 4,
      target: 10 / 40
    });
    expect(line(ls, FUNDING_LINE.own)).toMatchObject({
      status: 'report',
      sim: 60 / 290,
      simN: 4,
      target: 200 / 1000
    });
    expect(line(ls, FUNDING_LINE.state)).toMatchObject({
      status: 'report',
      sim: 2 / 3,
      simN: 3,
      target: 20 / 30
    });
  });

  it('pipeline at the third December', () => {
    const ls = fundingCheckLines(runWith(), CAL);
    expect(line(ls, `${FUNDING_LINE.pipeline}, against 2023-09-30`)).toMatchObject({
      status: 'report',
      sim: 1234,
      target: 3000
    });
    expect(line(ls, `${FUNDING_LINE.pipeline}, against 2025-12-01`)).toMatchObject({
      status: 'report',
      sim: 1234,
      target: 5000
    });
  });

  it('site to construction', () => {
    const ls = fundingCheckLines(runWith(), CAL);
    const spans = [
      months('2027-02-01', '2027-10-01'),
      months('2027-03-01', '2028-09-01'),
      months('2027-01-10', '2030-08-01')
    ];
    expect(line(ls, FUNDING_LINE.siteLow)).toMatchObject({
      status: 'report',
      sim: quantile(spans, 0.1),
      simN: 3,
      target: 18
    });
    expect(line(ls, FUNDING_LINE.siteHigh)).toMatchObject({
      status: 'report',
      sim: quantile(spans, 0.9),
      simN: 3,
      target: 60
    });
  });

  it('award to construction', () => {
    const ls = fundingCheckLines(runWith(), CAL);
    const spans = [
      days('2027-06-01', '2027-10-01'),
      days('2028-03-15', '2028-09-01'),
      days('2028-03-15', '2028-10-15')
    ];
    expect(line(ls, FUNDING_LINE.awardLongest)).toMatchObject({
      status: 'report',
      sim: Math.max(...spans),
      simN: 3,
      target: 222
    });
    expect(line(ls, FUNDING_LINE.awardMedian)).toMatchObject({
      status: 'report',
      sim: quantile(spans, 0.5),
      simN: 3,
      target: 222
    });
  });

  it('round dollars', () => {
    const ls = fundingCheckLines(runWith(), CAL);
    const federal = 'federal-tax-credits';
    expect(line(ls, roundKey(federal, 2027))).toMatchObject({ sim: 10e6, target: 20e6 });
    expect(line(ls, roundKey(federal, 2028))).toMatchObject({ sim: 5e6, target: 20e6 });
    expect(line(ls, roundKey(federal, 2029))).toMatchObject({ sim: 0, target: 20e6 });
    expect(line(ls, roundKey('state-ahsc', 2027))).toMatchObject({
      status: 'report',
      sim: 2e6,
      target: 20e6
    });
  });

  it('round dollars: a pool with no inflow above 0 has a record of 0', () => {
    const base = CAL.baselineFunding!;
    const cal = {
      ...CAL,
      baselineFunding: {
        ...base,
        pools: base.pools.map((q) => (q.id === 'state-ahsc' ? { ...q, inflows: [] } : q))
      }
    } as unknown as Calibration;
    const l = line(fundingCheckLines(runWith(), cal), roundKey('state-ahsc', 2027));
    expect(l).toMatchObject({ sim: 2e6, target: 0 });
    expect(l.noRecord).toBeUndefined();
  });

  it('boundaries', () => {
    const at = (award: string): Row => ({ ...ROWS[0], award, build: undefined });
    const ls = fundingCheckLines(
      runWith([at('2027-01-01'), at('2029-12-31'), at('2030-01-01')]),
      CAL
    );
    expect(line(ls, FUNDING_LINE.awarded)).toMatchObject({ sim: 200 / 3, simN: 2 });
  });

  it('no award', () => {
    const ls = fundingCheckLines(runWith(ROWS, { events: [] }), CAL);
    expect(line(ls, FUNDING_LINE.awarded)).toMatchObject({ status: 'miss', sim: 0, simN: 0 });
    for (const key of [
      FUNDING_LINE.firstTry,
      FUNDING_LINE.own,
      FUNDING_LINE.state,
      FUNDING_LINE.awardLongest,
      FUNDING_LINE.awardMedian
    ])
      expect(line(ls, key)).toMatchObject({ sim: null, simN: 0 });
    expect(ls.some((l) => Number.isNaN(l.sim))).toBe(false);
  });

  it('no City-backed award: the State share has no figure', () => {
    const own = ROWS.map((r) => ({ ...r, backing: BACKING_OWN }));
    const l = line(fundingCheckLines(runWith(own), CAL), FUNDING_LINE.state);
    expect(l).toMatchObject({ sim: null, simN: 0 });
  });

  it('no K1 fields', () => {
    const noFields = withRecord(OLD_RECORD);
    const noFunding = { ...CAL, baselineFunding: undefined } as unknown as Calibration;
    for (const cal of [noFields, noFunding]) {
      const ls = fundingCheckLines(runWith(), cal);
      expect(ls.length).toBeGreaterThan(1);
      for (const l of ls) {
        expect(l).toMatchObject({ noRecord: true, status: 'report', target: null });
        expect(formatLine(l)).toContain('records no record');
      }
      expect(recordExit(ls)).toBe(recordExit([]));
      expect(line(ls, FUNDING_LINE.pipeline).sim).toBe(1234);
      expect(line(ls, FUNDING_LINE.awarded).sim).toBe(290 / 3);
    }
  });

  it('a pool with no recorded dollars', () => {
    const base = CAL.baselineFunding!;
    const cal = {
      ...CAL,
      baselineFunding: {
        ...base,
        pools: base.pools.filter((q) => q.id !== 'state-prop-1-2026')
      }
    } as unknown as Calibration;
    const l = line(fundingCheckLines(runWith(), cal), roundKey('state-prop-1-2026', 2027));
    expect(l).toMatchObject({ noRecord: true, target: null, status: 'report', sim: 0 });
    expect(formatLine(l)).toContain('records no record');
  });

  it("on the fixture's record the gate is a report", () => {
    const cal = withRecord({
      ...RECORD,
      awardedHomesThreeYearRange: [100, 110],
      provenance: fixtureRecord('2026-10-10').provenance
    });
    const ls = fundingCheckLines(runWith(), cal);
    expect(line(ls, FUNDING_LINE.awarded)).toMatchObject({ status: 'report', sim: 290 / 3 });
    expect(ls.every((l) => l.status === 'report')).toBe(true);
  });

  it('the removed lines are gone', () => {
    const ls = fundingCheckLines(runWith(), CAL);
    expect(
      ls.filter((l) => /wait|federal-backed|state money per home|awarded homes with/.test(l.check))
    ).toEqual([]);
  });

  it('a run that stops before the third December throws', () => {
    expect(() => fundingCheckLines(runWith(ROWS, { month: THIRD_DECEMBER - 1 }), CAL)).toThrow(
      /need model month \d+/
    );
  });

  it('a run without events throws', () => {
    const run = runWith();
    delete run.events;
    expect(() => fundingCheckLines(run, CAL)).toThrow(
      "funding checks need the run's events, money series and statics"
    );
  });
});

describe('quantile', () => {
  it('interpolates linearly between order statistics', () => {
    expect(quantile([1, 2, 3, 4], 0.1)).toBeCloseTo(1.3, 10);
    expect(quantile([4, 3, 2, 1], 0.5)).toBe(2.5);
    expect(quantile([], 0.5)).toBeNull();
  });
});

// --- the lines on a real run ---

const FIXTURE = 'e2e/fixtures/data/fixture-0';
const RUN_MS = 600_000;
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

/** The record check's own run options. */
const MAIN_RUN = {
  months: RECORD_MONTHS,
  series: true,
  money: true,
  ledger: true,
  events: true
} as const;

describe('fundingCheckLines on a real run', () => {
  it(
    'the real lines on the fixture',
    async () => {
      const worlds = await openWorlds(FIXTURE);
      const lines = fundingCheckLines(worlds.run(DEFAULT_POLICY4, MAIN_RUN), worlds.cal);
      const keys = Object.values(FUNDING_LINE);
      expect(lines.length).toBeGreaterThan(0);
      for (const l of lines) {
        expect(
          keys.some((k) => l.check === k || l.check.startsWith(`${k},`)),
          l.check
        ).toBe(true);
        expect(Number.isNaN(l.sim), l.check).toBe(false);
      }
      expect(recordExit(lines)).toBe(0);
    },
    RUN_MS
  );

  it(
    'the fixture without K1 fields prints no record on every line',
    async () => {
      // fixture-0's record carries K1's fields: a copy with today's fields only
      const dir = mkdtempSync(join(tmpdir(), 'funding-checks-old-'));
      temps.push(dir);
      cpSync(FIXTURE, dir, { recursive: true });
      const cal = join(dir, 'scenarios/fzp/calibration.json');
      const json = JSON.parse(readFileSync(cal, 'utf8'));
      const record = json.baselineFunding.check.record;
      json.baselineFunding.check.record = Object.fromEntries(
        Object.keys(OLD_RECORD).map((k) => [k, record[k]])
      );
      writeFileSync(cal, JSON.stringify(json));
      const worlds = await openWorlds(dir);
      const lines = fundingCheckLines(worlds.run(DEFAULT_POLICY4, MAIN_RUN), worlds.cal);
      expect(lines.length).toBeGreaterThan(0);
      for (const l of lines) expect(l.noRecord, l.check).toBe(true);
      expect(recordExit(lines)).toBe(0);
    },
    RUN_MS
  );
});
