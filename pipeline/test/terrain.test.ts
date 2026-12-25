import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { Compression, PMTiles, TileType } from 'pmtiles';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeGround, type GroundGrid } from '../../src/lib/data/ground-codec';
import { GROUND } from '../ground-config';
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
    await writeTerrain(g, null, file);
    expect(await readTerrainTile(file, 15, 5240, 12666)).toEqual(g.dm);
    // every tenth over the city's range
    const ramp = gridOf([5240, 12666], [1, 1], (i, j) => ((j * TILE + i) % 5000) - 200);
    await writeTerrain(ramp, null, file);
    expect(await readTerrainTile(file, 15, 5240, 12666)).toEqual(ramp.dm);
  });

  it('writes every zoom from 8 to 15 over the grid, as WebP', async () => {
    const g = gridOf([5240, 12666], [3, 3], (i, j) => i + j);
    const { tiles, bytes } = await writeTerrain(g, null, file);
    const h = await new PMTiles(new NodeFileSource(file)).getHeader();
    expect([h.tileType, h.tileCompression, h.minZoom, h.maxZoom]).toEqual([
      TileType.Webp,
      Compression.None,
      8,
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
    expect(Object.fromEntries(byZoom)).toEqual({
      ...{ 8: 1, 9: 1, 10: 1, 11: 1 },
      ...{ 12: 1, 13: 2, 14: 4, 15: 9 }
    });
    expect(tiles).toBe(20);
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
    await writeTerrain(g, null, file);
    const other = join(dir, 'other.pmtiles');
    await writeTerrain(g, null, other);
    expect(readFileSync(file).equals(readFileSync(other))).toBe(true);
  });

  it('refuses a grid that is not whole tiles', async () => {
    const g = { x0: 1, y0: 0, width: 256, height: 256, dm: new Int16Array(256 * 256) };
    await expect(writeTerrain(g, null, file)).rejects.toThrow(/whole 256 px tiles/);
  });
});

