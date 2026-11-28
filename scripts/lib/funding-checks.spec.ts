import { describe, expect, it } from 'vitest';
import { FIXTURE_RECORD } from '../../pipeline/lib/fzp-cal/ctcac';
import { isoToDay as day } from '../../pipeline/project-records/multiphase';
import { NO_DAY, ORIGIN_SIM, type World } from '../../src/lib/sim/world/types';
import { isoOf as iso } from '../../src/lib/sim/world/dates';
import { MONTH_DAYS } from '../../src/lib/timelapse/time';
import type { Calibration, FundingRecord } from '../../src/lib/timelapse/types';
import type { CheckLine, WorldRun } from '../record-check';
import { fundingCheckLines, fundingWindow } from './funding-checks';

const LIVE_PROVENANCE = {
  tier: 2,
  label: 'CTCAC awards 2018 to 2025',
  sources: [],
  method: 'test'
};

const RECORD: FundingRecord = {
  federalHomesPerYear: 729,
  federalHomesThreeYearRange: [1420 / 3, 836],
  waitingHomes: [{ homes: 3883, projects: 26, asOf: '2023-09-30' }],
  provenance: [LIVE_PROVENANCE]
} as unknown as FundingRecord;

const CAL = {
  asOf: day('2026-11-27'),
  baselineFunding: {
    pools: [
      { id: 'federal-tax-credits', kind: 'federal' },
      { id: 'state', kind: 'state' }
    ],
    programmes: [
      { id: 'baseline-federal-tax-credits', pool: 'federal-tax-credits' },
      { id: 'baseline-state', pool: 'state' }
    ],
    check: { record: RECORD }
  }
} as unknown as Calibration;

const withRecord = (cal: Calibration, record: FundingRecord | undefined): Calibration =>
  ({
    ...cal,
    baselineFunding: { ...cal.baselineFunding, check: { record } }
  }) as unknown as Calibration;

const withWaiting = (
  cal: Calibration,
  entry: { homes: number; projects: number; asOf: string }
): Calibration => withRecord(cal, { ...RECORD, waitingHomes: [...RECORD.waitingHomes, entry] });

interface Award {
  applied: string;
  awarded: string;
  homes: number;
  programmes: string[];
  construction?: string;
  end?: string;
}

function runWith(awards: Award[], waiting: number, months = 48): WorldRun {
  const n = awards.length;
  const entered = new Int32Array(n * 7).fill(NO_DAY);
  awards.forEach((a, i) => {
    entered[i * 7 + 4] = day(a.awarded);
    if (a.construction) entered[i * 7 + 5] = day(a.construction);
  });
  const endDay = new Int32Array(n).fill(NO_DAY);
  awards.forEach((a, i) => {
    if (a.end) endDay[i] = day(a.end);
  });
  const waitHomes = new Int32Array(months + 1).fill(waiting);
  const world = {
    month: months,
    projects: {
      n,
      origin: new Uint8Array(n).fill(ORIGIN_SIM),
      kind: new Uint8Array(n).fill(1),
      funded: new Uint8Array(n).fill(1),
      applied: Int32Array.from(awards, (a) => day(a.applied)),
      programmes: awards.map((a) => a.programmes.join(',')),
      entered,
      endDay,
      units: Int32Array.from(awards, (a) => a.homes)
    },
    line: { gone: new Uint8Array(0), waitHomes, waitThrough: months }
  } as unknown as World;
  return { world, rows: [], months: [] };
}

