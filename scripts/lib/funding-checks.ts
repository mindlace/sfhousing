// The record check's funding lines (money-limited unit). None yet: the lines are appended to the
// check's own, before its exit code.
import type { CheckLine, WorldRun } from '../record-check';
import type { Calibration } from '../../src/lib/timelapse/types';

export function fundingCheckLines(_run: WorldRun, _cal: Calibration): CheckLine[] {
  return [];
}
