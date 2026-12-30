// Which building is meant, what is still to model and a new file to start from, on the mini fixture.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answer, type Ask, type Found, type WorkerOptions } from '../assayer/asks';
import { NOT_TOWERS, towersToModel } from '../assayer/buildings';
import { openDuck, type Duck } from '../lib/duck';
import {
  formatShapeFile,
  parseShapeFile,
  shapeFileName,
  type ShapeFile
} from '../lib/towers/shape';
import { openCity } from '../steps/towers-building';
import { MINI } from './helpers';

const folders: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-buildings-'));
  folders.push(dir);
  return dir;
};
const options: WorkerOptions = {
  lockPath: join(MINI, 'sources.lock.json'),
  rawDir: join(MINI, 'raw'),
  byName: true,
  cityDir: join(folder(), 'city'),
  repoRoot: process.cwd()
};
let db: Duck;
beforeAll(async () => {
  db = await openCity({ ...options, fixture: true }, options.cityDir);
});
afterAll(() => {
  db?.close();
  for (const dir of folders) rmSync(dir, { recursive: true, force: true });
});

const ask = async <T>(asked: Ask): Promise<T> => (await answer(options, db, asked)).answer as T;
const find = (towersDir: string, building: string) =>
  ask<Found>({ kind: 'find', towersDir, building });
const list = (towersDir: string, building: string | null = null, json = false) =>
  ask<{ lines: string[]; notes: string[] }>({ kind: 'list', towersDir, building, json });

const fileOf = (bid: string, lots: string[]): ShapeFile => ({
  format: 'sfh-shape/2',
  bid,
  lots,
  sources: ['LiDAR'],
  guesses: [],
  frame: { crs: 'EPSG:7131', origin: [0, 0], angle: 0 },
  pastFootprintM: 0,
  shape: { solids: [{ name: 'box', box: [0, 0, 0, 5, 5, 5] }] }
});
/** A folder with a shape file of each building. */
function folderWith(...files: ShapeFile[]): string {
  const dir = folder();
  for (const file of files) writeFileSync(join(dir, shapeFileName(file)), formatShapeFile(file));
  return dir;
}

