// Derived frames over a base timeline, as the world reads them: a parking view
// (`parkingTimeline`). Test code only.
import type { CarModel } from '$lib/sim/cars';
import type { SimInput } from '$lib/sim/world/input/types';
import { carColumnsOf } from '../../cars/columns';
import { parkingTimeline, SPACES_STEP } from '../../cars/parking';
import { carCity } from '../../cars/test/city';
import { staticsOf } from '../../statics';
import type { PolicyTimeline } from '../frame';

/** `base` with every zone of a test car city shifted by two spaces steps from month `from` on. */
export function parkedOver(base: PolicyTimeline, input: SimInput, from: number): PolicyTimeline {
  const city = carCity(input, { zones: 3, noZoneEvery: 9 });
  const model: CarModel = {
    ...city.model,
    parking: {
      ...city.model.parking,
      costPerSpace: { surface: 20_000, podium: 50_000, belowGrade: 120_000 }
    }
  };
  const cols = carColumnsOf(city.data, model);
  const zones = [0, 1, 2];
  cols.shiftN = zones.length;
  cols.shiftZone = Int32Array.from(zones);
  cols.shiftMonth = Int32Array.from(zones.map(() => from));
  cols.shiftSpaces = Float64Array.from(zones.map(() => 2 * SPACES_STEP));
  return parkingTimeline(base, cols, city.data, model, staticsOf(input));
}
