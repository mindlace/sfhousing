// A pool's level (timeline-ui, "A pool's bar shows its level"; funding-measures, "A pool's lifetime
// level"): what is left of all the money the pool receives in the window, by month, from the ledger
// series the page receives; its path in a bar's box; the words in the bar's name; and the set the
// page builds once per view.
import { describe, expect, it } from 'vitest';
import { monthFirstDay } from '$lib/sim/world/months';
import type { MoneyView, TimelineView } from '$lib/sim/world/score/types';
import { dayFromUtc } from '$lib/fzp/time';
import type { Day } from '$lib/timelapse/time';
import type { Inflow, Pool } from '$lib/timelapse/types';
import type { Policy, SimPolicy4 } from './policy4';
import { levelLeft, levelPath, levelSet, lifetimes, poolLevel, type LevelPool } from './pool-level';

type Series = MoneyView['pools'][number];

/** One pool's series from per-month rows of [received, committed, spent, out, lostCredit]. */
function series(id: string, rows: [number, number, number, number, number][]): Series {
  const col = (k: number) => rows.map((r) => r[k]);
  return {
    id,
    label: id,
    kind: 'generalRevenue',
    received: col(0),
    committed: col(1),
    spent: col(2),
    out: col(3),
    repaid: rows.map(() => 0),
    lost: col(4),
    lostCredit: col(4),
    lapsed: rows.map(() => 0),
    round: false,
    applications: rows.map(() => 0),
    awards: rows.map(() => 0)
  };
}

/** A money view of `pools`; `shut` by pool id when given, else none. */
function money(pools: Series[], shut?: MoneyView['shut']): MoneyView {
  const n = pools[0]?.received.length ?? 0;
  const zeros = Array.from({ length: n }, () => 0);
  return {
    pools,
    fundedHomes: zeros,
    displacedHomes: zeros,
    publicSpent: zeros,
    waiting: zeros,
    pipeline: zeros,
    owed: [],
    limits: [],
    displacedHomesCompleted: zeros,
    perAddedHome: { all: null, city: null },
    displacedShare: null,
    perAddedHomeByMonth: { all: zeros.map(() => null), city: zeros.map(() => null) },
    displacedShareByMonth: zeros.map(() => null),
    closed: {},
    shut: {},
    ...(shut === undefined ? {} : { shut })
  } as MoneyView;
}

const capped = (id: string, lifetime: number | null, leverage = 1): LevelPool => ({
  id,
  leverage,
  lifetime
});
const list = (a: ArrayLike<number>) => Array.from(a);

/** Each level equal to its expected value to 12 places; NaN where NaN is expected. */
function expectLevels(got: ArrayLike<number>, want: number[]): void {
  expect(got).toHaveLength(want.length);
  want.forEach((w, i) => {
    if (Number.isNaN(w)) expect(Number.isNaN(got[i]), `month ${i}`).toBe(true);
    else expect(got[i], `month ${i}`).toBeCloseTo(w, 12);
  });
}

// Months on calendar month starts from Nov 2026; the dataset date mid-November.
const MONTHS: Day[] = Array.from({ length: 6 }, (_, i) => dayFromUtc(2026, 11 + i, 1));
const ASOF = MONTHS[0] + 14;
/** The day after month i ends: where its step ends. */
const end = (i: number) => (i + 1 < MONTHS.length ? MONTHS[i + 1] : dayFromUtc(2027, 5, 1));

const pool = (id: string, over: Partial<Pool> = {}): Pool => ({
  id,
  kind: 'generalRevenue',
  label: id,
  inflows: [],
  debt: null,
  leverage: 1,
  ...over
});
const fund = (id: string, p: Pool | null, where = p?.id ?? 'city', from: Day = ASOF): Policy => ({
  id,
  label: id,
  preset: null,
  on: true,
  where: { tag: 'fund', pool: where },
  spans: [{ from, to: null, what: { tag: 'fund', pool: p, programmes: [] } }]
});
const doc = (...money: Policy[]): SimPolicy4 => ({
  schema: 4,
  kinds: { zoning: [], permitting: [], money }
});
const once = (day: Day, dollars: number): Inflow => ({ kind: 'once', day, dollars });
const yearly = (from: Day, dollarsPerYear: number, to: Day | null = null): Inflow => ({
  kind: 'yearly',
  from,
  to,
  dollarsPerYear
});

describe('lifetimes', () => {
  const F = monthFirstDay(ASOF, 9);

  it('an off policy: 0', () => {
    const off: Policy = {
      ...fund('off', pool('u-off', { inflows: [once(F, 5_000_000)] })),
      on: false
    };
    const life = lifetimes(doc(off), [], ASOF);
    expect(life.has('u-off')).toBe(true);
    expect(life.get('u-off')).toBe(0);
  });
});

