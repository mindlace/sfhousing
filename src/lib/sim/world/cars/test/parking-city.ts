// Test support: a city whose start odds parking can move, for the parking property specs.
import type { CarData } from '$lib/data/cars-codec';
import type { CarModel } from '$lib/sim/cars';
import { benchMarket } from '$lib/sim/world/fixtures/bench-finance';
import type { SimInput } from '$lib/sim/world/input/types';
import type { PolicyTimeline } from '../../policy/frame';
import { frameIdOf } from '../../policy/intern';
import { staticsOf, type Statics } from '../../statics';
import { changingAt, frameOf, marketAt } from '../../test/timeline';
import type { ParkingCosts } from '../parking';
import { carCity, type CarCityOpts } from './city';

export const COSTS: ParkingCosts = { surface: 20_000, podium: 50_000, belowGrade: 120_000 };

export interface City {
  input: SimInput;
  statics: Statics;
  timeline: PolicyTimeline;
  opts: CarCityOpts;
}

/** `plain` with a market model, so frames without money have a slope. */
export const sloped = (plain: SimInput): SimInput => ({
  ...plain,
  calibration: { ...plain.calibration, market: benchMarket() }
});

export function cityOf(name: string, plain: SimInput, opts: CarCityOpts): City {
  const input = sloped(plain);
  // Interned ids, as compiled frames have: a parking frame's id never meets a hand-made one.
  const f = frameOf(input, { id: frameIdOf(`parking.property|${name}|f`) });
  // A market change at month 121 replans every free lot.
  const g = frameOf(input, {
    id: frameIdOf(`parking.property|${name}|g`),
    market: marketAt(input, input.asOf) + 0.3
  });
  return { input, statics: staticsOf(input), timeline: changingAt(121, f, g, null), opts };
}

export function carsOf(
  input: SimInput,
  opts: CarCityOpts,
  costs: ParkingCosts | null
): { data: CarData; model: CarModel } {
  const city = carCity(input, opts);
  return {
    data: city.data,
    model: { ...city.model, parking: { ...city.model.parking, costPerSpace: costs } }
  };
}
