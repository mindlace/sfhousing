import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { Compression, PMTiles, TileType } from 'pmtiles';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeGround, type GroundGrid } from '../../src/lib/data/ground-codec';
import { FIXTURE_PROFILE } from '../config';
import { GRADE_PROBES, GROUND_PROBES } from '../ground-probes';
import { openDuck, type Duck } from '../lib/duck';
import { which } from '../lib/exec';
import { FRONTS_ID } from '../lib/fronts/artifact';
import { GROUND_ID } from '../lib/ground/artifact';
import {
  gridBounds,
  halveGrid,
  readTerrainTile,
  terrariumRgb,
  writeTerrain
} from '../lib/ground/terrain';
import { SOLIDS_ID } from '../lib/solids/artifact';
import { readLock, writeLock } from '../lib/lock';
import { NodeFileSource, archiveTiles } from '../lib/pmtiles-file';
import { build } from '../steps/build';
import { probesOff, writeGroundFiles } from '../steps/ground-files';
import { MINI } from './helpers';

const skipTiles = !(await which('tippecanoe'));
const TILE = 256;

/** A grid of whole z15 tiles from tile (tx, ty), `f` giving the decimetres at sample (i, j). */
function gridOf(
  [tx, ty]: [number, number],
  [across, down]: [number, number],
  f: (i: number, j: number) => number
): GroundGrid {
  const [width, height] = [across * TILE, down * TILE];
  const dm = new Int16Array(width * height);
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) dm[j * width + i] = f(i, j);
  return { x0: tx * TILE, y0: ty * TILE, width, height, dm };
}

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-terrain-'));
  file = join(dir, 'terrain.pmtiles');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('terrariumRgb', () => {
  it('writes metres above -32768 as red, green and blue', () => {
    // 0 m, 1.5 m and -0.5 m
    expect([...terrariumRgb(Int16Array.of(0, 15, -5))]).toEqual([
      128, 0, 0, 128, 1, 128, 127, 255, 128
    ]);
  });
});

describe('halveGrid', () => {
  it('means four samples a zoom and holds the edge', () => {
    // one tile, odd in x and even in y: its parent's west and south halves hold the edge
    const half = halveGrid(gridOf([5241, 12666], [1, 1], (i, j) => 4 * i + 40 * j));
    expect([half.x0, half.y0, half.width, half.height]).toEqual([
      2620 * TILE,
      6333 * TILE,
      256,
      256
    ]);
    const at = (i: number, j: number) => half.dm[j * half.width + i];
    // samples (0, 0), (1, 0), (0, 1), (1, 1) of the tile: 0, 4, 40, 44
    expect(at(128, 0)).toBe(22);
    expect(at(255, 127)).toBe(4 * 254.5 + 40 * 254.5);
    expect(at(0, 0)).toBe(20);
    expect(at(127, 0)).toBe(20);
    expect(at(128, 255)).toBe(2 + 40 * 255);
    expect(at(0, 255)).toBe(40 * 255);
  });
});

