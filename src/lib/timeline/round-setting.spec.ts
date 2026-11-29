import { describe, expect, it } from 'vitest';
import { PolicyFormatError } from '$lib/sim-page/policy';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import { parseRoundSetting, reconcileRoundSetting } from './round-setting';

const cal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);

describe('the round setting id', () => {
  it('accepts a setting id', () => {
    expect(parseRoundSetting('today-holds', 'rounds')).toBe('today-holds');
    expect(parseRoundSetting('a'.repeat(40), 'rounds')).toBe('a'.repeat(40));
  });

  it.each(['', 'a'.repeat(41), 'Today-holds', 'today holds', 7])(
    'refuses what is not a setting id: %j',
    (bad) => {
      let err: unknown;
      try {
        parseRoundSetting(bad, 'rounds');
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(PolicyFormatError);
      expect((err as PolicyFormatError).path).toBe('rounds');
    }
  );

  it('reconcile is neutral', () => {
    expect(reconcileRoundSetting('crunch-2021', cal)).toEqual({
      rounds: 'crunch-2021',
      dropped: false
    });
    expect(reconcileRoundSetting(undefined, cal)).toEqual({ rounds: undefined, dropped: false });
  });
});
