// Outlook engine: the cost of one cost step's columns on the bench city. Wall-clock case: project
// perf (`npm run test:perf`), idle machine only, never in signoff.
import { performance } from 'node:perf_hooks';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  benchBaseline,
  benchBaselineFunding,
  benchMarket,
  benchRoutes
} from '../fixtures/bench-finance';
import { synthCity } from '../fixtures/synth-city';
import { monthFirstDay } from '../months';
import { builtOf, buildSimInput, precomputeOf, type ChoiceStepColumns } from './build';
import { applyOutlook } from './outlook';
import type { SimInput } from './types';
import { parseCalibration } from '$lib/timelapse/model';
import { parseProjectsFile } from '$lib/timelapse/projects';

const TIMEOUT = 600_000;
const RUNS = 5;
const f1 = (x: number) => x.toFixed(1);

/** The bytes one lot takes in one step's columns. */
function bytesPerLot(s: ChoiceStepColumns): number {
  return [s.expHomes, s.expStories, s.valueOverCost, s.gains, s.best, s.logit].reduce(
    (sum, a) => sum + a.BYTES_PER_ELEMENT,
    0
  );
}

describe('a cost step on the bench city', () => {
  let base: SimInput;

  beforeAll(() => {
    const city = synthCity();
    const b = buildSimInput({
      parcels: city.parcels,
      projects: parseProjectsFile(structuredClone(city.projects)),
      calibration: parseCalibration(structuredClone(city.calibration)),
      options: city.options
    });
    base = {
      ...b,
      calibration: {
        ...b.calibration,
        affordableRoutes: benchRoutes(),
        baselineFunding: benchBaselineFunding(b.asOf),
        market: benchMarket()
      },
      market: [],
      finance: benchBaseline(b.asOf)
    };
  }, TIMEOUT);

  /** A five-step input; `salt` makes each a fresh input, so none shares a precompute. */
  const fiveOf = (salt: number) =>
    applyOutlook(base, {
      kind: 'custom',
      changes: [13, 25, 37, 49].map((k, i) => ({
        what: 'soft-costs',
        from: monthFirstDay(base.asOf, k),
        to: 1 + 0.1 * (i + 1) + 0.001 * salt
      }))
    });

  it('columns(4) builds one step, timed over fresh inputs', { timeout: TIMEOUT }, () => {
    const times: number[] = [];
    let perLot = 0;
    let lots = 0;
    for (let r = 0; r < RUNS; r++) {
      const five = fiveOf(r);
      expect(five.calibration.choice!.prices).toHaveLength(5);
      const pre = precomputeOf(five);
      const before = builtOf(pre).steps.length;
      const t0 = performance.now();
      const s = pre.columns(4);
      times.push(performance.now() - t0);
      expect(builtOf(pre).steps.length).toBe(before + 1);
      perLot = bytesPerLot(s);
      lots = five.parcels.count;
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(RUNS / 2)]!;
    console.log(
      `[perf] bench city cost step: ${lots} lots, ${perLot} bytes per lot per step, ` +
        `columns(4) median ${f1(median)} ms of ${RUNS} (${times.map(f1).join(' ')})`
    );
    expect(perLot).toBe(25);
    expect(median).toBeGreaterThan(0);
  });
});
