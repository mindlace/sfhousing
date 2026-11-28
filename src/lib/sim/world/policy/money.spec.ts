import { describe, expect, it } from 'vitest';
import { yearsAfter as anniversary } from '$lib/sim-page/funding-presets';
import { baselineFixture, fundingOnly } from '$lib/sim/levers/fixtures/finance';
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { Inflow, Pool, Programme } from '$lib/timelapse/types';
import { monthFirstDay, monthLastDay, monthOfDay } from '../months';
import { inForceAt, moneyLeversOf } from './combine';
import type { FinanceFrame } from './frame';
import { createMoneyTrack, moneyOrder } from './money';
import {
  AS_OF,
  baselinePolicy,
  fundPolicy,
  miniDoc,
  off,
  termsPolicy,
  type Months
} from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;
const BASE = (): Finance => baselineFixture(AS_OF).finance;
const BASE_POOLS = ['city-a', 'city-b', 'state', 'federal'];
const BASE_PROGS = BASE_POOLS.map((p) => `baseline-${p}`);
const first = (m: number) => monthFirstDay(AS_OF, m);

/** An added pool with `inflows`. */
const pool = (id: string, inflows: Inflow[] = []): Pool => ({
  ...structuredClone(fundingOnly().pools[0]),
  id,
  label: id,
  inflows
});

/** An added programme on `poolId`, offered from the dataset date. */
const prog = (id: string, poolId: string, over: Partial<Programme> = {}): Programme => ({
  ...structuredClone(fundingOnly().programmes[0]),
  id,
  label: id,
  pool: poolId,
  from: AS_OF,
  ...over
});

/** A fund policy for one added pool and its one programme. */
const fund = (id: string, p: Pool, g: Omit<Programme, 'pool'>[], months?: Months) =>
  fundPolicy(
    id,
    p.id,
    p,
    g.map((x) => ({ ...x, pool: p.id })),
    months
  );

/** The money frames and keys of months 1..n, levers as the compiler takes them. */
function track(doc: SimPolicy4, n: number, finance: Finance = BASE()) {
  const t = createMoneyTrack(doc, { asOf: AS_OF, finance });
  return Array.from({ length: n }, (_, k) => {
    const r = t.month(k + 1, moneyLeversOf(inForceAt(doc, first(k + 1))));
    expect(r).not.toBeNull();
    return r!;
  });
}

/**
 * 120 months of arrivals of `doc` (levers constant over the run) as `[day, pool id, dollars]`;
 * each arrival lands inside its own month.
 */
function arrivalsOf(doc: SimPolicy4, base: Finance) {
  const N = 120;
  const rs = track(doc, N, structuredClone(base));
  const got = rs.flatMap(({ frame }) =>
    frame.arrivals
      .filter((a) => a.dollars !== 0)
      .map((a) => [a.day, frame.pools[a.pool].id, a.dollars])
  );
  expect(got.length).toBeGreaterThan(10);
  rs.forEach(({ frame }, k) => {
    const lo = k === 0 ? AS_OF : first(k + 1);
    for (const a of frame.arrivals) {
      expect(a.day).toBeGreaterThanOrEqual(lo);
      expect(a.day).toBeLessThanOrEqual(monthLastDay(AS_OF, k + 1));
    }
  });
  return got;
}

const progAt = (f: FinanceFrame, id: string) => f.programmes.findIndex((g) => g.id === id);
const offeredOf = (rs: { frame: FinanceFrame }[], id: string) =>
  rs.map(({ frame }) => frame.offered[progAt(frame, id)]);

