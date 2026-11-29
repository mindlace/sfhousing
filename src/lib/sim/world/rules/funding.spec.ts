import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../../../generator/seed';
import {
  MARKET_TERMS,
  PROTOTYPES,
  costPerHome,
  fundBundle,
  oddsShift,
  projectDollars,
  resolveTerms,
  uncoveredPerHome
} from '../../finance';
import type { Pool, PoolKind, Programme } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import {
  PIPELINE_FUNDED,
  POOL_DROPS,
  POOL_REQUIRED,
  POOL_WAITS_ON_GRANT,
  asksOf,
  awardPasses,
  awardSet,
  below,
  cappedShift,
  coverageLevel,
  financeIndexOf,
  everAwardable,
  inflowArrivals,
  isOff,
  isOffered,
  leaveOut,
  lineKey,
  passesAward,
  poolRuleOf,
  requiredAbsentShare,
  type FinanceIndex
} from './funding';
import { benchBaseline, withBenchFunding } from '../fixtures/bench-finance';
import { tinyStack } from '../fixtures/tiny-queue';
import type { SimInput } from '../input/types';

const P19 = 524_288;
const P20 = 1_048_576;
const P28 = 268_435_456;

type Finance = NonNullable<SimInput['finance']>;

const A = dayOf(2026, 1, 1);

describe('inflowArrivals', () => {
  const asOf = dayOf(2024, 1, 1);
  const horizon = dayOf(2028, 3, 1);
  it('once: on asOf, before asOf, after the horizon', () => {
    expect(inflowArrivals({ kind: 'once', day: asOf, dollars: 1 }, asOf, horizon)).toEqual([asOf]);
    expect(inflowArrivals({ kind: 'once', day: asOf - 1, dollars: 1 }, asOf, horizon)).toEqual([]);
    expect(inflowArrivals({ kind: 'once', day: horizon + 1, dollars: 1 }, asOf, horizon)).toEqual(
      []
    );
  });
  it('yearly from 29 February lands on 28 February in common years', () => {
    const got = inflowArrivals(
      { kind: 'yearly', from: dayOf(2024, 2, 29), to: null, dollarsPerYear: 1 },
      asOf,
      horizon
    );
    expect(got).toEqual([
      dayOf(2024, 2, 29),
      dayOf(2025, 2, 28),
      dayOf(2026, 2, 28),
      dayOf(2027, 2, 28),
      dayOf(2028, 2, 29)
    ]);
  });
  it('yearly from before asOf starts at the first anniversary on or after asOf', () => {
    const got = inflowArrivals(
      { kind: 'yearly', from: dayOf(2020, 7, 1), to: null, dollarsPerYear: 1 },
      dayOf(2022, 1, 1),
      dayOf(2023, 12, 31)
    );
    expect(got).toEqual([dayOf(2022, 7, 1), dayOf(2023, 7, 1)]);
  });
  it('to is inclusive', () => {
    const got = inflowArrivals(
      { kind: 'yearly', from: dayOf(2026, 7, 1), to: dayOf(2028, 7, 1), dollarsPerYear: 1 },
      asOf,
      dayOf(2040, 1, 1)
    );
    expect(got).toHaveLength(3);
  });
  it('a to before the next anniversary gives one arrival', () => {
    const got = inflowArrivals(
      { kind: 'yearly', from: dayOf(2026, 7, 1), to: dayOf(2027, 6, 30), dollarsPerYear: 1 },
      asOf,
      dayOf(2040, 1, 1)
    );
    expect(got).toEqual([dayOf(2026, 7, 1)]);
  });
});

describe('PIPELINE_FUNDED', () => {
  it('is the spec 4.13 statement', () => {
    expect(PIPELINE_FUNDED).toEqual({
      tier: 4,
      label: 'Projects already in the pipeline are taken as funded',
      sources: [],
      method:
        'The simulation’s funding pools pay only for projects that start after the data date. ' +
        'Projects already in the pipeline are assumed to have their funding already, outside the ' +
        'pools, so the pools start with nothing committed: money the City has already committed to ' +
        'them is not subtracted. This overstates what the pools can fund in the first years.'
    });
  });
});

describe('coverage levels', () => {
  it('counts coverage up to 1 and compares with the tolerance', () => {
    expect(coverageLevel(1 - 5e-10)).toBe(1);
    expect(coverageLevel(0.5)).toBe(0.5);
    expect(below(0.5, 0.5 + 5e-10)).toBe(false);
    expect(below(0.5, 0.5 + 2e-9)).toBe(true);
  });
});

describe('isOff and isOffered', () => {
  const f = financeIndexOf(
    tinyStack({
      asOf: A,
      off: [
        { pool: 't-state', from: A + 10, to: A + 20 },
        { pool: 't-state', from: A + 15, to: A + 30 },
        { pool: 't-city', from: A + 50, to: null }
      ],
      cityTo: A + 80
    })
  );
  const state = f.poolOf.get('t-state')!;
  const city = f.poolOf.get('t-city')!;
  it('overlapping entries mean their union; to is inclusive; null is forever', () => {
    expect([9, 10, 20, 25, 30, 31].map((d) => isOff(f, state, A + d))).toEqual([
      false,
      true,
      true,
      true,
      true,
      false
    ]);
    expect(isOff(f, city, A + 49)).toBe(false);
    expect(isOff(f, city, A + 1e9)).toBe(true);
  });
  it('a pool with no entry is never off', () => {
    expect(isOff(f, f.poolOf.get('t-fed')!, A + 15)).toBe(false);
  });
  it('a programme is offered when active and its pool is on', () => {
    const g = f.finance.programmes.findIndex((p) => p.id === 't-city');
    expect(isOffered(f, g, A - 1)).toBe(false);
    expect(isOffered(f, g, A)).toBe(true);
    expect(isOffered(f, g, A + 49)).toBe(true);
    expect(isOffered(f, g, A + 50)).toBe(false);
    const s = f.finance.programmes.findIndex((p) => p.id === 't-state');
    expect(isOffered(f, s, A + 10)).toBe(false);
    expect(isOffered(f, s, A + 31)).toBe(true);
  });
  it('a programme is not offered after its own end', () => {
    const g = financeIndexOf(tinyStack({ asOf: A, cityTo: A + 5 }));
    expect(isOffered(g, 2, A + 5)).toBe(true);
    expect(isOffered(g, 2, A + 6)).toBe(false);
  });
});

describe('price memo for affordable homes', () => {
  const base = PROTOTYPES[0];
  const f = financeIndexOf(tinyStack({ asOf: A }));
  const set = f.finance.programmes.map((_, i) => i);
  it('keys an affordable bundle by the prototype cost multiple', () => {
    const one = f.price('affordable', set, { ...base, costMultiple: 1 });
    const two = f.price('affordable', set, { ...base, costMultiple: 2 });
    expect(two).not.toBe(one);
    expect(costPerHome('affordable', { ...base, costMultiple: 2 })).toBe(
      2 * costPerHome('affordable', { ...base, costMultiple: 1 })
    );
    const own = costPerHome('affordable', base) - uncoveredPerHome('affordable', base);
    expect(uncoveredPerHome('affordable', { ...base, costMultiple: 2 })).toBeCloseTo(
      2 * costPerHome('affordable', base) - own,
      6
    );
    const funded = (r: typeof one) =>
      r.items.reduce((t, it) => t + it.granted + it.lent + it.reserve, 0);
    expect(funded(two)).toBeGreaterThan(funded(one));
    expect(f.price('affordable', set, { ...base, costMultiple: 2 })).toBe(two);
    expect(f.price('affordable', set, { ...base })).toBe(
      f.price('affordable', set, { ...base, costMultiple: 1 })
    );
  });
});

