import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FRONT_TYPES } from '../fronts-config';
import { openDuck, type Duck } from '../lib/duck';
import {
  FRONTS_FILES,
  FRONTS_ID,
  frontsInputsOf,
  frontsUpstreamVersion,
  readFronts
} from '../lib/fronts/artifact';
import { canonicalJson, rawPath, readLock, writeLock } from '../lib/lock';
import type { House } from '../lib/fronts/houses';
import { SQL_BLOCK_OF } from '../lib/road-lots';
import { frontsCodeHash } from '../lib/version';
import {
  blockOf,
  frontsCommand,
  streetsWhere,
  type FrontsCommandOpts,
  type FrontsModel
} from '../steps/fronts';
import { frontsReusing } from '../steps/fronts-reuse';
import { MINI } from './helpers';

const REPO = resolve(import.meta.dirname, '../..');
const NOW = new Date('2026-12-24T00:00:00.000Z');
const READINGS = join(MINI, 'fronts/readings.tsv');
const dirs: string[] = [];
let db: Duck;
beforeAll(async () => {
  db = await openDuck();
});
afterAll(() => {
  db.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of the mini's lock and raw files without its fronts, and what the command prints. */
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-fronts-cmd-'));
  dirs.push(dir);
  cpSync(join(MINI, 'raw'), join(dir, 'raw'), { recursive: true });
  const lockPath = join(dir, 'sources.lock.json');
  const { sources } = readLock(join(MINI, 'sources.lock.json'));
  writeLock(lockPath, { sources: sources.filter((s) => s.id !== FRONTS_ID) });
  const [out, err]: string[][] = [[], []];
  const o: FrontsCommandOpts = {
    lockPath,
    rawDir: join(dir, 'raw'),
    byName: true,
    repoRoot: REPO,
    fixture: true,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  };
  return { dir, o, out, err, indexDir: join(dir, 'fronts-index') };
}

/** A model that is sure of one type a house, and of every field; counts its calls. */
function sureModel(typeOf: (h: House) => string) {
  const seen: { read: string[]; types: Map<string, string> }[] = [];
  const model: FrontsModel = {
    async types(houses) {
      const row = (h: House) =>
        Float64Array.from([...FRONT_TYPES, 'OT'], (t) => (t === typeOf(h) ? 1 : 0));
      const [read, unread] = [houses.filter((h) => h.reading), houses.filter((h) => !h.reading)];
      seen.push({ read: read.map((h) => h.bid), types: new Map() });
      return {
        types: [...FRONT_TYPES, 'OT'],
        heldOut: new Map(read.map((h) => [h.bid, row(h)])),
        unread: new Map(unread.map((h) => [h.bid, row(h)]))
      };
    },
    async fields(houses, types) {
      seen.at(-1)!.types = types;
      const all = {
        floors: '2',
        roof: 'plain',
        bay: 'none',
        bays: '0',
        doorSide: 'left',
        doorLevel: 'ground',
        entry: 'recessed',
        stair: 'none',
        garage: 'single',
        shop: 'n',
        overhang: 'n',
        tone: 'mid'
      };
      const guess = Object.fromEntries(Object.entries(all).map(([k, v]) => [k, [[v, 1]]]));
      return new Map(houses.map((h) => [h.bid, guess])) as Awaited<
        ReturnType<FrontsModel['fields']>
      >;
    }
  };
  return { seen, model };
}
/** Right about every reading of the mini. */
const right = () => sureModel((h) => h.reading?.type ?? 'FCB');

const frontsEntry = (lockPath: string) =>
  readLock(lockPath).sources.find((s) => s.id === FRONTS_ID);
const drop = (lockPath: string, id: string) =>
  writeLock(lockPath, { sources: readLock(lockPath).sources.filter((s) => s.id !== id) });

describe('fronts', () => {
  it('writes the committed bytes and lock entry for the mini, with no Python', async () => {
    const committed = frontsEntry(join(MINI, 'sources.lock.json'))!;
    for (let run = 0; run < 2; run++) {
      const { o, err } = setup();
      expect(await frontsCommand(o)).toBe(0);
      expect(err).toEqual([]);
      expect(frontsEntry(o.lockPath)).toEqual(committed);
      for (const f of committed.files)
        expect(readFileSync(rawPath(o.rawDir, f, true)), f.name).toEqual(
          readFileSync(join(MINI, 'raw', f.name))
        );
    }
  });

  it('locks the records, the sides, the report and the inputs', async () => {
    const { o, out, err } = setup();
    const { model, seen } = right();
    expect(await frontsCommand({ ...o, model, bars: true, now: NOW })).toBe(0);
    expect(err).toEqual([]);
    const entry = frontsEntry(o.lockPath)!;
    expect(entry).toMatchObject({
      retrievedAt: NOW.toISOString(),
      license: 'ODbL-1.0',
      label: 'House fronts (read from Mapillary photos or estimated)'
    });
    expect(entry.files.map((f) => f.name)).toEqual(Object.values(FRONTS_FILES));
    const inputs = frontsInputsOf(readLock(o.lockPath), await frontsCodeHash(REPO));
    expect(entry.upstreamVersion).toBe(frontsUpstreamVersion(inputs));
    expect(readFileSync(join(o.rawDir, FRONTS_FILES.inputs), 'utf8')).toBe(
      `${canonicalJson(inputs)}\n`
    );
    const got = (await readFronts(db, readLock(o.lockPath), o.rawDir, true))!;
    expect(entry.rowCount).toBe(got.records.size);
    // The model is asked for the fields of the types drawn, read houses among them.
    expect(new Map([...got.records].map(([bid, r]) => [bid, r.type]))).toEqual(seen[0].types);
    expect(out).toContain('fronts.held_out_type_pct 100');
    expect(out).toContain('fronts.type.AP read 1, guessed 0');
    expect(got.report.none.tower).toBe(1);
    const buildings = Object.values(got.report.none).reduce((sum, n) => sum + n, got.records.size);
    const [{ n }] = await db.all<{ n: number }>(
      `SELECT count(DISTINCT bid)::INTEGER AS n
       FROM read_parquet('${join(MINI, 'raw/building-boxes/roofs.parquet')}')`
    );
    expect(buildings).toBe(n);
  });

  it('exits 1 and locks nothing when the guesses miss a bar', async () => {
    const { o, out, err } = setup();
    const before = readFileSync(o.lockPath);
    const { model } = sureModel(() => 'FCB');
    expect(await frontsCommand({ ...o, model, bars: true })).toBe(1);
    expect(out).toContain('fronts.held_out_type_pct 50');
    expect(err.join('\n')).toMatch(
      /50%.*the bar is 55%\n.*50 points.*\nbuilding-fronts not written/
    );
    expect(readFileSync(o.lockPath)).toEqual(before);
    expect(readFileSync(join(o.rawDir, FRONTS_FILES.records))).toEqual(
      readFileSync(join(MINI, 'raw', FRONTS_FILES.records))
    );
  });

  it.each([
    ['ground-surface', 'no ground-surface artifact: run npm run pipeline -- ground'],
    ['building-boxes', 'no building-boxes artifact: run npm run pipeline -- boxes'],
    [
      'datasf-addresses',
      'datasf-addresses is not locked: run npm run pipeline -- fetch --only datasf-addresses'
    ]
  ])('exits 1 without %s', async (id, message) => {
    const { o, err, indexDir } = setup();
    drop(o.lockPath, id);
    expect(await frontsReusing({ ...o, indexDir })).toBe(1);
    expect(err).toEqual([message]);
    expect(frontsEntry(o.lockPath)).toBeUndefined();
  });

  it('exits 1 on a missing raw file, and with no lock', async () => {
    const { o, err } = setup();
    rmSync(join(o.rawDir, 'datasf-addresses.page-000.csv'));
    expect(await frontsCommand(o)).toBe(1);
    expect(err[0]).toMatch(/missing raw file datasf-addresses[^]*fetch --restore/);
    rmSync(o.lockPath);
    expect(await frontsCommand(o)).toBe(1);
    expect(err[1]).toMatch(/^no .*sources\.lock\.json: run npm run pipeline -- fetch first$/);
  });
});

describe("fronts' copies of others' patterns", () => {
  it('keeps to the public streets of the boxes and the road-like lots', () => {
    // Three copies: a shared one would be in the boxes' code hash.
    const filterOf = (file: string): (string | undefined)[] => {
      const text = readFileSync(join(REPO, file), 'utf8');
      const found = [/NOT IN \(('FREEWAYS'[^)]*)\)/, /NOT LIKE ('PARKS[^']*')/];
      return found.map((pattern) => pattern.exec(text)?.[1]);
    };
    const fronts = filterOf('pipeline/steps/fronts.ts');
    expect(fronts).toEqual([expect.stringContaining("'PRIVATE'"), "'PARKS%'"]);
    expect(filterOf('pipeline/steps/boxes.ts')).toEqual(fronts);
    expect(filterOf('pipeline/sql/55_road_lots.sql')).toEqual(fronts);
  });

  it('takes no tunnel for a street, by the type in its name', async () => {
    const db = await openDuck();
    try {
      await db.run(`CREATE TABLE src_streets AS
        SELECT cnn, streetname, ST_GeomFromText('LINESTRING(0 0, 1 1)') AS geom
        FROM (VALUES ('1', 'STOCKTON TUNL'), ('2', 'TOLL PLAZA TUNNEL'), ('3', 'TUNNEL AVE'),
          ('4', 'STOCKTON ST'), ('5', NULL)) t(cnn, streetname)`);
      const streets = await streetsWhere(db, 'true');
      expect(streets.map((s) => s.cnn)).toEqual(['3', '4', '5']);
    } finally {
      db.close();
    }
  });

  it("reads a lot's block as SQL_BLOCK_OF does", async () => {
    const lots = ['3512001', '0026T001A', '0026001', '8711023C', '2130A001P', '4591B075', 'x1'];
    for (const lot of lots) {
      const [{ block }] = await db.all<{ block: string }>(
        `SELECT ${SQL_BLOCK_OF(`'${lot}'`)} AS block`
      );
      expect(blockOf(lot), lot).toBe(block);
    }
    expect(blockOf('0026T001A')).toBe('0026T');
  });
});

describe('fronts --hide', () => {
  it('needs a scratch lock', async () => {
    const { dir, o, err, indexDir } = setup();
    mkdirSync(join(dir, 'pipeline'));
    const committed = join(dir, 'pipeline/sources.lock.json');
    cpSync(o.lockPath, committed);
    const { model, seen } = right();
    const opts = { ...o, lockPath: committed, repoRoot: dir, hide: ['3512'], model };
    expect(await frontsReusing({ ...opts, indexDir })).toBe(1);
    expect(
      await frontsCommand({ ...o, lockPath: join(MINI, 'sources.lock.json'), hide: ['3512'] })
    ).toBe(1);
    expect(err).toEqual([
      expect.stringMatching(/^--hide .*--lock <path>/),
      expect.stringMatching(/^--hide .*--lock <path>/)
    ]);
    expect(seen).toEqual([]);
    expect(frontsEntry(committed)).toBeUndefined();
  });

  it("takes the blocks' readings as unread, and keeps the run apart from one with them", async () => {
    const { o, out, err, indexDir } = setup();
    // A reading in another block, b03's, so that one is left to hold the guesses to.
    const all = readFileSync(READINGS, 'utf8');
    const more = join(o.rawDir, 'readings.tsv');
    const other = all.split('\n')[1].replace('3512001', '8711023C');
    writeFileSync(more, `${all}${other}\n`);
    const { model, seen } = right();
    const opts = { ...o, readingsPath: more, model, now: NOW, indexDir };
    expect(await frontsReusing({ ...opts, hide: ['3512'] })).toBe(0);
    expect(seen[0].read).toEqual(['b03']);
    expect(out).toContain('fronts.read 1');
    expect(frontsEntry(o.lockPath)!.upstreamVersion).toMatch(/ hide=[0-9a-f]{12} /);
    expect(await frontsReusing(opts)).toBe(0);
    expect(seen[1].read).toEqual(['b01', 'b02', 'b03']);

    expect(await frontsReusing({ ...opts, hide: ['9999'] })).toBe(1);
    expect(err).toEqual(['--hide: no reading in block 9999']);
  });
});

describe('fronts, reused', () => {
  it('restores an earlier run with the same inputs, and --force runs again', async () => {
    const { o, out, indexDir } = setup();
    const { model, seen } = right();
    const opts = { ...o, model, indexDir, now: NOW };
    expect(await frontsReusing(opts)).toBe(0);
    const locked = readFileSync(o.lockPath);

    drop(o.lockPath, FRONTS_ID);
    expect(await frontsReusing({ ...opts, now: new Date() })).toBe(0);
    expect(seen).toHaveLength(1);
    expect(out.at(-1)).toMatch(/^fronts: reused [0-9a-f]{64}$/);
    expect(readFileSync(o.lockPath)).toEqual(locked);

    expect(await frontsReusing({ ...opts, force: true })).toBe(0);
    expect(seen).toHaveLength(2);
    expect(readFileSync(o.lockPath)).toEqual(locked);
  });

  it('indexes nothing from a run that misses a bar', async () => {
    const { o, indexDir } = setup();
    const { model } = sureModel(() => 'FCB');
    expect(await frontsReusing({ ...o, model, bars: true, indexDir })).toBe(1);
    expect(readdirSync(indexDir)).toEqual([]);
  });
});
