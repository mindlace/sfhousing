// The discretionary-share figure is a percent of projects: the preset's 0..1 route share times 100.
// The preset's share is 0, so a share of 0.1 is put in its place here.
import { describe, expect, it, vi } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration } from '$lib/timelapse/types';
import { entryOf } from './catalogue/rounds';
import { figureOf, figureText } from './reward-cards';

vi.mock('$lib/sim-page/timing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/sim-page/timing')>();
  return {
    ...actual,
    resolvePreset: (...args: Parameters<typeof actual.resolvePreset>) => {
      const resolved = actual.resolvePreset(...args);
      return args[0] === 'noDiscretionary'
        ? {
            ...resolved,
            presetRouteShares: { ...resolved.presetRouteShares, discretionary: 0.1 }
          }
        : resolved;
    }
  };
});

const cal: Calibration = {
  ...parseCalibration(structuredClone(miniCalibrationJson) as unknown),
  asOf: FIXTURE_AS_OF,
  market: miniMarket(),
  baselineFunding: baselineFixture(FIXTURE_AS_OF).baselineFunding
};

describe('the discretionary-share figure', () => {
  it('prints a share of 0.1 as 10%', () => {
    const f = figureOf(entryOf('no-discretionary')!, cal)!;
    expect(f.unit).toBe('percent');
    expect(f.amount).toBeCloseTo(10);
    expect(figureText(f)).toBe('10%');
  });
});
