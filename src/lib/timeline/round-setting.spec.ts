import { describe, expect, it } from 'vitest';
import { PolicyFormatError } from '$lib/sim-page/policy';
import { miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { MAX_PLAN_BYTES } from '$lib/plan';
import { parseCalibration } from '$lib/timelapse/model';
import { DEFAULT_POLICY4 } from './policy4';
import { parseRoundSetting, reconcileRoundSetting } from './round-setting';
import { serializeSimDoc4, simDoc4Problems, type SimDoc4 } from './sim-doc4';

const cal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);
const withRounds = { ...cal, rounds: miniRoundsModel() };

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

  it('reconcile keeps a setting the data has', () => {
    expect(reconcileRoundSetting('crunch-2021', withRounds)).toEqual({
      rounds: 'crunch-2021',
      dropped: false
    });
  });

  it('reconcile drops a setting the data lacks', () => {
    expect(reconcileRoundSetting('gone', withRounds)).toEqual({ rounds: undefined, dropped: true });
  });

  it('reconcile of an absent setting is absent', () => {
    expect(reconcileRoundSetting(undefined, withRounds)).toEqual({
      rounds: undefined,
      dropped: false
    });
  });

  it('reconcile on data with no rounds is absent, not dropped', () => {
    expect(reconcileRoundSetting('crunch-2021', cal)).toEqual({
      rounds: undefined,
      dropped: false
    });
  });

  it('the size limit counts rounds', () => {
    const size = (x: SimDoc4) => new TextEncoder().encode(serializeSimDoc4(x)).byteLength;
    const base: SimDoc4 = {
      schema: 4,
      kind: 'sim',
      datasetVersion: 'fixture-0',
      title: '',
      policy: DEFAULT_POLICY4
    };
    // Pad the title so the document serializes to MAX_PLAN_BYTES - 10 bytes.
    const d: SimDoc4 = { ...base, title: 'x'.repeat(MAX_PLAN_BYTES - 10 - size(base)) };
    expect(size(d)).toBe(MAX_PLAN_BYTES - 10);
    expect(simDoc4Problems(d)).toEqual([]);
    expect(simDoc4Problems({ ...d, rounds: 'crunch-2021' }).map((e) => e.code)).toEqual([
      'too-large'
    ]);
  });
});