describe('finding a building', () => {
  it('names both buildings when a lot has two towers', async () => {
    const dir = folderWith(fileOf('b06', ['3512006']), fileOf('besri', ['3512006']));
    await expect(find(dir, '3512006')).rejects.toMatchObject({
      code: 2,
      message: expect.stringMatching(/2 towers; give the building's id:.*b06.*besri/s)
    });
  });

  it('takes the only tower of a lot, and lists what stands on one', async () => {
    const dir = folderWith(fileOf('b06', ['3512006']));
    expect(await find(dir, '3512006')).toMatchObject({ bid: 'b06', name: '3512006_b06.json' });
    const { lines } = await list(dir, '3512006');
    expect(lines.join('\n')).toMatch(/b06.*3512006_b06\.json.*besri.*no file/s);
  });

  it('refuses a lot that the data does not have', async () => {
    await expect(find(folder(), '9999999')).rejects.toMatchObject({
      code: 2,
      message: 'no building or lot 9999999'
    });
  });
});

describe('the towers still to model', () => {
  const LOW = '81e1d92b-4985-4694-a4b4-8a1877952edd';

  it('lists what is 60 m tall, or sliced and 40 m, and has no file, the tallest first', async () => {
    const db = await openDuck();
    try {
      await db.run(`
        CREATE TABLE bx_roofs AS SELECT * FROM (VALUES
          ('mid', true), ('tall', true), ('twin', true), ('low', true), ('slab', false),
          ('sixty', false), ('under', false), ('unsliced', false),
          ('modelled', true), ('replaced', true), ('${LOW}', true)) t(bid, sliced);
        CREATE TABLE render_pieces AS SELECT * FROM (VALUES
          ('mid', '0002', 40.0), ('mid', '0001', 12.0), ('mid', NULL, 12.0),
          ('tall', '0003', 90.5), ('twin', '0004', 40.0), ('low', '0005', 39.9),
          ('slab', '0006', 80.0), ('sixty', '0009', 60.0), ('under', '0010', 59.9),
          ('unread', '0011', 70.0), ('unsliced', '0007', 85.0), ('modelled', '0007', 200.0), ('replaced', '0007', 60.0),
          ('${LOW}', '0008', 147.0)) t(bid, parcel_id, height_m);
        CREATE TABLE buildings AS
        SELECT DISTINCT bid, ST_MakeEnvelope(0, 0, 20, 30.04) AS geom FROM render_pieces`);
      const file = fileOf('modelled', ['0007']);
      const files = new Map([
        ['modelled', { ...file, replaces: [{ bid: 'replaced' }, { bid: 'unsliced' }] }]
      ]);
      expect(await towersToModel(db, files)).toEqual([
        { bid: 'tall', lots: ['0003'], heightM: 90.5, areaM2: 601 },
        { bid: 'slab', lots: ['0006'], heightM: 80, areaM2: 601 },
        // the boxes have no roof for it
        { bid: 'unread', lots: ['0011'], heightM: 70, areaM2: 601 },
        { bid: 'sixty', lots: ['0009'], heightM: 60, areaM2: 601 },
        { bid: 'mid', lots: ['0001', '0002'], heightM: 40, areaM2: 601 },
        { bid: 'twin', lots: ['0004'], heightM: 40, areaM2: 601 }
      ]);
    } finally {
      db.close();
    }
  });

  it('gives a building left out a reason', () => {
    expect([...NOT_TOWERS.keys()]).toContain(LOW);
    for (const why of NOT_TOWERS.values()) expect(why).toMatch(/\w{3}/);
  });

  // the mini has two buildings of 60 m: b14, not sliced, and one on a pier, on no lot
  it('prints each with its lots, size and triangles today, and how many there are', async () => {
    const out = (await list(folder())).lines.join('\n');
    expect(out).toMatch(/^bpier {2}60\.0 m {2}\d+ m2 {2}\d+ triangles {2}lots none$/m);
    expect(out).toMatch(/^b14 {2}60\.0 m .* lots 3512014$/m);
    expect(out).toMatch(/^2 to model$/m);
    expect(JSON.parse((await list(folder(), null, true)).lines.join())).toEqual([
      { bid: 'b14', lots: ['3512014'], heightM: 60, areaM2: 120, triangles: 104 },
      { bid: 'bpier', lots: [], heightM: 60, areaM2: 160, triangles: 204 }
    ]);
    const both = folderWith(fileOf('b14', ['3512014']), fileOf('bpier', ['3512001']));
    expect(await list(both)).toEqual({ lines: ['0 to model'], notes: [] });
  });

  it('names a file it cannot read, takes its building as begun, and goes on', async () => {
    const dir = folder();
    writeFileSync(join(dir, '3512014_b14.json'), '{ "format": "sfh-sh');
    const first = await list(dir);
    expect(first.notes).toEqual([expect.stringMatching(/^not read: 3512014_b14\.json/)]);
    expect(first.lines).toEqual([expect.stringMatching(/^bpier /), '1 to model']);
    writeFileSync(join(dir, '3512001_bpier.json'), '');
    const second = await list(dir);
    expect(second.notes.join('\n')).toMatch(/3512001_bpier\.json/);
    expect(second.lines).toEqual(['0 to model']);
  });
});

it('starts a file on every lot of the building, named for the first, with a box in the frame', async () => {
  const towersDir = folder();
  const bounds: [number, number, number, number] = [-6.1, -7.2, 6.3, 7.4];
  const draft = { angle: 12.3, topM: 58.4, bounds };
  const name = '3512010_b10.json';
  const made = await ask({ kind: 'new', towersDir, bid: '3512011', draft });
  expect(made).toEqual({ path: join(towersDir, name) });
  const file = parseShapeFile(readFileSync(join(towersDir, name), 'utf8'), name);
  expect(file.format).toBe('sfh-shape/3');
  expect(file.lots).toEqual(['3512010', '3512011']);
  expect(file.frame.angle).toBe(12.3);
  // to the millimetre
  expect(file.frame.origin.map((v) => Math.round(v * 1000) / 1000)).toEqual(file.frame.origin);
  expect(file.described).toEqual({
    solids: [{ name: 'tower', levels: [{ z: 0, rect: bounds }, { z: 58.4 }] }]
  });
});