describe('moneyOrder and the frame order (rule 15)', () => {
  it('baseline first, then added in document order, one entry per id, every month', () => {
    const doc = miniDoc(
      fund(
        'f-a',
        pool('u-a'),
        [prog('u-pa', 'u-a')],
        [
          [1, 3],
          [6, null]
        ]
      ),
      fundPolicy('f-b', 'city-b', null, [prog('u-pb', 'city-b')], [[2, null]]),
      off(fund('f-c', pool('u-c'), [prog('u-pc', 'u-c')]))
    );
    const order = moneyOrder(doc, BASE());
    expect(order).toEqual({
      pools: [...BASE_POOLS, 'u-a', 'u-c'],
      programmes: [...BASE_PROGS, 'u-pa', 'u-pb', 'u-pc']
    });
    for (const { frame } of track(doc, 8)) {
      expect(frame.pools.map((p) => p.id)).toEqual(order.pools);
      expect(frame.programmes.map((g) => g.id)).toEqual(order.programmes);
      expect(frame.offered).toHaveLength(order.programmes.length);
    }
  });
});

describe('definitions', () => {
  it('the definition in force, else the last in force, else the first span', () => {
    const p = fund(
      'f',
      pool('u-a'),
      [prog('u-pa', 'u-a', { minHomes: 3 })],
      [
        [3, 5],
        [8, null]
      ]
    );
    const second = p.spans[1].what;
    if (second.tag !== 'fund') throw new Error('fixture');
    second.programmes[0].minHomes = 5;
    const rs = track(miniDoc(p), 10);
    expect(rs.map(({ frame }) => frame.programmes[progAt(frame, 'u-pa')].minHomes)).toEqual([
      3, 3, 3, 3, 3, 3, 3, 5, 5, 5
    ]);
    expect(offeredOf(rs, 'u-pa')).toEqual([0, 0, 1, 1, 1, 0, 0, 1, 1, 1]);
    const offRs = track(miniDoc(off(p)), 10);
    expect(offRs.map(({ frame }) => frame.programmes[progAt(frame, 'u-pa')].minHomes)).toEqual(
      Array(10).fill(3)
    );
    expect(offeredOf(offRs, 'u-pa')).toEqual(Array(10).fill(0));
  });

  it('a month with the same levers reuses the one buildFinance', () => {
    const doc = miniDoc(baselinePolicy('b', [{ pool: 'state', from: AS_OF, scale: 2 }]));
    const rs = track(doc, 3);
    expect(rs[1].frame.pools[2]).toBe(rs[0].frame.pools[2]);
    expect(rs[2].frame.pools[2]).toBe(rs[0].frame.pools[2]);
    expect(rs[0].frame.pools[2]).not.toBe(BASE().pools[2]);
  });
});

describe('offered (rule 7)', () => {
  it('offered on the first day only', () => {
    const doc = miniDoc(
      fund('f', pool('u-a'), [prog('u-pa', 'u-a', { to: first(4) + 9 })]),
      baselinePolicy('b', [
        { pool: 'city-a', from: first(5) + 9, scale: 0 },
        { pool: 'city-b', from: first(3), scale: 0 }
      ])
    );
    const rs = track(doc, 6);
    expect(offeredOf(rs, 'u-pa')).toEqual([1, 1, 1, 1, 0, 0]);
    expect(offeredOf(rs, 'baseline-city-b')).toEqual([1, 1, 0, 0, 0, 0]);
    expect(offeredOf(rs, 'baseline-city-a')).toEqual([1, 1, 1, 1, 1, 0]);
    expect(offeredOf(rs, 'baseline-state')).toEqual([1, 1, 1, 1, 1, 1]);
  });
});

