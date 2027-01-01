import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { boxesInputs, type CityBoxes } from '../lib/boxes/inputs';
import { BOXES_WORK_CODE, boxesWork, windowOf, type BoxesInput } from '../lib/boxes/work';
import type { Duck } from '../lib/duck';
import { recordReads } from '../lib/file-reads';
import { importClosure, importedPackages, treeReader } from '../lib/import-closure';
import { namedLidar, type NamedLidar, type NamedTile } from '../lib/lidar-named';
import { bboxOf, deriveBoxes } from '../lib/lidar/derive';
import { AT_SURVEY, derivationBbox } from '../lib/lidar/register';
import { StreetIndex } from '../lib/lidar/streets';
import { decodeLidarTile, encodeLidarTile } from '../lib/lidar/tile';
import { canonicalJson } from '../lib/lock';
import { runSql } from '../lib/sql';
import { LIDAR_LOCK, lidarFilesOf, readLidarLock } from '../sources/lidar';
import { MINI, openMiniDuck } from './helpers';
import { fpOf, rect, synthTile, type SynthScene } from './lidar-synth';

const ROOT = process.cwd();
const miniFiles = () =>
  lidarFilesOf(readLidarLock(LIDAR_LOCK.fixture), join(ROOT, MINI, 'raw'), true);

const sha256Of = (path: string): string =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

let db: Duck;
let lidar: NamedLidar;
let city: CityBoxes;
const inputOf = (bid: string, of: CityBoxes = city): BoxesInput =>
  of.items.find((i) => i.id === bid)!.input;

beforeAll(async () => {
  db = await openMiniDuck({ roadLotInputs: false });
  await runSql(db, '50_clip.sql');
  lidar = namedLidar(miniFiles());
  city = await boxesInputs(db, lidar);
}, 120_000);
afterAll(() => db?.close());