describe('writeTerrain', () => {
  it('encodes tenths of a metre exactly', async () => {
    const values = [-108, 0, 1, 10, 57, 2806, 3992];
    const g = gridOf([5240, 12666], [1, 1], (i, j) => values[(i + 3 * j) % values.length]);
    await writeTerrain(g, file);
    expect(await readTerrainTile(file, 15, 5240, 12666)).toEqual(g.dm);
    // every tenth over the city's range
    const ramp = gridOf([5240, 12666], [1, 1], (i, j) => ((j * TILE + i) % 5000) - 200);
    await writeTerrain(ramp, file);
    expect(await readTerrainTile(file, 15, 5240, 12666)).toEqual(ramp.dm);
  });

  it('writes every zoom from 10 to 15 over the grid, as WebP', async () => {
    const g = gridOf([5240, 12666], [3, 3], (i, j) => i + j);
    const { tiles, bytes } = await writeTerrain(g, file);
    const h = await new PMTiles(new NodeFileSource(file)).getHeader();
    expect([h.tileType, h.tileCompression, h.minZoom, h.maxZoom]).toEqual([
      TileType.Webp,
      Compression.None,
      10,
      15
    ]);
    const [west, south, east, north] = gridBounds(g);
    expect(west).toBeCloseTo((5240 / 2 ** 15) * 360 - 180, 9);
    expect(east).toBeCloseTo((5243 / 2 ** 15) * 360 - 180, 9);
    for (const [got, want] of [
      [h.minLon, west],
      [h.minLat, south],
      [h.maxLon, east],
      [h.maxLat, north]
    ])
      expect(got).toBeCloseTo(want, 6);
    const byZoom = new Map<number, number>();
    const listed = await archiveTiles(file);
    for (const [z] of listed) byZoom.set(z, (byZoom.get(z) ?? 0) + 1);
    expect(Object.fromEntries(byZoom)).toEqual({ 10: 1, 11: 1, 12: 1, 13: 2, 14: 4, 15: 9 });
    expect(tiles).toBe(18);
    expect(bytes).toBe(readFileSync(file).length);
    // each tile holds its own place, and a parent its grid's halves
    const inner = await readTerrainTile(file, 15, 5242, 12667);
    expect([inner[0], inner[inner.length - 1]]).toEqual([512 + 256, 767 + 511]);
    const half = halveGrid(g);
    const parent = await readTerrainTile(file, 14, 2621, 6333);
    expect(parent[0]).toBe(half.dm[256]);
    await expect(readTerrainTile(file, 15, 5243, 12666)).rejects.toThrow(/no tile 15\/5243\/12666/);
  });

  it('gives the same bytes twice', async () => {
    const g = gridOf([5240, 12666], [2, 2], (i, j) => Math.round(300 * Math.sin(i / 40) + j));
    await writeTerrain(g, file);
    const other = join(dir, 'other.pmtiles');
    await writeTerrain(g, other);
    expect(readFileSync(file).equals(readFileSync(other))).toBe(true);
  });

  it('refuses a grid that is not whole tiles', async () => {
    const g = { x0: 1, y0: 0, width: 256, height: 256, dm: new Int16Array(256 * 256) };
    await expect(writeTerrain(g, file)).rejects.toThrow(/whole 256 px tiles/);
  });
});

describe('probesOff', () => {
  it('names each probe off its height and each line off its grade', () => {
    const area = { tile: [5231, 12658] as [number, number], size: [18, 18] as [number, number] };
    const sea = gridOf(area.tile, area.size, () => 10);
    // flat at 1 m: the sea is right, the land is not, and a level line is a straight grade
    expect(probesOff(sea)).toEqual([
      { name: 'Lake Merced', heightM: 1, expectedM: 5.7, toleranceM: 0.5 },
      { name: 'Twin Peaks', heightM: 1, expectedM: 281, toleranceM: 2 },
      { name: 'Mount Davidson', heightM: 1, expectedM: 283, toleranceM: 2 },
      { name: 'Pier 30-32', heightM: 1, expectedM: 3.8, toleranceM: 0.5 }
    ]);
    // ridges 2 m high, 4 samples wide, break the grade of all three lines
    const ridged = gridOf(area.tile, area.size, (i) => (i % 8 < 4 ? 10 : 30));
    const grades = probesOff(ridged).filter((p) => p.name.startsWith('grade'));
    expect(grades.map((p) => p.name)).toEqual(['grade 1', 'grade 2', 'grade 3']);
    for (const p of grades) expect(Math.abs(p.heightM - p.expectedM)).toBeGreaterThan(0.5);
    expect([GROUND_PROBES.length, GRADE_PROBES.length]).toEqual([6, 3]);
  });
});

