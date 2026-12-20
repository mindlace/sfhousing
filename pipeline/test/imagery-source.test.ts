import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RunResult } from '../lib/exec';
import type { Lock, LockEntry } from '../lib/lock';
import { decodeImageryTile, writeImageryPlanes } from '../lib/roofs/imagery-tile';
import { DEFAULT_FETCH_IDS, FETCH_IDS, fetchAll } from '../steps/fetch';
import { IMAGERY_ID, IMAGERY_LAYER, imageryTilesOf } from '../sources/imagery';
import { lidarTilesOf, readLidarLock, readRasterLock, writeLidarLock } from '../sources/lidar';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function entry(id: string, ext: string, tiles: string[]): LockEntry {
  return {
    id,
    files: tiles.map((t) => ({
      url: 'u',
      sha256: `${id}-${t}`,
      bytes: 1,
      archiveKey: `sources/${id}-${t}.${ext}`,
      name: `${id === 'usgs-lidar-sf' ? id : 'sf-irg-2023'}/${t}.${ext}`
    })),
    retrievedAt: 't',
    upstreamVersion: 'v',
    rowCount: tiles.length,
    license: 'l',
    homepage: 'h'
  };
}
const lidarEntry = (tiles: string[]): LockEntry => entry('usgs-lidar-sf', 'sfhl', tiles);
const imageryEntry = (tiles: string[]): LockEntry => entry(IMAGERY_ID, 'sfir', tiles);
function tmpLock(lock: Lock): string {
  const d = mkdtempSync(join(tmpdir(), 'sfh-imagery-lock-'));
  made.push(d);
  const p = join(d, 'lidar.lock.json');
  writeFileSync(p, JSON.stringify(lock));
  return p;
}

describe('the infrared photos as a locked source', () => {
  it('names the City layer', () => {
    expect(IMAGERY_ID).toBe('sf-irg-2023');
    expect(IMAGERY_LAYER.url).toBe('https://tile.sf.gov/api/tiles/p2023_irg8cm/{z}/{x}/{y}');
    expect(IMAGERY_LAYER.zoom).toBe(19);
  });

  it('is fetched only when asked for', () => {
    expect(FETCH_IDS).toContain(IMAGERY_ID);
    expect(DEFAULT_FETCH_IDS).not.toContain(IMAGERY_ID);
  });

  it('splits the raster lock by id', () => {
    const lock = { sources: [lidarEntry(['101_50']), imageryEntry(['101_50'])] };
    expect([...imageryTilesOf(lock, '/raw', true).keys()]).toEqual(['101_50']);
    expect([...lidarTilesOf(lock, '/raw', true).values()][0]).toMatch(/101_50\.sfhl$/);
    expect([...imageryTilesOf(lock, '/raw', true).values()][0]).toMatch(/101_50\.sfir$/);
    expect(imageryTilesOf(null, '/raw', true).size).toBe(0);
  });

  it('writeLidarLock replaces only its own entry', () => {
    const p = tmpLock({ sources: [lidarEntry(['101_50']), imageryEntry(['101_50'])] });
    writeLidarLock(p, lidarEntry(['101_51']));
    const lock = readRasterLock(p)!;
    expect(lock.sources.map((s) => s.id).sort()).toEqual(['sf-irg-2023', 'usgs-lidar-sf']);
    expect(lidarTilesOf(lock, '/raw', true).has('101_51')).toBe(true);
    expect(lidarTilesOf(lock, '/raw', true).has('101_50')).toBe(false);
    expect(imageryTilesOf(lock, '/raw', true).has('101_50')).toBe(true);
  });

  it('readLidarLock keeps the LiDAR entry alone; readRasterLock keeps both', () => {
    const p = tmpLock({ sources: [lidarEntry(['101_50']), imageryEntry(['101_50'])] });
    expect(readLidarLock(p)!.sources.map((s) => s.id)).toEqual(['usgs-lidar-sf']);
    expect(readRasterLock(p)!.sources).toHaveLength(2);
  });
});

