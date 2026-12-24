// House fronts: every number of the street sides, the rules and their bars
// (docs/superpowers/specs/2026-12-24-house-fronts-design.html). Metres unless the name says otherwise.
import type { FrontType } from './lib/fronts/record.js';

export const FRONTS = {
  sides: {
    // The least length of a street side, the reach to its street and the least cosine between its
    // outward direction and the way to that street: BOXES.frontMinFaceM, frontStreetM and
    // frontFacingCos, copied so that the boxes' code hash does not depend on the fronts.
    minM: 3,
    streetM: 30,
    facingCos: 0.7,
    // Faces up to this far apart in depth are one side.
    stepM: 2,
    // A side turned further than this from the main one is the back of a through lot.
    oppositeDeg: 135
  },
  houses: {
    // A building stands on each lot it covers this share of, and always on the one that holds most
    // of it. Less is a footprint drawn over the line: of 38,000 houses under 9 m wide with a tenth
    // or more of the footprint on a second lot, 37,300 cover less than 0.3 of that lot, while
    // buildings that do span two lots mostly cover 0.45 or more of each (the city, 2026-12-24).
    lotShare: 0.3,
    // How far behind the front line to look for the street roof edge, and the step: the wall can
    // stand sides.stepM behind the line, and a false front is about half a metre deep.
    edgeReachM: 2.25,
    edgeStepM: 0.5
  },
  craftsman: {
    // The roof rule: these types with a sloped street roof, this low and this old, or with no year.
    types: ['GB', 'CT', 'FC', 'DH', 'OT'],
    maxFloors: 2,
    lastYear: 1925
  }
} as const;

/** The front types, in the order of a house's likelihoods. */
export const FRONT_TYPES = [
  'GB',
  'CT',
  'FC',
  'FCB',
  'SH',
  'DH',
  'MR',
  'SS',
  'OG',
  'PB',
  'MB',
  'AP',
  'CO',
  'CR'
] as const satisfies readonly FrontType[];