describe('the award rule', () => {
  const U = uncoveredPerHome('affordable', PROTOTYPES[0]);
  const proto = PROTOTYPES[0];
  const u = 10;
  const ample = (): Finance => tinyStack({ asOf: A });
  const bundleOf = (f: FinanceIndex) => f.finance.programmes.map((_, i) => i);
  const availOf =
    (f: FinanceIndex, over: Record<string, number>) =>
    (q: number): number =>
      over[f.finance.pools[q].id] ?? 1e15;
  const withShares = (fin: Finance, shares: Record<string, number>): Finance => ({
    ...fin,
    programmes: fin.programmes.map((g) =>
      g.id in shares ? { ...g, instrument: { kind: 'grant', share: shares[g.id] } } : g
    )
  });
  const bondStack = (share: number) =>
    tinyStack({
      asOf: A,
      bond: {
        share,
        from: A,
        inflows: [{ kind: 'yearly', from: A, to: null, dollarsPerYear: 1_000_000_000_000 }]
      }
    });
  const names = (f: FinanceIndex, set: number[]) => set.map((g) => f.finance.programmes[g].id);

  it('a bond in the City tier splits what the tier has left', () => {
    const f = financeIndexOf(bondStack(0.5));
    const r = f.price('affordable', bundleOf(f), proto);
    expect(Math.abs(r.coverage - 1)).toBeLessThan(1e-9);
    expect(r.items[2].granted).toBeCloseTo(123176.65, 2);
    expect(r.items[3].granted).toBeCloseTo(176850.35, 2);
    expect(r.items[2].granted + r.items[3].granted).toBeCloseTo(300027, 2);
  });
  it('City short, bond 0.5: one pot, the City pays all it has and the bond the rest', () => {
    const f = financeIndexOf(bondStack(0.5));
    const B = bundleOf(f);
    const city = f.poolOf.get('t-city')!;
    const bond = f.poolOf.get('t-bond')!;
    const asks = asksOf(f, 'affordable', B, proto, u);
    const pot = asks.get(city)! + asks.get(bond)!;
    const got = awardSet(
      B,
      'affordable',
      proto,
      u,
      availOf(f, { 't-city': asks.get(city)! - 1 }),
      f
    );
    expect(got).not.toBeNull();
    // P1: no City pool is left out for being short of its part
    expect(names(f, got!.set)).toEqual(['t-fed', 't-state', 't-city', 't-bond-grant']);
    expect(got!.priced.certain).toBe(true);
    expect(got!.asks.get(city)).toBe(asks.get(city)! - 1);
    expect(got!.asks.get(bond)).toBe(pot - asks.get(city)! + 1);
  });
  it('City holding nothing, bond 0.2: awarded, the bond paying the whole City tier', () => {
    const f = financeIndexOf(bondStack(0.2));
    const B = bundleOf(f);
    const avail = availOf(f, { 't-city': 0 });
    const got = awardSet(B, 'affordable', proto, u, avail, f);
    expect(got).not.toBeNull();
    expect(names(f, got!.set)).toEqual(['t-fed', 't-state', 't-city', 't-bond-grant']);
    expect(got!.priced.coverage).toBeCloseTo(1, 9);
    expect(got!.priced.certain).toBe(true);
    const asks = asksOf(f, 'affordable', B, proto, u);
    const city = f.poolOf.get('t-city')!;
    const bond = f.poolOf.get('t-bond')!;
    expect(got!.asks.has(city)).toBe(false);
    expect(got!.asks.get(bond)).toBe(asks.get(city)! + asks.get(bond)!);
    expect(awardPasses(B, 'affordable', proto, u, avail, f)).toBe(true);
  });
  it('bond holding nothing: the City grant pays the whole City tier', () => {
    const f = financeIndexOf(bondStack(0.5));
    const B = bundleOf(f);
    const got = awardSet(B, 'affordable', proto, u, availOf(f, { 't-bond': 0 }), f);
    expect(names(f, got!.set)).toEqual(['t-fed', 't-state', 't-city', 't-bond-grant']);
    expect(got!.priced.certain).toBe(true);
    const asks = asksOf(f, 'affordable', B, proto, u);
    const city = f.poolOf.get('t-city')!;
    const bond = f.poolOf.get('t-bond')!;
    expect(got!.asks.get(city)).toBe(asks.get(city)! + asks.get(bond)!);
  });
  it('an exact fit is awarded; one dollar less leaves the pool', () => {
    const f = financeIndexOf(bondStack(0.5));
    const B = bundleOf(f);
    const asks = asksOf(f, 'affordable', B, proto, u);
    const exact: Record<string, number> = {};
    for (const [q, ask] of asks) exact[f.finance.pools[q].id] = ask;
    expect(awardSet(B, 'affordable', proto, u, availOf(f, exact), f)!.set).toEqual(B);
    const city = f.poolOf.get('t-city')!;
    const less = { ...exact, 't-city': asks.get(city)! - 1 };
    expect(names(f, leaveOut(B, 'affordable', proto, u, availOf(f, less), f).set)).not.toContain(
      't-city'
    );
  });
  it('a short state pool gives no state award: the City pays that part, or the row waits', () => {
    const fin = withShares(ample(), { 't-fed': 0.5, 't-state': 0.3, 't-city': 0.5 });
    const f = financeIndexOf(fin);
    const B = bundleOf(f);
    const lo = projectDollars(0.2 * U, u);
    const hi = projectDollars(0.5 * U, u) - 1;
    const avail = availOf(f, { 't-state': 0, 't-city': Math.floor((lo + hi) / 2) });
    expect(Math.floor((lo + hi) / 2)).toBeGreaterThanOrEqual(lo);
    const left = leaveOut(B, 'affordable', proto, u, avail, f);
    // sec-design-state-awards: a short state pool is dropped, the City's gap is then 0.5 U and
    // its pool is short of it, so it is dropped too; the federal grant alone is not awarded
    expect(left).toEqual({ set: [0], rounds: 2, waits: false });
    expect(awardSet(B, 'affordable', proto, u, avail, f)).toBeNull();
    // with the City able to pay the larger gap, the row is awarded without a state award
    const paid = availOf(f, { 't-state': 0, 't-city': hi + 1 });
    expect(names(f, awardSet(B, 'affordable', proto, u, paid, f)!.set)).toEqual([
      't-fed',
      't-city'
    ]);
  });
  it('two City pools are one pot: awarded when together they hold it, else left out together', () => {
    const base = withShares(ample(), { 't-city': 0.4 });
    const city2: Pool = { ...base.pools[2], id: 't-city2' };
    const fin: Finance = {
      ...base,
      pools: [...base.pools, city2],
      programmes: [...base.programmes, { ...base.programmes[2], id: 't-city2', pool: 't-city2' }]
    };
    const f = financeIndexOf(fin);
    const B = bundleOf(f);
    const asks = asksOf(f, 'affordable', B, proto, u);
    const one = f.poolOf.get('t-city')!;
    const two = f.poolOf.get('t-city2')!;
    const each = asks.get(one)!;
    expect(asks.get(two)).toBe(each);
    const held = availOf(f, { 't-city': Math.floor(each * 0.5), 't-city2': 2 * each });
    const a = awardSet(B, 'affordable', proto, u, held, f)!;
    expect(a.set).toEqual(B);
    expect(a.asks.get(one)).toBe(Math.floor(each * 0.5));
    expect(a.asks.get(two)).toBe(2 * each - Math.floor(each * 0.5));
    const short = availOf(f, { 't-city': Math.floor(each * 0.5), 't-city2': each });
    const left = leaveOut(B, 'affordable', proto, u, short, f);
    expect(left).toEqual({ set: [0, 1], rounds: 1, waits: false });
    // P2: federal and state alone leave part of the cost uncovered, so the row waits
    expect(awardSet(B, 'affordable', proto, u, short, f)).toBeNull();
  });
  const loanStack = (): Finance => {
    const base = ample();
    const pool: Pool = {
      id: 't-loan',
      kind: 'generalRevenue',
      label: 'loan',
      inflows: [],
      debt: null,
      leverage: 1
    };
    const prog: Programme = {
      ...base.programmes[2],
      id: 't-loan',
      pool: 't-loan',
      instrument: { kind: 'loan', costShare: 1, rate: 0, requiredReturn: 0.01 }
    };
    return { ...base, pools: [...base.pools, pool], programmes: [...base.programmes, prog] };
  };
  it('a loan that is short while coverage is above 1 leaves and the award stands', () => {
    const f = financeIndexOf(loanStack());
    const B = bundleOf(f);
    expect(f.price('affordable', B, proto).coverage).toBeGreaterThan(1);
    const got = awardSet(B, 'affordable', proto, u, availOf(f, { 't-loan': 0 }), f);
    expect(names(f, got!.set)).toEqual(['t-fed', 't-state', 't-city']);
    expect(got!.priced.certain).toBe(true);
  });
  it('an application short on the federal pool waits', () => {
    const f = financeIndexOf(ample());
    const B = bundleOf(f);
    const fed = f.poolOf.get('t-fed')!;
    const asks = asksOf(f, 'affordable', B, proto, u);
    expect(asks.get(fed)).toBeGreaterThan(0);
    const short = availOf(f, { 't-fed': asks.get(fed)! - 1 });
    // P2: short federal credits are never dropped; the row waits
    expect(leaveOut(B, 'affordable', proto, u, short, f)).toEqual({
      set: B,
      rounds: 0,
      waits: true
    });
    expect(awardSet(B, 'affordable', proto, u, short, f)).toBeNull();
    expect(awardPasses(B, 'affordable', proto, u, short, f)).toBe(false);
    const exact = availOf(f, { 't-fed': asks.get(fed)! });
    expect(awardSet(B, 'affordable', proto, u, exact, f)!.set).toEqual(B);
  });
  it('waits when every pool is short', () => {
    const f = financeIndexOf(ample());
    const avail = availOf(f, { 't-state': 0, 't-city': 0 });
    expect(awardSet([1, 2], 'affordable', proto, u, avail, f)).toBeNull();
  });
  it('an empty bundle, or a zero-coverage loan on a short pool, is never awarded', () => {
    const f = financeIndexOf(ample());
    expect(awardSet([], 'affordable', proto, u, () => 1e15, f)).toBeNull();
    const base = loanStack();
    const zero: Finance = {
      ...base,
      programmes: base.programmes.map((g) =>
        g.id === 't-loan'
          ? { ...g, instrument: { kind: 'loan', costShare: 1, rate: 0.25, requiredReturn: null } }
          : g
      )
    };
    const fz = financeIndexOf(zero);
    expect(fz.price('affordable', [3], proto).coverage).toBe(0);
    expect(awardSet([3], 'affordable', proto, u, availOf(fz, { 't-loan': 0 }), fz)).toBeNull();
  });
  it('a set at level 0 is never awarded, whole or partial', () => {
    const base = loanStack();
    const fz = financeIndexOf({
      ...base,
      programmes: base.programmes.map((g) =>
        g.id === 't-loan'
          ? { ...g, instrument: { kind: 'loan', costShare: 1, rate: 0.25, requiredReturn: null } }
          : g
      )
    });
    const ample = availOf(fz, {});
    // whole: the zero-coverage loan alone, with ample money
    expect(fz.price('affordable', [3], proto).coverage).toBe(0);
    expect(awardSet([3], 'affordable', proto, u, ample, fz)).toBeNull();
    expect(awardPasses([3], 'affordable', proto, u, ample, fz)).toBe(false);
    // partial: the City grant and that loan, the City short, leave the loan alone
    const cityShort = availOf(fz, { 't-city': 0 });
    expect(leaveOut([2, 3], 'affordable', proto, u, cityShort, fz).set).toEqual([3]);
    expect(awardSet([2, 3], 'affordable', proto, u, cityShort, fz)).toBeNull();
    expect(awardPasses([2, 3], 'affordable', proto, u, cityShort, fz)).toBe(false);
  });
  it('cappedShift: coverage above 1 shifts as coverage 1', () => {
    const f = financeIndexOf(loanStack());
    const P = PROTOTYPES[0];
    const priced = f.price('affordable', bundleOf(f), P);
    expect(priced.coverage).toBeGreaterThan(1);
    for (const slope of [1, 3]) {
      const full = oddsShift(uncoveredPerHome('affordable', P), 'affordable', P, slope);
      expect(cappedShift(priced, 'affordable', P, slope)).toBe(full);
      expect(oddsShift(priced.grantEquivalent, 'affordable', P, slope)).toBeGreaterThan(full);
    }
  });
  it('cappedShift: below coverage 1 it is oddsShift', () => {
    const base = ample();
    const pool = base.pools[2].id;
    const market: Programme = {
      ...base.programmes[2],
      id: 't-market-loan',
      pool,
      reach: 'market',
      instrument: { kind: 'loan', costShare: 0.3, rate: 0.02, requiredReturn: null },
      tiers: null
    };
    const f = financeIndexOf({ ...base, programmes: [...base.programmes, market] });
    let checked = 0;
    for (const P of PROTOTYPES) {
      const cases = [
        ['affordable', [0, 1]],
        ['market', [3]]
      ] as const;
      for (const [kind, set] of cases) {
        const priced = f.price(kind, set, P);
        expect(priced.coverage).toBeGreaterThan(0);
        expect(priced.coverage).toBeLessThan(1);
        expect(cappedShift(priced, kind, P, 3)).toBe(oddsShift(priced.grantEquivalent, kind, P, 3));
        checked++;
      }
    }
    expect(checked).toBe(2 * PROTOTYPES.length);
  });
  it('the price memo returns one result per set, and the affordable kind ignores the prototype', () => {
    const f = financeIndexOf(ample());
    expect(f.price('affordable', [0, 1], PROTOTYPES[0])).toBe(
      f.price('affordable', [0, 1], PROTOTYPES[4])
    );
    expect(financeIndexOf(f.finance)).toBe(f);
  });
});

