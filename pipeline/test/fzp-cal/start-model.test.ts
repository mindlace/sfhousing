import { describe, expect, it } from 'vitest';
import type { InitiationModel } from '../../../src/lib/timelapse/types';
import type { CalOutput } from '../../lib/fzp-cal/calibrate';
import {
  INITIAL_EDGES,
  TERM_ORDER,
  initiationProblems,
  startModelProblems
} from '../../lib/fzp-cal/initiation';
import { PANEL_FEATURES } from '../../lib/fzp-cal/panel';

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
