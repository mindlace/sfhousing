import { describe, expect, it } from 'vitest';
import {
  MARKET_TERMS,
  PROTOTYPES,
  costPerHome,
  resolveTerms,
  uncoveredPerHome
} from '../../finance';
import type { Pool, PoolKind, Programme } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import {
  PIPELINE_RECORDED,
  financeIndexOf,
  inflowArrivals,
  isOff,
  isOffered,
  requiredAbsentShare,
  type FinanceIndex
} from './funding';
import { tinyStack } from '../fixtures/tiny-queue';
import type { SimInput } from '../input/types';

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

describe('PIPELINE_RECORDED', () => {
  it('is the money-page statement: tier 0, the City list and the 109.3 reports', () => {
    expect(PIPELINE_RECORDED).toEqual({
      tier: 0,
      label: 'Projects already in the pipeline load as recorded',
      sources: [
        {
          label: 'DataSF MOHCD Affordable Housing Pipeline',
          url: 'https://data.sf.gov/d/aaxw-2cb8'
        },
        {
          label: "MOHCD's reports to the Board of Supervisors (Administrative Code 109.3)",
          url: 'https://api.sf.gov/documents/61647/2026_Q1Q2_BOS_Pipeline_Report.pdf'
        }
      ],
      method:
        "Each new 100% affordable project on the City's list loads at its recorded stage. City " +
        "money committed to it and not yet spent is held in the City's sources from the first " +
        'day, and its State awards load as recorded. Money it took before the data date is on ' +
        'its card and in no total.'
    });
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
  const proto = PROTOTYPES[0];
  const ample = (): Finance => tinyStack({ asOf: A });
  const bundleOf = (f: FinanceIndex) => f.finance.programmes.map((_, i) => i);
  const bondStack = (share: number) =>
    tinyStack({
      asOf: A,
      bond: {
        share,
        from: A,
        inflows: [{ kind: 'yearly', from: A, to: null, dollarsPerYear: 1_000_000_000_000 }]
      }
    });

  it('a bond in the City tier splits what the tier has left', () => {
    const f = financeIndexOf(bondStack(0.5));
    const r = f.price('affordable', bundleOf(f), proto);
    expect(Math.abs(r.coverage - 1)).toBeLessThan(1e-9);
    expect(r.items[2].granted).toBeCloseTo(123176.65, 2);
    expect(r.items[3].granted).toBeCloseTo(176850.35, 2);
    expect(r.items[2].granted + r.items[3].granted).toBeCloseTo(300027, 2);
  });
  it('the price memo returns one result per set, and the affordable kind ignores the prototype', () => {
    const f = financeIndexOf(ample());
    expect(f.price('affordable', [0, 1], PROTOTYPES[0])).toBe(
      f.price('affordable', [0, 1], PROTOTYPES[4])
    );
    expect(financeIndexOf(f.finance)).toBe(f);
  });
});

describe('the money-limited award rule', () => {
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
});

describe('a state award: one stream, or none', () => {
  const P0 = PROTOTYPES[0];
  const U = uncoveredPerHome('affordable', P0);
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
  const f = financeIndexOf({ pools: POOLS, programmes: PROGS, off: [], terms });
  const all = [0, 1, 2, 3];

  it('a state pool is not required: short, it is dropped; only federal grants are held back', () => {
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
});