/** The award properties' finance: the tiny stack with a 0.3 bond, a capped loan and guarantee. */
const propBase = tinyStack({
  asOf: A,
  bond: {
    share: 0.3,
    from: A,
    inflows: [{ kind: 'yearly', from: A, to: null, dollarsPerYear: 1_000_000_000_000 }]
  }
});
const capped = (id: string): Pool => ({
  id,
  kind: 'generalRevenue',
  label: id,
  inflows: [],
  debt: null,
  leverage: 1
});
const propFinance = (costShare: number, rate: number, reserve: number): Finance => ({
  ...propBase,
  terms: resolveTerms(undefined, { guaranteeRateCut: 0.02 }),
  pools: [...propBase.pools, capped('t-loan'), capped('t-guar')],
  programmes: [
    ...propBase.programmes,
    {
      ...propBase.programmes[2],
      id: 't-loan',
      pool: 't-loan',
      instrument: { kind: 'loan', costShare, rate, requiredReturn: null }
    },
    {
      ...propBase.programmes[2],
      id: 't-guar',
      pool: 't-guar',
      instrument: { kind: 'guarantee', costShare, reserve }
    }
  ]
});

describe('the award rule is monotone (property)', () => {
  const proto = PROTOTYPES[0];
  it('lower money or a larger size never turns a failure into an award', () => {
    const rng = mulberry32(0x7a11);
    let nulls = 0;
    let awards = 0;
    for (let n = 0; n < 500; n++) {
      const fin = propFinance(0.05 + 0.9 * rng(), 0.1 * rng(), rng());
      const f = financeIndexOf(fin);
      const P = fin.programmes.length;
      const bundle = [...Array(P).keys()].filter(() => rng() < 0.7);
      const units = 1 + Math.floor(rng() * 200);
      // half the cases on a tenth of the money, so that every pool is often short (a null)
      const scale = rng() < 0.5 ? 2e7 : 2e8;
      const hi = fin.pools.map(() => (rng() < 0.2 ? 1e15 : Math.floor(rng() * scale)));
      const lo = hi.map((a) => Math.floor(a * rng()));
      const hiAvail = (q: number) => hi[q];
      const loAvail = (q: number) => lo[q];
      const atHi = awardSet(bundle, 'affordable', proto, units, hiAvail, f);
      const atLo = awardSet(bundle, 'affordable', proto, units, loAvail, f);
      if (atHi === null) {
        nulls++;
        expect(atLo).toBeNull();
      } else awards++;
      const outHi = leaveOut(bundle, 'affordable', proto, units, hiAvail, f);
      const outLo = leaveOut(bundle, 'affordable', proto, units, loAvail, f);
      // P2: a waiting row stops leaving out, so only kept sets compare
      if (!outHi.waits && !outLo.waits) {
        expect(outLo.set.every((g) => outHi.set.includes(g))).toBe(true);
      }
      const bigger = units + 1 + Math.floor(rng() * 100);
      if (atHi === null) {
        expect(awardSet(bundle, 'affordable', proto, bigger, hiAvail, f)).toBeNull();
      }
      if (atHi) {
        const direct = fundBundle(
          atHi.set.map((g) => ({
            instrument: fin.programmes[g].instrument,
            poolKind: fin.pools[f.progPool[g]].kind
          })),
          'affordable',
          PROTOTYPES[0],
          fin.terms
        );
        expect(atHi.priced).toEqual(direct);
      }
    }
    expect(nulls).toBeGreaterThan(20);
    expect(awards).toBeGreaterThan(20);
  });
});

