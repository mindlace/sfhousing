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

  describe('edge jogs at corners', () => {
    type P = [number, number];
    const column = (ring: P[]): Massing => ({
      columns: [{ rings: [ring], topM: bayHouseMassing().columns[0].topM }]
    });
    const jogsOf = (m: Massing): number => (measureOutline(m, lot).edgeJogs * perimeterOf(m)) / 10;
    const mirrored = (m: Massing): Massing =>
      column(m.columns[0].rings[0].map(([x, y]): P => [11 - x, y]).reverse());
    const corner = (cutLeft: boolean, cutRight: boolean): Massing =>
      column([
        [0, cutLeft ? 1 : 0],
        ...(cutLeft
          ? ([
              [1.5, 1],
              [1.5, 0]
            ] as P[])
          : []),
        ...(cutRight
          ? ([
              [9.5, 0],
              [9.5, 1]
            ] as P[])
          : []),
        [11, cutRight ? 1 : 0],
        [11, 12],
        [0, 12]
      ]);

    it('counts a notch at a corner once, and a notch at each corner twice', () => {
      expect(jogsOf(corner(true, false))).toBeCloseTo(1, 6);
      expect(jogsOf(corner(true, true))).toBeCloseTo(2, 6);
    });

    it('counts a corner that steps twice as two, whether the steps are equal or not', () => {
      const stepped = (x1: number, y1: number, x2: number, y2: number): Massing =>
        column([
          [0, y2],
          [x1, y2],
          [x1, y1],
          [x2, y1],
          [x2, 0],
          [11, 0],
          [11, 12],
          [0, 12]
        ]);
      expect(jogsOf(stepped(0.8, 0.6, 1.6, 1.2))).toBeCloseTo(2, 6);
      expect(jogsOf(stepped(0.8, 0.6, 2.4, 1.6))).toBeCloseTo(2, 6);
    });

    it('does not join two different small notches that only match in size', () => {
      // 0.6 m wide and 0.4 deep at the front-left; 0.4 wide and 0.6 deep at the front-right
      // (each is read by one face only: the other face's end plane is under 0.5 m)
      const m = column([
        [0, 0.4],
        [0.6, 0.4],
        [0.6, 0],
        [10.6, 0],
        [10.6, 0.6],
        [11, 0.6],
        [11, 12],
        [0, 12]
      ]);
      expect(jogsOf(m)).toBeCloseTo(2, 6);
    });

    it('counts the same for a building and its left-right mirror', () => {
      for (const m of [corner(true, false), bayHouseMassing(), corner(true, true)])
        expect(measureOutline(mirrored(m), lot).edgeJogs).toBeCloseTo(
          measureOutline(m, lot).edgeJogs,
          6
        );
    });

    it('counts a step that only a side face reads', () => {
      // a rear wing 1.5 m narrower than the front bar: the left face steps 1.5 m, nothing else
      const m = column([
        [0, 0],
        [11, 0],
        [11, 12],
        [1.5, 12],
        [1.5, 8],
        [0, 8]
      ]);
      expect(jogsOf(m)).toBeCloseTo(1, 6);
    });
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
