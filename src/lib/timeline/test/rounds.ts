import { fixtureCalibration } from '$lib/fzp/fixtures/calibration';
import { miniRoundsModel } from '$lib/sim/world/fixtures/money-mini';
import type { Calibration } from '$lib/timelapse/types';

/** fixtureCalibration() with miniRoundsModel() as its rounds model: fixture-0's baseline pools
 *  already carry the five ids it names; passes parseCalibration. */
export function roundsCalibration(): Calibration {
  return { ...fixtureCalibration(), rounds: miniRoundsModel() };
}

/** A shallow copy of `cal` with no rounds model (and no affordable model, which it needs):
 *  fixture-0 carries both. Never edits `cal`. */
export function withoutRounds(cal: Calibration): Calibration {
  const copy = { ...cal };
  delete copy.rounds;
  delete copy.affordable;
  return copy;
}