describe('adding a programme never turns an award into a wait (property)', () => {
  const proto = PROTOTYPES[0];
  const KINDS: PoolKind[] = [
    'goBond',
    'cop',
    'generalRevenue',
    'dedicatedTax',
    'state',
    'federal',
    'bank'
  ];
  it('500 random bundles, added programmes and balances: the award stands, its level not lower', () => {
    const rng = mulberry32(0xadd5);
    let awards = 0;
    let leftOut = 0;
    for (let n = 0; n < 500; n++) {
      const base = propFinance(0.05 + 0.9 * rng(), 0.1 * rng(), rng());
      const P = base.programmes.length;
      const bundle = [...Array(P).keys()].filter(() => rng() < 0.7);
      const kind = KINDS[Math.floor(rng() * KINDS.length)];
      const pick = rng();
      const instrument: Programme['instrument'] =
        pick < 1 / 3
          ? { kind: 'grant', share: 1 - rng() }
          : pick < 2 / 3
            ? {
                kind: 'loan',
                costShare: 0.05 + 0.9 * rng(),
                rate: 0.1 * rng(),
                requiredReturn: null
              }
            : { kind: 'guarantee', costShare: 0.05 + 0.9 * rng(), reserve: rng() };
      const fin: Finance = {
        ...base,
        pools: [
          ...base.pools,
          {
            // P2: an added pool, whatever its kind, is dropped when short
            id: 'u-add',
            kind,
            label: 'u-add',
            inflows: [],
            debt: kind === 'goBond' || kind === 'cop' ? { rate: 0.04, termYears: 30 } : null,
            leverage: 1
          }
        ],
        programmes: [
          ...base.programmes,
          { ...base.programmes[2], id: 'u-add', pool: 'u-add', reach: 'affordable', instrument }
        ]
      };
      const f = financeIndexOf(fin);
      const added = P;
      const units = 1 + Math.floor(rng() * 200);
      const bal = base.pools.map(() => (rng() < 0.2 ? 1e15 : Math.floor(rng() * 2e8)));
      const which = Math.floor(rng() * 3);
      bal.push(which === 0 ? 0 : which === 1 ? Math.floor(rng() * 2e8) : 1e15);
      const avail = (q: number) => bal[q];
      const without = awardSet(bundle, 'affordable', proto, units, avail, f);
      if (without === null) continue;
      awards++;
      const withP = awardSet([...bundle, added], 'affordable', proto, units, avail, f);
      expect(withP, 'case ' + n).not.toBeNull();
      expect(
        below(coverageLevel(withP!.priced.coverage), coverageLevel(without.priced.coverage)),
        'case ' + n
      ).toBe(false);
      if (!withP!.set.includes(added)) leftOut++;
    }
    // not vacuous: many awards, and many where the added pool was short and left out
    expect(awards).toBeGreaterThan(50);
    expect(leftOut).toBeGreaterThan(20);
  });
});

describe('awardPasses', () => {
  it('awardPasses agrees with awardSet on random bundles and money', () => {
    const fin = withBenchFunding(benchBaseline(A), A);
    const f = financeIndexOf(fin);
    const byKind = (kind: 'market' | 'affordable') =>
      fin.programmes.map((g, i) => (g.reach === kind ? i : -1)).filter((i) => i >= 0);
    const reach = { market: byKind('market'), affordable: byKind('affordable') };
    // the engine passes the same bundle arrays again and again: keep some to reuse
    const kept: { market: number[][]; affordable: number[][] } = { market: [], affordable: [] };
    const rng = mulberry32(0xa3a7d);
    let passes = 0;
    let fails = 0;
    let leftOut = 0;
    for (let n = 0; n < 2000; n++) {
      const kind = rng() < 0.5 ? 'market' : 'affordable';
      const protoId = PROTOTYPES[Math.floor(rng() * PROTOTYPES.length)];
      let bundle: number[];
      if (kept[kind].length > 0 && rng() < 0.4) {
        bundle = kept[kind][Math.floor(rng() * kept[kind].length)];
      } else {
        bundle = reach[kind].filter(() => rng() < 0.6);
        if (bundle.length === 0) bundle = [reach[kind][Math.floor(rng() * reach[kind].length)]];
        kept[kind].push(bundle);
      }
      const units = 1 + Math.floor(rng() * 400);
      const asks = asksOf(f, kind, bundle, protoId, units);
      const money = fin.pools.map((_, q) => {
        const ask = asks.get(q) ?? Math.floor(rng() * 1e8);
        const r = rng();
        // sometimes exactly the ask, sometimes 0, else 0 to 2x the ask
        return r < 0.1 ? ask : r < 0.15 ? 0 : Math.floor(2 * ask * rng());
      });
      const avail = (q: number) => money[q];
      const want = awardSet(bundle, kind, protoId, units, avail, f) !== null;
      expect(awardPasses(bundle, kind, protoId, units, avail, f), `case ${n}`).toBe(want);
      if (want) passes++;
      else fails++;
      if (leaveOut(bundle, kind, protoId, units, avail, f).rounds > 0) leftOut++;
    }
    expect(passes).toBeGreaterThan(200);
    expect(fails).toBeGreaterThan(200);
    expect(leftOut).toBeGreaterThan(200);
  });
});

describe('lineKey', () => {
  it('orders by keyDay, then rank, then market before affordable', () => {
    expect(lineKey(10, 5, 'affordable')).toBeLessThan(lineKey(11, 0, 'market'));
    expect(lineKey(10, 4, 'affordable')).toBeLessThan(lineKey(10, 5, 'market'));
    expect(lineKey(10, 5, 'market')).toBeLessThan(lineKey(10, 5, 'affordable'));
    expect(lineKey(P28 + 5, 3, 'market')).toBe(lineKey(P28, 3, 'market'));
    expect(lineKey(P28, P19 - 1, 'affordable')).toBe(P28 * P20 + (P19 - 1) * 2 + 1);
    expect(() => lineKey(10, P19, 'market')).toThrow(RangeError);
  });
});

