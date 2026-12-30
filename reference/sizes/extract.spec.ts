import { DuckDBInstance } from '@duckdb/node-api';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeLock, type Lock } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import type { DerivedItem } from '../lib/claim';
import { CannotRun } from '../lib/cannot-run';
import { BUILD_LOCK_PATH } from '../lib/catalogue';
import { writeBuckets, writeJson } from '../lib/store';
import {
  eachOnce,
  extractBehind,
  lotsCommand,
  readRolls,
  readShapes,
  rollAt,
  runsOf,
  type LotYears,
  type RollRow
} from './extract';
import type { RollRun, ShapePiece } from './form';
import { box, meshOf, type Triangle } from './mesh-fixture';

const unit = (over: Partial<RollRow> = {}): RollRow => ({
  floor: 1000,
  built: 1990,
  stories: 3,
  homes: 1,
  useCode: 'Z',
  ...over
});

/** The runs of a lot whose parcels in each year are those given, by id or by their place. */
function runs(years: Record<number, RollRow[] | Record<string, RollRow>>): RollRun[] {
  const lot: LotYears = new Map(
    Object.entries(years).map(([year, rows]) => [Number(year), new Map(Object.entries(rows))])
  );
  return runsOf('3708096', lot);
}
const spans = (r: RollRun[]) => r.map((x) => [x.first, x.last, x.floor]);

describe('the runs of a lot on the roll', () => {
  it('sums the units of a condominium onto the land lot', () => {
    expect(runs({ 2010: [unit(), unit(), unit({ stories: 4, useCode: 'O' })] })).toEqual([
      {
        lot: '3708096',
        first: 2010,
        last: 2010,
        floor: 3000,
        built: 1990,
        builtFirst: 1990,
        stories: 4,
        homes: 3,
        parcels: 3,
        useCodes: { Z: 2000, O: 1000 }
      }
    ]);
  });

  it('keeps one run for years that are the same, and a new run when the floor changes', () => {
    const grown = [unit({ floor: 1500 })];
    expect(spans(runs({ 2010: [unit()], 2011: [unit()], 2012: grown, 2013: grown }))).toEqual([
      [2010, 2011, 1000],
      [2012, 2013, 1500]
    ]);
  });

  it('starts a new run when a floor goes to another use', () => {
    const r = runs({ 2010: [unit()], 2011: [unit({ useCode: 'O' })] });
    expect(r.map((x) => x.useCodes)).toEqual([{ Z: 1000 }, { O: 1000 }]);
  });

  it('marks a year with fewer parcels than the years on both sides as the same run', () => {
    const all = [unit(), unit(), unit(), unit()];
    expect(spans(runs({ 2010: all, 2011: all.slice(2), 2012: all }))).toEqual([[2010, 2012, 4000]]);
    expect(spans(runs({ 2010: all, 2011: all.slice(2) }))).toHaveLength(2);
  });

  it('does not take the empty year between an old building and a new one for a short list', () => {
    const old = [unit({ built: 1920 }), unit({ built: 1920 })];
    const bare = [unit({ floor: 0, built: 0 })];
    const now = [unit({ built: 2012 }), unit({ built: 2012 }), unit({ built: 2012 })];
    expect(spans(runs({ 2010: old, 2011: bare, 2012: now }))).toEqual([
      [2010, 2010, 2000],
      [2011, 2011, 0],
      [2012, 2012, 3000]
    ]);
  });

  it('leaves out the old parcel in the year its units are first on the roll', () => {
    const old = { land: unit({ floor: 7300, homes: 2 }) };
    const units = { a: unit({ floor: 3650 }), b: unit({ floor: 3650 }) };
    const r = runs({ 2010: old, 2011: { ...old, ...units }, 2012: units });
    expect(r.map((x) => [x.first, x.last, x.floor, x.parcels])).toEqual([
      [2010, 2010, 7300, 1],
      [2011, 2012, 7300, 2]
    ]);
  });

  it('leaves out the units of a split while they list less floor than the old parcel', () => {
    const old = { land: unit({ floor: 60_600 }) };
    const some = { a: unit({ floor: 9768 }), b: unit({ floor: 0 }) };
    const units = { a: unit({ floor: 9768 }), b: unit({ floor: 30_373 }) };
    expect(spans(runs({ 2010: old, 2011: { ...old, ...some }, 2012: units }))).toEqual([
      [2010, 2011, 60_600],
      [2012, 2012, 40_141]
    ]);
    const bare = { a: unit({ floor: 0, built: 0 }), b: unit({ floor: 0, built: 0 }) };
    expect(spans(runs({ 2010: old, 2011: { ...old, ...bare }, 2012: units }))).toEqual([
      [2010, 2011, 60_600],
      [2012, 2012, 40_141]
    ]);
  });

  it('keeps a parcel with no floor that goes with none new in its place', () => {
    const stays = { house: unit() };
    const r = runs({
      2010: { ...stays, yard: unit({ floor: 0 }) },
      2011: { ...stays, yard: unit({ floor: 0 }) },
      2012: stays
    });
    expect(r.map((x) => [x.first, x.last, x.parcels])).toEqual([
      [2010, 2011, 2],
      [2012, 2012, 1]
    ]);
  });

  it('keeps an old building that stays beside the units of a new one', () => {
    const old = { old: unit({ floor: 5000, built: 1920 }) };
    const both = { ...old, a: unit({ built: 2011 }), b: unit({ built: 2011 }) };
    expect(spans(runs({ 2010: old, 2011: both, 2012: both }))).toEqual([
      [2010, 2010, 5000],
      [2011, 2012, 7000]
    ]);
  });

  it('joins a year with the floor left blank to the run before it', () => {
    const blank = [unit({ floor: 0 })];
    expect(spans(runs({ 2010: [unit()], 2011: blank, 2012: [unit()] }))).toEqual([
      [2010, 2012, 1000]
    ]);
    const other = [unit({ built: 2012 })];
    expect(spans(runs({ 2010: [unit()], 2011: blank, 2012: other }))).toHaveLength(3);
    expect(spans(runs({ 2010: [unit()], 2011: blank, 2012: blank, 2013: [unit()] }))).toHaveLength(
      3
    );
  });

  it('takes the year built from parcels with floor area only', () => {
    const [r] = runs({
      2010: [unit({ built: 1920 }), unit({ built: 1950 }), unit({ floor: 0, built: 2009 })]
    });
    expect([r.builtFirst, r.built]).toEqual([1920, 1950]);
  });

  it('gives the run of a year, and none for a year the roll does not list', () => {
    const r = runs({ 2010: [unit()], 2012: [unit({ floor: 2000 })] });
    expect(rollAt(r, 2010)?.floor).toBe(1000);
    expect(rollAt(r, 2011)).toBeNull();
    expect(rollAt(r, 2012)?.floor).toBe(2000);
    expect(rollAt(r, 2013)).toBeNull();
  });

  it('gives the run on both sides for a year the roll leaves out between two that are the same', () => {
    const r = runs({ 2010: [unit()], 2012: [unit()] });
    expect(spans(r)).toEqual([[2010, 2012, 1000]]);
    expect(rollAt(r, 2011)?.floor).toBe(1000);
  });
});