describe('writeTerrain past the edge of the grid', () => {
  /** One z15 tile with ground north and west of it in every tile from zoom 14 to 8. */
  const [X, Y] = [5241, 12667];
  const city = gridOf([X, Y], [1, 1], (i, j) => i + 2 * j - 3000);
  /** The live far grid, `f` giving the decimetres at sample (i, j). */
  const farOf = (f: (i: number, j: number) => number): GroundGrid => {
    const { zoom, x0, y0, width, height } = GROUND.far;
    expect(zoom).toBe(11);
    return gridOf([x0 / TILE, y0 / TILE], [width / TILE, height / TILE], f);
  };
  /** The city's tile at each zoom out: its samples, and the first of them the city covers. */
  const levels = async () =>
    Promise.all(
      [14, 13, 12, 11, 10, 9, 8].map(async (z) => {
        const across = 2 ** (15 - z);
        const [x, y] = [Math.floor(X / across), Math.floor(Y / across)];
        const dm = await readTerrainTile(file, z, x, y);
        const west = (X * TILE) / across - x * TILE;
        const north = (Y * TILE) / across - y * TILE;
        return { z, across, x, y, dm, west, north, side: TILE / across };
      })
    );
  const row = (dm: Int16Array, j: number) => [...dm.subarray(j * TILE, (j + 1) * TILE)];

  it('writes zooms 8 to 15, and 474 tiles for the live extent', async () => {
    const { x0, y0, width, height } = GROUND.grid;
    const live = { x0, y0, width, height, dm: new Int16Array(width * height) };
    expect((await writeTerrain(live, null, file)).tiles).toBe(474);
    const zooms = (await archiveTiles(file)).map(([z]) => z);
    const count = (z: number) => zooms.filter((v) => v === z).length;
    expect([8, 9, 10, 11, 12, 13, 14, 15].map(count)).toEqual([4, 4, 4, 6, 12, 30, 90, 324]);
  });

  it('takes the far grid past the edge, and the city’s own mean inside it', async () => {
    const { x0, y0 } = GROUND.far;
    await writeTerrain(
      city,
      farOf((i, j) => 3 * i + 4 * j),
      file
    );
    let own = city;
    for (const { z, across, x, y, dm, west, north, side } of await levels()) {
      own = halveGrid(own);
      const [inside, outside] = [[], []] as [number[], number[]];
      for (let j = 0; j < TILE; j++)
        for (let i = 0; i < TILE; i++) {
          const got = dm[j * TILE + i];
          if (i >= west && i < west + side && j >= north && j < north + side)
            inside.push(got - own.dm[j * TILE + i]);
          else {
            // the pixel's centre in far samples: an even slope is the same read between any of them
            const far = (tile: number, at: number, first: number) =>
              ((tile * TILE + at + 0.5) * across) / 16 - 0.5 - first;
            outside.push(Math.abs(got - 3 * far(x, i, x0) - 4 * far(y, j, y0)));
          }
        }
      expect(inside, `zoom ${z}`).toEqual(new Array(side ** 2).fill(0));
      expect(outside.filter((d) => d > 1).length, `zoom ${z}`).toBe(0);
    }
  });

  it('has no two equal rows past the north edge when the far grid slopes', async () => {
    await writeTerrain(
      city,
      farOf((_, j) => 8 * (j - 2048)),
      file
    );
    for (const { z, dm, north } of await levels()) {
      expect(north, `zoom ${z}`).toBeGreaterThan(90);
      const rows = Array.from({ length: north }, (_, j) => row(dm, j).join());
      expect(new Set(rows).size, `zoom ${z}`).toBe(north);
    }
  });

  it('with no far grid holds the edge', async () => {
    await writeTerrain(city, null, file);
    let own = city;
    for (const { z, dm, north } of await levels()) {
      own = halveGrid(own);
      expect(dm, `zoom ${z}`).toEqual(own.dm);
      const rows = Array.from({ length: north }, (_, j) => row(dm, j).join());
      expect(new Set(rows).size, `zoom ${z}`).toBe(1);
    }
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
    // ridges 2 m high, 4 samples wide, break the grade of every line
    const ridged = gridOf(area.tile, area.size, (i) => (i % 8 < 4 ? 10 : 30));
    const grades = probesOff(ridged).filter((p) => p.name.startsWith('grade'));
    expect(grades.map((p) => p.name)).toEqual(['grade 1', 'grade 2', 'grade 3', 'grade 4']);
    for (const p of grades) expect(Math.abs(p.heightM - p.expectedM)).toBeGreaterThan(0.5);
    expect([GROUND_PROBES.length, GRADE_PROBES.length]).toEqual([6, 4]);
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
      farFile: null,
      outDir: dir,
      boxes: false,
      live: true
    });
    expect(r).toEqual({ written: false, counts: {}, warnings: [] });
  });

  it('copies ground.bin byte for byte and measures the live checks', async () => {
    const outDir = mkdtempSync(join(dir, 'out-'));
    const groundFile = locked(gridOf([5240, 12666], [1, 1], (i) => i - 20));
    const r = await writeGroundFiles({
      db,
      groundFile,
      farFile: null,
      outDir,
      boxes: false,
      live: true
    });
    expect(r.written).toBe(true);
    expect(readFileSync(join(outDir, 'ground.bin')).equals(readFileSync(groundFile))).toBe(true);
    expect(r.counts).toEqual({
      'ground.tiles': 8,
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

  it('draws the far grid past the edge, and serves only ground.bin', async () => {
    const outDir = mkdtempSync(join(dir, 'out-'));
    const groundFile = locked(gridOf([5241, 12667], [1, 1], () => 10));
    const { x0, y0, width, height } = GROUND.far;
    const farFile = join(dir, 'far.bin');
    const dm = new Int16Array(width * height).fill(500);
    writeFileSync(farFile, deflateRawSync(encodeGround({ x0, y0, width, height, dm })));
    await writeGroundFiles({ db, groundFile, farFile, outDir, boxes: false, live: false });
    const z14 = await readTerrainTile(join(outDir, 'terrain.pmtiles'), 14, 2620, 6333);
    expect([z14[0], z14[z14.length - 1]]).toEqual([500, 10]);
    expect(readdirSync(outDir).sort()).toEqual(['ground.bin', 'terrain.pmtiles']);
  });

  it.each(['x0', 'y0', 'width', 'height'] as const)(
    'refuses a far grid with another %s, and writes nothing',
    async (key) => {
      const outDir = mkdtempSync(join(dir, 'out-'));
      const groundFile = locked(gridOf([5241, 12667], [1, 1], () => 10));
      const { x0, y0, width, height } = GROUND.far;
      const bounds = { x0, y0, width, height };
      bounds[key] -= 256;
      const farFile = join(dir, 'far.bin');
      const dm = new Int16Array(bounds.width * bounds.height);
      writeFileSync(farFile, deflateRawSync(encodeGround({ ...bounds, dm })));
      await expect(
        writeGroundFiles({ db, groundFile, farFile, outDir, boxes: false, live: false })
      ).rejects.toThrow(/far\.bin .*run npm run pipeline -- ground$/);
      expect(readdirSync(outDir)).toEqual([]);
    }
  );

  it('leaves the live checks and the WebP size out of a fixture build', async () => {
    const outDir = mkdtempSync(join(dir, 'out-'));
    const groundFile = locked(gridOf([5240, 12666], [1, 1], () => 10));
    const r = await writeGroundFiles({
      db,
      groundFile,
      farFile: null,
      outDir,
      boxes: false,
      live: false
    });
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
    const r = await writeGroundFiles({
      db,
      groundFile,
      farFile: null,
      outDir,
      boxes: true,
      live: false
    });
    expect(r.counts).toMatchObject({
      'ground.buildings.compared': 3,
      'ground.buildings.median_diff_m': 0.25,
      'ground.buildings.over_1m': 1
    });
  });
});

describe('build without a ground-surface artifact', () => {
  it('warns, and writes no file or manifest key, the decks’ included', async () => {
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
    for (const key of ['terrain', 'ground', 'decks']) expect(manifest).not.toHaveProperty(key);
    for (const f of ['terrain.pmtiles', 'ground.bin', 'decks.bin'])
      expect(existsSync(join(outDir, f)), f).toBe(false);
  });
});