describe('the money-limited award rule', () => {
  const P0 = PROTOTYPES[0];
  const units = 10;
  const terms = resolveTerms(MARKET_TERMS, { guaranteeRateCut: 0.02 });
  const POOLS: Pool[] = [
    ['federal', 'federal'],
    ['state', 'state'],
    ['city-a', 'goBond'],
    ['city-b', 'generalRevenue'],
    ['bank', 'bank'],
    ['u-support', 'federal']
  ].map(([id, kind]) => ({
    id,
    kind: kind as PoolKind,
    label: id,
    inflows: [],
    debt: kind === 'goBond' ? { rate: 0.04, termYears: 30 } : null,
    leverage: 1
  }));
  const prog = (
    id: string,
    pool: string,
    instrument: Programme['instrument'],
    reach: 'affordable' | 'market' = 'affordable'
  ): Programme => ({
    id,
    label: id,
    pool,
    reach,
    instrument,
    from: A,
    to: null,
    minHomes: 1,
    tiers: reach === 'affordable' ? { veryLow: 0.5, low: 0.5, moderate: 0, aboveModerate: 0 } : null
  });
  const grant = (id: string, pool: string, share: number) =>
    prog(id, pool, { kind: 'grant', share });
  const indexOf = (programmes: Programme[], pools: Pool[] = POOLS) =>
    financeIndexOf({ pools, programmes, off: [], slope: 1, terms });
  const ids = (f: FinanceIndex, names: string[]) =>
    names.map((n) => f.finance.programmes.findIndex((g) => g.id === n));
  const availIn =
    (f: FinanceIndex) =>
    (over: Record<string, number>) =>
    (q: number): number =>
      over[f.finance.pools[q].id] ?? 1e12;

  it('drops a short loan pool and awards the rest', () => {
    const f = indexOf([
      grant('fed-grant', 'federal', 0.5),
      grant('state-grant', 'state', 0.1),
      prog(
        'city-guarantee',
        'city-a',
        { kind: 'guarantee', costShare: 0.3, reserve: 0.1 },
        'market'
      ),
      prog(
        'bank-loan',
        'bank',
        { kind: 'loan', costShare: 0.3, rate: 0.02, requiredReturn: null },
        'market'
      )
    ]);
    const bundle = ids(f, ['city-guarantee', 'bank-loan']);
    const a = awardSet(bundle, 'market', P0, units, availIn(f)({ bank: 0 }), f);
    expect(a?.set).toEqual(ids(f, ['city-guarantee']));
    expect(awardPasses(bundle, 'market', P0, units, availIn(f)({ bank: 0 }), f)).toBe(true);
  });
  it('keeps the row waiting on a short baseline bank pool holding a grant', () => {
    const f = indexOf([
      grant('fed-grant', 'federal', 0.5),
      grant('state-grant', 'state', 0.1),
      grant('bank-grant', 'bank', 0.2),
      grant('city-a-grant', 'city-a', 0.2)
    ]);
    const withBankGrant = ids(f, ['fed-grant', 'state-grant', 'bank-grant', 'city-a-grant']);
    const avail = availIn(f)({ bank: 0 });
    expect(awardSet(withBankGrant, 'affordable', P0, units, avail, f)).toBeNull();
    expect(leaveOut(withBankGrant, 'affordable', P0, units, avail, f).waits).toBe(true);
    expect(awardPasses(withBankGrant, 'affordable', P0, units, avail, f)).toBe(false);
  });
  it('never drops short federal credits; a short state pool gives no state award', () => {
    const f = indexOf([
      grant('fed-grant', 'federal', 0.5),
      grant('state-grant', 'state', 0.1),
      grant('city-a-grant', 'city-a', 0.4)
    ]);
    const all = ids(f, ['fed-grant', 'state-grant', 'city-a-grant']);
    expect(awardSet(all, 'affordable', P0, units, availIn(f)({}), f)?.priced.certain).toBe(true);
    const noFederal = availIn(f)({ federal: 0 });
    expect(awardSet(all, 'affordable', P0, units, noFederal, f)).toBeNull();
    expect(awardPasses(all, 'affordable', P0, units, noFederal, f)).toBe(false);
    // the City pays the state award's part
    const noState = availIn(f)({ state: 0 });
    const a = awardSet(all, 'affordable', P0, units, noState, f)!;
    expect(a.set).toEqual(ids(f, ['fed-grant', 'city-a-grant']));
    expect(a.priced.certain).toBe(true);
    expect(awardPasses(all, 'affordable', P0, units, noState, f)).toBe(true);
  });
  it('drops a short federal-support pool and the City pays', () => {
    const f = indexOf([
      grant('fed-grant', 'federal', 0.5),
      grant('state-grant', 'state', 0.1),
      grant('u-support-grant', 'u-support', 0.2),
      grant('city-a-grant', 'city-a', 0.2)
    ]);
    const withSupport = ids(f, ['fed-grant', 'state-grant', 'u-support-grant', 'city-a-grant']);
    const [supportGrant] = ids(f, ['u-support-grant']);
    const avail = availIn(f)({ 'u-support': 0 });
    const a = awardSet(withSupport, 'affordable', P0, units, avail, f)!;
    expect(a.set).not.toContain(supportGrant);
    expect(a.priced.certain).toBe(true);
    expect(awardPasses(withSupport, 'affordable', P0, units, avail, f)).toBe(true);
  });
  it('keeps an affordable bundle the City ceiling caps waiting', () => {
    // the City gap 0.6 U = 516,915 a home is over CITY_GAP_CEILING
    const f = indexOf([
      grant('fed-grant', 'federal', 0.3),
      grant('state-grant', 'state', 0.1),
      grant('city-a-grant', 'city-a', 0.6)
    ]);
    const capped = ids(f, ['fed-grant', 'state-grant', 'city-a-grant']);
    expect(f.price('affordable', capped, P0).coverage).toBeLessThan(1);
    expect(awardSet(capped, 'affordable', P0, units, availIn(f)({}), f)).toBeNull();
    expect(awardPasses(capped, 'affordable', P0, units, availIn(f)({}), f)).toBe(false);
  });
  it('keeps an affordable row waiting when federal credits are not offered', () => {
    const f = indexOf([
      grant('fed-grant', 'federal', 0.5),
      grant('state-grant', 'state', 0.1),
      grant('city-a-grant', 'city-a', 0.4)
    ]);
    const noFederal = ids(f, ['state-grant', 'city-a-grant']);
    // the City pays 0.4 U, never the federal half
    expect(f.price('affordable', noFederal, P0).coverage).toBeCloseTo(0.5, 9);
    expect(awardSet(noFederal, 'affordable', P0, units, availIn(f)({}), f)).toBeNull();
    expect(awardPasses(noFederal, 'affordable', P0, units, availIn(f)({}), f)).toBe(false);
  });
  it('awards a market loan that covers part of the cost', () => {
    const f = indexOf([
      grant('fed-grant', 'federal', 0.5),
      prog(
        'city-loan',
        'city-a',
        { kind: 'loan', costShare: 0.3, rate: 0.02, requiredReturn: null },
        'market'
      )
    ]);
    const cityLoan = ids(f, ['city-loan']);
    const a = awardSet(cityLoan, 'market', P0, units, availIn(f)({}), f)!;
    expect(a.priced.coverage).toBeLessThan(1);
    expect(a.priced.coverage).toBeGreaterThan(0);
  });
  it('holds back no player programme on a baseline required pool', () => {
    const f = indexOf([
      grant('fed-grant', 'federal', 0.5),
      grant('state-grant', 'state', 0.1),
      grant('u-fed-grant', 'federal', 0.2),
      grant('u-state-grant', 'state', 0.2),
      grant('city-a-grant', 'city-a', 0.4)
    ]);
    const [fedGrant, stateGrant, playerFederalGrant, playerStateGrant] = ids(f, [
      'fed-grant',
      'state-grant',
      'u-fed-grant',
      'u-state-grant'
    ]);
    // only the baseline federal grant is required (sec-design-state-awards)
    expect(f.requiredGrants.affordable).toEqual([fedGrant]);
    expect(f.requiredGrants.affordable).not.toContain(stateGrant);
    expect(f.requiredGrants.affordable).not.toContain(playerFederalGrant);
    expect(f.requiredGrants.affordable).not.toContain(playerStateGrant);
    expect(f.requiredGrants.market).toEqual([]);
    // the player's grants not offered: the City fills the gap
    const set = ids(f, ['fed-grant', 'state-grant', 'city-a-grant']);
    expect(awardSet(set, 'affordable', P0, units, availIn(f)({}), f)?.priced.certain).toBe(true);
  });
  it('classifies pools: added drops, federal required, state drops, bank waits, City drops', () => {
    const rules = Object.fromEntries(POOLS.map((p) => [p.id, poolRuleOf(p)]));
    expect(rules).toEqual({
      federal: POOL_REQUIRED,
      state: POOL_DROPS,
      'city-a': POOL_DROPS,
      'city-b': POOL_DROPS,
      bank: POOL_WAITS_ON_GRANT,
      'u-support': POOL_DROPS
    });
    const f = indexOf([grant('fed-grant', 'federal', 0.5)]);
    expect([...f.poolRule]).toEqual([2, 0, 0, 0, 1, 0]);
    expect([...f.progGrant]).toEqual([1]);
    expect(passesAward('affordable', 1 - 5e-10)).toBe(true);
    expect(passesAward('affordable', 0.99)).toBe(false);
    expect(passesAward('market', 0.01)).toBe(true);
    expect(passesAward('market', 0)).toBe(false);
  });
  it('one helper gives the share of required grants not offered', () => {
    const programmes = [
      grant('fed-grant', 'federal', 0.5),
      grant('state-grant', 'state', 0.1),
      grant('u-fed-grant', 'federal', 0.2),
      grant('city-a-grant', 'city-a', 0.4),
      prog('state-loan', 'state', { kind: 'loan', costShare: 0.1, rate: 0, requiredReturn: null })
    ];
    const share = (offered: string[], kind: 'affordable' | 'market' = 'affordable') =>
      requiredAbsentShare(POOLS, programmes, new Set(offered), kind);
    expect(share(['fed-grant', 'state-grant'])).toBe(0);
    expect(share(['state-grant', 'city-a-grant'])).toBeCloseTo(0.5, 12);
    // the state grant is not required: only the federal half is held back
    expect(share([])).toBeCloseTo(0.5, 12);
    expect(share([], 'market')).toBe(0);
    // the sum is held to 1, the most fundBundle takes
    const big = [grant('fed-grant', 'federal', 0.8), grant('fed-grant-2', 'federal', 0.7)];
    expect(requiredAbsentShare(POOLS, big, new Set(), 'affordable')).toBe(1);
  });

  /** Every programme of the cases above, in one finance. */
  const ALL: Programme[] = [
    grant('fed-grant', 'federal', 0.5),
    grant('state-grant', 'state', 0.1),
    grant('city-a-grant', 'city-a', 0.2),
    grant('city-b-grant', 'city-b', 0.2),
    grant('bank-grant', 'bank', 0.1),
    grant('u-support-grant', 'u-support', 0.2),
    grant('u-fed-grant', 'federal', 0.1),
    prog('bank-afford-loan', 'bank', {
      kind: 'loan',
      costShare: 0.1,
      rate: 0.01,
      requiredReturn: null
    }),
    prog('city-b-guarantee', 'city-b', { kind: 'guarantee', costShare: 0.2, reserve: 0.2 }),
    prog('city-guarantee', 'city-a', { kind: 'guarantee', costShare: 0.3, reserve: 0.1 }, 'market'),
    prog(
      'city-loan',
      'city-a',
      { kind: 'loan', costShare: 0.3, rate: 0.02, requiredReturn: null },
      'market'
    ),
    prog(
      'bank-loan',
      'bank',
      { kind: 'loan', costShare: 0.3, rate: 0.02, requiredReturn: null },
      'market'
    ),
    grant('market-state-grant', 'state', 0.3)
  ].map((g) => (g.id === 'market-state-grant' ? { ...g, reach: 'market', tiers: null } : g));

  it('awardPasses agrees with awardSet', () => {
    const f = indexOf(ALL);
    const rng = mulberry32(0x2a5e);
    let passes = 0;
    let fails = 0;
    let waits = 0;
    for (let n = 0; n < 500; n++) {
      const kind = rng() < 0.5 ? 'market' : 'affordable';
      const bundle = ALL.map((g, i) => (g.reach === kind && rng() < 0.7 ? i : -1)).filter(
        (i) => i >= 0
      );
      const units = 1 + Math.floor(rng() * 200);
      const asks = asksOf(f, kind, bundle, P0, units);
      const money = POOLS.map((_, q) => {
        const r = rng();
        return r < 1 / 3 ? 0 : r < 2 / 3 ? Math.floor((asks.get(q) ?? 0) / 2) : 1e12;
      });
      const avail = (q: number) => money[q];
      const want = awardSet(bundle, kind, P0, units, avail, f) !== null;
      expect(awardPasses(bundle, kind, P0, units, avail, f), `case ${n}`).toBe(want);
      if (want) passes++;
      else fails++;
      if (leaveOut(bundle, kind, P0, units, avail, f).waits) waits++;
    }
    expect(passes).toBeGreaterThan(30);
    expect(fails).toBeGreaterThan(30);
    expect(waits).toBeGreaterThan(30);
  });
  it('an added City grant pool never turns an award into a wait', () => {
    const CITY: PoolKind[] = ['goBond', 'cop', 'generalRevenue', 'dedicatedTax'];
    const rng = mulberry32(0xc17a);
    let awards = 0;
    let shortAdded = 0;
    for (let n = 0; n < 500; n++) {
      const programmes = ALL.filter((g) => g.reach === 'affordable' && rng() < 0.8);
      const kind = CITY[Math.floor(rng() * CITY.length)];
      const added: Pool = {
        id: 'u-add',
        kind,
        label: 'u-add',
        inflows: [],
        debt: kind === 'goBond' || kind === 'cop' ? { rate: 0.04, termYears: 30 } : null,
        leverage: 1
      };
      const share = 0.5 * (1 - rng());
      const f = indexOf(programmes);
      const fAdded = indexOf(
        [...programmes, grant('u-add-grant', 'u-add', share)],
        [...POOLS, added]
      );
      const bundle = programmes.map((_, i) => i).filter(() => rng() < 0.8);
      const withAdded = [...bundle, programmes.length];
      const units = 1 + Math.floor(rng() * 200);
      const money = [...POOLS, added].map(() => {
        const r = rng();
        return r < 0.25 ? 0 : r < 0.5 ? Math.floor(rng() * 4e6 * units) : 1e12;
      });
      const avail = (q: number) => money[q];
      if (awardSet(bundle, 'affordable', P0, units, avail, f) === null) continue;
      awards++;
      const a = awardSet(withAdded, 'affordable', P0, units, avail, fAdded);
      expect(a, `case ${n}`).not.toBeNull();
      // P1: one pot, so the added pool is never left out for holding less than its part
      const q = POOLS.length;
      const part = asksOf(fAdded, 'affordable', a!.set, P0, units).get(q) ?? 0;
      if (part > 0 && money[q] < part) {
        shortAdded++;
        expect(a!.set, `case ${n}`).toContain(programmes.length);
        expect(a!.asks.get(q) ?? 0, `case ${n}`).toBeLessThanOrEqual(money[q]);
      }
    }
    expect(awards).toBeGreaterThan(50);
    expect(shortAdded).toBeGreaterThan(10);
  });
});

