// Renewals and the regional bond's place in the preset list. A seam only for now: no renewal is
// offered and there is no regional bond, so `fundingPresets` keeps its one unavailable entry.
import type { Calibration, Day } from '$lib/timelapse/types';
import type { FundingPreset } from './funding-presets';

export function renewalPresets(_cal: Calibration): FundingPreset[] {
  return [];
}

/**
 * The regional bond's preset, every date counted from `start`; null where the calibration has no
 * affordable programme to copy.
 */
export function regionalBond(_cal: Calibration, _start?: Day): FundingPreset | null {
  return null;
}
