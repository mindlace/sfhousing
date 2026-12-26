// House fronts: every number of the street sides, the rules and their bars
// (docs/superpowers/specs/2026-12-24-house-fronts-design.html). Metres unless the name says
// otherwise.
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
    oppositeDeg: 135,
    // The second try for a building with no side (lib/fronts/city.ts): the least footprint, the
    // length of public centreline on a lot that makes it a street's, and how near a street's
    // centreline the pavement may lie, about half a lane's width.
    second: { minAreaM2: 40, streetOnLotM: 10, streetHalfM: 3 }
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
  },
  years: {
    // A house from before `first` counts as built then; after `last` only `after` is open.
    first: 1895,
    last: 2005,
    after: ['MB', 'AP']
  },
  rows: {
    // Neighbours in a row: this near each other along the street (a gap or an overlap), in years
    // and in height at the street.
    gapM: 1,
    years: 1,
    heightM: 1,
    // Further back than this from its neighbour's front is a house behind, not one of the row.
    depthM: 5
  },
  // A floor's least and most height, pavement to street roof edge over the floors.
  floorM: [2.4, 4.5],
  // Door side, roof edge and tone vary among the values at least this likely.
  varyLeast: 0.15,
  bars: {
    // The least share of read houses whose type is guessed right with their block hidden, and the
    // most any type's share may differ from the readings' when it is.
    heldOutTypePct: 55,
    mixPoints: 5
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

/**
 * The build years a type may be guessed for, first and last: the middle 90% of the recorded years
 * of its readings. PB and MB start later than their readings, some of whose years belong to an
 * older building; CR's are an estimate.
 */
export const FRONT_TYPE_YEARS: Record<FrontType, readonly [number, number]> = {
  GB: [1895, 1916],
  CT: [1900, 1922],
  FC: [1900, 1925],
  FCB: [1900, 1979],
  SH: [1900, 1960],
  DH: [1900, 1942],
  MR: [1907, 1964],
  SS: [1908, 1941],
  OG: [1920, 1949],
  PB: [1941, 1963],
  MB: [1949, 2005],
  AP: [1900, 1990],
  CO: [1900, 1982],
  CR: [1900, 1925]
};