describe('poolLevel with lifetimes', () => {
  it('reads money left less the dollars lapsed through the month', () => {
    const pool = {
      ...series(
        'p',
        [0, 0, 0, 0].map(() => [0, 0, 0, 0, 0])
      ),
      lapsed: [0, 10, 0, 5]
    };
    expectLevels(poolLevel(money([pool]), [capped('p', 100)]), [1, 0.9, 0.9, 0.85]);
  });

  it('reads lapsed zeros as before', () => {
    const pool = series('p', [
      [0, 0, 0, 0, 0],
      [0, 20, 0, 0, 0],
      [0, 0, 30, 0, 0]
    ]);
    expectLevels(poolLevel(money([pool]), [capped('p', 100)]), [1, 0.8, 0.7]);
  });

  it('1 before the first payment; drains as money is committed; no rise at a yearly payment; rises when a loan is repaid', () => {
    const city = series('city', [
      [0, 0, 0, 0, 0],
      [20, 0, 0, 0, 0],
      [20, 15, 0, 0, 0],
      // The next year's payment arrives: the level does not rise.
      [40, 10, 10, 0, 0],
      // A loan goes out.
      [40, 0, 0, 30, 0],
      // Part of it is repaid.
      [40, 0, 0, 10, 0]
    ]);
    const l = poolLevel(money([city]), [capped('city', 100)]);
    expect(l).toBeInstanceOf(Float64Array);
    expectLevels(l, [1, 1, 0.85, 0.8, 0.7, 0.9]);
    expect(l[3]).toBeLessThanOrEqual(l[2]);
    expect(l[5]).toBeGreaterThan(l[4]);
  });

  it('a pool with no end drains and never refills', () => {
    // Forty payments of 10 in the window; one every three months here, 5 committed a month.
    const rows: [number, number, number, number, number][] = Array.from({ length: 12 }, (_, i) => [
      10 * (Math.floor(i / 3) + 1),
      5 * i,
      0,
      0,
      0
    ]);
    const l = poolLevel(money([series('city', rows)]), [capped('city', 400)]);
    expectLevels(
      l,
      rows.map((r) => (400 - r[1]) / 400)
    );
    for (let i = 1; i < l.length; i++) expect(l[i]).toBeLessThanOrEqual(l[i - 1]);
    expect(l[l.length - 1]).toBeLessThan(1);
  });

  it('a month shut marks reads 0, also after money returns; the reopening month reads by the formula', () => {
    const bond = series('bond', [
      [100, 0, 0, 0, 0],
      [100, 60, 40, 0, 0],
      // A commitment of 10 is released: money returns to a closed pool.
      [100, 50, 40, 0, 0],
      [100, 50, 40, 0, 0]
    ]);
    const m = money([bond], { bond: [false, true, true, false] });
    expectLevels(poolLevel(m, [capped('bond', 100)]), [1, 0, 0, 0.1]);
  });

  it('one shut month between open months reads 0 alone', () => {
    const p = series('p', [
      [100, 0, 0, 0, 0],
      [100, 20, 0, 0, 0],
      [100, 20, 0, 0, 0]
    ]);
    expectLevels(
      poolLevel(money([p], { p: [false, true, false] }), [capped('p', 100)]),
      [1, 0, 0.8]
    );
    // A shut history shorter than the series reads open past its end.
    expectLevels(poolLevel(money([p], { p: [true] }), [capped('p', 100)]), [0, 0.8, 0.8]);
  });

  it('in a summed set a closed pool counts its whole lifetime as used', () => {
    const a = series('a', [[100, 0, 0, 0, 0]]);
    const b = series('b', [[300, 30, 0, 0, 0]]);
    const m = money([a, b], { a: [true] });
    expectLevels(poolLevel(m, [capped('a', 100), capped('b', 300)]), [(0 + 270) / 400]);
  });

  it('leverage scales the lifetime: a bank pool at leverage 3', () => {
    const bank = series('bank', [
      [100, 0, 0, 0, 0],
      [100, 150, 0, 0, 0],
      [100, 0, 0, 240, 0],
      [100, 0, 0, 290, 10]
    ]);
    expectLevels(poolLevel(money([bank]), [capped('bank', 100, 3)]), [1, 0.5, 0.2, 0]);
  });

  it('a lifetime of 0 gives NaN', () => {
    const p = series('p', [
      [0, 0, 0, 0, 0],
      [0, 0, 0, 0, 0]
    ]);
    expect(list(poolLevel(money([p]), [capped('p', 0)])).every(Number.isNaN)).toBe(true);
  });

  it('a null lifetime is left out of both sums; NaN when every lifetime is null', () => {
    const a = series('a', [[0, 50, 0, 0, 0]]);
    const b = series('b', [[100, 25, 0, 0, 0]]);
    expectLevels(poolLevel(money([a, b]), [capped('a', null), capped('b', 100)]), [0.75]);
    expect(Number.isNaN(poolLevel(money([a, b]), [capped('a', null)])[0])).toBe(true);
  });

  it('NaN for a pool the money does not carry, and for no pool at all', () => {
    const fed = series('fed', [
      [0, 50, 0, 0, 0],
      [0, 80, 20, 0, 0]
    ]);
    expect(list(poolLevel(money([fed]), [capped('other', 100)])).every(Number.isNaN)).toBe(true);
    expect(list(poolLevel(money([fed]), [])).every(Number.isNaN)).toBe(true);
  });

  it('clamps to [0, 1]', () => {
    const odd = series('odd', [[100, 120, 0, 0, 0]]);
    expect(list(poolLevel(money([odd]), [capped('odd', 100)]))).toEqual([0]);
  });
});

