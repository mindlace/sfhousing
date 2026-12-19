// The outline measures: what the face finder reads off the plain form's outline (vector, not the
// 1 m grid), and how far the footprint mirrors across the middle of its front.
import {
  faceProfiles,
  type FaceDirection,
  type FaceProfile,
  footprintOf,
  isEdgeJog,
  isFlair,
  isSmallRoofPart,
  roofParts,
  streetDirections
} from '../geom/faces';
import type { Pt } from '../geom/frame';
import type { Massing } from '../geom/massing';
import { area, boundsOf, intersect, outerPerimeter } from '../geom/rings';
import type { MeasuredLot } from '../population/types';
import type { OUTLINE_MEASURE_IDS } from './registry';

export type OutlineMeasures = Record<(typeof OUTLINE_MEASURE_IDS)[number], number>;

/**
 * mirrorFit (on trial): the footprint's area shared with its mirror image across
 * x = (minX + maxX) / 2, over the footprint's area; 0 with no footprint.
 */
function mirrorFitOf(footprint: ReturnType<typeof footprintOf>): number {
  if (!footprint.length) return 0;
  const { minX, maxX } = boundsOf(footprint);
  const mirrored = footprint.map((ring) =>
    ring.map(([x, y]): [number, number] => [minX + maxX - x, y]).reverse()
  );
  const total = area(footprint);
  return total > 0 ? area(intersect(footprint, mirrored)) / total : 0;
}

/** Two readings of one inside corner agree to this much, in metres. */
const SAME_CORNER_M = 0.35;

/**
 * Where a face's ray frame (s along it, depth into the lot) puts a point in the lot's frame, once
 * the face's own turn of the outline (`tiltRad`, about the lot's origin) is undone.
 */
function inLotFrame(direction: FaceDirection, tiltRad: number, s: number, depth: number): Pt {
  const [x, y] = {
    front: [s, depth],
    rear: [-s, -depth],
    left: [depth, -s],
    right: [-depth, s]
  }[direction];
  return [
    x * Math.cos(tiltRad) - y * Math.sin(tiltRad),
    x * Math.sin(tiltRad) + y * Math.cos(tiltRad)
  ];
}

interface Reading {
  direction: FaceDirection;
  at: Pt;
}

/**
 * The edge jogs of every face, one for each inside corner of the outline that steps a wall by
 * 0.3 to 2 m. A face reads a jog between two planes as a step whose inside corner is at the
 * boundary, at the deeper plane's depth; that point, with the face's own turn undone, is in the
 * lot's frame the same one the adjacent face reads for the same corner. Two readings of different
 * faces are one jog when each is the other's nearest reading of another face and they lie within
 * `SAME_CORNER_M`; each reading joins at most one other, so no chain forms and the walk order of
 * the faces does not matter. Readings of one face are never paired with each other.
 */
export function countEdgeJogs(profiles: readonly FaceProfile[]): number {
  const readings: Reading[] = [];
  for (const profile of profiles) {
    const { planes } = profile;
    for (const jog of profile.features.filter(isEdgeJog)) {
      const i = planes.findIndex((p) => Math.abs(p.fromM - jog.atM) < 1e-9);
      if (i <= 0) continue;
      const depth = Math.max(planes[i - 1].depthM, planes[i].depthM);
      readings.push({
        direction: profile.direction,
        at: inLotFrame(profile.direction, profile.tiltRad, jog.atM, depth)
      });
    }
  }
  const distance = (a: Reading, b: Reading): number =>
    Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]);
  const nearest = readings.map((a) => {
    let best = -1;
    for (let j = 0; j < readings.length; j++) {
      if (readings[j].direction === a.direction) continue;
      if (best < 0 || distance(a, readings[j]) < distance(a, readings[best])) best = j;
    }
    return best >= 0 && distance(a, readings[best]) <= SAME_CORNER_M ? best : -1;
  });
  const pairs = nearest.filter((j, i) => j > i && nearest[j] === i).length;
  return readings.length - pairs;
}

/**
 * The outline measures of a building taken to the detail level: street features per 10 m of
 * street face, edge jogs per 10 m of outline on every face, small roof parts, and the mirror fit.
 */
export function measureOutline(detailed: Massing, lot: MeasuredLot): OutlineMeasures {
  const footprint = footprintOf(detailed);
  const profiles = faceProfiles(footprint, streetDirections(lot));
  const street = profiles.filter((p) => p.street);
  const streetSpanM = street.reduce((sum, p) => sum + p.spanM, 0);
  const streetFeatures = street.flatMap((p) => p.features).filter(isFlair).length;
  const jogs = countEdgeJogs(profiles);
  const perimeterM = outerPerimeter(footprint);
  return {
    streetFeatures: streetSpanM ? (streetFeatures / streetSpanM) * 10 : 0,
    edgeJogs: perimeterM ? (jogs / perimeterM) * 10 : 0,
    smallRoofParts: roofParts(detailed).filter(isSmallRoofPart).length,
    mirrorFit: mirrorFitOf(footprint)
  };
}