describe('eachOnce', () => {
  const at = (lot: string, more: Partial<ShapePiece> = {}): ShapePiece => ({
    lot,
    building: 'a',
    volume: 100,
    footprint: 10,
    top: 10,
    afterFlight: false,
    ...more
  });

  it('counts a building that is whole on several lots once, whichever of them are asked', () => {
    const [first, second, third] = [at('1'), at('2', { sameAs: '1' }), at('3', { sameAs: '1' })];
    expect(eachOnce([first, second, third])).toEqual([first]);
    expect(eachOnce([second, third])).toEqual([second]);
    expect(eachOnce([third])).toEqual([third]);
  });

  it('keeps the cuts of one building, though their volumes are equal', () => {
    const cuts = [at('1'), at('2'), at('1', { building: 'b' })];
    expect(eachOnce(cuts)).toEqual(cuts);
  });
});

const thing = (id: string, kind: string, lots: string): DerivedItem => ({
  id: `thing#permit:${id}`,
  origin: 'derived',
  about: { type: 'permit', id },
  event: 'history-thing',
  when: null,
  rawWhen: null,
  implausible: null,
  figures: {},
  values: { kind, lots },
  link: null,
  rule: { id: 'test', version: 1 },
  from: [`test#${id}`]
});

const ROLL_HEAD =
  'closed_roll_year,parcel_number,use_code,year_property_built,number_of_stories,' +
  'number_of_units,property_area';