describe('levelPath', () => {
  it('steps month by month: the level of month i holds across month i', () => {
    // A box exactly months 1 to 3, 1000 wide: each month a third, give or take a day.
    const from = MONTHS[1];
    const to = end(3);
    const x = (d: Day) => (((d - from) / (to - from)) * 1000).toFixed(2);
    const d = levelPath([1, 1, 0.5, 0.25, 0], MONTHS, ASOF, from, to);
    expect(d).toBe(
      `M${x(MONTHS[1])},0` +
        `L${x(MONTHS[1])},0.00L${x(end(1))},0.00` +
        `L${x(end(1))},10.00L${x(end(2))},10.00` +
        `L${x(end(2))},15.00L${x(end(3))},15.00` +
        `L${x(end(3))},0Z`
    );
  });

  it('levelPath never writes NaN and breaks the path across a NaN run; empty string with no level', () => {
    const from = ASOF;
    const to = end(5);
    const d = levelPath([NaN, 1, NaN, NaN, 0.5, 0.5], MONTHS, ASOF, from, to);
    expect(d).not.toMatch(/NaN/);
    // Two runs: month 1, then months 4 and 5.
    expect(d.match(/M/g)).toHaveLength(2);
    expect(d.match(/Z/g)).toHaveLength(2);
    expect(levelPath([NaN, NaN], MONTHS, ASOF, from, to)).toBe('');
    expect(levelPath([], MONTHS, ASOF, from, to)).toBe('');
  });

  it('clips each month to the box; months outside it write nothing', () => {
    // A box from mid month 1 to mid month 2.
    const from = MONTHS[1] + 10;
    const to = MONTHS[2] + 10;
    const d = levelPath([0.5, 0.5, 0.5, 0.5], MONTHS, ASOF, from, to);
    const xs = [...d.matchAll(/[ML](-?[\d.]+),/g)].map((m) => Number(m[1]));
    expect(Math.min(...xs)).toBe(0);
    expect(Math.max(...xs)).toBe(1000);
    // Month 0 starts at the dataset date, not at the month's first day.
    const zero = levelPath([1], MONTHS, ASOF, MONTHS[0], end(0));
    const x0 = (((ASOF - MONTHS[0]) / (end(0) - MONTHS[0])) * 1000).toFixed(2);
    expect(zero.startsWith(`M${x0},0`)).toBe(true);
  });
});

describe('levelLeft', () => {
  it('levelLeft: ", 62% left"; ", 0% left" for a dry pool; null where NaN', () => {
    const l = [NaN, 0.62, 0, 0.004, 1];
    expect(levelLeft(l, 1)).toBe(', 62% left');
    expect(levelLeft(l, 2)).toBe(', 0% left');
    expect(levelLeft(l, 3)).toBe(', 0% left');
    expect(levelLeft(l, 4)).toBe(', 100% left');
    expect(levelLeft(l, 0)).toBeNull();
    expect(levelLeft(l, -1)).toBeNull();
    expect(levelLeft(l, 5)).toBeNull();
  });
});

describe('levelSet with lifetimes', () => {
  const view = (m: MoneyView | null): TimelineView =>
    ({
      months: MONTHS,
      lastIndex: MONTHS.length - 1,
      filledThrough: 1,
      money: m
    }) as TimelineView;
  const m = money([
    series('city', [
      [100, 0, 0, 0, 0],
      [100, 50, 0, 0, 0]
    ]),
    series('state', [
      [300, 0, 0, 0, 0],
      [300, 0, 0, 0, 0]
    ]),
    series('fed', [
      [100, 0, 0, 0, 0],
      [100, 40, 0, 0, 0]
    ]),
    series('legacy-fed', [
      [0, 0, 0, 0, 0],
      [0, 30, 10, 0, 0]
    ]),
    series('u-bond', [
      [0, 0, 0, 0, 0],
      [200, 50, 0, 0, 0]
    ]),
    series('u-bank', [
      [100, 0, 0, 0, 0],
      [100, 100, 0, 0, 0]
    ])
  ]);
  /** Today's sources: yearly from the day after the dataset date, with no end. */
  const today = (dollars: number): Inflow[] => [yearly(ASOF + 1, dollars)];
  const fed = pool('fed', { kind: 'federal', inflows: today(100) });
  const baseline = [
    pool('city', { inflows: today(100) }),
    pool('state', { kind: 'state', inflows: today(300) }),
    fed
  ];

  it('null without a view or without money; no fixed without baseline pools', () => {
    expect(levelSet(null, doc(), baseline, ASOF)).toBeNull();
    expect(levelSet(view(null), doc(), baseline, ASOF)).toBeNull();
    expect(levelSet(view(m), doc(), undefined, ASOF)!.fixed).toBeNull();
  });
});
