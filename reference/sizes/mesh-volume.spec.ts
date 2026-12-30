import { describe, expect, it } from 'vitest';
import { box, gabled, meshOf } from './mesh-fixture';
import { meshVolume } from './mesh-volume';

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

  it('counts the ground under a wider box held over another once', () => {
    const m = meshVolume(meshOf([...box(4, 4, 0, 10, 12, 6), ...box(0, 0, 10, 20, 30, 3)]));
    near(m.footprint, 600);
    near(m.volume, 720 + 1800);
  });

  it('counts the ground under a tower of stacked parts once', () => {
    const parts = [box(0, 0, 0, 40, 40, 20), box(5, 5, 20, 30, 30, 50), box(10, 10, 70, 20, 20, 9)];
    const m = meshVolume(meshOf(parts.flat()));
    near(m.footprint, 1600);
    near(m.volume, 32_000 + 45_000 + 3600);
    expect(m.top).toBeCloseTo(79);
  });

  it('counts a part that hangs partly over another with the ground beside it', () => {
    // 200, and the 5 by 20 of the upper box that is past the lower one
    near(
      meshVolume(meshOf([...box(0, 0, 0, 10, 20, 6), ...box(5, 0, 6, 10, 20, 3)])).footprint,
      300
    );
  });
});
