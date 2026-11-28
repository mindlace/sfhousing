import { describe, expect, it } from 'vitest';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import { miniOptions } from '$lib/sim/world/fixtures/mini-options';
import { miniCity } from '$lib/sim/world/fixtures/mini-parcels';
import { miniProjectsJson } from '$lib/sim/world/fixtures/mini-projects';
import { buildSimInput } from '$lib/sim/world/input/build';
import { parseCalibration } from '$lib/timelapse/model';
import { parseProjectsFile } from '$lib/timelapse/projects';
import { staticsOf } from './statics';
import { Recorder, runWorld } from './test/run';
import { changingAt, frameOf } from './test/timeline';

describe('a calibration from before valueOverCost', () => {
  it('a calibration with a choiceMargin term and no lag still parses and runs', () => {
    const json = structuredClone(miniCalibrationJson) as unknown as {
      initiation: { terms: unknown[]; valueLagMonths?: number; keptFalls?: unknown };
    };
    json.initiation.terms.push({
      feature: 'choiceMargin',
      bins: [-100, 0, 0.001, 0.02, 0.05, 0.1, 0.2, 0.5],
      coef: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7]
    });
    delete json.initiation.valueLagMonths;
    delete json.initiation.keptFalls;
    const cal = parseCalibration(json);
    expect(cal.initiation.valueLagMonths).toBe(0);
    expect(cal.initiation.terms.map((t) => t.feature)).toContain('choiceMargin');
    const city = miniCity();
    const input = buildSimInput({
      parcels: city.parcels,
      projects: parseProjectsFile(miniProjectsJson(), { onInvalid() {} }),
      calibration: cal,
      options: miniOptions(city)
    });
    const frame = frameOf(input);
    const rec = new Recorder();
    runWorld(staticsOf(input), changingAt(0, frame, frame, null), 1, 120, rec);
    expect(rec.events.some((e) => e.kind === 'start')).toBe(true);
  });
});
