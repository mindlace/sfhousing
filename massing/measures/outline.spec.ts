import { describe, expect, it } from 'vitest';
import { footprintOf } from '../geom/faces';
import { outerPerimeter } from '../geom/rings';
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

const perimeterOf = (m: Massing): number => outerPerimeter(footprintOf(m));

describe('the outline measures', () => {
  it('counts street features per 10 m of street face', () => {
    expect(measureOutline(bayHouseMassing(), lot).streetFeatures).toBeCloseTo(30 / 11, 1);
  });

  it('counts jogs per 10 m of outline on every face', () => {
    const m = measureOutline(bayHouseMassing(), lot);
    // the corner notch beside each bay is one step, seen by the front and by a side face
    expect(m.edgeJogs).toBeCloseTo((4 * 10) / perimeterOf(bayHouseMassing()), 1);
  });

  it('counts a notch at a corner once, and a notch at each corner twice', () => {
    const corner = (cutLeft: boolean, cutRight: boolean): Massing => ({
      columns: [
        {
          rings: [
            [
              [0, cutLeft ? 1 : 0],
              ...(cutLeft ? [[1.5, 1] as [number, number], [1.5, 0] as [number, number]] : []),
              ...(cutRight ? [[9.5, 0] as [number, number], [9.5, 1] as [number, number]] : []),
              [11, cutRight ? 1 : 0],
              [11, 12],
              [0, 12]
            ]
          ],
          topM: bayHouseMassing().columns[0].topM
        }
      ]
    });
    // the outline's steps are the notch's: 1.5 m of front plane, 1 m of side
    expect(measureOutline(corner(true, false), lot).edgeJogs).toBeCloseTo(
      10 / perimeterOf(corner(true, false)),
      3
    );
    expect(measureOutline(corner(true, true), lot).edgeJogs).toBeCloseTo(
      20 / perimeterOf(corner(true, true)),
      3
    );
  });

  it('measures the outer perimeter only, so a court does not lower it', () => {
    const solid = bayHouseMassing();
    const hole: [number, number][] = [
      [4, 4],
      [4, 8],
      [7, 8],
      [7, 4]
    ];
    const withCourt: Massing = {
      columns: [{ rings: [...solid.columns[0].rings, hole], topM: solid.columns[0].topM }]
    };
    expect(measureOutline(withCourt, lot).edgeJogs).toBeCloseTo(
      measureOutline(solid, lot).edgeJogs,
      6
    );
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
    });

    it('is the shared area over the footprint, so a box is 1', () => {
      expect(measureOutline(boxMassing(), lot).mirrorFit).toBeCloseTo(1, 3);
    });
  });
});