describe('arrivals', () => {
  it('skip scale-0 baseline spans, month by month', () => {
    const fo = fundingOnly();
    const added = pool('u-pool-1', [
      ...fo.pools[0].inflows,
      { kind: 'yearly', from: AS_OF + 45, to: null, dollarsPerYear: 500_000 }
    ]);
    const doc = miniDoc(
      baselinePolicy('b', [
        ...fo.baselineScale,
        { pool: 'city-b', from: AS_OF + 700, scale: 0 },
        { pool: 'city-b', from: AS_OF + 1200, scale: 1 }
      ]),
      fund('f', added, fo.programmes)
    );
    const got = arrivalsOf(doc, BASE());
    const cityB = got.filter(([d, p]) => p === 'city-b' && +d >= AS_OF + 700 && +d < AS_OF + 1200);
    expect(cityB).toEqual([]);
  });

  it('skip the dataset off days (miniFinance)', () => {
    const base = miniFinance(AS_OF);
    base.off.push({ pool: 'm-bank', from: AS_OF + 390, to: AS_OF + 410 });
    const doc = miniDoc(
      baselinePolicy('b', [{ pool: 'm-city', from: AS_OF + 200, scale: 0.5 }]),
      fund('f', pool('u-a', [{ kind: 'once', day: AS_OF + 30, dollars: 9 }]), []),
      termsPolicy('t', { guaranteeRateCut: 0.01 }) // miniFinance's guarantee needs it
    );
    const got = arrivalsOf(doc, base);
    expect(got.filter(([, p]) => p === 'm-bank')).toEqual([]);
    expect(got.filter(([, p]) => p === 'u-a')).toEqual([[AS_OF + 30, 'u-a', 9]]);
  });

  it('dataset-date inflow once, month 1', () => {
    const doc = miniDoc(
      fund('f', pool('u-d', [{ kind: 'once', day: AS_OF, dollars: 7_000 }]), [prog('u-pd', 'u-d')])
    );
    const rs = track(doc, 24);
    const hits = rs.flatMap(({ frame }, k) =>
      frame.arrivals
        .filter((a) => frame.pools[a.pool].id === 'u-d')
        .map((a) => [k + 1, a.day, a.dollars])
    );
    expect(hits).toEqual([[1, AS_OF, 7_000]]);
  });

  it('within a day, by frame pool index', () => {
    const doc = miniDoc(fund('f', pool('u-a', [{ kind: 'once', day: AS_OF, dollars: 1 }]), []));
    const day1 = track(doc, 1)[0].frame.arrivals.filter((a) => a.day === AS_OF);
    // every pool, the federal pool (3) included
    expect(day1.map((a) => a.pool)).toEqual([0, 1, 2, 3, 4]);
  });
});

describe('spans cut settings (rule 6)', () => {
  const stateIn = (rs: { frame: FinanceFrame }[], m: number) =>
    rs[m - 1].frame.arrivals.filter((a) => a.pool === 2).map((a) => a.dollars);
  const anniversary = monthOfDay(AS_OF, AS_OF + 365);

  it('a scale entry dated before the span applies from the span month only', () => {
    const entry = [{ pool: 'state', from: AS_OF - 10, scale: 2 }];
    const late = track(miniDoc(baselinePolicy('b', entry, [[5, null]])), anniversary);
    expect(stateIn(late, 1)).toEqual([3_000_000]);
    expect(stateIn(late, anniversary)).toEqual([6_000_000]);
    const always = track(miniDoc(baselinePolicy('b', entry)), 1);
    expect(stateIn(always, 1)).toEqual([6_000_000]);
  });

  it('an added pool receives only in months its fund policy is in force', () => {
    const inflows: Inflow[] = [2, 6, 9].map((m) => ({
      kind: 'once',
      day: first(m) + 3,
      dollars: 100 * m
    }));
    const rs = track(miniDoc(fund('f', pool('u-a', inflows), [], [[4, 8]])), 10);
    const got = rs.flatMap(({ frame }, k) =>
      frame.arrivals.filter((a) => a.pool === 4).map((a) => [k + 1, a.dollars])
    );
    expect(got).toEqual([[6, 600]]);
  });
});

