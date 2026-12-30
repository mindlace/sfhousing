// What `scripts/assay try` says of ground that another shape file stands on too: made shapes of two
// of the mini fixture's buildings, which stand side by side.
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { answer, type Checked, type WorkerOptions } from '../assayer/asks';
import { shapesIn } from '../assayer/buildings';
import { planAt, toCity } from '../assayer/plans';
import type { SharedGround } from '../assayer/shared-ground';
import type { Duck } from '../lib/duck';
import {
  formatShapeFile,
  shapeFileName,
  toFrame,
  type Point2,
  type ShapeFile,
  type ShapeSolid
} from '../lib/towers/shape';
import { siteOf } from '../lib/towers/site';
import { ringArea } from '../../src/lib/solids/rings';
import { openCity } from '../steps/towers-building';
import { MINI } from './helpers';

type Sides = [number, number, number, number, number, number];
const box = (...sides: Sides): ShapeSolid => ({ name: `box ${sides.join(' ')}`, box: sides });

let root: string;
let towersDir: string;
let options: WorkerOptions;
let db: Duck;
/** b14's frame, and how much higher b13's ground is than b14's. */
let frame: ShapeFile['frame'];
let higherM: number;
let made = 0;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'sfh-shared-'));
  const mini = {
    lockPath: join(MINI, 'sources.lock.json'),
    rawDir: join(MINI, 'raw'),
    byName: true,
    repoRoot: process.cwd(),
    fixture: true
  };
  options = { ...mini, cityDir: join(root, 'city') };
  db = await openCity(mini, options.cityDir);
  const [b13, b14] = [await siteOf(db, 'b13'), await siteOf(db, 'b14')];
  frame = { crs: 'EPSG:7131', origin: b14.origin, angle: 12.3 };
  higherM = b13.groundM - b14.groundM;
});
afterAll(() => {
  db?.close();
  rmSync(root, { recursive: true, force: true });
});
beforeEach(() => {
  towersDir = join(root, `towers-${made++}`);
  mkdirSync(towersDir);
});

const fileOf = (bid: string, solids: ShapeSolid[], over: Partial<ShapeFile> = {}): ShapeFile => ({
  format: 'sfh-shape/2',
  bid,
  lots: [bid.replace('b', '35120')],
  sources: ['LiDAR'],
  guesses: [],
  frame,
  pastFootprintM: 0,
  shape: { solids },
  ...over
});
const write = (file: ShapeFile): void =>
  writeFileSync(join(towersDir, shapeFileName(file)), formatShapeFile(file));

const OWN = [box(-3, -3, 0, 3, 3, 20)];
/** What the check of b14 with those solids answers beside the files that are written. */
const checked = async (solids = OWN): Promise<Checked> => {
  const file = fileOf('b14', solids);
  const [name, text] = [shapeFileName(file), formatShapeFile(file)];
  write(file);
  return (await answer(options, db, { kind: 'check', towersDir, name, text })).answer as Checked;
};
const near = (v: number) => expect.closeTo(v, 3);