describe('writeGroundFiles', () => {
  let db: Duck;
  beforeEach(async () => {
    db = await openDuck();
  });
  afterEach(() => db.close());

  const locked = (g: GroundGrid): string => {
    const path = join(dir, 'locked.bin');
    writeFileSync(path, deflateRawSync(encodeGround(g)));
    return path;
  };

  it('writes nothing without the artifact', async () => {
    const r = await writeGroundFiles({
      db,
      groundFile: null,
      outDir: dir,
      boxes: false,
      live: true
    });
    expect(r).toEqual({ written: false, counts: {}, warnings: [] });
  });

  it('copies ground.bin byte for byte and measures the live checks', async () => {
    const outDir = mkdtempSync(join(dir, 'out-'));
    const groundFile = locked(gridOf([5240, 12666], [1, 1], (i) => i - 20));
    const r = await writeGroundFiles({ db, groundFile, outDir, boxes: false, live: true });
    expect(r.written).toBe(true);
    expect(readFileSync(join(outDir, 'ground.bin')).equals(readFileSync(groundFile))).toBe(true);
    expect(r.counts).toEqual({
      'ground.tiles': 6,
      'ground.bytes': readFileSync(groundFile).length,
      'ground.terrain_bytes': readFileSync(join(outDir, 'terrain.pmtiles')).length,
      'ground.min_m': -2,
      'ground.max_m': 23.5,
      'ground.terrain_differs': 0,
      'ground.uncovered': 4,
      'ground.probes_off': r.warnings.length
    });
    // Twin Peaks is west of this grid: the read is held at its west edge
    expect(r.warnings).toContain(
      'ground probe Twin Peaks reads -2.0 m, expected 281.0 m within 2 m'
    );
  });

  it('leaves the live checks and the WebP size out of a fixture build', async () => {
    const outDir = mkdtempSync(join(dir, 'out-'));
    const groundFile = locked(gridOf([5240, 12666], [1, 1], () => 10));
    const r = await writeGroundFiles({ db, groundFile, outDir, boxes: false, live: false });
    expect(Object.keys(r.counts).sort()).toEqual([
      'ground.bytes',
      'ground.max_m',
      'ground.min_m',
      'ground.terrain_differs',
      'ground.tiles'
    ]);
    expect(r.warnings).toEqual([]);
  });

  it('compares each building with a stored ground with the ground under its footprint', async () => {
    const outDir = mkdtempSync(join(dir, 'out-'));
    const groundFile = locked(gridOf([5240, 12666], [1, 1], () => 100));
    const [w, s, e, n] = gridBounds(gridOf([5240, 12666], [1, 1], () => 0));
    const box = `ST_MakeEnvelope(${w + (e - w) / 4}, ${s + (n - s) / 4}, ${(w + e) / 2}, ${(s + n) / 2})`;
    await db.run(
      `CREATE TABLE buildings AS SELECT bid,
         ST_Transform(${box}, 'EPSG:4326', 'EPSG:7131', always_xy := true) AS geom
       FROM (VALUES ('a'), ('b'), ('c'), ('d')) t(bid)`
    );
    // stored above the grid by 0.25 m, 0 m and 2 m; d has none
    await db.run(
      `CREATE TABLE bx_roofs AS SELECT * FROM
         (VALUES ('a', 10.25), ('b', 10.0), ('c', 12.0), ('d', NULL)) t(bid, ground_m)`
    );
    const r = await writeGroundFiles({ db, groundFile, outDir, boxes: true, live: false });
    expect(r.counts).toMatchObject({
      'ground.buildings.compared': 3,
      'ground.buildings.median_diff_m': 0.25,
      'ground.buildings.over_1m': 1
    });
  });
});

describe('build without a ground-surface artifact', () => {
  it('warns, and writes neither file nor manifest key', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const lockPath = join(dir, 'sources.lock.json');
    // The fronts are made from the ground and the solids from both, so a lock without it has none.
    const made = [GROUND_ID, FRONTS_ID, SOLIDS_ID];
    writeLock(lockPath, { sources: lock.sources.filter((s) => !made.includes(s.id)) });
    const { outDir, results } = await build({
      lockPath,
      rawDir: join(MINI, 'raw'),
      rawByName: true,
      outRoot: dir,
      derivedRoot: join(dir, 'derived'),
      datasetVersion: 'fixture-0',
      builtAt: '2026-10-10T00:00:00.000Z',
      profile: FIXTURE_PROFILE,
      skipTiles
    });
    expect(results.find((r) => r.id === 'V44')).toEqual({
      id: 'V44',
      ok: true,
      detail: 'no ground artifact'
    });
    const report = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
      warnings: string[];
    };
    expect(report.warnings).toContain(
      'no ground-surface artifact: terrain.pmtiles and ground.bin not written ' +
        '(run npm run pipeline -- ground)'
    );
    const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')) as object;
    for (const key of ['terrain', 'ground']) expect(manifest).not.toHaveProperty(key);
    for (const f of ['terrain.pmtiles', 'ground.bin'])
      expect(existsSync(join(outDir, f)), f).toBe(false);
  });
});