describe('identity key (rule 16)', () => {
  const N = 24;
  const D0 = () =>
    fund('f', pool('u-pool-1', [{ kind: 'once', day: AS_OF + 100, dollars: 1_000_000 }]), [
      prog('u-prog-1', 'u-pool-1')
    ]);
  const keys = (doc: SimPolicy4) => track(doc, N).map((r) => r.key);

  it('raising an inflow changes arrivals, not keys', () => {
    const raised = D0();
    const w = raised.spans[0].what;
    if (w.tag !== 'fund' || w.pool === null) throw new Error('fixture');
    w.pool.inflows = [{ kind: 'once', day: AS_OF + 100, dollars: 2_000_000 }];
    const a = track(miniDoc(D0()), N);
    const b = track(miniDoc(raised), N);
    expect(b.map((r) => r.key)).toEqual(a.map((r) => r.key));
    const m = monthOfDay(AS_OF, AS_OF + 100);
    expect(b[m - 1].frame.arrivals).not.toEqual(a[m - 1].frame.arrivals);
  });

  it('a fund from month 10 leaves earlier keys and changes month 10', () => {
    const a = keys(miniDoc(D0()));
    const b = keys(miniDoc(D0(), fund('g', pool('u-g'), [prog('u-pg', 'u-g')], [[10, null]])));
    expect(b.slice(0, 9)).toEqual(a.slice(0, 9));
    expect(b[9]).not.toBe(a[9]);
  });

  it('a programme setting changed in a span from month 10 changes keys from 10 only', () => {
    const two = () => {
      const p = D0();
      p.spans = [
        { ...structuredClone(p.spans[0]), to: monthLastDay(AS_OF, 9) },
        { ...structuredClone(p.spans[0]), from: first(10) }
      ];
      return p;
    };
    const edited = two();
    const w = edited.spans[1].what;
    if (w.tag !== 'fund') throw new Error('fixture');
    w.programmes[0].minHomes = 4;
    const a = keys(miniDoc(two()));
    const b = keys(miniDoc(edited));
    expect(b.slice(0, 9)).toEqual(a.slice(0, 9));
    for (let k = 9; k < N; k++) expect(b[k]).not.toBe(a[k]);
  });

  it('a programme not on offer changes no key', () => {
    const a = keys(miniDoc(D0()));
    const later = fund('h', pool('u-h'), [prog('u-ph', 'u-h', { from: first(30) })]);
    expect(keys(miniDoc(D0(), later))).toEqual(a);
    const switched = fund('k', pool('u-k'), [prog('u-pk', 'u-k')]);
    expect(keys(miniDoc(D0(), off(switched)))).toEqual(a);
  });

  it('terms in force from month 5 change keys from 5', () => {
    const a = keys(miniDoc(D0()));
    const b = keys(miniDoc(D0(), termsPolicy('t', { constructionRate: 0.07 }, [[5, null]])));
    expect(b.slice(0, 4)).toEqual(a.slice(0, 4));
    expect(b[4]).not.toBe(a[4]);
  });
});

describe('without finance', () => {
  it('month is null', () => {
    const doc = miniDoc(fund('f', pool('u-a'), [prog('u-pa', 'u-a')]));
    const t = createMoneyTrack(doc, { asOf: AS_OF, finance: undefined });
    expect(t.month(1, moneyLeversOf(inForceAt(doc, first(1))))).toBeNull();
  });
});