/** A fake resampler: tile 0_0 is covered, tile 1_0 is not; planes of 4 x 4 cells. */
function fakeResampler() {
  const calls: string[][] = [];
  const run = async (_cmd: string, args: string[]): Promise<RunResult> => {
    calls.push(args);
    const out = args[args.indexOf('--out') + 1];
    for (const name of args[args.indexOf('--tiles') + 1].split(',')) {
      const [tx, ty] = name.split('_').map(Number);
      const on = tx === 0 ? 1 : 0;
      const tile = {
        tx,
        ty,
        sizeM: 0.5,
        resM: 0.125,
        nir: new Uint8Array(16).fill(9 * on),
        red: new Uint8Array(16).fill(4 * on),
        covered: new Uint8Array(16).fill(on)
      };
      writeImageryPlanes(tile, join(out, name));
    }
    return { stdout: '', stderr: '', code: 0 };
  };
  return { run, calls };
}

describe('fetch --only sf-irg-2023', () => {
  it('locks the covered tiles beside the LiDAR and says complete', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-imagery-fetch-'));
    made.push(dir);
    const lockPath = join(dir, 'lidar.lock.json');
    writeFileSync(lockPath, JSON.stringify({ sources: [lidarEntry(['0_0'])] }));
    const { run, calls } = fakeResampler();
    const lines: string[] = [];
    const log = console.log;
    console.log = (l: string) => lines.push(l);
    let code: number;
    try {
      code = await fetchAll({
        only: IMAGERY_ID,
        lockPath: join(dir, 'sources.lock.json'),
        lidarLockPath: lockPath,
        rawDir: join(dir, 'raw'),
        tiles: [
          [0, 0],
          [1, 0]
        ],
        imageryDeps: {
          run,
          workDir: join(dir, 'work'),
          photoDir: join(dir, 'photos'),
          capabilities: async () => new TextEncoder().encode('<caps/>'),
          sizeM: 0.5,
          resM: 0.125
        }
      });
    } finally {
      console.log = log;
    }
    expect(code).toBe(0);
    expect(lines).toContain(`${IMAGERY_ID}: complete`);
    expect(calls[0]).toEqual(
      expect.arrayContaining(['--zoom', '19', '--cache', join(dir, 'photos')])
    );
    const lock = readRasterLock(lockPath)!;
    expect(lock.sources.map((s) => s.id).sort()).toEqual([IMAGERY_ID, 'usgs-lidar-sf']);
    const entry = lock.sources.find((s) => s.id === IMAGERY_ID)!;
    expect(entry.files.map((f) => f.name)).toEqual(['sf-irg-2023/0_0.sfir']);
    expect(entry.upstreamVersion).toMatch(
      /^sfir\/1 layer=p2023_irg8cm zoom=19 res=0.125 size=0.5 capabilities=[0-9a-f]{12}$/
    );
    const [file] = imageryTilesOf(lock, join(dir, 'raw'), false).values();
    const tile = decodeImageryTile(new Uint8Array(readFileSync(file)));
    expect(tile.nir[0]).toBe(9);
    expect(tile.red[0]).toBe(4);
  });

  it('defaults to the tiles the LiDAR lock holds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-imagery-fetch-'));
    made.push(dir);
    const lockPath = join(dir, 'lidar.lock.json');
    writeFileSync(lockPath, JSON.stringify({ sources: [lidarEntry(['3_1', '0_0'])] }));
    const { run, calls } = fakeResampler();
    const log = console.log;
    console.log = () => {};
    try {
      await fetchAll({
        only: IMAGERY_ID,
        lockPath: join(dir, 'sources.lock.json'),
        lidarLockPath: lockPath,
        rawDir: join(dir, 'raw'),
        imageryDeps: {
          run,
          workDir: join(dir, 'work'),
          photoDir: join(dir, 'photos'),
          capabilities: async () => new TextEncoder().encode('<caps/>'),
          sizeM: 0.5,
          resM: 0.125
        }
      });
    } finally {
      console.log = log;
    }
    expect(calls).toHaveLength(1);
    expect(calls[0][calls[0].indexOf('--tiles') + 1]).toBe('0_0,3_1');
  });
});
