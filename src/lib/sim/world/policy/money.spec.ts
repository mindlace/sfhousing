import { describe, expect, it } from 'vitest';
import { baselineFixture, fundingOnly } from '$lib/sim/levers/fixtures/finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { Inflow, Pool, Programme } from '$lib/timelapse/types';
import { monthFirstDay } from '../months';
import { inForceAt, moneyLeversOf } from './combine';
import { createMoneyTrack } from './money';
import { AS_OF, fundPolicy, miniDoc, type Months } from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;
const BASE = (): Finance => baselineFixture(AS_OF).finance;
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

describe('without finance', () => {
  it('month is null', () => {
    const doc = miniDoc(fund('f', pool('u-a'), [prog('u-pa', 'u-a')]));
    const t = createMoneyTrack(doc, { asOf: AS_OF, finance: undefined });
    expect(t.month(1, moneyLeversOf(inForceAt(doc, first(1))))).toBeNull();
  });

  it('month is null for finance with no rounds', () => {
    const doc = miniDoc(fund('f', pool('u-a'), [prog('u-pa', 'u-a')]));
    const finance = BASE();
    expect(finance.rounds).toBeUndefined();
    const t = createMoneyTrack(doc, { asOf: AS_OF, finance });
    for (let m = 1; m <= 24; m++)
      expect(t.month(m, moneyLeversOf(inForceAt(doc, first(m))))).toBeNull();
  });
});
