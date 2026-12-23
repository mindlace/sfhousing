import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tileBuildings, tileTwins, twinsOf, unionByHeight } from './tiles';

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

  it('keeps two buildings of one height on different ground apart', () => {
    // Two houses up a hill, wall to wall on one lot, each its own ground; the second cut in two at
    // a tile's edge.
    const box = (westDeg: number): [number, number][][] => [
      [
        [-122.41 + westDeg, 37.76],
        [-122.4099 + westDeg, 37.76],
        [-122.4099 + westDeg, 37.7601],
        [-122.41 + westDeg, 37.7601],
        [-122.41 + westDeg, 37.76]
      ]
    ];
    const low: [number, number] = [82.4, 79.1];
    const high: [number, number] = [85.27, 83.05];
    const parts = unionByHeight([
      { lot: 'a', topM: 10, ground: low, polygon: box(0) },
      { lot: 'a', topM: 10, ground: high, polygon: box(0.0001) },
      { lot: 'a', topM: 10, ground: high, polygon: box(0.0002) }
    ]).get('a')!;
    expect(parts.map((p) => [p.topM, p.ground])).toEqual([
      [10, low],
      [10, high]
    ]);
    expect(parts.map((p) => p.ring.length)).toEqual([4, 4]);
    // One ground and another lowest point are two grounds; pieces with none are one.
    expect(
      unionByHeight([
        { lot: 'a', topM: 10, ground: low, polygon: box(0) },
        { lot: 'a', topM: 10, ground: [82.4, 78], polygon: box(0.0001) },
        { lot: 'a', topM: 10, polygon: box(0.0002) },
        { lot: 'a', topM: 10, polygon: box(0.0003) }
      ])
        .get('a')!
        .map((p) => p.ground)
    ).toEqual([low, [82.4, 78], undefined]);
  });

  it("reads each building's stored ground from the tiles", async () => {
    const tiles = await tileBuildings(FIXTURE_TILES, new Set(['3512002', '3512010']));
    expect(tiles.get('3512002')!.map((p) => p.ground)).toEqual([
      [20, 20],
      [20, 20]
    ]);
    expect(tiles.get('3512010')!.map((p) => p.ground)).toEqual([[26, 26]]);
  });

  it("finds a lot outside the file whose every box is one file lot's (W3: 1830 Alemany)", () => {
    // 6954040 carries 6954039's six boxes under its own id; X has one copy and one of its own;
    // Y copies boxes of two file lots; Z shares nothing.
    const box = (lot: string, key: string) => ({ lot, key });
    const { twins, apart } = twinsOf(
      [
        ...['a', 'b', 'c'].map((k) => box('6954039', k)),
        ...['a', 'b', 'c'].map((k) => box('6954040', k)),
        box('L2', 'd'),
        box('L2', 'e'),
        box('X', 'd'),
        box('X', 'x'),
        box('L3', 'f'),
        box('Y', 'e'),
        box('Y', 'f'),
        box('Z', 'z')
      ],
      new Set(['6954039', 'L2', 'L3'])
    );
    expect([...twins]).toEqual([['6954039', ['6954040']]]);
    expect(apart).toEqual([
      { lot: 'L2', outside: 'X' },
      { lot: 'L2', outside: 'Y' },
      { lot: 'L3', outside: 'Y' }
    ]);
  });

  it("finds no twins in fixture-0's tiles", async () => {
    expect((await tileTwins(FIXTURE_TILES, new Set(TILE_LOTS))).twins.size).toBe(0);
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
