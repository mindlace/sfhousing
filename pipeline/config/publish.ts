// Settings for an assembled dataset, which neither group reads: the invariants' bounds, every
// pinned tool, and where it is published (docs/dev/pipeline.md).
import type { BuildMode } from '../lib/build-mode.js';
import { MAP_PROFILE, MAP_TOOL_VERSIONS, type MapProfile } from './map.js';
import { SHARED_TOOL_VERSIONS } from './shared.js';
import { SIMULATION_PROFILE, type SimulationProfile } from './simulation.js';

export const R2_BUCKET = 'sfhousing';
export const STAGING_ORIGIN = 'https://sfhousing-staging.mindlace.net';
export const PRODUCTION_ORIGIN = 'https://sfhousing.mindlace.net';
export const IMMUTABLE = 'public, max-age=31536000, immutable';

/** Every pinned tool, printed in the report; a group's key holds the ones it runs. */
export const TOOL_VERSIONS = { ...MAP_TOOL_VERSIONS, ...SHARED_TOOL_VERSIONS } as const;

/** The bounds only the invariants read (`check`). */
export interface CheckProfile {
  unitsTarget: number;
  unitsTol: number;
  parcelRange: [number, number];
  landUseMatchMin: number;
  heightCoverageMin: number;
  pieceAreaParcelMin: number;
  neighborhoodNames: 'from-source' | string[];
  /** Required feature count of neighborhoods.geojson (V7); null = not checked. */
  neighborhoodCount: number | null;
  labelInsideMin: number;
  maxChunkParcels: number;
  maxChunkRaw: number;
  maxChunkGzip: number;
  maxHeightRange: [number, number];
  z12BuildingsMax: number;
  z12BasemapMax: number;
  manifestMax: number;
  neighborhoodsMax: number;
  /** V14: minimum stops in transit.json. */
  transitMinStops: number;
  /** V14: each name (case-insensitive substring) must be a stop with heavy-rail service > 0 tph. */
  transitHeavyRailStations: string[];
  /** V16: minimum share of eligible parcels with a height district in parcels.bin. */
  heightJoinMin: number;
  /** V18: minimum share of eligible parcels with a latest-year assessor roll row. */
  rollJoinMin: number;
  /** V18: inclusive range of `scenario.units.total` (Σ latest-year roll units). */
  scenarioUnitsRange: [number, number];
  /** V19: maximum size of scenarios/fzp/parcels.bin on disk, bytes. */
  scenarioMaxBytes: number;
  /** V20: projects.json size limit (engineering budget). */
  projectsMaxBytes: number;
  /** V20: above this projects.json passes with a warning. */
  projectsWarnBytes: number;
  /** V30: judge each T14 rule's share against its warnShare and failShare (live only). */
  qualityShares: boolean;
  /** V31: minimum share of parcels with a historic status code in policy.bin. */
  historicJoinMin: number;
  /** V31: minimum share of exemption table rows whose apn matches an active parcel. */
  exemptJoinMin: number;
  /** V31: maximum size of scenarios/fzp/policy.bin on disk, bytes. */
  policyMaxBytes: number;
  /** V32: minimum SB 79 tier-1 TOD stops (`policy.sb79.stops.tier1`). */
  sb79MinT1Stops: number;
  /** V32: minimum SB 79 tier-2 TOD stops (`policy.sb79.stops.tier2`). */
  sb79MinT2Stops: number;
  /**
   * V32: minimum share of MUNI_TIER2_STOP_IDS that match a stop in transit.json (from
   * `sd.sb79.tier2-unmatched`). Guards the 145 bus-only tier-2 stops against a GTFS renumbering.
   */
  muniTier2MatchMin: number;
  /** V32 warns (still passes) when the share of parcels within ½ mile of a stop is outside it. */
  todShareWarn: [number, number] | null;
}