describe('ground that two shapes stand on', () => {
  it('is told with its size, its place and the heights where both stand', async () => {
    write(fileOf('b13', [box(2, -5, 0, 9, 3, 8)]));
    const { ok, shared, unread } = await checked();
    // a strip of 1 by 6 m
    const strip: SharedGround = {
      bid: 'b13',
      name: '3512013_b13.json',
      m2: near(6),
      widthM: near(1),
      places: 1,
      bounds: [2, -3, 3, 3].map(near) as SharedGround['bounds'],
      heights: [0, 8 + higherM].map(near) as [number, number]
    };
    expect(higherM).toBeLessThan(0);
    expect({ ok, shared, unread }).toEqual({ ok: true, shared: [strip], unread: [] });
  });

  it('is the same when the two frames are turned and moved against each other', async () => {
    const other: ShapeFile['frame'] = {
      crs: 'EPSG:7131',
      origin: [frame.origin[0] + 40, frame.origin[1] - 25],
      angle: -33
    };
    const corners: Point2[] = [
      [2, -5],
      [9, -5],
      [9, 3],
      [2, 3]
    ];
    const outline = corners.map((corner) => toFrame(other, toCity(frame, corner)));
    const levels = [{ z: 0, outline }, { z: 8 }];
    write(fileOf('b13', [{ name: 'house', levels }], { frame: other }));
    const [strip] = (await checked()).shared;
    expect(strip).toMatchObject({ bid: 'b13', m2: near(6), widthM: near(1) });
    expect(strip.bounds).toEqual([2, -3, 3, 3].map(near));
  });

  it('is as wide where two solids of a shape adjoin on a slant and leave a slit', async () => {
    const outlines: Point2[][] = [
      [
        [2, -10],
        [2.5, -10],
        [2.53, 10],
        [2, 10]
      ],
      // the corner on the common edge is rounded to the centimetre
      [
        [2.5, -10],
        [9, -10],
        [9, 10],
        [2.53, 10],
        [2.52, 0]
      ]
    ];
    const solids = outlines.map((outline, i): ShapeSolid => ({
      name: `part ${i}`,
      levels: [{ z: 0, outline }, { z: 8 }]
    }));
    write(fileOf('b13', solids));
    const [strip] = (await checked([box(-3, -10, 0, 3, 10, 20)])).shared;
    expect(strip.m2).toBeCloseTo(20, 0);
    expect(strip.places).toBe(1);
    expect(strip.widthM).toBeCloseTo(1, 1);
  });

  it('is not told of shapes that only touch', async () => {
    write(fileOf('b13', [box(3, -5, 0, 9, 3, 8)]));
    expect((await checked()).shared).toEqual([]);
  });

  it('is not told where they meet over 2.5 m only', async () => {
    write(fileOf('b13', [box(3, -5, 0, 9, 3, 8), box(1, -5, 3, 9, 3, 8)]));
    expect((await checked()).shared).toEqual([]);
  });

  it('is not told under 4 m2 or under 0.3 m wide', async () => {
    const own = [box(-3, -10, 0, 3, 10, 20)];
    const of = async (...sides: Sides) => {
      write(fileOf('b13', [box(...sides)]));
      return (await checked(own)).shared.map(({ m2 }) => Math.round(m2 * 10) / 10);
    };
    expect(await of(2, 0, 0, 9, 3.9, 8)).toEqual([]);
    expect(await of(2, 0, 0, 9, 4.1, 8)).toEqual([4.1]);
    // 20 m long
    expect(await of(2.71, -10, 0, 9, 10, 8)).toEqual([]);
    expect(await of(2.69, -10, 0, 9, 10, 8)).toEqual([6.2]);
  });

  it('is told of each file, the widest first', async () => {
    write(fileOf('b13', [box(1, -3, 0, 9, 3, 8)]));
    write(fileOf('b10', [box(-9, -3, 0, -1, 3, 8)]));
    write(fileOf('b06', [box(-9, 2, 0, 9, 9, 8)]));
    const { shared } = await checked();
    expect(shared.map(({ bid, widthM }) => [bid, Math.round(widthM * 10) / 10])).toEqual([
      ['b10', 2],
      ['b13', 2],
      ['b06', 1]
    ]);
  });

  it('counts its places, and measures the width of each', async () => {
    write(fileOf('b13', [box(2, -9, 0, 9, 9, 8), box(-9, -9, 0, -2, 9, 8)]));
    const [strips] = (await checked()).shared;
    expect(strips).toMatchObject({ places: 2, m2: near(12) });
    expect(strips.widthM).toBeGreaterThan(0.9);
    expect(strips.widthM).toBeLessThan(1.1);
    expect(strips.bounds).toEqual([-3, -3, 3, 3].map(near));
  });

  it('has heights that go up through one solid on another, and end where one of the two does', async () => {
    write(
      fileOf('b13', [box(2, -5, -1, 9, 3, 4), box(1, -5, 4, 9, 3, 9), box(5, -5, 9, 9, 3, 30)])
    );
    const [{ heights }] = (await checked()).shared;
    expect(heights).toEqual([0, 9 + higherM].map(near));
  });

  /** A version 3 file of b13 with these items. */
  const writeItems = (...solids: unknown[]): void => {
    const file = fileOf('b13', []);
    const text = JSON.stringify({ ...file, format: 'sfh-shape/3', shape: { solids } });
    writeFileSync(join(towersDir, shapeFileName(file)), text);
  };

  it('is not told of a shape that stands in a court cut out of the other', async () => {
    const block = { name: 'block', box: [-9, -9, 0, 9, 9, 8] };
    writeItems(block);
    expect((await checked()).shared).toHaveLength(1);
    writeItems({ ...block, cut: [{ name: 'court', box: [-4, -4, -0.1, 4, 4, 8.1] }] });
    expect((await checked()).shared).toEqual([]);
  });

  it('has heights that end where a cut begins', async () => {
    const block = { name: 'block', box: [2, -5, 0, 9, 3, 8] };
    writeItems({ ...block, cut: [{ name: 'terrace', box: [1, -6, 5, 4, 4, 8.1] }] });
    const [{ heights }] = (await checked()).shared;
    expect(heights).toEqual([0, 5 + higherM].map(near));
  });

  it('is told of a shape that has a fault, and not of one that cannot be read', async () => {
    write(fileOf('b13', [box(2, -5, 0, 9, 3, 8)]));
    const far = await checked([...OWN, box(0, 0, 0, 1, 40, 5)]);
    expect(far.ok).toBe(false);
    expect(far.shared).toHaveLength(1);
    const ask = { kind: 'check', towersDir, name: '3512014_b14.json', text: '{' } as const;
    const cut = (await answer(options, db, ask)).answer as Checked;
    expect(cut).toMatchObject({ ok: false, shared: [], unread: [] });
  });
});

