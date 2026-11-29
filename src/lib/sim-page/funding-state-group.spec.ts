// The pool name `state` in a policy is the state group: every state stream's pool. These specs
// run on a dataset with two state streams (no pool named `state`) and on today's single pool.
import { describe, expect, it } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import { buildFinance } from '$lib/sim/levers/finance';
import type { FinanceLevers } from '$lib/sim/levers/types';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { dayOf } from '$lib/sim/world/dates';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration } from '$lib/timelapse/types';
import { fundingPresets } from './funding-presets';
import { reconcileFunding } from './funding-reconcile';
import { scaleLines } from './funding-view';
import { DEFAULT_POLICY } from './policy';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);

function twoStreams() {
  const b = baselineFixture(FIXTURE_AS_OF);
  const split = (pools: typeof b.finance.pools) =>
    pools.flatMap((p) =>
      p.id === 'state'
        ? [
            { ...p, id: 'state-a', label: 'State A' },
            { ...p, id: 'state-b', label: 'State B' }
          ]
        : [p]
    );
  b.finance.pools = split(b.finance.pools);
  b.baselineFunding.pools = split(b.baselineFunding.pools);
  const prog = (progs: typeof b.finance.programmes) =>
    progs.flatMap((g) =>
      g.pool === 'state'
        ? [
            { ...g, id: 'baseline-state-a', pool: 'state-a' },
            { ...g, id: 'baseline-state-b', pool: 'state-b' }
          ]
        : [g]
    );
  b.finance.programmes = prog(b.finance.programmes);
  b.baselineFunding.programmes = prog(b.baselineFunding.programmes);
  return b;
}

const calOf = (b: ReturnType<typeof baselineFixture>): Calibration => ({
  ...miniCal,
  asOf: FIXTURE_AS_OF,
  market: miniMarket(),
  baselineFunding: b.baselineFunding
});
const two = twoStreams();
const calTwo = calOf(two);
const calOne = calOf(baselineFixture(FIXTURE_AS_OF));
const from = dayOf(2027, 7, 1);
const withScale = (baselineScale: FinanceLevers['baselineScale']): FinanceLevers => ({
  ...structuredClone(DEFAULT_POLICY.funding),
  baselineScale
});

describe('the state group on a dataset with two state streams', () => {
  it('reconcile keeps a `state` entry', () => {
    const f = withScale([{ pool: 'state', from, scale: 2 }]);
    const r = reconcileFunding(f, calTwo);
    expect(r.report.droppedScales).toEqual([]);
    expect(r.funding).toBe(f);
  });

  it('reconcile keeps a `state` entry but drops a programme whose pool is `state`', () => {
    const f = withScale([{ pool: 'state', from, scale: 0 }]);
    f.programmes = [
      { ...baselineFixture().finance.programmes[0], id: 'p-state', label: 'P', pool: 'state' }
    ];
    const r = reconcileFunding(f, calTwo);
    expect(r.funding.baselineScale).toEqual([{ pool: 'state', from, scale: 0 }]);
    expect(r.report.droppedProgrammes.map((g) => g.id)).toEqual(['p-state']);
    expect(r.funding.programmes).toEqual([]);
  });

  it('reconcile drops a `state` entry when the data has no state pool', () => {
    const b = baselineFixture(FIXTURE_AS_OF);
    b.baselineFunding.pools = b.baselineFunding.pools.filter((p) => p.kind !== 'state');
    const f = withScale([{ pool: 'state', from, scale: 2 }]);
    expect(reconcileFunding(f, calOf(b)).report.droppedScales).toEqual([{ pool: 'state', from }]);
  });

  it('state-off, retired, resolves by id, names `state` and switches every stream off', () => {
    const preset = fundingPresets(calTwo).find((p) => p.id === 'state-off')!;
    expect(preset).toMatchObject({ available: true, retired: true });
    expect(preset.baselineScale.every((e) => e.pool === 'state' && e.scale === 0)).toBe(true);
    const built = buildFinance(two.finance, withScale(preset.baselineScale), FIXTURE_AS_OF)!;
    const from = preset.baselineScale[0].from;
    expect(built.off).toEqual([
      ...two.finance.off,
      { pool: 'state-a', from, to: null },
      { pool: 'state-b', from, to: null }
    ]);
  });

  it('state-double names `state` and buildFinance applies it to both', () => {
    const preset = fundingPresets(calTwo).find((p) => p.id === 'state-double')!;
    expect(preset.available).toBe(true);
    const scales = preset.baselineScale;
    expect(scales.length).toBeGreaterThan(0);
    expect(scales.every((e) => e.pool === 'state')).toBe(true);
    const base = buildFinance(two.finance, withScale([]), FIXTURE_AS_OF);
    const built = buildFinance(two.finance, withScale(scales), FIXTURE_AS_OF)!;
    expect(built).not.toBe(base);
    for (const sid of ['state-a', 'state-b']) {
      const before = two.finance.pools.find((p) => p.id === sid)!;
      const after = built.pools.find((p) => p.id === sid)!;
      expect(after.inflows).not.toEqual(before.inflows);
    }
  });

  it('the editor shows one "State money" row', () => {
    const f = withScale([{ pool: 'state', from, scale: 0 }]);
    const lines = scaleLines(f, calTwo.baselineFunding!, 'state');
    expect(lines.map((l) => [l.name, l.text])).toEqual([
      ['State money', 'From July 2027: switched off']
    ]);
  });

  it('a dated change on one stream keeps its own row', () => {
    const f = withScale([{ pool: 'state-a', from, scale: 2 }]);
    const lines = scaleLines(f, calTwo.baselineFunding!, 'state');
    expect(lines.map((l) => l.name)).toEqual(['State A']);
  });
});

describe("the state group on today's single pool `state`", () => {
  it('reconcile keeps the entry; the preset names `state`; the row keeps the pool label', () => {
    const f = withScale([{ pool: 'state', from, scale: 2 }]);
    expect(reconcileFunding(f, calOne).funding).toBe(f);
    const preset = fundingPresets(calOne).find((p) => p.id === 'state-double')!;
    expect(preset.baselineScale.map((e) => e.pool)).toEqual(['state', 'state']);
    expect(preset.baselineScale[0]).toEqual({ pool: 'state', from, scale: 2 });
    const lines = scaleLines(f, calOne.baselineFunding!, 'state');
    expect(lines.map((l) => l.name)).toEqual(['state']);
  });
});
