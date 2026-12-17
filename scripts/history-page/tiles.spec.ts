import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tileBuildings, unionByHeight } from './tiles';

const FIXTURE_TILES = 'e2e/fixtures/data/fixture-0/buildings.pmtiles';
const TILE_LOTS = [
  '0026T001A',
  '3512001',
  '3512002',
  '3512006',
  '3512010',
  '3512011',
  '3512013',
  '3512014',
  '3512015',
  '3512022',
  '8711023C'
];

describe('tile buildings', () => {
  it("reads fixture-0's tile buildings by lot, one ring per height", async () => {
    const tiles = await tileBuildings(FIXTURE_TILES, new Set([...TILE_LOTS, '3512005']));
    expect([...tiles.keys()].sort()).toEqual(TILE_LOTS);
    for (const parts of tiles.values()) {
      const heights = parts.map((p) => p.topM);
      expect(new Set(heights).size).toBe(heights.length);
      for (const p of parts) {
        expect(p.ring.length).toBeGreaterThanOrEqual(3);
        expect(p.ring[0]).not.toEqual(p.ring.at(-1));
      }
    }
    // 3512002: its base at 15 m and a false front to 16.5 m.
    expect(tiles.get('3512002')!.map((p) => p.topM)).toEqual([15, 16.5]);
    // Only the lots asked for.
    const one = await tileBuildings(FIXTURE_TILES, new Set(['3512001']));
    expect([...one.keys()]).toEqual(['3512001']);
    expect(one.get('3512001')!.map((p) => p.topM)).toEqual([12]);
  });

  it('unions a building split at a tile edge into one ring', async () => {
    // 3512015 lies across the edge of tiles 5241 and 5242 at z15.
    const tiles = await tileBuildings(FIXTURE_TILES, new Set(['3512015']));
    expect(tiles.get('3512015')).toHaveLength(1);
    expect(tiles.get('3512015')![0].topM).toBe(6);
    // Two halves of a square meeting at a line, as two tiles cut it: one ring of four corners.
    const west: [number, number][] = [
      [-122.41, 37.76],
      [-122.4099, 37.76],
      [-122.4099, 37.7601],
      [-122.41, 37.7601],
      [-122.41, 37.76]
    ];
    const east: [number, number][] = west.map(([lng, lat]) => [lng + 0.0001, lat]);
    const out = unionByHeight([
      { lot: 'a', topM: 10, polygon: [west] },
      { lot: 'a', topM: 10, polygon: [east] },
      { lot: 'a', topM: 20, polygon: [west] }
    ]);
    const parts = out.get('a')!;
    expect(parts.map((p) => p.topM)).toEqual([10, 20]);
    expect(parts[0].ring).toHaveLength(4);
    const lngs = parts[0].ring.map(([lng]) => lng);
    expect(Math.min(...lngs)).toBeCloseTo(-122.41, 7);
    expect(Math.max(...lngs)).toBeCloseTo(-122.4098, 7);
  });

  it('refuses a tile file cut short', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'history-tiles-'));
    try {
      const cut = join(dir, 'buildings.pmtiles');
      copyFileSync(FIXTURE_TILES, cut);
      const bytes = readFileSync(cut);
      writeFileSync(cut, bytes.subarray(0, bytes.length - 100));
      await expect(tileBuildings(cut, new Set(['3512001']))).rejects.toThrow(/cut short/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
