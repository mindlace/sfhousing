// House fronts: every number of the street sides, the rules and their bars
// (docs/superpowers/specs/2026-12-24-house-fronts-design.html). Metres unless the name says otherwise.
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
  }
} as const;