describe('the folder of shape files', () => {
  it('has a neighbour that is half written passed over and named, and one far off not', async () => {
    const whole = formatShapeFile(fileOf('b13', [box(2, -5, 0, 9, 3, 8)]));
    writeFileSync(join(towersDir, '3512013_b13.json'), whole.slice(0, 80));
    writeFileSync(join(towersDir, '3512006_b06.json'), '');
    const half = await checked();
    expect(half).toMatchObject({ ok: true, shared: [], unread: ['3512013_b13.json'] });
    writeFileSync(join(towersDir, '3512013_b13.json'), whole);
    expect(await checked()).toMatchObject({ shared: [{ bid: 'b13' }], unread: [] });
  });

  it('is read again only where a file changed', () => {
    const [b13, b14] = [fileOf('b13', [box(2, -5, 0, 9, 3, 8)]), fileOf('b14', OWN)];
    write(b13);
    write(b14);
    const first = shapesIn(towersDir).files;
    const path = join(towersDir, shapeFileName(b13));
    // a file with the size and time it had is not looked into
    const { atime, mtime } = statSync(path);
    utimesSync(path, atime, mtime);
    const known = shapesIn(towersDir).files;
    const text = readFileSync(path, 'utf8');
    writeFileSync(path, 'x'.repeat(text.length));
    utimesSync(path, atime, mtime);
    expect(shapesIn(towersDir).files.get('b13')).toBe(known.get('b13'));
    expect(known.get('b14')).toBe(first.get('b14'));
    // and one that is moved is
    write(fileOf('b13', [box(12, -5, 0, 19, 3, 8)]));
    const moved = shapesIn(towersDir).files;
    expect(moved.get('b13')!.ground).not.toEqual(known.get('b13')!.ground);
    expect(moved.get('b14')).toBe(first.get('b14'));
  });
});

describe('a plan', () => {
  const areaOf = (solids: ShapeSolid[], z: number) =>
    planAt({ solids }, z).reduce((sum, ring) => sum + ringArea(ring), 0);

  it('is less what is cut away at the height, from what it is cut from alone', () => {
    const [near, far] = [box(0, 0, 0, 10, 10, 9), box(5, 0, 0, 15, 10, 9)];
    // a post is left in the court
    const court = { solids: [box(2, 2, 3, 8, 8, 10)] };
    const post = { name: 'post', first: 0, count: 1, away: { solids: [box(3, 3, 0, 4, 4, 10)] } };
    const cut = { name: 'court', first: 0, count: 1, away: { ...court, cuts: [post] } };
    const areaAt = (z: number, solids: ShapeSolid[], count = 1) => {
      const rings = planAt({ solids, cuts: [{ ...cut, count }] }, z);
      return rings.reduce((sum, ring) => sum + ringArea(ring), 0);
    };
    expect(areaAt(2, [near])).toBeCloseTo(100);
    expect(areaAt(5, [near])).toBeCloseTo(100 - 36 + 1);
    // the other solid is whole where it is not cut, and the two are cut as one
    expect(areaAt(5, [near, far])).toBeCloseTo(65 + 100);
    expect(areaAt(5, [near, far], 2)).toBeCloseTo(150 - 35);
  });

  it('is cut through a slope, a court and a bar at the height', () => {
    const roof: ShapeSolid = {
      name: 'roof',
      levels: [
        {
          z: 0,
          rect: [-4, -4, 4, 4],
          holes: [
            [
              [-1, -1],
              [1, -1],
              [1, 1],
              [-1, 1]
            ]
          ]
        },
        { z: 2 },
        { z: 2, rect: [-4, -4, 4, 4] },
        { z: 6, rect: [-2, -4, 2, 4] }
      ]
    };
    expect(areaOf([roof], 1)).toBeCloseTo(60);
    expect(areaOf([roof], 3)).toBeCloseTo(56);
    expect(areaOf([roof], 6)).toBe(0);
    // a post 1 m square, and a beam that rises 1 in 1: its cut is as much longer
    const bar = (to: [number, number, number]): ShapeSolid => ({
      name: 'bar',
      bar: { from: [0, 0, 0], to, width: 1 }
    });
    expect(areaOf([bar([0, 0, 9])], 2.5)).toBeCloseTo(1);
    expect(areaOf([bar([9, 0, 9])], 2.5)).toBeCloseTo(Math.SQRT2);
    expect(areaOf([bar([9, 0, 9])], 12)).toBe(0);
  });
});
