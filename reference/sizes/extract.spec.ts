import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeLock, type Lock } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import type { DerivedItem } from '../lib/claim';
import { CannotRun } from '../lib/cannot-run';
import { BUILD_LOCK_PATH } from '../lib/catalogue';
import { writeBuckets, writeJson } from '../lib/store';
import { eachOnce, extractBehind, lotsCommand, readRolls, readShapes, rollAt } from './extract';
import type { RollRun, ShapePiece } from './form';
import { box } from './mesh-fixture';
import { buildingsOf, parquet, piecesOf, type PieceMade } from './pieces-fixture';
import { run } from './sources-fixture';
import { writeRows } from './store';

const spans = (r: RollRun[]) => r.map((x) => [x.first, x.last, x.floor]);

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

describe('the run of a year', () => {
  it('is the one the year lies in, and none for a year the roll does not list', () => {
    const runs = [
      run('0001001', 1000, { first: 2008, last: 2010 }),
      run('0001001', 2000, { first: 2012, last: 2012 })
    ];
    const floors = [2007, 2008, 2009, 2010, 2011, 2012, 2013].map((y) => rollAt(runs, y)?.floor);
    expect(floors).toEqual([undefined, 1000, 1000, 1000, undefined, 2000, undefined]);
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

const PIECES_FILE = 'building-solids/pieces.parquet';
const madeIn = (select: string): Promise<Buffer> => parquet(join(root, 'made.parquet'), select);

/** The pieces of the repository's buildings; `next` stands in for one of its pieces. */
function pieces(next?: (p: PieceMade) => PieceMade): PieceMade[] {
  const whole = box(0, 0, 0, 10, 20, 6);
  const stacked = [...whole, ...box(0, 0, 6, 5, 20, 3)];
  const made: PieceMade[] = [
    { lot: '0001001', bid: 'a', triangles: whole },
    {
      lot: '0002001',
      bid: 'b',
      triangles: stacked,
      fallback: 'open',
      openEdges: 2,
      boxes: [
        { base_m: 0, height_m: 6 },
        { base_m: 6, height_m: 9 }
      ]
    },
    { lot: null, bid: 'c', triangles: whole },
    // whole on two lots, and cut into equal parts
    { lot: '0003002', bid: 'd', triangles: whole },
    { lot: '0003001', bid: 'd', triangles: whole },
    { lot: '0004001', bid: 'e', triangles: whole },
    { lot: '0004002', bid: 'e', triangles: box(10, 0, 0, 10, 20, 6) },
    // nothing drawn on either
    { lot: '0005001', bid: 'f', triangles: [], fallback: 'collapsed' },
    { lot: '0005002', bid: 'f', triangles: [], fallback: 'collapsed' }
  ];
  return next ? made.map(next) : made;
}

/** Puts other bytes in the raw cache for a file of the lock. */
function relock(lock: Lock, name: string, bytes: Buffer): void {
  for (const { files } of lock.sources)
    for (const [i, f] of files.entries())
      if (f.name === name) files[i] = storeBytes(join(root, 'cache/raw'), name, name, bytes);
  writeLock(join(root, BUILD_LOCK_PATH), lock);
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
      'building-solids/buildings.parquet',
      await madeIn(buildingsOf({ a: 'prisms', b: 'prisms', d: 'modelled' }))
    ],
    ['building-solids', PIECES_FILE, await madeIn(piecesOf(pieces()))],
    ['building-solids', 'building-solids/fronts.parquet', Buffer.from('fronts')],
    ['building-boxes', 'building-boxes/roofs.parquet', await madeIn(roofs)],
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

  type At = Awaited<ReturnType<typeof repo>>['at'];
  /** Every file under sizes/ with its bytes. */
  const made = (at: At): [string, string][] => {
    const dir = join(at.dataDir, 'sizes');
    return readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((f) => statSync(join(dir, f)).isFile())
      .sort()
      .map((f) => [f, readFileSync(join(dir, f), 'hex')]);
  };
  /** The lines that the run prints of what it kept. */
  const told = async (at: At, ...args: string[]): Promise<string[]> => {
    out.mockClear();
    expect(await lotsCommand(args, at)).toBe(0);
    const lines = out.mock.calls.map((call: unknown[]) => String(call[0]));
    return lines.filter((line: string) => /^(pieces|rolls):/.test(line));
  };
  const manifestOf = (at: At) => {
    const path = join(at.dataDir, 'sizes/extract.json');
    return { path, json: JSON.parse(readFileSync(path, 'utf8')) };
  };
  const rawFile = (lock: Lock, name: string): string =>
    join(
      root,
      'cache/raw',
      lock.sources.flatMap((s) => s.files).find((f) => f.name === name)!.sha256
    );
  const KEPT_ROLLS = 'rolls: kept';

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
    const first = made(at);
    expect(first.map(([f]) => f)).toEqual([
      'extract.json',
      'rolls/0.ndjson.br',
      'shapes/0.ndjson.br'
    ]);
    await lotsCommand([], at);
    expect(made(at)).toEqual(first);
  });

  it.each<[string, (p: PieceMade) => PieceMade]>([
    ['a mesh changed', (p) => (p.bid === 'a' ? { ...p, triangles: box(0, 0, 0, 10, 20, 9) } : p)],
    ['a piece went to another lot', (p) => (p.bid === 'a' ? { ...p, lot: '0006001' } : p)],
    [
      'one of two lots that held the same mesh has another',
      (p) => (p.lot === '0003001' ? { ...p, triangles: box(0, 0, 0, 10, 15, 6) } : p)
    ]
  ])('measures one piece where %s, and gives what --force gives', async (_, next) => {
    const { at, lock } = await repo();
    expect(await told(at)).toEqual([
      'pieces: 0 kept, 8 measured, 0 checked again',
      'rolls: read (there were none)'
    ]);
    const first = made(at);
    relock(lock, PIECES_FILE, await madeIn(piecesOf(pieces(next))));
    expect(await told(at)).toEqual(['pieces: 7 kept, 1 measured, 7 checked again', KEPT_ROLLS]);
    const second = made(at);
    expect(second).not.toEqual(first);
    expect(await told(at, '--force')).toEqual([
      'pieces: 0 kept, 8 measured, 0 checked again',
      'rolls: read (--force)'
    ]);
    expect(made(at)).toEqual(second);
  });

  it('measures every piece where the older file or what measured it is not the same', async () => {
    const { at, lock } = await repo();
    const all = 'pieces: 0 kept, 8 measured, 0 checked again';
    await lotsCommand([], at);
    const first = made(at);
    const { path, json } = manifestOf(at);
    writeJson(path, { ...json, shapes: { ...json.shapes, code: 'other' } });
    expect(await told(at)).toEqual([all, KEPT_ROLLS]);
    expect(made(at)).toEqual(first);

    const older = rawFile(lock, PIECES_FILE);
    // the same pieces in another file, and the older one gone
    const other = pieces().reverse();
    relock(lock, PIECES_FILE, await madeIn(piecesOf(other)));
    rmSync(older);
    expect(await told(at)).toEqual([all, KEPT_ROLLS]);

    // as the solids were before they held the hash of a mesh
    relock(lock, PIECES_FILE, await madeIn(`SELECT * EXCLUDE (mesh) FROM (${piecesOf(pieces())})`));
    const noMesh = structuredClone(manifestOf(at).json);
    const solids = noMesh.sources.find((s: { id: string }) => s.id === 'building-solids');
    const held = solids.files.find((f: { name: string }) => f.name === PIECES_FILE);
    held.sha256 = rawFile(lock, PIECES_FILE).split('/').at(-1);
    writeJson(path, noMesh);
    relock(lock, PIECES_FILE, await madeIn(piecesOf(pieces())));
    expect(await told(at)).toEqual([all, KEPT_ROLLS]);
    expect(made(at)).toEqual(first);
  });

  it('stops where a committed shape is not what its mesh gives', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    const shapes = [...readShapes(at.dataDir).values()].flat();
    const wrong = shapes.map((p) => (p.building === 'b' ? { ...p, volume: p.volume + 1 } : p));
    const { path, json } = manifestOf(at);
    const files = writeRows(
      join(at.dataDir, 'sizes/shapes'),
      wrong,
      (p) => `${p.lot}:${p.building}`,
      []
    );
    writeJson(path, { ...json, shapes: { ...json.shapes, files } });
    const before = made(at);
    await expect(lotsCommand([], at)).rejects.toThrow(
      '0002001 b: the committed shape is not what its mesh gives: run it again with --force'
    );
    await expect(lotsCommand([], at)).rejects.toThrow(CannotRun);
    expect(made(at)).toEqual(before);
    await lotsCommand(['--force'], at);
    expect([...readShapes(at.dataDir).values()].flat()).toEqual(shapes);
  });

  it('opens the roll only where it, the lots or what reads it moved', async () => {
    const { at, lock } = await repo();
    await lotsCommand([], at);
    const first = made(at);
    const page = rawFile(lock, 'roll.page-000.csv');
    const bytes = readFileSync(page);
    rmSync(page);
    expect((await told(at))[1]).toBe(KEPT_ROLLS);
    expect(made(at)).toEqual(first);

    const { path, json } = manifestOf(at);
    const changed: [object, string][] = [
      [{ rolls: { ...json.rolls, code: 'other' } }, 'rolls: read (its code changed)'],
      [{ lots: { ...json.lots, wanted: 'other' } }, 'rolls: read (the lots changed)'],
      [{ lots: { ...json.lots, key: 'other' } }, 'rolls: read (the lots changed)']
    ];
    for (const [change, line] of changed) {
      rmSync(page, { force: true });
      writeJson(path, { ...json, ...change });
      await expect(lotsCommand([], at)).rejects.toThrow('roll.page-000.csv');
      writeFileSync(page, bytes);
      expect((await told(at))[1]).toBe(line);
      expect(made(at)).toEqual(first);
    }

    relock(lock, 'roll.page-001.csv', Buffer.from(`${ROLL_HEAD}\n2011,0001002,Z,1990,3,1,1200\n`));
    expect((await told(at))[1]).toBe('rolls: read (the roll changed)');
    expect(spans(readRolls(at.dataDir).get('0001001')!)).toEqual([
      [2010, 2010, 2000],
      [2011, 2011, 1200]
    ]);
  });

  it('writes a file again with --force, though it is as the manifest says', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    const first = made(at);
    for (const folder of ['rolls', 'shapes'])
      writeFileSync(join(at.dataDir, 'sizes', folder, '0.ndjson.br'), 'damaged');
    await lotsCommand(['--force'], at);
    expect(made(at)).toEqual(first);
  });

  it.each<[string, (file: string) => void]>([
    ['gone', (file) => rmSync(file)],
    ['damaged', (file) => writeFileSync(file, 'damaged')],
    ['of other rows', (file) => writeFileSync(file, brotliCompressSync('{}\n'))]
  ])('makes a part again whole where a file of it is %s, and says so', async (_, harm) => {
    const { at } = await repo();
    await lotsCommand([], at);
    const first = made(at);
    const fileOf = (folder: string) => join(at.dataDir, 'sizes', folder, '0.ndjson.br');
    harm(fileOf('rolls'));
    expect(await told(at)).toEqual([
      'pieces: 8 kept, 0 measured, 8 checked again',
      'rolls: read (its files are damaged)'
    ]);
    expect(made(at)).toEqual(first);
    harm(fileOf('shapes'));
    expect(await told(at)).toEqual([
      'pieces: 0 kept, 8 measured, 0 checked again (their files are damaged)',
      KEPT_ROLLS
    ]);
    expect(made(at)).toEqual(first);
  });

  it('mends a damaged file of a part that is made again for another reason', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    const first = made(at);
    const { path, json } = manifestOf(at);
    writeJson(path, {
      ...json,
      rolls: { ...json.rolls, code: 'other' },
      shapes: { ...json.shapes, code: 'other' }
    });
    for (const folder of ['rolls', 'shapes'])
      writeFileSync(join(at.dataDir, 'sizes', folder, '0.ndjson.br'), 'damaged');
    await lotsCommand([], at);
    expect(made(at)).toEqual(first);
  });

  it('is not behind on the code that measured and read', async () => {
    const { at } = await repo();
    await lotsCommand([], at);
    const { path, json } = manifestOf(at);
    expect([json.rolls.code, json.shapes.code]).toEqual([
      expect.stringMatching(/^[0-9a-f]{64}$/),
      expect.stringMatching(/^[0-9a-f]{64}$/)
    ]);
    writeJson(path, {
      ...json,
      rolls: { ...json.rolls, code: 'other' },
      shapes: { ...json.shapes, code: 'other' }
    });
    expect(extractBehind(root, at.dataDir)).toEqual([]);
  });

  it('cannot run, and names the file, when the raw cache lacks one', async () => {
    const { at, lock } = await repo();
    rmSync(rawFile(lock, PIECES_FILE));
    await expect(lotsCommand([], at)).rejects.toThrow(CannotRun);
    await expect(lotsCommand([], at)).rejects.toThrow('building-solids/pieces.parquet');
    await expect(lotsCommand(['--fast'], at)).rejects.toThrow('usage');
  });

  it('says which locked files the extract is behind on', async () => {
    const { at, lock } = await repo();
    await lotsCommand([], at);
    expect(extractBehind(root, at.dataDir)).toEqual([]);
    const change = (name: string) => {
      lock.sources.flatMap((s) => s.files).find((f) => f.name === name)!.sha256 = 'f'.repeat(64);
      writeLock(join(root, BUILD_LOCK_PATH), lock);
    };
    change('other.csv');
    // the extract reads no fronts
    change('building-solids/fronts.parquet');
    expect(extractBehind(root, at.dataDir)).toEqual([]);
    change(PIECES_FILE);
    change('building-solids/buildings.parquet');
    change('roll.page-001.csv');
    expect(extractBehind(root, at.dataDir)).toEqual([
      'building-solids/buildings.parquet',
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
