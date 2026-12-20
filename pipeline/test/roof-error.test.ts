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
