// Renewals and the regional bond's place in the preset list. A seam only for now: no renewal is
// offered and there is no regional bond, so `fundingPresets` keeps its one unavailable entry.
import type { Calibration } from '$lib/timelapse/types';
import type { FundingPreset } from './funding-presets';

export const REGIONAL_BOND: FundingPreset | null = null;

export function renewalPresets(cal: Calibration): FundingPreset[] {
  void cal;
  return [];
}
