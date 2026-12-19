import { describe, expect, it } from 'vitest';
import {
  bayHouseMassing,
  cornerLot,
  lightWellMassing,
  lotOf,
  onRoof,
  rect,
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
/** The 11 by 12 m box with its front flat, a ramp 4 m long rising `riseM`, then flat again. */
const rampedFront = (riseM: number): Massing =>
  box([
    [0, 0],
    [3.5, 0],
    [7.5, riseM],
    [11, riseM],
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
    const recess = flair.find((f) => f.kind === 'recess');
    expect(recess?.widthM).toBeCloseTo(4, 1);
    expect(recess?.depthM).toBeCloseTo(0.6, 1);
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

  it('keeps a gentle ramp between two flat walls one plane, and a steep one two or more', () => {
    expect(profileOf(rampedFront(0.6), 'front').planes).toHaveLength(1);
    expect(profileOf(rampedFront(2), 'front').planes.length).toBeGreaterThanOrEqual(2);
  });

  it('absorbs a plane under half a metre, not one over it', () => {
    const narrow = profileOf(slotted(0.3, 0.6), 'front');
    expect(narrow.planes).toHaveLength(1);
    expect(narrow.features).toEqual([]);
    const wide = profileOf(slotted(0.6, 0.6), 'front');
    expect(wide.planes).toHaveLength(3);
    expect(wide.features.filter((f) => f.kind === 'recess')).toHaveLength(1);
  });

  it('finds a light well on a side face and calls it no street', () => {
    const left = profileOf(lightWellMassing(), 'left');
    expect(left.street).toBe(false);
    const flair = left.features.filter(isFlair);
    expect(flair).toHaveLength(1);
    expect(flair[0]).toMatchObject({ kind: 'recess' });
    expect(flair[0].widthM).toBeCloseTo(3, 0);
    expect(flair[0].depthM).toBeCloseTo(1.2, 1);
  });

  it('adds the side street of a corner lot', () => {
    expect([...streetDirections(lotOf(cornerLot()))].sort()).toEqual(['front', 'left']);
  });

  it('finds a small roof part, not a large or tall one', () => {
    expect(roofParts(onRoof(30, 1)).filter(isSmallRoofPart)).toHaveLength(1);
    expect(roofParts(onRoof(45, 1)).filter(isSmallRoofPart)).toHaveLength(0);
    expect(roofParts(onRoof(30, 3)).filter(isSmallRoofPart)).toHaveLength(0);
    expect(roofParts(onRoof(30, 1))[0].sharedShare).toBeCloseTo(1, 1);
  });

  it('does not call a part small when it shares under 40% of its perimeter', () => {
    // a 5.5 m square beside the roof, touching it along one side of four: 25%
    const beside: Massing = {
      columns: [
        { rings: [rect(0, 0, 11, 12)], topM: 3 * STORY_M },
        { rings: [rect(11, 0, 16.5, 5.5)], topM: 4 * STORY_M }
      ]
    };
    const parts = roofParts(beside);
    expect(parts).toHaveLength(1);
    expect(parts[0].sharedShare).toBeCloseTo(0.25, 1);
    expect(parts.filter(isSmallRoofPart)).toHaveLength(0);
  });

  it('gives nothing for nothing', () => {
    expect(faceProfiles([], new Set(['front']))).toEqual([]);
    expect(roofParts({ columns: [] })).toEqual([]);
  });
});