/**
 * SF housing stock at end-2022, 413,208 units: 2023 Housing Inventory, Table 1 (tier 1; the V1
 * source, `HOUSING_STOCK.end2022` in pipeline/steps/build.ts). Also the live unitsTarget.
 */
const HOUSING_STOCK_END_2022 = 413208;

/** Spec §4.9 invariants for the full San Francisco build (expects 41 neighborhoods). */
const LIVE: CheckProfile = {
  unitsTarget: HOUSING_STOCK_END_2022,
  unitsTol: 0.02,
  parcelRange: [140000, 170000],
  landUseMatchMin: 0.99,
  heightCoverageMin: 0.95,
  pieceAreaParcelMin: 0.95,
  neighborhoodNames: 'from-source',
  neighborhoodCount: 41,
  labelInsideMin: 0.9999,
  maxChunkParcels: 6000,
  maxChunkRaw: 1.5e6,
  maxChunkGzip: 350e3,
  maxHeightRange: [300, 340],
  z12BuildingsMax: 2.0e6,
  z12BasemapMax: 1.2e6,
  manifestMax: 64e3,
  neighborhoodsMax: 150e3,
  transitMinStops: 3000,
  transitHeavyRailStations: [
    'Embarcadero',
    'Montgomery',
    'Powell',
    'Civic Center',
    '16th',
    '24th',
    'Glen Park',
    'Balboa Park'
  ],
  // Scenario-data spec §4.10 V16: a check bound (tier 4, made up), not simulation data.
  heightJoinMin: 0.99,
  // Spec §4.10 V18: a check bound (tier 4, made up).
  rollJoinMin: 0.97,
  // Spec §4.10 V18: [0.90, 1.02] (tier 4 band) × 413,208 (HOUSING_STOCK.end2022, 2023 Housing
  // Inventory Table 1, tier 1); the live roll Σ is ≈ 389,527 ≈ 0.943 × 413,208 (verified against live wv5m-vpq2, spec §4.10).
  scenarioUnitsRange: [0.9 * HOUSING_STOCK_END_2022, 1.02 * HOUSING_STOCK_END_2022],
  // Spec §4.10 V19: size budget for parcels.bin (tier 4; the file is expected ≈ 2.3–2.8 MB).
  scenarioMaxBytes: 3.5e6,
  projectsMaxBytes: 2e6,
  projectsWarnBytes: 1e6,
  // Spec §4.10 V30: live shares are judged against each rule's warnShare and failShare.
  qualityShares: true,
  // V31 check bounds (tier 4, made up). 3tsw-4idn lists 163,288 apns for about 155k parcels.
  historicJoinMin: 0.95,
  exemptJoinMin: 0.95,
  // Plan Budget decision: 1.0 MB each (tier 4); they warn at 0.75 MB (check-policy.ts).
  policyMaxBytes: 1.0e6,
  // V32 check bounds (tier 4, made up): at least one tier-1 stop per SF BART station
  // (transitHeavyRailStations), and far fewer tier-2 stops than MUNI_TIER2_STOP_IDS's 438.
  sb79MinT1Stops: 8,
  sb79MinT2Stops: 50,
  // V32 check bound (tier 4, made up): the list was mapped to GTFS stop_ids on 2026-10-28 and
  // 436 of 438 match live (99.5%); a gtfs-muni refresh that renumbers stops drops far below 95%,
  // and losing the 145 bus-only ids alone is 66.9%.
  muniTier2MatchMin: 0.95,
  // Warn band (tier 4) around Planning's "more than 75%" of parcels within ½ mile of a TOD stop
  // (Ord. 082-26 §2(e), tier 1).
  todShareWarn: [0.6, 0.95]
};

/**
 * The mini fixture's known answers (pipeline/test/fixtures/mini/README.md): Σ units
 * 2+6+4+3+1+2+0+12+0+3+3+7+5+40 (+0 on shoreline lots 15-17) +2 (lot 18) +0 (lot 19, freeway
 * land) +0 (lots 20-25, road-like rule) = 90 exactly, 25 parcels, 23/25 matched land use, 11/12 kept buildings with hs ≠ 3, max parcel height 60 m (lot 14),
 * 3 neighborhoods, 8 transit stops, one BART station.
 */
