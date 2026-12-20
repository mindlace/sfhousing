import { describe, expect, it } from 'vitest';
import { GRID_EXTENT, lngLatToGrid, tileUnitMetres } from './mesh-grid';

describe('tileUnitMetres', () => {
  it('gives about 0.118 m a grid step over San Francisco at z15', () => {
    const [, gy] = lngLatToGrid(-122.42, 37.77);
    expect(tileUnitMetres(15, Math.floor(gy / GRID_EXTENT), 8192)).toBeCloseTo(0.118, 3);
  });

  it('agrees between zooms on one grid and scales with the extent', () => {
    const at15 = tileUnitMetres(15, 12663, 8192);
    expect(tileUnitMetres(14, 12663 >> 1, 16384) / at15).toBeCloseTo(1, 3);
    // One z12 tile row covers 8 z15 rows; the formula gives 15.9934 (ruling F1), not 16.
    expect(tileUnitMetres(12, 12663 >> 3, 4096) / at15).toBeCloseTo(15.9934, 3);
  });
});
