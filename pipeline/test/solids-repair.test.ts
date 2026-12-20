import { describe, expect, it } from 'vitest';
import { WALL_NORMAL_Z } from '../../src/lib/data/mesh-tile';
import { solidEdgeUse, type SolidMesh } from '../../src/lib/solids/piece';
import {
  fillSmallHoles,
  openLoops,
  REPAIR_WALL_NORMAL_Z,
  solidStructure,
  withAddedTriangles
} from '../lib/solids/repair.js';
import {
  cube,
  polygonPrism,
  roofTriangleIndex,
  upFacingArea,
  withoutRoof,
  surfaceAroundLoop,
  withoutTriangle,
  withRoofSeam
} from './solid-meshes';

const LIMITS = { maxEdges: 8, maxAreaM2: 1 };
const s = (m: SolidMesh) => solidStructure(m, 0.12);

describe('openLoops and fillSmallHoles', () => {
  it('finds no loop on a closed solid', () => {
    expect(openLoops(s(cube()))).toEqual([]);
  });

  it('finds the one loop a removed roof triangle leaves', () => {
    const loops = openLoops(s(withoutTriangle(cube(), roofTriangleIndex(cube()))));
    expect(loops).toHaveLength(1);
    expect(loops[0]).toHaveLength(3);
  });

  it('fills a three-edge hole and the solid is closed again, facing out', () => {
    const holed = withoutTriangle(cube(), roofTriangleIndex(cube()));
    const r = fillSmallHoles(s(holed), LIMITS);
    expect([r.filled, r.refused]).toEqual([1, 0]);
    const m = withAddedTriangles(holed, r.added, 0.12);
    expect(solidEdgeUse(m).open).toBe(0);
    expect(upFacingArea(m)).toBeCloseTo(100, 6);
  });

  it('refuses a hole larger than maxAreaM2', () => {
    const r = fillSmallHoles(s(withoutRoof(cube())), LIMITS);
    expect([r.filled, r.refused, r.added.length]).toEqual([0, 1, 0]);
  });

  it('refuses a loop with more than maxEdges edges', () => {
    const r = fillSmallHoles(s(withoutRoof(polygonPrism(12, 3, 1))), LIMITS);
    expect([r.filled, r.refused]).toEqual([0, 1]);
  });

  it('fills in metres on each axis: the same hole at 0.2 m a step is refused', () => {
    const holed = withoutTriangle(cube(), roofTriangleIndex(cube()));
    expect(fillSmallHoles(solidStructure(holed, 0.2), LIMITS).refused).toBe(1); // 2 m²
  });

  it('fills a seam, a loop with no area, with a fan', () => {
    const seamed = withRoofSeam(cube());
    expect(solidEdgeUse(seamed).open).toBe(3);
    const r = fillSmallHoles(s(seamed), LIMITS);
    expect([r.filled, r.refused, r.added.length]).toEqual([1, 0, 3]);
    expect(solidEdgeUse(withAddedTriangles(seamed, r.added, 0.12)).open).toBe(0);
  });

  it('refuses a loop with area that earcut does not cover whole, rather than fanning it', () => {
    // from building f65ef832 on lot 8711028: a triangle with a spike folding back along an edge
    const spiked = surfaceAroundLoop([
      [0, 0],
      [-1, -11],
      [3, 37],
      [2, 25]
    ]);
    expect(openLoops(spiked)).toHaveLength(1);
    const r = fillSmallHoles(spiked, LIMITS);
    expect([r.filled, r.refused, r.added.length]).toEqual([0, 1, 0]);
  });

  it("classes a patch as a wall by the tile shader's threshold", () => {
    expect(REPAIR_WALL_NORMAL_Z).toBe(WALL_NORMAL_Z);
  });
});
