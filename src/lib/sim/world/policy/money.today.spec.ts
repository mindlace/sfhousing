import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { baselineFixture } from '$lib/sim/levers/fixtures/finance';
import { miniFinance } from '$lib/sim/world/fixtures/money-mini';
import type { SimInput } from '$lib/sim/world/input/types';
import { canonicalJson } from '$lib/sim-page/policy';
import type { SimPolicy4 } from '$lib/timeline/policy4';
import type { Pool, Programme } from '$lib/timelapse/types';
import { monthFirstDay } from '../months';
import { inForceAt, moneyLeversOf } from './combine';
import { createMoneyTrack } from './money';
import { AS_OF, baselinePolicy, fundPolicy, miniDoc, off, termsPolicy } from './test/fixtures';

// Today's money frames, pinned before the rounds frame (money-frame Task 3): with no `rounds` in
// the input the track must build these frames byte for byte. Hashes, not frames: the whole frames
// of 120 months would make a snapshot of several MB, and so would the keys, which hold the pool
// and programme definitions.

type Finance = NonNullable<SimInput['finance']>;
const first = (m: number) => monthFirstDay(AS_OF, m);

/** `v` with every typed array turned into a plain array. */
function plain(v: unknown): unknown {
  if (ArrayBuffer.isView(v)) return Array.from(v as unknown as ArrayLike<number>);
  if (Array.isArray(v)) return v.map(plain);
  if (typeof v === 'object' && v !== null)
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const hashOf = (frame: unknown) => sha(canonicalJson(plain(frame)));

const addedPool = (id: string): Pool => ({
  id,
  kind: 'generalRevenue',
  label: id,
  inflows: [{ kind: 'yearly', from: AS_OF + 40, to: null, dollarsPerYear: 5_000_000 }],
  debt: null,
  leverage: 1
});

const addedGrant = (id: string, pool: string): Programme => ({
  id,
  label: id,
  pool,
  reach: 'affordable',
  instrument: { kind: 'grant', share: 0.15 },
  from: AS_OF,
  to: null,
  minHomes: 2,
  tiers: { veryLow: 0.4, low: 0.4, moderate: 0.2, aboveModerate: 0 }
});

/** The golden documents on a dataset whose pools are `city`, `state` and `federal` by id. */
function golden(ids: { city: string; federal: string }): [string, SimPolicy4][] {
  const fund = (id: string, months?: [number, number | null][]) =>
    fundPolicy(
      id,
      `u-${id}`,
      addedPool(`u-${id}`),
      [addedGrant(`u-${id}-grant`, `u-${id}`)],
      months
    );
  return [
    ['empty', miniDoc()],
    [
      'baseline scales',
      miniDoc(
        baselinePolicy('b', [
          { pool: ids.city, from: first(13), scale: 1.5 },
          { pool: 'state', from: first(13), scale: 0 },
          { pool: ids.federal, from: first(13), scale: 1.5 }
        ])
      )
    ],
    ['fund', miniDoc(fund('f'))],
    ['fund off', miniDoc(off(fund('f')))],
    ['terms', miniDoc(termsPolicy('t', { guaranteeRateCut: 0.01 }))],
    ['fund 24 to 60', miniDoc(fund('g', [[24, 60]]))]
  ];
}

function framesOf(doc: SimPolicy4, finance: Finance) {
  const t = createMoneyTrack(doc, { asOf: AS_OF, finance });
  return Array.from({ length: 120 }, (_, k) => {
    const r = t.month(k + 1, moneyLeversOf(inForceAt(doc, first(k + 1))));
    expect(r).not.toBeNull();
    return [sha(r!.key), hashOf(r!.frame)];
  });
}

describe('the money track without rounds', () => {
  it("with no rounds in the input the frames are today's", () => {
    const mini = miniFinance(AS_OF);
    delete mini.rounds;
    delete mini.roundSetting;
    const datasets: [string, Finance, { city: string; federal: string }][] = [
      ['baselineFixture', baselineFixture(AS_OF).finance, { city: 'city-a', federal: 'federal' }],
      ['miniFinance', mini, { city: 'city-general', federal: 'federal-tax-credits' }]
    ];
    for (const [name, finance, ids] of datasets)
      for (const [label, doc] of golden(ids))
        expect(framesOf(doc, structuredClone(finance))).toMatchSnapshot(`${name}: ${label}`);
  });
});
