// Settings only the simulation group uses (docs/dev/pipeline.md).
import type { BuildMode } from '../lib/build-mode.js';
import { BAND_MAX_M } from '../sb79-config.js';

/**
 * Raise it to publish new files when nothing the simulation's key covers has changed: a package
 * upgrade that `--fresh --compare` finds has changed them.
 */
export const SIMULATION_REVISION = 1;

export const CELL_SIZE_M = 1000;

/** The DuckDB variables of the simulation's SQL, beside the shared ones. */
export const SIMULATION_SQL_VARS = {
  // 82_policy.sql pol_tod: ½ mile, 804.672 m, SB 79's outer band (Gov. Code §65912.157(a),
  // tier 1; pipeline/sb79-config.ts).
  tod_half_m: BAND_MAX_M[3]
} as const;

/** The bounds the project records are checked against as the simulation is built. */
export interface SimulationProfile {
  /** V21: Σ in-flight units ≥ this × Σ `new_pipeline_units` of the matched population rows. */
  pipelineCoverageMin: number;
  /**
   * V22: Housing Inventory net units per calendar year (2025 HI Table 2 "Net Change in Number of
   * Units", p.17; project-records spec §4.9).
   */
  hiNet: Record<number, number>;
  /** V22: relative tolerance per cross-check year. */
  rhnaYearTol: number;
  /** V22: relative tolerance on the cross-check total. */
  rhnaTotalTol: number;
}

const LIVE: SimulationProfile = {
  pipelineCoverageMin: 0.9,
  hiNet: { 2023: 2544, 2024: 1603, 2025: 2669 },
  rhnaYearTol: 0.1,
  rhnaTotalTol: 0.05
};

export const SIMULATION_PROFILE: Record<BuildMode, SimulationProfile> = {
  live: LIVE,
  fixture: {
    // Project-records spec §4.9 V21 fixture "≥ 0.90": M16's linked row (220) and its record (200)
    // disagree, and M18's dropped row matches nothing, so mini covers 699 of 739 (0.946).
    pipelineCoverageMin: 0.9,
    hiNet: { 2023: 3, 2024: 2, 2025: -1 },
    rhnaYearTol: LIVE.rhnaYearTol,
    rhnaTotalTol: LIVE.rhnaTotalTol
  }
};
