// Building-box derivation thresholds (docs/superpowers/specs/2026-11-13-building-steps-design.md).
// Every value is a starting threshold from the spec, tier 4 (invented, tuned on the spike) unless a
// comment says otherwise. Metres unless the name says otherwise.
export const BOXES = {
  // Raster: 0.25 m height-above-ground cells, 1 m ground grid, 500 m tiles padded by 20 m.
  rasterResM: 0.25,
  groundResM: 1,
  tileSizeM: 500,
  tilePadM: 20,
  vegFracMin: 0.35,
  // Derive keeps a vegetation-flagged cell inside a footprint as building at this height above
  // ground or more: this cloud has no vegetation classes, so the flag is the multi-return rule,
  // which glass curtain walls trip (Salesforce Tower, 60% of its cells); no SF tree in a footprint
  // is this tall. Tier 3 (measured on Salesforce, 2026-11-26).
  vegKeepAboveM: 60,
  // Registration: search +-3 m at 0.1 m, cluster touch tolerance 1.5 m.
  regSearchM: 3,
  regStepM: 0.1,
  regTouchM: 1.5,
  regSampleStepM: 0.2,
  regMaxSamples: 2000,
  regAmbiguousRatio: 0.85,
  regSecondPeakM: 1.0,
  // A fit is ambiguous when the score at its refined peak is under this share of the best cell's
  // (the refined peak fell in a valley between two maxima). The eaves case scores 0.88.
  regPeakFloor: 0.75,
  // Known OSM frame offsets (east, north), tier 2 (measured on the spike).
  regFrames: { 'frame-nad83': [0.0, 0.24], 'frame-wgs84': [1.24, -0.32] },
  // Footprint margin and false-front band.
  marginM: 0.3,
  frontBandM: 2.0,
  frontRiseM: 1.0,
  frontDepthM: 0.5,
  frontPct: 0.9,
  frontMinFaceM: 3,
  frontFaceAngleDeg: 15,
  frontStreetM: 30,
  frontFacingCos: 0.7,
  // Steps.
  stepMinAreaM2: 20,
  stepGapM: 2.5,
  stepCap: 4,
  treeRoughM: 1.0,
  // Terraces: a building whose raised cells' p95 - p5 reaches taperMinRiseM is sliced into
  // stacked terraces instead of a main roof and steps. Levels start at the p5 and are
  // max(stepGapM, rise / taperTiers) apart; a level samples cells taperSampleFrac of a band above
  // it, without rough cells at taperRoughM. A level's region that is its parent's only child and
  // keeps taperMergeShare of its area extends the parent's terrace. The cap is taperTiers x 2.
  taperMinRiseM: 40,
  taperTiers: 16,
  taperMergeShare: 0.98,
  taperRoughM: 4,
  taperSampleFrac: 0.5,
  // Roofs.
  roofBinM: 0.5,
  roofMainShareMin: 0.25,
  raisedHagM: 1.5,
  pitchMinRiseM: 1.0,
  pitchMinSlope: 0.18,
  pitchMinR2: 0.6,
  // A pitched fit also needs the median local slope over the raised cells (h Gaussian-smoothed at
  // pitchSlopeSigmaCells against LiDAR noise) to be at least pitchSlopeShareMin x the fitted
  // slope: a stepped roof fits a plane but is flat almost everywhere.
  pitchSlopeSigmaCells: 2,
  pitchSlopeShareMin: 0.5,
  // Coverage.
  groundShareMin: 0.8,
  coverageMin: 0.5,
  minInteriorM2: 4,
  // Landmark parts: 5 roof tiers.
  partTiers: 5,
  partTierShapes: ['pyramidal', 'dome', 'cone', 'onion'],
  // Parts the LiDAR disputes: a checked part whose drawn top lies under the median raised LiDAR
  // height over the cells it alone shows by more than max(partTolM, partTolFrac x top) is
  // disputed (LiDAR under the top is a lattice or open frame, trusted); the parts are rejected
  // when the disputed ones cover partRejectShare of all parts.
  partTolM: 5,
  partTolFrac: 0.1,
  partRejectShare: 0.25,
  // The uncovered area loses slivers under 2x this wide (an opening): part and footprint edges
  // that should coincide differ by mm to cm after the lng/lat round trip.
  partSliverM: 0.05,
  // A neighbour's wall in the footprint: raised cells neighbourRiseM or more over the building's
  // own roof (the lower quarter of its raised cells) are dropped when at most neighbourOwnShareMax
  // of the connected mass at that height, seen neighbourReachM past the footprint, stands inside
  // it. Tier 3 (measured on the city, docs/dev/building-boxes.md).
  neighbourRiseM: 20,
  // From the footprint's bounding box, not its outline: more than this past the walls of a lot at
  // 45 degrees to the axes. The share was measured the same way.
  neighbourReachM: 5,
  neighbourOwnShareMax: 0.35,
  // ... unless its part inside covers more than neighbourCoverMax of the raised cells (the tall
  // half of a narrow building between neighbours of its height), holds a disc neighbourStripM wide
  // (a lift tower between two buildings), or stands under neighbourBesideRiseM over the building's
  // own cells within neighbourBesideM of it (the top of a high wing).
  neighbourCoverMax: 0.45,
  neighbourStripM: 7.5,
  neighbourBesideM: 2,
  neighbourBesideRiseM: 10,
  splitZoom: 14,
  heightRangeM: [2.5, 340]
} as const;

/**
 * Buildings under a bridge, whose deck covers too much of the footprint for the neighbour's-wall
 * rule: only cells under `belowM` (above the building's ground) are the building's. Each limit lies
 * in the empty heights between its roof and the deck.
 */
export const OVERHEAD_LIMITS: ReadonlyMap<string, { belowM: number; why: string }> = new Map([
  // 1300001: roof to 18 m, deck from 48 m
  [
    '59cfc9ae-4c50-4fe0-8445-fef267725661',
    { belowM: 30, why: 'Fort Point, under the Golden Gate Bridge' }
  ],
  // 9900026: roof to 17 m, deck from 44 m
  ['55e0e560-e863-4cde-b714-7746b859a118', { belowM: 30, why: 'Pier 26, under the Bay Bridge' }],
  // 3768015: roof to 16 m, deck from 48 m
  [
    'efd56cbb-91f8-4efd-ae8a-22547e4461b8',
    { belowM: 30, why: "under the Bay Bridge's west approach" }
  ],
  // 1939014: roof to 14 m, deck from 50 m
  [
    '504bcbee-f6d4-4a18-9870-20d5a79c3c53',
    { belowM: 30, why: "under the Bay Bridge's east span at Yerba Buena Island" }
  ]
]);
