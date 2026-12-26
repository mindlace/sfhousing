import { describe, expect, it } from 'vitest';
import { triangulateFaces } from '../lib/roofs/fit-solid';
import { roofErrorOfBoxes, roofErrorOfMesh } from '../lib/roofs/roof-error';
import {
  FOOTPRINT,
  GABLE,
  GABLE_HALF_VEG,
  GABLE_SHIFTED_EAST_1M,
  gable,
  mosaic
} from './fit-faces';

describe('roof error', () => {
  it('reads a fitted gable over its own raster as near zero', () => {
    const r = roofErrorOfMesh(
      triangulateFaces(gable().faces),
      FOOTPRINT,
      { dx: 0, dy: 0 },
      mosaic(GABLE)
    );
    expect(r.rmseM).toBeLessThan(0.05);
    expect(r.within1mShare).toBe(1);
  });

  it("reads the flat box at mid-roof as the gable's spread about it", () => {
    // inside the 0.3 m inset the roof runs 6.225 to 9 m: RMS about 7.5 m is 0.81 m
    expect(
      roofErrorOfBoxes(
        [{ rings7131: FOOTPRINT[0], topM: 7.5 }],
        FOOTPRINT,
        { dx: 0, dy: 0 },
        mosaic(GABLE)
      ).rmseM
    ).toBeCloseTo(0.81, 1);
  });

  it('measures the mean error', () => {
    // a 9 m roof under a model that is a metre low over half of it
    const half = (x0: number, x1: number, topM: number) => ({
      rings7131: [
        [
          [x0, 0],
          [x1, 0],
          [x1, 8],
          [x0, 8]
        ]
      ] as [number, number][][],
      topM
    });
    const flat = mosaic({ ground: () => 20, boxes: [{ ring: FOOTPRINT[0][0], top: 9 }] });
    const boxes = [half(0, 5, 9), half(5, 10, 8)];
    const r = roofErrorOfBoxes(boxes, FOOTPRINT, { dx: 0, dy: 0 }, flat);
    expect(r.meanM).toBeCloseTo(0.5, 2);
    expect(r.rmseM).toBeCloseTo(0.707, 2);
    const nowhere = FOOTPRINT.map((p) => p.map((ring) => ring.map(([x, y]) => [x + 9000, y])));
    const none = roofErrorOfBoxes(boxes, nowhere as typeof FOOTPRINT, { dx: 0, dy: 0 }, flat);
    expect(none).toEqual({ cells: 0, rmseM: NaN, meanM: NaN, within1mShare: 0 });
  });

  it('leaves out cells flagged vegetation', () => {
    const all = roofErrorOfMesh(
      triangulateFaces(gable().faces),
      FOOTPRINT,
      { dx: 0, dy: 0 },
      mosaic(GABLE)
    );
    const half = roofErrorOfMesh(
      triangulateFaces(gable().faces),
      FOOTPRINT,
      { dx: 0, dy: 0 },
      mosaic(GABLE_HALF_VEG)
    );
    expect(half.cells).toBeLessThan(0.6 * all.cells);
  });

  it('reads the raster at footprint + shift', () => {
    const m = triangulateFaces(gable().faces);
    expect(
      roofErrorOfMesh(m, FOOTPRINT, { dx: 1, dy: 0 }, mosaic(GABLE_SHIFTED_EAST_1M)).rmseM
    ).toBeLessThan(0.05);
    expect(
      roofErrorOfMesh(m, FOOTPRINT, { dx: 0, dy: 0 }, mosaic(GABLE_SHIFTED_EAST_1M)).rmseM
    ).toBeGreaterThan(0.5);
  });
});