describe('the City tier is one pot', () => {
  const P0 = PROTOTYPES[0];
  const units = 10;
  const terms = resolveTerms(MARKET_TERMS);
  const pool = (id: string, kind: PoolKind): Pool => ({
    id,
    kind,
    label: id,
    inflows: [],
    debt: kind === 'goBond' || kind === 'cop' ? { rate: 0.04, termYears: 30 } : null,
    leverage: 1
  });
  const grant = (id: string, p: string, share: number): Programme => ({
    id,
    label: id,
    pool: p,
    reach: 'affordable',
    instrument: { kind: 'grant', share },
    from: A,
    to: null,
    minHomes: 1,
    tiers: { veryLow: 0.5, low: 0.5, moderate: 0, aboveModerate: 0 }
  });
  /** Federal half and City pools of `weights` (shares in proportion), every programme in the bundle. */
  function cities(weights: number[]) {
    const pools = [
      pool('federal', 'federal'),
      ...weights.map((_, k) => pool(`city-${k}`, k % 2 === 0 ? 'generalRevenue' : 'goBond'))
    ];
    const sum = weights.reduce((a, b) => a + b, 0);
    const programmes = [
      grant('fed-grant', 'federal', 0.5),
      ...weights.map((w, k) => grant(`city-${k}-grant`, `city-${k}`, (0.5 * w) / sum))
    ];
    const f = financeIndexOf({ pools, programmes, off: [], slope: 1, terms });
    const bundle = programmes.map((_, i) => i);
    const full = asksOf(f, 'affordable', bundle, P0, units);
    /** The City tier's whole ask, every pool full. */
    const gap = weights.reduce((a, _, k) => a + full.get(k + 1)!, 0);
    return { f, bundle, gap };
  }
  /** What each City pool pays of an award on `held` (by City pool), federal full; null: none. */
  function pays(weights: number[], held: (gap: number) => number[]) {
    const { f, bundle, gap } = cities(weights);
    const money = [1e15, ...held(gap)];
    const avail = (q: number) => money[q];
    const a = awardSet(bundle, 'affordable', P0, units, avail, f);
    expect(awardPasses(bundle, 'affordable', P0, units, avail, f)).toBe(a !== null);
    expect(leaveOut(bundle, 'affordable', P0, units, avail, f).set.length > 1).toBe(a !== null);
    if (a === null) return { gap, paid: null };
    // the price of the bundle is the same whatever the pools hold
    expect(a.set).toEqual(bundle);
    expect(a.priced).toBe(f.price('affordable', bundle, P0));
    const paid = weights.map((_, k) => a.asks.get(k + 1) ?? 0);
    // the asks are what the award grants, programme by programme, and each pool holds it
    weights.forEach((_, k) => {
      expect(a.granted![k + 1]).toBe(paid[k]);
      expect(paid[k]).toBeLessThanOrEqual(money[k + 1]);
    });
    expect(paid.reduce((x, y) => x + y, 0)).toBe(gap);
    return { gap, paid };
  }

  it('with two pools of equal weight holding 30 and 100 against a gap of 100: 30 and 70', () => {
    const r = pays([1, 1], (gap) => [Math.round(0.3 * gap), gap]);
    expect(r.paid).toEqual([Math.round(0.3 * r.gap), r.gap - Math.round(0.3 * r.gap)]);
  });

  it('with 30 and 60 against 100 it is not made', () => {
    const r = pays([1, 1], (gap) => [Math.round(0.3 * gap), Math.round(0.6 * gap)]);
    expect(r.paid).toBeNull();
  });

  it('weights 1, 1 and 2 holding 10, 100 and 100 against 100 pay 10, 30 and 60', () => {
    const r = pays([1, 1, 2], (gap) => [Math.round(0.1 * gap), gap, gap]);
    const first = Math.round(0.1 * r.gap);
    const rest = r.gap - first;
    expect(r.paid![0]).toBe(first);
    expect(Math.abs(r.paid![1] - rest / 3)).toBeLessThanOrEqual(1);
    expect(Math.abs(r.paid![2] - (2 * rest) / 3)).toBeLessThanOrEqual(1);
  });

  it('with every pool holding its part, each pays its part', () => {
    const { f, bundle } = cities([1, 3]);
    const full = asksOf(f, 'affordable', bundle, P0, units);
    const r = pays([1, 3], (gap) => [gap, gap]);
    expect(r.paid).toEqual([full.get(1), full.get(2)]);
  });

  it('a pool holding nothing is not left out: the others pay its part', () => {
    const r = pays([1, 1], (gap) => [0, gap]);
    expect(r.paid).toEqual([0, r.gap]);
  });
});

