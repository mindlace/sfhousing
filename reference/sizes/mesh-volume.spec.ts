import { describe, expect, it } from 'vitest';
import { box, gabled, meshOf } from './mesh-fixture';
import { boxesVolume, meshVolume } from './mesh-volume';

const near = (value: number, want: number, part = 0.01): void =>
  expect(Math.abs(value / want - 1)).toBeLessThan(part);

describe('meshVolume', () => {
  it('gives a box of 10 by 20 by 6 metres 1,200 cubic metres on 200 square metres', () => {
    const m = meshVolume(meshOf(box(0, 0, 0, 10, 20, 6)));
    near(m.volume, 1200);
    near(m.footprint, 200);
    expect(m.top).toBeCloseTo(6);
  });

  it('gives a gabled roof half the volume of its box above the eaves', () => {
    const m = meshVolume(meshOf(gabled(10, 20, 6, 9)));
    near(m.volume, 1200 + 300);
    near(m.footprint, 200);
    expect(m.top).toBeCloseTo(9);
  });

  it('takes nothing for the air under a part that is held up', () => {
    near(meshVolume(meshOf(box(0, 0, 4, 10, 20, 6))).volume, 1200);
  });

  it('gives a piece with no mesh nothing', () => {
    expect(meshVolume(meshOf([]))).toEqual({ volume: 0, footprint: 0, top: 0 });
  });

  it('reads blobs that do not start at a multiple of four bytes', () => {
    const { vertices, indices, centreY } = meshOf(box(0, 0, 0, 10, 20, 6));
    const shifted = (b: Uint8Array) => new Uint8Array([0, ...b]).subarray(1);
    const moved = { vertices: shifted(vertices), indices: shifted(indices), centreY };
    expect(meshVolume(moved)).toEqual(meshVolume({ vertices, indices, centreY }));
  });
});

describe('boxesVolume', () => {
  const tower = [...box(0, 0, 0, 10, 20, 6), ...box(0, 0, 6, 5, 20, 3)];
  const boxes = [
    { base_m: 0, height_m: 6 },
    { base_m: 6, height_m: 9 }
  ];

  it('adds the boxes, and counts one that stands on another in no footprint', () => {
    const m = boxesVolume(meshOf(tower), boxes);
    near(m.volume, 1200 + 300);
    near(m.footprint, 200);
    expect(m.top).toBeCloseTo(9);
  });

  it('takes the least base for the ground, and a box with none as standing on it', () => {
    const raised = meshOf([...box(0, 0, 2, 10, 20, 6), ...box(0, 0, 8, 5, 20, 3)]);
    near(boxesVolume(raised, [{ base_m: 2 }, { base_m: 8 }]).footprint, 200);
    near(boxesVolume(meshOf(tower), [{ base_m: null }, { base_m: 6 }]).footprint, 200);
  });
});
