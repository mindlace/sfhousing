import { describe, expect, it } from 'vitest';
import {
  bayHouseMassing,
  cornerLot,
  lightWellMassing,
  lotOf,
  onRoof,
  vNotchMassing,
  wideRowLot
} from '../test/fixtures';
import {
  faceProfiles,
  footprintOf,
  isEdgeJog,
  isFlair,
  isStrictBay,
  roofParts,
  isSmallRoofPart,
  streetDirections,
  type FaceDirection
} from './faces';
import type { Ring } from './frame';
import { STORY_M, type Massing } from './massing';

const profileOf = (m: Massing, direction: FaceDirection) => {
  const profiles = faceProfiles(footprintOf(m), streetDirections(lotOf(wideRowLot())));
  const found = profiles.find((p) => p.direction === direction);
  if (!found) throw new Error(`no ${direction} profile`);
  return found;
};

const box = (ring: Ring): Massing => ({ columns: [{ rings: [ring], topM: 3 * STORY_M }] });
/** The 11 by 12 m box with its front wall skewed by `metres` end to end. */
const skewedFront = (metres: number): Massing =>
  box([
    [0, 0],
    [11, metres],
    [11, 12],
    [0, 12]
  ]);
/** The 11 by 12 m box with one slot in its front of that size, at x 5. */
const slotted = (widthM: number, depthM: number): Massing =>
  box([
    [0, 0],
    [5, 0],
    [5, depthM],
    [5 + widthM, depthM],
    [5 + widthM, 0],
    [11, 0],
    [11, 12],
    [0, 12]
  ]);

describe('the face finder', () => {
  it('finds two bays and a recessed middle on an 11 m street face', () => {
    const front = profileOf(bayHouseMassing(), 'front');
    expect(front.street).toBe(true);
    const flair = front.features.filter(isFlair);
    expect(flair.map((f) => f.kind).sort()).toEqual(['projection', 'projection', 'recess']);
    for (const bay of flair.filter((f) => f.kind === 'projection')) {
      expect(bay.widthM).toBeCloseTo(2.5, 1);
      expect(bay.depthM).toBeCloseTo(0.6, 1);
    }
    expect(front.features.filter(isEdgeJog)).toHaveLength(4);
    expect(front.features.filter(isStrictBay)).toHaveLength(3);
  });

  it('reads a V-notched entry with 45° sides as a narrow recess plus jogs, not one flair feature', () => {
    const front = profileOf(vNotchMassing(), 'front');
    expect(front.planes).toHaveLength(5);
    expect(front.features.filter(isFlair)).toEqual([]);
    const recesses = front.features.filter((f) => f.kind === 'recess');
    expect(recesses).toHaveLength(1);
    expect(recesses[0].widthM).toBeCloseTo(0.7, 1);
    expect(recesses[0].depthM).toBeCloseTo(0.32, 1);
    expect(isFlair(recesses[0])).toBe(false);
    expect(front.features.filter(isEdgeJog)).toHaveLength(4);
  });

  it('keeps a gently skewed wall one plane', () => {
    expect(profileOf(skewedFront(0.4), 'front').planes).toHaveLength(1);
  });

  it('absorbs a plane under half a metre', () => {
    expect(profileOf(slotted(0.3, 0.6), 'front').features.filter(isFlair)).toEqual([]);
  });

  it('finds a light well on a side face and calls it no street', () => {
    const left = profileOf(lightWellMassing(), 'left');
    expect(left.street).toBe(false);
    expect(left.features.filter(isFlair)[0]).toMatchObject({ kind: 'recess' });
  });

  it('adds the side street of a corner lot', () => {
    expect([...streetDirections(lotOf(cornerLot()))].sort()).toEqual(['front', 'left']);
  });

  it('finds a small roof part, not a large or tall one', () => {
    expect(roofParts(onRoof(30, 1)).filter(isSmallRoofPart)).toHaveLength(1);
    expect(roofParts(onRoof(45, 1)).filter(isSmallRoofPart)).toHaveLength(0);
    expect(roofParts(onRoof(30, 3)).filter(isSmallRoofPart)).toHaveLength(0);
  });

  it('gives nothing for nothing', () => {
    expect(faceProfiles([], new Set(['front']))).toEqual([]);
    expect(roofParts({ columns: [] })).toEqual([]);
  });
});