const FIXTURE: CheckProfile = {
  unitsTarget: 90,
  unitsTol: 0,
  // Lots 1-25 (lots 20-25 are the road-like rule's).
  parcelRange: [25, 25],
  landUseMatchMin: 0.8,
  heightCoverageMin: 0.5,
  pieceAreaParcelMin: 0.5,
  neighborhoodNames: 'from-source',
  neighborhoodCount: 3,
  labelInsideMin: 1,
  maxChunkParcels: LIVE.maxChunkParcels,
  maxChunkRaw: LIVE.maxChunkRaw,
  maxChunkGzip: LIVE.maxChunkGzip,
  maxHeightRange: [59, 61],
  z12BuildingsMax: LIVE.z12BuildingsMax,
  z12BasemapMax: LIVE.z12BasemapMax,
  manifestMax: LIVE.manifestMax,
  neighborhoodsMax: LIVE.neighborhoodsMax,
  transitMinStops: 8,
  transitHeavyRailStations: ['Fixture Station'],
  // Spec §4.10 V16: every eligible mini parcel has a district (fixture known answer).
  heightJoinMin: 1,
  // Ruling: 13 of the 16 eligible mini parcels have a 2025 roll row (lots 12, 13 and 25 do not;
  // lot 16 is underwater and lot 19 freeway land, so not eligible; road-like lots 20-24, lot 21's
  // VPUB row among them, are not eligible either).
  rollJoinMin: 13 / 16,
  // Spec §4.10 V18 "fixture exact": Σ 2025 roll units of the mini fixture after the units rules
  // (known answer, spec §4.11): 66, plus lot 3's 5,000 replaced by its LUDB 4 (RA1), plus the 2
  // homes on underwater lot 16 (kept: the land mask makes a lot unbuildable, not empty), plus lot
  // 18's 2.
  scenarioUnitsRange: [74, 74],
  scenarioMaxBytes: LIVE.scenarioMaxBytes,
  projectsMaxBytes: LIVE.projectsMaxBytes,
  projectsWarnBytes: LIVE.projectsWarnBytes,
  // Spec §4.10 V30: the mini fixture fires rules on a handful of rows by design, so its shares
  // mean nothing; V30 still requires every rule to report.
  qualityShares: false,
  // Fixture known answers: every lot but 18 and 20-25 has a historic row (18/25); 2 of the 3
  // exemption rows match an active parcel (lots 12 and 15; `3512999` is the unmatched stand-in
  // pseudo-lot).
  historicJoinMin: 18 / 25,
  exemptJoinMin: 2 / 3,
  policyMaxBytes: LIVE.policyMaxBytes,
  // Fixture known answers (mini README "Transit"): tier 1 FX-1 (BART) and 70011, 70012 (80
  // Caltrain trains a day at the station); tier 2 m4, m5 (Muni N light rail).
  sb79MinT1Stops: 3,
  sb79MinT2Stops: 2,
  // Fixture known answer (mini README "Transit"): no MUNI_TIER2_STOP_IDS id is a mini stop, 0/438.
  muniTier2MatchMin: 0,
  todShareWarn: null
};

export const CHECK_PROFILE: Record<BuildMode, CheckProfile> = { live: LIVE, fixture: FIXTURE };

/** Every bound of a build: the two groups' and the invariants'. */
export interface InvariantProfile extends SimulationProfile, MapProfile, CheckProfile {}

const merged = (mode: BuildMode): InvariantProfile => ({
  ...SIMULATION_PROFILE[mode],
  ...MAP_PROFILE[mode],
  ...CHECK_PROFILE[mode]
});
export const LIVE_PROFILE: InvariantProfile = merged('live');
export const FIXTURE_PROFILE: InvariantProfile = merged('fixture');
