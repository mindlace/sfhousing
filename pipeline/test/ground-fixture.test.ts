// The mini fixture's committed ground: one shape for the LiDAR's ground and the locked grid.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { decodeGround, groundUnder, type GroundGrid } from '../../src/lib/data/ground-codec';
import {
  GROUND_ID,
  groundFileOf,
  groundLockProblem,
  groundStaleWarnings
} from '../lib/ground/artifact';
import { readLock } from '../lib/lock';
import { groundCodeHash } from '../lib/version';
import { LIDAR_LOCK, readLidarLock } from '../sources/lidar';
import { miniGroundGrid } from './fixtures/mini/mini-ground';
import { MINI, parquetRows } from './helpers';

const REPO = resolve(import.meta.dirname, '../..');
const RAW = join(MINI, 'raw');
const lock = readLock(join(MINI, 'sources.lock.json'));

interface Building {
  bid: string;
  ground_m: number;
  rings: number[][][];
}

let grid: GroundGrid;
let rows: Building[];

beforeAll(async () => {
  const file = groundFileOf(lock, RAW, true);
  if (!file) throw new Error(`no ${GROUND_ID} entry in the mini lock`);
  grid = decodeGround(new Uint8Array(inflateRawSync(readFileSync(file))));
  const { features } = JSON.parse(
    readFileSync(join(RAW, 'overture-buildings.page-000.geojson'), 'utf8')
  ) as { features: { properties: { id: string }; geometry: { coordinates: number[][][] } }[] };
  const rings = new Map(features.map((f) => [f.properties.id, f.geometry.coordinates]));
  const roofs = await parquetRows(
    join(RAW, 'building-boxes/roofs.parquet'),
    'bid, ground_m',
    'ground_m IS NOT NULL'
  );
  // Overture has none of the building only the City has
  rows = roofs
    .filter((r) => rings.has(r.bid as string))
    .map((r) => ({
      bid: r.bid as string,
      ground_m: r.ground_m as number,
      rings: rings.get(r.bid as string)!
    }));
});

describe('the mini ground', () => {
  it('gives each building the ground the grid has under it', () => {
    expect(rows.map((b) => b.bid)).toEqual(
      expect.arrayContaining(['b01', 'b06', 'b10', 'b13', 'b14', 'bpier', 'broad'])
    );
    for (const b of rows)
      expect(Math.abs(b.ground_m - groundUnder(grid, b.rings).medianM), b.bid).toBeLessThanOrEqual(
        0.3
      );
    expect(new Set(rows.map((b) => Math.round(b.ground_m))).size).toBeGreaterThanOrEqual(4);
  });

  it('has a hill and a shore', () => {
    expect(grid.dm.reduce((a, b) => Math.max(a, b))).toBeGreaterThan(700);
    expect(grid.dm[grid.dm.length - 1]).toBe(10);
  });

  it('is miniGround on the grid', () => {
    const { dm, ...place } = miniGroundGrid();
    const { dm: committed, ...at } = grid;
    expect(at).toEqual(place);
    expect(Buffer.from(committed.buffer).equals(Buffer.from(dm.buffer))).toBe(true);
  });

  it('is current: locked by the ground code of this tree', async () => {
    expect(groundLockProblem(lock)).toBeNull();
    const code = await groundCodeHash(REPO);
    expect(groundStaleWarnings(lock, readLidarLock(LIDAR_LOCK.fixture), code)).toEqual([]);
  });
});
