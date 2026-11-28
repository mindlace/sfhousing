import { describe, expect, it } from 'vitest';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { parseCalibration } from '$lib/timelapse/model';
import { outlookViewOf } from './outlook-view';
import { DEFAULT_POLICY4 } from './policy4';
import { loadSimDoc4, serializeSimDoc4, type SimDoc4 } from './sim-doc4';
import { parseWorldSetting, reconcileWorldSetting } from './world-setting';

const cal = parseCalibration(structuredClone(miniCalibrationJson) as unknown);

describe('world setting stubs', () => {
  it('the K2 and U1 stubs throw not implemented with their names', () => {
    expect(() => parseWorldSetting({ kind: 'named', outlook: 'x' }, '/world')).toThrow(
      'not implemented: parseWorldSetting'
    );
    expect(() => reconcileWorldSetting(undefined, cal, cal.asOf)).toThrow(
      'not implemented: reconcileWorldSetting'
    );
    expect(() => outlookViewOf(cal, cal.asOf, undefined, true)).toThrow(
      'not implemented: outlookViewOf'
    );
  });

  it('a SimDoc4 with a world key parses and leaves it out', () => {
    const doc: SimDoc4 = {
      schema: 4,
      kind: 'sim',
      datasetVersion: 'fixture-0',
      policy: DEFAULT_POLICY4
    };
    const r = loadSimDoc4(
      serializeSimDoc4(doc).replace('{', '{"world":{"kind":"named","outlook":"x"},')
    );
    expect(r.ok).toBe(true);
    expect(r.ok && 'world' in r.value).toBe(false);
  });
});