const PARCEL_HEAD = 'mapblklot,blklot,active,centroid_latitude,centroid_longitude';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sizes-extract-'));
  vi.stubEnv('SFH_CACHE_DIR', join(root, 'cache'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const blob = (b: Uint8Array) => `from_hex('${Buffer.from(b).toString('hex')}')`;

async function parquet(name: string, select: string): Promise<Buffer> {
  const path = join(root, name);
  const db = await DuckDBInstance.create();
  const conn = await db.connect();
  await conn.run(`COPY (${select}) TO '${path}' (FORMAT parquet)`);
  conn.closeSync();
  db.closeSync();
  return readFileSync(path);
}

function piece(o: {
  lot: string | null;
  bid: string;
  triangles: Triangle[];
  fallback?: string;
  openEdges?: number;
  boxes: { base_m: number; height_m: number }[];
}): string {
  const m = meshOf(o.triangles);
  const boxes = o.boxes.map(
    (b) => `{base_m: ${b.base_m}::DOUBLE, height_m: ${b.height_m}::DOUBLE}`
  );
  return (
    `SELECT ${o.lot ? `'${o.lot}'` : 'NULL'}::VARCHAR AS parcel_id, '${o.bid}' AS bid, ` +
    `${o.fallback ? `'${o.fallback}'` : 'NULL'}::VARCHAR AS fallback, ` +
    `${o.openEdges ?? 0} AS open_edges, [${boxes.join(', ')}] AS boxes, ` +
    `${m.centreY} AS centre_y, ${blob(m.vertices)} AS vertices, ${blob(m.indices)} AS indices`
  );
}

/** A repository with one condominium on the history's lot 0001001, and a raw cache of its files. */
async function repo(): Promise<{ at: { repoRoot: string; dataDir: string }; lock: Lock }> {
  const at = { repoRoot: root, dataDir: join(root, 'reference/data') };
  const things = [
    thing('201001010001', 'building', '0001001'),
    thing('201001010002', 'planning-case', '0002001')
  ];
  const dir = join(at.dataDir, 'history/things');
  const files = { things: writeBuckets(join(dir, 'things'), new Map([['2010', things]]), []) };
  writeJson(join(dir, 'manifest.json'), { form: 1, quality: 5, files });
  writeJson(join(at.dataDir, 'lots/manifest.json'), { form: 1, key: 'lots-key', files: [] });

  const stacked = [...box(0, 0, 0, 10, 20, 6), ...box(0, 0, 6, 5, 20, 3)];
  const low = { base_m: 0, height_m: 6 };
  const pieces = [
    piece({ lot: '0001001', bid: 'a', triangles: box(0, 0, 0, 10, 20, 6), boxes: [low] }),
    piece({
      lot: '0002001',
      bid: 'b',
      triangles: stacked,
      fallback: 'open',
      openEdges: 2,
      boxes: [low, { base_m: 6, height_m: 9 }]
    }),
    piece({ lot: null, bid: 'c', triangles: box(0, 0, 0, 10, 20, 6), boxes: [low] }),
    // whole on two lots, and cut into equal parts
    piece({ lot: '0003002', bid: 'd', triangles: box(0, 0, 0, 10, 20, 6), boxes: [low] }),
    piece({ lot: '0003001', bid: 'd', triangles: box(0, 0, 0, 10, 20, 6), boxes: [low] }),
    piece({ lot: '0004001', bid: 'e', triangles: box(0, 0, 0, 10, 20, 6), boxes: [low] }),
    piece({ lot: '0004002', bid: 'e', triangles: box(10, 0, 0, 10, 20, 6), boxes: [low] }),
    // nothing drawn on either
    piece({ lot: '0005001', bid: 'f', triangles: [], fallback: 'collapsed', boxes: [low] }),
    piece({ lot: '0005002', bid: 'f', triangles: [], fallback: 'collapsed', boxes: [low] })
  ];
  const roofs = "SELECT * FROM (VALUES ('a', NULL), ('b', 'new_building')) t(bid, fallback)";
  const roll = (year: number, parcels: string[]) =>
    parcels.map((p) => `${year},${p},Z,1990,3,1,1000`);
  const text = (lines: string[]) => Buffer.from(lines.join('\n') + '\n');
  const bytes: [string, string, Buffer][] = [
    [
      'datasf-assessor-roll',
      'roll.page-000.csv',
      text([ROLL_HEAD, ...roll(2010, ['0001002', '0001003', '0002001'])])
    ],
    ['datasf-assessor-roll', 'roll.page-001.csv', text([ROLL_HEAD, ...roll(2011, ['0001002'])])],
    [
      'datasf-parcel-attrs',
      'attrs.csv',
      text([
        PARCEL_HEAD,
        '0001001,0001001,true,,',
        '0001001,0001002,true,,',
        '0001001,0001003,true,,',
        '0002001,0002001,true,,'
      ])
    ],
    ['datasf-parcels', 'parcels.geojson', Buffer.from('{"features":[]}')],
    [
      'building-solids',
      'building-solids/pieces.parquet',
      await parquet('pieces.parquet', pieces.join(' UNION ALL '))
    ],
    ['building-solids', 'building-solids/fronts.parquet', Buffer.from('fronts')],
    ['building-boxes', 'building-boxes/roofs.parquet', await parquet('roofs.parquet', roofs)],
    ['other', 'other.csv', Buffer.from('other')]
  ];
  const raw = join(root, 'cache/raw');
  const lock: Lock = {
    sources: [...new Set(bytes.map(([id]) => id))].map((id) => ({
      id,
      files: bytes.filter((b) => b[0] === id).map(([, name, b]) => storeBytes(raw, name, name, b)),
      retrievedAt: '2026-12-04T00:00:00Z',
      upstreamVersion: 'test',
      rowCount: 0,
      license: 'test',
      homepage: 'test'
    }))
  };
  mkdirSync(join(root, 'pipeline'), { recursive: true });
  writeLock(join(root, BUILD_LOCK_PATH), lock);
  return { at, lock };
}

describe('sizes lots', () => {
  let out: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    out = vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('keeps the rolls of the lots of the history and the shapes of every lot', async () => {
    const { at } = await repo();
    expect(await lotsCommand([], at)).toBe(0);
    const rolls = readRolls(at.dataDir);
    expect([...rolls.keys()]).toEqual(['0001001']);
    expect(spans(rolls.get('0001001')!)).toEqual([
      [2010, 2010, 2000],
      [2011, 2011, 1000]
    ]);
    const shapes = readShapes(at.dataDir);
    expect([...shapes.keys()].slice(0, 3)).toEqual(['0001001', '0002001', '0003001']);
    expect([...shapes.values()].flat()).toHaveLength(8);
    expect(shapes.get('0001001')).toMatchObject([{ building: 'a', top: 6, afterFlight: false }]);
    expect(out).toHaveBeenCalled();
  });

  it('marks a piece that is the whole building again, by its mesh', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    const shapes = [...readShapes(at.dataDir).values()].flat();
    expect(shapes.filter((p) => p.sameAs).map((p) => [p.lot, p.sameAs])).toEqual([
      ['0003002', '0003001']
    ]);
  });

  it('takes a piece with open edges from its boxes', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    const [p] = readShapes(at.dataDir).get('0002001')!;
    expect(Math.abs(p.volume / 1500 - 1)).toBeLessThan(0.01);
    expect(Math.abs(p.footprint / 200 - 1)).toBeLessThan(0.01);
    expect(p.afterFlight).toBe(true);
  });

  it('changes no file the second time', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    const dir = join(at.dataDir, 'sizes');
    const read = () =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => statSync(join(dir, f)).isFile())
        .sort()
        .map((f) => [f, readFileSync(join(dir, f), 'hex')]);
    const first = read();
    expect(first.map(([f]) => f)).toEqual([
      'extract.json',
      'rolls/0.ndjson.br',
      'shapes/0.ndjson.br'
    ]);
    await lotsCommand([], at);
    expect(read()).toEqual(first);
  });

  it('cannot run, and names the file, when the raw cache lacks one', async () => {
    const { at, lock } = await repo();
    const pieces = lock.sources.find((s) => s.id === 'building-solids')!.files[0];
    rmSync(join(root, 'cache/raw', pieces.sha256));
    await expect(lotsCommand([], at)).rejects.toThrow(CannotRun);
    await expect(lotsCommand([], at)).rejects.toThrow('building-solids/pieces.parquet');
    await expect(lotsCommand(['--fast'], at)).rejects.toThrow('usage');
  });

  it('says which locked files the extract is behind on', async () => {
    const { at, lock } = await repo();
    await lotsCommand([], at);
    expect(extractBehind(root, at.dataDir)).toEqual([]);
    const change = (id: string, i: number) => {
      lock.sources.find((s) => s.id === id)!.files[i].sha256 = 'f'.repeat(64);
      writeLock(join(root, BUILD_LOCK_PATH), lock);
    };
    change('other', 0);
    // the extract reads no fronts
    change('building-solids', 1);
    expect(extractBehind(root, at.dataDir)).toEqual([]);
    change('building-solids', 0);
    change('datasf-assessor-roll', 1);
    expect(extractBehind(root, at.dataDir)).toEqual([
      'building-solids/pieces.parquet',
      'roll.page-001.csv'
    ]);
  });

  it('is behind when the history names other lots or the lots step ran again', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    writeJson(join(at.dataDir, 'lots/manifest.json'), { form: 1, key: 'another', files: [] });
    expect(extractBehind(root, at.dataDir)).toEqual(['reference/data/lots']);
    const dir = join(at.dataDir, 'history/things');
    const things = [thing('201001010001', 'building', '0001001,0002001')];
    const files = { things: writeBuckets(join(dir, 'things'), new Map([['2010', things]]), []) };
    writeJson(join(dir, 'manifest.json'), { form: 1, quality: 5, files });
    expect(extractBehind(root, at.dataDir)).toEqual([
      'reference/data/history/things',
      'reference/data/lots'
    ]);
  });
});
