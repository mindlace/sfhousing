import { describe, expect, it } from 'vitest';
import type { InitiationModel } from '../../../src/lib/timelapse/types';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import {
  INITIAL_EDGES,
  POOLED_FEATURES,
  POOL_STANDARD_ERRORS,
  TERM_ORDER,
  fitPooled,
  initiationProblems,
  startModelProblems
} from '../../lib/fzp-cal/initiation';
import { PANEL_FEATURES, type FitCell } from '../../lib/fzp-cal/panel';

const modelWith = (features: readonly string[]) =>
  ({
    kind: 'logit-monthly',
    intercept: 0,
    terms: features.map((feature) => ({ feature, bins: [0], coef: [0] }))
  }) as unknown as InitiationModel;

describe('the start model terms', () => {
  it('fits valueOverCost and no choiceMargin term', () => {
    expect(TERM_ORDER).toContain('valueOverCost');
    expect(TERM_ORDER).not.toContain('choiceMargin');
    expect([...PANEL_FEATURES]).toEqual(TERM_ORDER);
    expect(INITIAL_EDGES.valueOverCost).toEqual([0, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25]);
  });
  it('startModelProblems names a choiceMargin term and passes the term order', () => {
    expect(startModelProblems(modelWith(['potentialRatio', 'choiceMargin']))).toHaveLength(1);
    expect(startModelProblems(modelWith(TERM_ORDER))).toEqual([]);
    expect(
      initiationProblems({
        calibration: { initiation: modelWith(['choiceMargin']) }
      } as unknown as CalOutput)
    ).toEqual(['initiation: the start model has a choiceMargin term']);
  });
});

type PooledTerm = (typeof POOLED_FEATURES)[number] | 'existingUnits';

/**
 * Cells for two terms: one block where the first term's bins vary (the second at bin 0), one where
 * the second term's bins vary (the first at bin 0); 20,000 months per bin in each block.
 */
function cells(x: { vocEvents?: number[]; euEvents?: number[]; exposure?: number[] }): FitCell[] {
  const voc = x.vocEvents ?? [100, 150, 200];
  const eu = x.euEvents ?? [100, 150, 200];
  const exposure = x.exposure ?? voc.map(() => 20_000);
  const out: FitCell[] = [];
  voc.forEach((events, b) => {
    if (exposure[b] > 0) out.push({ bins: [b, 0], basis: 0, exposure: exposure[b], events });
  });
  eu.forEach((events, b) => out.push({ bins: [0, b], basis: 0, exposure: 20_000, events }));
  return out;
}

describe('fitPooled', () => {
  const terms: PooledTerm[] = ['valueOverCost', 'existingUnits'];
  const edges = [
    [0, 1, 2],
    [0, 1, 2]
  ];

  it('pools a fall of about one standard error', () => {
    // valueOverCost bins 1 and 2: 200 and 180 events
    const r = fitPooled(cells({ vocEvents: [100, 200, 180] }), terms, edges, 1);
    expect(r.poolings).toHaveLength(1);
    expect(r.poolings[0]).toMatchObject({ feature: 'valueOverCost', lo: 1, hi: 2 });
    expect(r.poolings[0].fall / r.poolings[0].standardError).toBeGreaterThan(0.8);
    expect(r.poolings[0].fall / r.poolings[0].standardError).toBeLessThanOrEqual(2);
    expect(r.edges[0]).toEqual([0, 1]);
    expect(r.map[0]).toEqual([0, 1, 1]);
    expect(r.fit.coef[0]).toHaveLength(2);
    expect(r.keptFalls).toEqual([]);
  });

  it('keeps a fall of three standard errors and lists it', () => {
    // bins 1 and 2: 200 and 140 events (about 3.2 standard errors)
    const r = fitPooled(cells({ vocEvents: [100, 200, 140] }), terms, edges, 1);
    expect(r.poolings).toEqual([]);
    expect(r.edges[0]).toEqual([0, 1, 2]);
    expect(r.keptFalls).toHaveLength(1);
    expect(r.keptFalls[0]).toMatchObject({ feature: 'valueOverCost', atBin: 1 });
    expect(r.keptFalls[0].fall / r.keptFalls[0].standardError).toBeGreaterThan(2);
    expect(r.keptFalls[0].fall).toBeCloseTo(r.fit.coef[0][1] - r.fit.coef[0][2], 12);
  });

  it('touches no feature but the three', () => {
    // existingUnits with a one-standard-error fall: edges unchanged, nothing pooled or kept for it
    const r = fitPooled(cells({ euEvents: [100, 200, 180] }), terms, edges, 1);
    expect(r.fit.coef[1][2]).toBeLessThan(r.fit.coef[1][1]);
    expect(r.edges[1]).toEqual([0, 1, 2]);
    expect(r.map[1]).toEqual([0, 1, 2]);
    expect(r.poolings.some((p) => p.feature === 'existingUnits')).toBe(false);
    expect(r.keptFalls.some((k) => k.feature === 'existingUnits')).toBe(false);
  });

  it('pools a fall whose standard error is not finite', () => {
    // lambda 0: valueOverCost bin 1 has no exposure (aliased, dropped at 0) under a bin 0 above it
    const r = fitPooled(
      cells({ vocEvents: [300, 0, 100], exposure: [20_000, 0, 20_000] }),
      terms,
      edges,
      0
    );
    expect(r.poolings.length).toBeGreaterThanOrEqual(1);
    expect(r.poolings[0]).toMatchObject({ feature: 'valueOverCost', lo: 0, hi: 1 });
    expect(Number.isFinite(r.poolings[0].standardError)).toBe(false);
    for (const k of r.keptFalls) expect(Number.isFinite(k.standardError)).toBe(true);
  });

  it('restarts the scan after a pooling until a full pass pools nothing', () => {
    // potentialRatio with two small falls in a row: both pooled, coefficients non-decreasing after
    const r = fitPooled(
      cells({ vocEvents: [100, 200, 185, 175] }),
      ['potentialRatio', 'existingUnits'],
      [
        [0, 1, 2, 3],
        [0, 1, 2]
      ],
      1
    );
    expect(r.poolings.map((p) => [p.feature, p.lo, p.hi])).toEqual([
      ['potentialRatio', 1, 2],
      ['potentialRatio', 1, 3]
    ]);
    expect(r.edges[0]).toEqual([0, 1]);
    expect(r.map[0]).toEqual([0, 1, 1, 1]);
    const coef = r.fit.coef[0];
    for (let i = 1; i < coef.length; i++) expect(coef[i]).toBeGreaterThanOrEqual(coef[i - 1]);
    expect(r.keptFalls).toEqual([]);
  });

  it('scans potentialRatio, storiesGap and valueOverCost', () => {
    expect([...POOLED_FEATURES]).toEqual(['potentialRatio', 'storiesGap', 'valueOverCost']);
    expect(POOL_STANDARD_ERRORS).toBe(2);
  });
});