const FED = ['baseline-federal-tax-credits', 'baseline-state'];
const line = (ls: CheckLine[], c: string): CheckLine => ls.find((l) => l.check === c)!;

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

  it.each([
    [1950, 'pass'],
    [1419, 'miss'],
    [1420, 'pass'],
    [2508, 'pass'],
    [2509, 'miss']
  ])('federal-backed homes: %i homes over three years is %s', (homes, status) => {
    const ls = fundingCheckLines(
      runWith([{ applied: '2027-03-01', awarded: '2028-02-01', homes, programmes: FED }], 0),
      CAL
    );
    expect(line(ls, 'funding: federal-backed homes a year')).toMatchObject({
      status,
      sim: homes / 3,
      target: (1420 / 3 + 836) / 2,
      tol: (836 - 1420 / 3) / 2
    });
  });

  it('federal-backed homes count only federal awards inside the window', () => {
    const ls = fundingCheckLines(
      runWith(
        [
          { applied: '2026-12-01', awarded: '2026-12-20', homes: 900, programmes: FED },
          {
            applied: '2027-03-01',
            awarded: '2027-06-01',
            homes: 900,
            programmes: ['baseline-state']
          },
          { applied: '2027-03-01', awarded: '2027-06-01', homes: 1800, programmes: FED }
        ],
        0
      ),
      CAL
    );
    expect(line(ls, 'funding: federal-backed homes a year').sim).toBe(600);
  });

  it('longest wait: 25 months passes, 26 misses; the mean is a report beside 17', () => {
    const wait = (m: number): WorldRun =>
      runWith(
        [
          {
            applied: '2027-01-01',
            awarded: iso(day('2027-01-01') + m * MONTH_DAYS),
            homes: 2000,
            programmes: FED
          }
        ],
        0
      );
    expect(
      line(fundingCheckLines(wait(25), CAL), 'funding: longest wait, months (at most)')
    ).toMatchObject({ status: 'pass', target: 25 });
    expect(
      line(fundingCheckLines(wait(26), CAL), 'funding: longest wait, months (at most)').status
    ).toBe('miss');
    expect(line(fundingCheckLines(wait(26), CAL), 'funding: mean wait, months')).toMatchObject({
      status: 'report',
      target: 17
    });
  });

  it('homes waiting adds awarded homes not yet in construction at the third December', () => {
    const ls = fundingCheckLines(
      runWith(
        [
          { applied: '2029-01-01', awarded: '2029-06-01', homes: 100, programmes: FED },
          {
            applied: '2028-01-01',
            awarded: '2028-06-01',
            homes: 50,
            programmes: FED,
            construction: '2029-03-01'
          }
        ],
        3783
      ),
      CAL
    );
    expect(line(ls, 'funding: homes waiting, third December')).toMatchObject({
      status: 'report',
      sim: 3883,
      target: 3883,
      n: 26
    });
  });

  it('homes waiting leaves out later awards and ended rows, keeps earlier pending ones', () => {
    const ls = fundingCheckLines(
      runWith(
        [
          { applied: '2030-01-01', awarded: '2030-02-01', homes: 7, programmes: FED },
          {
            applied: '2028-01-01',
            awarded: '2028-06-01',
            homes: 11,
            programmes: FED,
            end: '2029-12-31'
          },
          { applied: '2025-01-01', awarded: '2025-06-01', homes: 13, programmes: FED }
        ],
        3770
      ),
      CAL
    );
    expect(line(ls, 'funding: homes waiting, third December')).toMatchObject({
      sim: 3783,
      simN: 1
    });
  });

  it('homes waiting outside half to double says so in its check', () => {
    const ls = fundingCheckLines(runWith([], 1000), CAL);
    expect(
      ls.some((l) => l.check === 'funding: homes waiting, third December (outside half to double)')
    ).toBe(true);
  });

  it('the December 2025 record gets its own line', () => {
    const cal = withWaiting(CAL, { homes: 12600, projects: 59, asOf: '2025-12-01' });
    expect(
      line(
        fundingCheckLines(runWith([], 3883), cal),
        'funding: homes waiting, third December, against December 2025'
      )
    ).toMatchObject({ status: 'report', target: 12600, n: 59 });
  });

  it('pools in awards: a share per baseline pool, the federal one beside 1.02', () => {
    const ls = fundingCheckLines(
      runWith(
        [
          { applied: '2027-03-01', awarded: '2027-06-01', homes: 300, programmes: FED },
          {
            applied: '2027-03-01',
            awarded: '2027-06-01',
            homes: 100,
            programmes: ['baseline-state']
          }
        ],
        0
      ),
      CAL
    );
    expect(line(ls, 'funding: awarded homes with federal-tax-credits')).toMatchObject({
      status: 'report',
      sim: 0.75,
      target: 1.02
    });
    expect(line(ls, 'funding: awarded homes with state')).toMatchObject({
      sim: 1,
      target: null
    });
  });

  it('no award: federal misses at 0, the waits report with no figure', () => {
    const ls = fundingCheckLines(runWith([], 0), CAL);
    expect(line(ls, 'funding: federal-backed homes a year')).toMatchObject({
      status: 'miss',
      sim: 0
    });
    expect(line(ls, 'funding: longest wait, months (at most)')).toMatchObject({
      status: 'report',
      sim: null
    });
    expect(line(ls, 'funding: awarded homes with state').sim).toBeNull();
    expect(line(ls, 'funding: awarded homes with federal-tax-credits').sim).toBeNull();
  });

  it("on the fixture's record every line is a report", () => {
    const ls = fundingCheckLines(runWith([], 0), withRecord(CAL, FIXTURE_RECORD));
    expect(ls.length).toBeGreaterThan(1);
    expect(ls.every((l) => l.status === 'report')).toBe(true);
  });

  it('without a record: one report line', () => {
    expect(fundingCheckLines(runWith([], 0), withRecord(CAL, undefined))).toEqual([
      {
        check: 'funding: record absent',
        status: 'report',
        sim: null,
        simN: 0,
        target: null,
        tol: null,
        n: null
      }
    ]);
  });

  it('a run that stops before the third December throws', () => {
    expect(() => fundingCheckLines(runWith([], 0, 30), CAL)).toThrow(/need model month \d+/);
  });
});
