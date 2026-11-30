import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseFundingFile, type ScheduleRun } from '../../enrichment/funding-schema';
import { baselineFunding, scheduleInflows } from '../../lib/fzp-cal/funding';
import { LIVE_CAL } from '../../lib/fzp-cal/config';
import { roundShares } from '../../lib/fzp-cal/round';
import { AMI_BANDS, MOHCD_PROGRAM, type AmiBand } from '../../lib/fzp-cal/funding';
import type { RawRow } from '../../project-records/types';
import { isoOf } from '../../project-records/parse';
import { inflowArrivals } from '../../../src/lib/sim/world/rules/funding';
import type { Day } from '../../../src/lib/timelapse/time';
import { MOHCD_DAY } from '../fzp-cal/mini-cal-input';

const LIVE = resolve(__dirname, '../../enrichment/funding.json');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const raw = (): Record<string, any> => JSON.parse(readFileSync(LIVE, 'utf8'));
const live = parseFundingFile(raw(), LIVE);

const day = (iso: string): Day => Date.parse(`${iso}T00:00:00Z`) / 86_400_000;
const AS_OF = day('2026-11-27');

const RUNS: ScheduleRun[] = [
  { from: '2028-07-01', to: '2028-07-01', dollarsPerYear: 6_000_000 },
  { from: '2029-07-01', to: '2058-06-30', dollarsPerYear: 60_000_000 }
];

/** The index of the appended source x. */
const X = live.city.sources.length;

/** The live file, parsed then cloned, with a City source x on `runs` appended. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function withSchedule(runs: ScheduleRun[]): Record<string, any> {
  const f = structuredClone(parseFundingFile(raw(), LIVE)) as unknown as Record<
    string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    any
  >;
  const cite = f.city.cite;
  f.city.sources.push({
    id: 'x',
    label: 'Source x',
    kind: 'generalRevenue',
    dollarsPerYear: Math.max(...runs.map((r) => r.dollarsPerYear)),
    debt: null,
    note: 'A test source.',
    cite,
    bound: { kind: 'ends', on: runs[runs.length - 1].to, method: 'Test.', tier: 2, cite },
    schedule: runs.map((r) => ({ ...r }))
  });
  return f;
}

/** A MOHCD 100% affordable new-construction row with the given band counts. */
function mohcdRow(id: string, units: string, bands: Partial<Record<AmiBand, string>>): RawRow {
  const row: RawRow = {
    project_id: id,
    general_housing_program: MOHCD_PROGRAM,
    project_type: 'New Construction',
    total_project_units: units,
    mohcd_affordable_units: units,
    ami_undeclared: '0'
  };
  for (const b of AMI_BANDS) row[b] = bands[b] ?? '0';
  return row;
}
const PER_BAND: RawRow[] = AMI_BANDS.map((b, i) => mohcdRow(`B${i}`, String(i + 1), { [b]: '1' }));

/** Today's shares on the live file (pipeline/test/fzp-cal/funding.test.ts). */
/** The City and federal shares (a state stream's pool is priced by its own award per home). */
const TODAY_SHARES = [
  0.095354, 0.057568, 0.025823, 0.017649, 0.041222, 0.032456, 0.007107, 0.071072, 0.51433
];
type Row = { kind: string; share: number };
const notState = (rows: Row[]) => rows.filter((r) => r.kind !== 'state').map((r) => r.share);

describe('a schedule on a City source', () => {
  it('accepts ascending runs', () => {
    const f = parseFundingFile(withSchedule(RUNS), LIVE);
    expect(f.city.sources[X].schedule).toEqual(RUNS);
    expect(f.city.total).toBe(live.city.total);
  });

  const at = `$.city.sources[${X}].schedule`;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cases: [string, () => Record<string, any>, string][] = [
    ['runs out of order', () => withSchedule([RUNS[1], RUNS[0]]), at],
    [
      'overlapping runs',
      () =>
        withSchedule([
          { from: '2028-07-01', to: '2029-07-01', dollarsPerYear: 6_000_000 },
          { from: '2029-07-01', to: '2058-06-30', dollarsPerYear: 60_000_000 }
        ]),
      at
    ],
    [
      'a run with from after to',
      () => withSchedule([{ from: '2028-07-02', to: '2028-07-01', dollarsPerYear: 6_000_000 }]),
      at
    ],
    [
      'an empty schedule',
      () => {
        const f = withSchedule(RUNS);
        f.city.sources[X].schedule = [];
        return f;
      },
      at
    ],
    ['a run of 0 dollars', () => withSchedule([{ ...RUNS[0], dollarsPerYear: 0 }, RUNS[1]]), at],
    [
      'a from on 29 February',
      () =>
        withSchedule([
          { from: '2028-02-29', to: '2028-02-29', dollarsPerYear: 6_000_000 },
          RUNS[1]
        ]),
      at
    ],
    [
      'a bound ending on another day',
      () => {
        const f = withSchedule(RUNS);
        f.city.sources[X].bound.on = '2058-06-29';
        return f;
      },
      at
    ],
    [
      'a bound of kind none',
      () => {
        const f = withSchedule(RUNS);
        const cite = f.city.cite;
        f.city.sources[X].bound = { kind: 'none', reason: 'Test.', tier: 2, cite };
        return f;
      },
      at
    ],
    [
      "a source dollarsPerYear other than the largest run's",
      () => {
        const f = withSchedule(RUNS);
        f.city.sources[X].dollarsPerYear = 6_000_000;
        return f;
      },
      at
    ],
    [
      'a city.total that counts the scheduled source',
      () => {
        const f = withSchedule(RUNS);
        f.city.total += 60_000_000;
        return f;
      },
      '$.city: city sources must sum to total'
    ]
  ];
  it.each(cases)('rejects %s', (_name, make, message) => {
    expect(() => parseFundingFile(make(), LIVE)).toThrow(message);
  });
});