describe('a state award: one stream, or none', () => {
  const P0 = PROTOTYPES[0];
  const U = uncoveredPerHome('affordable', P0);
  const units = 10;
  const terms = resolveTerms(MARKET_TERMS);
  const pool = (id: string, kind: PoolKind): Pool => ({
    id,
    kind,
    label: id,
    inflows: [],
    debt: null,
    leverage: 1
  });
  // Two state streams, each with one grant programme, in listed order: state-a then state-b.
  const POOLS: Pool[] = [
    pool('federal', 'federal'),
    pool('state-a', 'state'),
    pool('state-b', 'state'),
    pool('city', 'generalRevenue'),
    pool('u-state', 'state')
  ];
  const grant = (id: string, p: string, share: number): Programme => ({
    id,
    label: id,
    pool: p,
    reach: 'affordable',
    instrument: { kind: 'grant', share },
    from: A,
    to: null,
    minHomes: 1,
    tiers: { veryLow: 0.5, low: 0.5, moderate: 0, aboveModerate: 0 }
  });
  const PROGS: Programme[] = [
    grant('fed-grant', 'federal', 0.5),
    grant('sa-grant', 'state-a', 0.1),
    grant('sb-grant', 'state-b', 0.05),
    grant('city-grant', 'city', 0.5)
  ];
  const f = financeIndexOf({ pools: POOLS, programmes: PROGS, off: [], slope: 1, terms });
  const all = [0, 1, 2, 3];
  const q = (id: string) => f.poolOf.get(id)!;
  const availOf =
    (over: Record<string, number>) =>
    (p: number): number =>
      over[POOLS[p].id] ?? 1e12;
  const ids = (set: number[]) => set.map((g) => PROGS[g].id);
  /** The City's ask with the state award of `stream`, or none. */
  const cityAsk = (stream: 'sa-grant' | 'sb-grant' | null) => {
    const set = [0, ...(stream === null ? [] : [stream === 'sa-grant' ? 1 : 2]), 3];
    return asksOf(f, 'affordable', set, P0, units).get(q('city'))!;
  };

  it('a state pool is not required: short, it is dropped; only federal grants are held back', () => {
    expect(poolRuleOf(POOLS[1])).toBe(POOL_DROPS);
    expect(poolRuleOf(POOLS[0])).toBe(POOL_REQUIRED);
    expect(f.requiredGrants.affordable).toEqual([0]);
    expect(requiredAbsentShare(POOLS, PROGS, new Set(['fed-grant']), 'affordable')).toBe(0);
    expect(requiredAbsentShare(POOLS, PROGS, new Set(['sa-grant']), 'affordable')).toBe(0.5);
  });

  it('a set holding two streams prices the first listed only', () => {
    const r = f.price('affordable', all, P0);
    expect(r.items[1].granted).toBeCloseTo(0.1 * U, 6);
    expect(r.items[2].granted).toBe(0);
    expect(r.items[3].granted).toBeCloseTo(0.4 * U, 6);
    expect(r.certain).toBe(true);
  });

  it('takes the first listed stream it can pay whole, and never two', () => {
    const a = awardSet(all, 'affordable', P0, units, availOf({}), f)!;
    expect(ids(a.set)).toEqual(['fed-grant', 'sa-grant', 'city-grant']);
    expect(a.asks.has(q('state-b'))).toBe(false);
    expect(a.asks.get(q('state-a'))).toBe(projectDollars(0.1 * U, units));
    expect(awardPasses(all, 'affordable', P0, units, availOf({}), f)).toBe(true);
  });

  it('a stream short of the whole award is passed over for the next', () => {
    const saAsk = projectDollars(0.1 * U, units);
    const avail = availOf({ 'state-a': saAsk - 1 });
    const a = awardSet(all, 'affordable', P0, units, avail, f)!;
    expect(ids(a.set)).toEqual(['fed-grant', 'sb-grant', 'city-grant']);
    expect(a.asks.get(q('city'))).toBe(cityAsk('sb-grant'));
    expect(awardPasses(all, 'affordable', P0, units, avail, f)).toBe(true);
    // the exact award is paid
    const exact = awardSet(all, 'affordable', P0, units, availOf({ 'state-a': saAsk }), f)!;
    expect(ids(exact.set)).toEqual(['fed-grant', 'sa-grant', 'city-grant']);
  });

  it('with every stream short the City pays that part; the application waits only if the City cannot', () => {
    const none = cityAsk(null);
    expect(none).toBeGreaterThan(cityAsk('sa-grant'));
    expect(none / units).toBeLessThanOrEqual(490_000);
    const avail = availOf({ 'state-a': 0, 'state-b': 0 });
    const a = awardSet(all, 'affordable', P0, units, avail, f)!;
    expect(ids(a.set)).toEqual(['fed-grant', 'city-grant']);
    expect(a.priced.certain).toBe(true);
    expect(a.asks.get(q('city'))).toBe(none);
    const poor = availOf({ 'state-a': 0, 'state-b': 0, city: none - 1 });
    expect(awardSet(all, 'affordable', P0, units, poor, f)).toBeNull();
    expect(awardPasses(all, 'affordable', P0, units, poor, f)).toBe(false);
  });

  it('with federal credits short it waits whatever the state pools hold', () => {
    const fed = projectDollars(0.5 * U, units);
    const avail = availOf({ federal: fed - 1 });
    expect(awardSet(all, 'affordable', P0, units, avail, f)).toBeNull();
    expect(awardPasses(all, 'affordable', P0, units, avail, f)).toBe(false);
  });

  it("a policy's added state pool is a state award, tried after every dataset stream", () => {
    // sec-design-state-bond: an application takes at most one state award, the dataset's
    // streams first in their order, then a policy's added state pools.
    const progs = [...PROGS, grant('u-state-grant', 'u-state', 0.05)];
    const g = financeIndexOf({ pools: POOLS, programmes: progs, off: [], slope: 1, terms });
    const five = [0, 1, 2, 3, 4];
    const idsOf = (set: readonly number[]) => set.map((i) => progs[i].id);
    const a = awardSet(five, 'affordable', P0, units, () => 1e12, g)!;
    expect(idsOf(a.set)).toEqual(['fed-grant', 'sa-grant', 'city-grant']);
    expect(a.asks.has(g.poolOf.get('u-state')!)).toBe(false);
    const streamsShort = (p: number) => (POOLS[p].id.startsWith('state-') ? 0 : 1e12);
    const b = awardSet(five, 'affordable', P0, units, streamsShort, g)!;
    expect(idsOf(b.set)).toEqual(['fed-grant', 'city-grant', 'u-state-grant']);
    expect(b.asks.get(g.poolOf.get('u-state')!)).toBe(projectDollars(0.05 * U, units));
    // a set holding the dataset's streams and the added pool prices the first stream only
    const r = g.price('affordable', five, P0);
    expect(r.items[4].granted).toBe(0);
    // the added pool alone with the dataset's streams short: one award, the added pool's
    const onlyAdded = awardSet([0, 3, 4], 'affordable', P0, units, () => 1e12, g)!;
    expect(idsOf(onlyAdded.set)).toEqual(['fed-grant', 'city-grant', 'u-state-grant']);
  });

  it("a state award is one programme: a policy's grant on a stream's pool is never taken with the stream's own", () => {
    // F1: every grant programme on a pool of kind state is a state award, and an application
    // takes at most one; options are tried by pool, then programme, in index order.
    const progs = [
      ...PROGS,
      grant('u-state-grant', 'u-state', 0.05),
      grant('u-sa-grant', 'state-a', 0.07)
    ];
    const g = financeIndexOf({ pools: POOLS, programmes: progs, off: [], slope: 1, terms });
    const six = [0, 1, 2, 3, 4, 5];
    const idsOf = (set: readonly number[]) => set.map((i) => progs[i].id);
    const a = awardSet(six, 'affordable', P0, units, () => 1e12, g)!;
    expect(idsOf(a.set)).toEqual(['fed-grant', 'sa-grant', 'city-grant']);
    expect(a.asks.get(g.poolOf.get('state-a')!)).toBe(projectDollars(0.1 * U, units));
    // the price of a set holding both prices the stream's own only
    const r = g.price('affordable', six, P0);
    expect(r.items[1].granted).toBeCloseTo(0.1 * U, 6);
    expect(r.items[5].granted).toBe(0);
    // state-a short of its own grant but not of the policy's: the policy's grant alone
    const saAsk = projectDollars(0.1 * U, units);
    const uAsk = projectDollars(0.07 * U, units);
    const mid = (p: number) => (POOLS[p].id === 'state-a' ? saAsk - 1 : 1e12);
    expect(uAsk).toBeLessThan(saAsk - 1);
    const b = awardSet(six, 'affordable', P0, units, mid, g)!;
    expect(idsOf(b.set)).toEqual(['fed-grant', 'city-grant', 'u-sa-grant']);
    expect(b.asks.get(g.poolOf.get('state-a')!)).toBe(uAsk);
    // awardPasses agrees with awardSet, and no set holds two state programmes
    const rng = mulberry32(0x0e5a);
    let passes = 0;
    let policyGrant = 0;
    for (let n = 0; n < 400; n++) {
      const bundle = progs.map((_, i) => (rng() < 0.75 ? i : -1)).filter((i) => i >= 0);
      const u = 1 + Math.floor(rng() * 200);
      const money = POOLS.map(() => {
        const x = rng();
        return x < 0.3 ? 0 : x < 0.6 ? Math.floor(rng() * 6e5 * u) : 1e12;
      });
      const avail = (p: number) => money[p];
      const got = awardSet(bundle, 'affordable', P0, u, avail, g);
      expect(awardPasses(bundle, 'affordable', P0, u, avail, g), `case ${n}`).toBe(got !== null);
      if (got === null) continue;
      passes++;
      const state = got.set.filter((i) => g.streamPool[i] >= 0);
      expect(state.length, `case ${n}`).toBeLessThanOrEqual(1);
      expect(got.set.includes(1) && got.set.includes(5)).toBe(false);
      if (state[0] === 5) policyGrant++;
    }
    expect(passes).toBeGreaterThan(30);
    expect(policyGrant).toBeGreaterThan(0);
  });

  it('everAwardable: false only when the City ceiling caps the application or its federal programme is not offered', () => {
    expect(everAwardable(all, 'affordable', P0, units, f)).toBe(true);
    // whatever the pools hold now
    expect(awardPasses(all, 'affordable', P0, units, availOf({ city: 0 }), f)).toBe(false);
    expect(everAwardable(all, 'affordable', P0, units, f)).toBe(true);
    // federal not offered: never awardable
    expect(everAwardable([1, 2, 3], 'affordable', P0, units, f)).toBe(false);
    // the City ceiling caps it: never awardable
    const capped = financeIndexOf({
      pools: POOLS,
      programmes: [grant('fed-grant', 'federal', 0.3), ...PROGS.slice(1)],
      off: [],
      slope: 1,
      terms
    });
    expect(capped.price('affordable', [0, 2, 3], P0).certain).toBe(false);
    expect(everAwardable([0, 2, 3], 'affordable', P0, units, capped)).toBe(false);
  });

  it('awardPasses agrees with awardSet on random bundles and money over two streams', () => {
    const progs = [
      ...PROGS,
      grant('u-state-grant', 'u-state', 0.05),
      {
        ...grant('city-loan', 'city', 0),
        instrument: { kind: 'loan', costShare: 0.2, rate: 0.01, requiredReturn: null }
      } as Programme
    ];
    const g = financeIndexOf({ pools: POOLS, programmes: progs, off: [], slope: 1, terms });
    const rng = mulberry32(0x5a7e);
    let passes = 0;
    let fails = 0;
    let streamB = 0;
    for (let n = 0; n < 500; n++) {
      const bundle = progs.map((_, i) => (rng() < 0.75 ? i : -1)).filter((i) => i >= 0);
      const u = 1 + Math.floor(rng() * 200);
      const money = POOLS.map(() => {
        const r = rng();
        return r < 0.3 ? 0 : r < 0.6 ? Math.floor(rng() * 6e5 * u) : 1e12;
      });
      const avail = (p: number) => money[p];
      const a = awardSet(bundle, 'affordable', P0, u, avail, g);
      expect(awardPasses(bundle, 'affordable', P0, u, avail, g), `case ${n}`).toBe(a !== null);
      if (a === null) fails++;
      else {
        passes++;
        const streams = a.set.filter((i) => i === 1 || i === 2 || i === 4);
        expect(streams.length).toBeLessThanOrEqual(1);
        if (streams[0] === 2) streamB++;
      }
    }
    expect(passes).toBeGreaterThan(30);
    expect(fails).toBeGreaterThan(30);
    expect(streamB).toBeGreaterThan(5);
  });
});
