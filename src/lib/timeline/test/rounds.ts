import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import type { Calibration } from '$lib/timelapse/types';

/** fixtureCalibration() with miniRoundsModel() as its rounds model: fixture-0's baseline pools
 *  already carry the five ids it names; passes parseCalibration. */
export function roundsCalibration(): Calibration {
  return { ...fixtureCalibration(), rounds: miniRoundsModel() };
}
