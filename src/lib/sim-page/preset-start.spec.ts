// presetStartMonth: a preset's first month from its earliest start (funding-dates F2).
import { describe, expect, it, vi } from 'vitest';
import { baselineFixture, FIXTURE_AS_OF } from '$lib/sim/levers/fixtures/finance';
import { dayOf } from '$lib/sim/world/dates';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniMarket } from '$lib/sim/world/fixtures/mini-market';
import { monthOfDay } from '$lib/sim/world/months';
import { parseCalibration } from '$lib/timelapse/model';
import type { Calibration, Provenance } from '$lib/timelapse/types';
import { fundingPresets, presetStartMonth, type FundingPreset } from './funding-presets';
import { EARLIEST, type EarliestStart } from './funding-sources';

vi.mock('./funding-sources', async (orig) => {
  const real = await orig<typeof import('./funding-sources')>();
  return {
    ...real,
    ELECTION_DAYS: {
      ...real.ELECTION_DAYS,
      value: [dayOf(2027, 6, 8), dayOf(2028, 3, 5), dayOf(2028, 11, 7)]
    }
  };
});

const cal: Calibration = {
  ...parseCalibration(structuredClone(miniCalibrationJson) as unknown),
  asOf: FIXTURE_AS_OF,
  market: miniMarket(),
  baselineFunding: baselineFixture(FIXTURE_AS_OF).baselineFunding
};
const P4: Provenance = { tier: 4, label: 'test (invented)', sources: [], method: 'test' };
const PRESET = fundingPresets(cal)[0];
const at = (after: EarliestStart['after'], lagMonths = 0): FundingPreset => ({
  ...PRESET,
  earliest: { after, lagMonths, provenance: P4 }
});

describe('presetStartMonth', () => {
  it('a city budget from 2026-11-27 starts in the month holding 2027-07-01', () => {
    const asOf = dayOf(2026, 11, 27);
    expect(presetStartMonth(at('city-budget'), asOf, 480)).toBe(
      monthOfDay(asOf, dayOf(2027, 7, 1))
    );
  });

  it('a city budget from 2027-03-01 starts in the month holding 2028-07-01', () => {
    const asOf = dayOf(2027, 3, 1);
    expect(presetStartMonth(at('city-budget'), asOf, 480)).toBe(
      monthOfDay(asOf, dayOf(2028, 7, 1))
    );
  });

  it('an election takes the first listed day at least six months out, plus its lag', () => {
    const asOf = dayOf(2026, 11, 27);
    expect(presetStartMonth(at('election', 3), asOf, 480)).toBe(
      monthOfDay(asOf, dayOf(2027, 6, 8)) + 3
    );
    expect(presetStartMonth(at('election'), dayOf(2027, 1, 1), 480)).toBe(
      monthOfDay(dayOf(2027, 1, 1), dayOf(2028, 3, 5))
    );
  });

  it('a start past the window is held to its last month; no entry gives 1', () => {
    expect(presetStartMonth(at('federal-year', 600), dayOf(2026, 11, 27), 480)).toBe(480);
    const presets = fundingPresets(cal);
    const withEntry = presets.filter((p) => p.id in EARLIEST);
    expect(withEntry.length).toBeGreaterThan(0);
    for (const p of presets.filter((q) => !(q.id in EARLIEST)))
      expect(presetStartMonth(p, cal.asOf, 480)).toBe(1);
    for (const p of withEntry) expect(presetStartMonth(p, cal.asOf, 480)).toBeGreaterThan(1);
  });

  it('edges', () => {
    expect(presetStartMonth(at('election'), dayOf(2028, 6, 1), 480)).toBe(480);
    expect(presetStartMonth(at('federal-year'), dayOf(2026, 8, 31), 480)).toBe(
      monthOfDay(dayOf(2026, 8, 31), dayOf(2027, 10, 1))
    );
  });
});
