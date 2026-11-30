import { describe, expect, it } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration } from '$lib/timelapse/types';
import { fundingPresets } from './funding-presets';
import { regionalBond, renewalPresets } from './funding-renewals';

const miniCal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const cal: Calibration = {
  ...miniCal,
  baselineFunding: baselineFixture(FIXTURE_AS_OF).baselineFunding
};

describe('funding renewals', () => {
  it('offers no renewal yet and no regional bond', () => {
    expect(renewalPresets(cal)).toEqual([]);
    expect(regionalBond(cal)).toBeNull();
    expect(regionalBond(cal, 20_000)).toBeNull();
  });

  it('the preset list keeps one unavailable regional bond', () => {
    const list = fundingPresets(cal);
    const bonds = list.filter((p) => p.id === 'regional-bond');
    expect(bonds).toHaveLength(1);
    expect(bonds[0].available).toBe(false);
    const ids = list.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