describe('the work on one building', () => {
  it('reads no tile that the object does not name', () => {
    const { tiles, ...rest } = inputOf('b01');
    expect(tiles.map(([tile]) => tile)).toEqual(['101_50']);
    expect(() => boxesWork(lidar)({ ...rest, tiles: [] })).toThrow(/b01.*tile .* is not named/);
    const other: NamedTile[] = [['101_50', 'f'.repeat(64)]];
    expect(() => boxesWork(lidar)({ ...rest, tiles: other })).toThrow(/b01.*tile 101_50 .*sha256/);
  });

  it('reads no tile whose bytes are not those of the sha256 it is named with', () => {
    const { path, sha256 } = miniFiles().get('101_50')!;
    const dir = mkdtempSync(join(tmpdir(), 'sfh-boxes-work-'));
    try {
      // one height of one cell, so that the tile still reads as a tile
      const tile = decodeLidarTile(readFileSync(path));
      tile.hagCm[0] += 1;
      const changed = join(dir, '101_50.sfhl');
      writeFileSync(changed, encodeLidarTile(tile));
      const damaged = namedLidar(new Map([['101_50', { path: changed, sha256 }]]));
      expect(() => boxesWork(damaged)(inputOf('b01'))).toThrow(
        new RegExp(`b01.*${changed}.* sha256 ${sha256Of(changed)}, not ${sha256}`)
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads no file and no table: the work runs with only its object and the tiles', async () => {
    const work = boxesWork(namedLidar(miniFiles()));
    const { value, read } = await recordReads({ root: ROOT, ignore: [] }, async () =>
      city.items.map(({ input }) => work(JSON.parse(canonicalJson(input)) as BoxesInput))
    );
    expect(value.filter((r) => r.boxes.length > 0).length).toBeGreaterThan(5);
    expect(read).toEqual([`${MINI}/raw/usgs-lidar-sf/101_50.sfhl`]);
    const code = importClosure(ROOT, BOXES_WORK_CODE);
    expect(importedPackages(code, treeReader(ROOT))).toEqual(['clipper2-ts']);
  });

  it('has the reading of the tiles in the hash of its code', () => {
    expect(importClosure(ROOT, BOXES_WORK_CODE)).toEqual(
      expect.arrayContaining([
        'pipeline/lib/lidar-named.ts',
        'pipeline/lib/lidar/derive.ts',
        'pipeline/lib/lidar/mosaic.ts',
        'pipeline/lib/lidar/tile.ts'
      ])
    );
  });

  it('gives the same boxes whichever streets beyond 31 m are in the city', () => {
    const input = inputOf('b02');
    const boxes = boxesWork(lidar)(input);
    expect(boxes.boxes.some((b) => b.src === 'front')).toBe(true);
    const { x0, x1, y1 } = bboxOf(input.footprint.shape);
    const far = [31.5, 40, 200].map((m): [number, number][] => [
      [x0 - 50, y1 + m],
      [x1 + 50, y1 + m]
    ]);
    expect(boxesWork(lidar)({ ...input, streets: [...input.streets, ...far] })).toEqual(boxes);
    // the front stands on a street that the object holds
    const without = boxesWork(lidar)({ ...input, streets: [] });
    expect(without.boxes.some((b) => b.src === 'front')).toBe(false);
  });

  it('checks a part that stands far outside the footprint', () => {
    const ring = rect(50_510, 25_010, 50_520, 25_020);
    const far = rect(50_540, 25_010, 50_560, 25_020);
    const scene: SynthScene = {
      ground: () => 20,
      boxes: [ring, far].map((r) => ({ ring: r, top: 12 }))
    };
    const dir = mkdtempSync(join(tmpdir(), 'sfh-boxes-work-'));
    try {
      const path = join(dir, 'tile.sfhl');
      writeFileSync(path, encodeLidarTile(synthTile(101, 50, scene)));
      const part = { id: 'p', buildingId: 'b1', shape: [[far]], heightM: 12, minHeightM: null };
      const sha256 = sha256Of(path);
      const { roof } = boxesWork(namedLidar(new Map([['101_50', { path, sha256 }]])))({
        ...{ footprint: fpOf([[ring]]), groupHasHeights: false, streets: [] },
        parts: [{ ...part, roofShape: null, roofHeightM: null }],
        tiles: [['101_50', sha256]]
      });
      expect(roof).toMatchObject({ parts_checked: 1, parts_disputed: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives a building with no heights of its own the shift of its group', () => {
    const ring = rect(50_510, 25_010, 50_520, 25_020);
    const scene: SynthScene = { ground: () => 20, boxes: [], nodata: [ring] };
    const dir = mkdtempSync(join(tmpdir(), 'sfh-boxes-work-'));
    try {
      const path = join(dir, 'tile.sfhl');
      writeFileSync(path, encodeLidarTile(synthTile(101, 50, scene)));
      const sha256 = sha256Of(path);
      const own = namedLidar(new Map([['101_50', { path, sha256 }]]));
      const input = (groupHasHeights: boolean): BoxesInput => ({
        ...{ footprint: fpOf([[ring]]), groupHasHeights, parts: [], streets: [] },
        tiles: [['101_50', sha256]]
      });
      const alone = boxesWork(own)(input(false));
      expect(alone.hasHeights).toBe(false);
      expect(alone.roof).toMatchObject({ shift_source: null, shift_dx: null, reg_flagged: null });
      const grouped = boxesWork(own)(input(true));
      expect(grouped.hasHeights).toBe(false);
      expect(grouped.roof).toMatchObject({
        ...{ shift_source: 'survey', shift_dx: 0, reg_flagged: false },
        fallback: 'no_lidar'
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the objects of a city', () => {
  it('names every tile that the window reads', () => {
    // around the corner of four tiles, by less and by more than the reach of a window
    const dir = mkdtempSync(join(tmpdir(), 'sfh-boxes-work-'));
    try {
      const files = new Map(
        [100, 101].flatMap((tx) =>
          [49, 50].map((ty): [string, { path: string; sha256: string }] => {
            const path = join(dir, `${tx}_${ty}.sfhl`);
            const flat = synthTile(tx, ty, { ground: () => 20, boxes: [] });
            writeFileSync(path, encodeLidarTile(flat));
            return [`${tx}_${ty}`, { path, sha256: sha256Of(path) }];
          })
        )
      );
      const four = namedLidar(files);
      const counts = [-20, -6.4, -6.3, -6.1, -5.1, -1, 0, 0.9, 1.1, 1.3, 20].map((off) => {
        const [x0, y0] = [50_500 + off, 25_000 + off];
        const box = { x0, y0, x1: x0 + 5.1, y1: y0 + 5.1 };
        const named = four.touched(box);
        // a tile that is read and not named would throw
        expect(four.only(named).window(box), String(off)).not.toBeNull();
        return named.length;
      });
      expect(counts).toEqual([1, 1, 4, 4, 4, 4, 4, 4, 4, 1, 1]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    for (const { input } of city.items)
      expect(input.tiles).toEqual(lidar.touched(windowOf(input.footprint, input.parts)));
  });

  it('are in the order of the tiles, then of the ids', () => {
    const at = ({ input }: CityBoxes['items'][number]) => {
      const { x0, y0 } = windowOf(input.footprint, input.parts);
      return [Math.floor(x0 / 500), Math.floor(y0 / 500)];
    };
    const order = city.items.map((i) => [...at(i), i.id] as [number, number, string]);
    const sorted = [...order].sort((a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] < b[2] ? -1 : 1));
    expect(order).toEqual(sorted);
    expect(new Set(order.map((o) => `${o[0]}_${o[1]}`)).size).toBeGreaterThan(1);
  });

  it('hold the lines that a wall of the building can face, and none beyond 31 m', () => {
    expect(city.items.some((i) => i.input.streets.length > 0)).toBe(true);
    for (const { id, input } of city.items) {
      const box = bboxOf(input.footprint.shape);
      for (const line of input.streets) {
        const b = bboxOf([[line]]);
        const gap = Math.max(b.x0 - box.x1, box.x0 - b.x1, b.y0 - box.y1, box.y0 - b.y1);
        expect(gap, id).toBeLessThanOrEqual(31);
      }
    }
    // every line of the city gives the same boxes
    const all = [...new Set(city.items.flatMap((i) => i.input.streets))];
    const fp = inputOf('b02').footprint;
    const w = lidar.only(inputOf('b02').tiles).window(derivationBbox([fp]));
    const given = { fp, shift: AT_SURVEY };
    expect(deriveBoxes(w, { ...given, streets: new StreetIndex(all) })).toEqual(
      deriveBoxes(w, { ...given, streets: new StreetIndex(inputOf('b02').streets) })
    );
  });

  it('changes only the object of the building that changed', async () => {
    const keys = (of: CityBoxes) => new Map(of.items.map((i) => [i.id, canonicalJson(i.input)]));
    const before = keys(city);
    const [{ g }] = await db.all<{ g: string }>(
      "SELECT ST_AsHEXWKB(geom) AS g FROM buildings WHERE bid = 'b01'"
    );
    await db.run("UPDATE buildings SET geom = ST_Affine(geom, 1, 0, 0, 1, 1, 0) WHERE bid = 'b01'");
    try {
      const after = keys(await boxesInputs(db, lidar));
      expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
      expect([...after].filter(([id, k]) => before.get(id) !== k).map(([id]) => id)).toEqual([
        'b01'
      ]);
    } finally {
      await db.run(`UPDATE buildings SET geom = ST_GeomFromHEXWKB('${g}') WHERE bid = 'b01'`);
    }
  });

  it('are refused without the chosen outlines', async () => {
    const has = vi.fn(async () => []);
    await expect(boxesInputs({ ...db, all: has } as unknown as Duck, lidar)).rejects.toThrow(
      'npm run pipeline -- outlines'
    );
  });
});
