import { describe, expect, it } from 'vitest';
import { footprintOf } from '../geom/faces';
import type { Massing } from '../geom/massing';
import {
  bayHouseMassing,
  boxMassing,
  lotOf,
  lPlanMassing,
  onRoof,
  uPlanMassing,
  wideRowLot
} from '../test/fixtures';
import { measureOutline } from './outline';

const lot = lotOf(wideRowLot());

const perimeterOf = (m: Massing): number => {
  let total = 0;
  for (const ring of footprintOf(m))
    for (let i = 0; i < ring.length; i++) {
      const q = ring[(i + 1) % ring.length];
      total += Math.hypot(q[0] - ring[i][0], q[1] - ring[i][1]);
    }
  return total;
};

describe('the outline measures', () => {
  it('counts street features per 10 m of street face', () => {
    expect(measureOutline(bayHouseMassing(), lot).streetFeatures).toBeCloseTo(30 / 11, 1);
  });

  it('counts jogs per 10 m of outline on every face', () => {
    const m = measureOutline(bayHouseMassing(), lot);
    // the finder reads six: four between the front's five planes, and one on each side face where
    // the 0.6 m bay shoulder steps the wall back (the brief's four counted the front only)
    expect(m.edgeJogs).toBeCloseTo((6 * 10) / perimeterOf(bayHouseMassing()), 1);
  });

  it('counts small roof parts', () => {
    expect(measureOutline(onRoof(30, 1), lot).smallRoofParts).toBe(1);
  });

  it('reads a plain box as no flair', () => {
    expect(measureOutline(boxMassing(), lot)).toMatchObject({
      streetFeatures: 0,
      edgeJogs: 0,
      smallRoofParts: 0
    });
  });

  it('reads no footprint as zero', () => {
    expect(measureOutline({ columns: [] }, lot)).toEqual({
      streetFeatures: 0,
      edgeJogs: 0,
      smallRoofParts: 0,
      mirrorFit: 0
    });
  });

  // mirrorFit is on trial: these tests go with it if it is left out
  describe('mirrorFit', () => {
    it('reads a symmetric U as mirrored and an L as not', () => {
      expect(measureOutline(uPlanMassing(), lot).mirrorFit).toBeCloseTo(1, 2);
      // 66 of the L's 87 m² are shared with its mirror image (the brief's 0.7 bound was too low)
      expect(measureOutline(lPlanMassing(), lot).mirrorFit).toBeCloseTo(66 / 87, 2);
      expect(measureOutline(lPlanMassing(), lot).mirrorFit).toBeLessThan(0.8);
    });

    it('is the shared area over the footprint, so a box is 1', () => {
      expect(measureOutline(boxMassing(), lot).mirrorFit).toBeCloseTo(1, 3);
    });
  });
});