describe('lapse days', () => {
  const EMPTY_DOC = miniDoc();
  /** BASE with the federal pool lapsing yearly: one yearly inflow from the dataset date, and an opening. */
  const lapsing = (): Finance => {
    const f = BASE();
    const fed = f.pools.find((p) => p.id === 'federal')!;
    fed.lapse = 'yearly';
    fed.inflows = [
      { kind: 'once', day: AS_OF, dollars: 1_000 },
      { kind: 'yearly', from: AS_OF, to: null, dollarsPerYear: 5_000 }
    ];
    return f;
  };
  const N = 40;
  const lapsesOver = (doc: SimPolicy4, fin: Finance = lapsing()) =>
    track(doc, N, fin).flatMap(({ frame }, k) =>
      (frame.lapses ?? []).map((l) => [k + 1, frame.pools[l.pool].id, l.day])
    );
  const monthOfAnniversary = () => monthOfDay(AS_OF, anniversary(AS_OF, 1));

  it('puts each arrival day of the lapsing pool on its month, never the dataset date', () => {
    const rs = track(EMPTY_DOC, 30, lapsing());
    const fed = moneyOrder(EMPTY_DOC, lapsing()).pools.indexOf('federal');
    expect(rs[0].frame.lapses).toBeUndefined();
    const m = monthOfAnniversary();
    expect(rs[m - 1].frame.lapses).toEqual([{ pool: fed, day: anniversary(AS_OF, 1) }]);
  });

  it('keeps the lapse days with the pool scaled to 0 or switched off', () => {
    const want = lapsesOver(EMPTY_DOC);
    expect(want.length).toBeGreaterThan(0);
    const scaled = miniDoc(baselinePolicy('b', [{ pool: 'federal', from: first(2), scale: 0 }]));
    expect(lapsesOver(scaled)).toEqual(want);
    const offFin = lapsing();
    offFin.off.push({ pool: 'federal', from: AS_OF, to: AS_OF + 5000 });
    expect(lapsesOver(EMPTY_DOC, offFin)).toEqual(want);
  });

  it('gives the state pool its own lapse days, and none to a pool a policy adds', () => {
    // The baseline federal and state pools lapse; no other pool does (sec-design-p3).
    const added = pool('u-lapse', [
      { kind: 'yearly', from: AS_OF + 10, to: null, dollarsPerYear: 9 }
    ]);
    added.lapse = 'yearly';
    const fin = lapsing();
    const state = fin.pools.find((p) => p.id === 'state')!;
    state.inflows = [{ kind: 'yearly', from: AS_OF + 3, to: null, dollarsPerYear: 9 }];
    state.lapse = 'yearly';
    const doc = miniDoc(fund('f', added, []));
    const got = lapsesOver(doc, fin);
    expect([...new Set(got.map(([, id]) => id))].sort()).toEqual(['federal', 'state']);
    const stateDays = got.flatMap(([, id, day]) => (id === 'state' ? [day] : []));
    // Each of its arrival days in the window: the first, AS_OF + 3, and its anniversaries.
    const arrivals: number[] = [];
    for (let y = 0; monthOfDay(AS_OF, anniversary(AS_OF + 3, y)) <= N; y++)
      arrivals.push(anniversary(AS_OF + 3, y));
    expect(arrivals.length).toBeGreaterThan(1);
    expect(stateDays).toEqual(arrivals);
    // Without the data's flag the state pool keeps its money.
    const plain = lapsing();
    plain.pools.find((p) => p.id === 'state')!.inflows = state.inflows;
    expect(new Set(lapsesOver(doc, plain).map(([, id]) => id))).toEqual(new Set(['federal']));
  });

  it('gives no lapse days to a state pool a policy adds, beside two dataset streams that lapse', () => {
    // sec-design-state-bond: as a pool a policy adds, the second state bond never lapses.
    const fin = lapsing();
    const state = fin.pools.find((p) => p.id === 'state')!;
    state.inflows = [{ kind: 'yearly', from: AS_OF + 3, to: null, dollarsPerYear: 9 }];
    state.lapse = 'yearly';
    fin.pools.push({ ...structuredClone(state), id: 'state-b', label: 'state-b' });
    const added: Pool = {
      ...pool('u-state-bond-next-1', [
        { kind: 'yearly', from: AS_OF + 10, to: AS_OF + 2000, dollarsPerYear: 9 }
      ]),
      kind: 'state',
      lapse: 'yearly'
    };
    const doc = miniDoc(fund('f', added, [prog('u-state-bond-next-1', added.id)]));
    const got = lapsesOver(doc, fin);
    expect([...new Set(got.map(([, id]) => id))].sort()).toEqual(['federal', 'state', 'state-b']);
    const rs = track(doc, N, fin);
    expect(rs.some(({ frame }) => frame.pools.some((p) => p.id === added.id))).toBe(true);
  });

  it('leaves the lapse days out of the frame key', () => {
    const m = monthOfAnniversary();
    const a = track(EMPTY_DOC, m, lapsing());
    expect(a[m - 1].frame.lapses).toBeDefined();
    expect(a[m - 2].frame.lapses).toBeUndefined();
    expect(a[m - 1].key).toBe(a[m - 2].key);
  });

  it('a dataset without a lapsing pool gives frames without lapses', () => {
    for (const { frame } of track(EMPTY_DOC, 30)) expect('lapses' in frame).toBe(false);
  });
});