describe('scheduleInflows', () => {
  const arrivals = (asOf: Day) =>
    scheduleInflows(RUNS, asOf).flatMap((f) =>
      inflowArrivals(f, asOf, day('2060-12-31')).map((d) => ({
        on: isoOf(d),
        dollars: f.kind === 'yearly' ? f.dollarsPerYear : f.dollars
      }))
    );

  it('pays only on its dates', () => {
    const expected = [{ on: '2028-07-01', dollars: 6_000_000 }];
    for (let y = 2029; y <= 2057; y++) expected.push({ on: `${y}-07-01`, dollars: 60_000_000 });
    expect(arrivals(AS_OF)).toEqual(expected);
  });

  it('pays no run before the dataset date', () => {
    const asOf = day('2030-01-15');
    expect(scheduleInflows(RUNS, asOf)).toEqual([
      { kind: 'yearly', from: day('2029-07-01'), to: day('2058-06-30'), dollarsPerYear: 60_000_000 }
    ]);
    const got = arrivals(asOf);
    expect(got[0]).toEqual({ on: '2030-07-01', dollars: 60_000_000 });
    expect(got.some((a) => a.on === '2030-01-15')).toBe(false);
  });
});

describe('baselineFunding with a scheduled source', () => {
  const f = parseFundingFile(withSchedule(RUNS), LIVE);
  const out = baselineFunding(f, PER_BAND, AS_OF, LIVE_CAL, {}, MOHCD_DAY);
  const base = baselineFunding(live, PER_BAND, AS_OF, LIVE_CAL, {}, MOHCD_DAY);
  const pools = out.baselineFunding.pools;

  it("takes a scheduled source's inflows from its schedule", () => {
    expect(pools.find((p) => p.id === 'x')?.inflows).toEqual(scheduleInflows(RUNS, AS_OF));
    for (const p of base.baselineFunding.pools) {
      expect(pools.find((q) => q.id === p.id)?.inflows).toEqual(p.inflows);
    }
  });

  it('splits the City part by weight', () => {
    const { perHome, city } = live;
    const weight = city.total + 60_000_000 + 60_000_000;
    const cityPerHome = f.city.sources.map((s) => (perHome.city * s.dollarsPerYear) / weight);
    expect(cityPerHome[X]).toBe((perHome.city * 60_000_000) / weight);
    expect(Math.abs(cityPerHome.reduce((a, b) => a + b, 0) - perHome.city)).toBeLessThan(0.01);
    const shares = notState(out.report.rows);
    const all = roundShares([...cityPerHome, perHome.state, perHome.federal]);
    // the state slot (perHome.state) is dropped: it prices nothing
    expect(shares).toEqual([...all.slice(0, -2), all[all.length - 1]]);
    expect(Math.round((shares.reduce((a, b) => a + b, 0) + all[all.length - 2]) * 1_000_000)).toBe(
      1_000_000
    );
    expect(notState(base.report.rows)).toEqual(TODAY_SHARES);
  });

  it("reads a scheduled source's dollarsPerYear only for the split", () => {
    const g = structuredClone(f);
    g.city.sources[X].dollarsPerYear = 90_000_000;
    const other = baselineFunding(g, PER_BAND, AS_OF, LIVE_CAL, {}, MOHCD_DAY);
    expect(other.baselineFunding.pools.map((p) => p.inflows)).toEqual(pools.map((p) => p.inflows));
    expect(other.report.rows.map((r) => r.firstYear)).toEqual(
      out.report.rows.map((r) => r.firstYear)
    );
    expect(other.baselineFunding.check.impliedHomesPerYear).toBe(
      out.baselineFunding.check.impliedHomesPerYear
    );
    expect(other.baselineFunding.programmes.map((p) => p.instrument)).not.toEqual(
      out.baselineFunding.programmes.map((p) => p.instrument)
    );
  });

  it('leaves a pool with no first-year money out of the implied check', () => {
    const row = out.report.rows[X];
    expect(row.pool).toBe('x');
    expect(row.firstYear).toBe(0);
    expect(row.impliedHomesPerYear).toBeNull();
    const others = out.report.rows
      .filter((r) => r.pool !== 'x' && r.kind !== 'state' && r.impliedHomesPerYear !== null)
      .map((r) => r.impliedHomesPerYear as number);
    expect(out.baselineFunding.check.impliedHomesPerYear).toBe(Math.min(...others));
  });

  it("names the pools left out in the check's method, and only when there are some", () => {
    const clause = 'a pool whose first money arrives after the first year is left out';
    const method = out.baselineFunding.check.provenance.method;
    const implied = out.baselineFunding.check.impliedHomesPerYear;
    expect(method).toContain(
      `rounded half up: ${implied}; ${clause} (city-housing-trust-fund-2026, x). Observed:`
    );
    expect(base.baselineFunding.check.provenance.method).toContain(
      `${clause} (city-housing-trust-fund-2026). Observed:`
    );
    const plain = structuredClone(live);
    plain.city.sources = plain.city.sources.filter((s) => s.schedule === undefined);
    const none = baselineFunding(plain, PER_BAND, AS_OF, LIVE_CAL, {}, MOHCD_DAY).baselineFunding;
    expect(none.check.provenance.method).not.toContain(clause);
  });

  it('gives a scheduled pool a tier 2 provenance', () => {
    expect(out.baselineFunding.provenance[X].tier).toBe(2);
  });
});
