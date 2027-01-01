import {
  cpSync,
  existsSync,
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
import { readFitted, readingsHash, type Fitted } from '../lib/fronts/guess-model';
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

/** Of every field one value, for certain. */
const SURE_FIELDS = Object.fromEntries(
  Object.entries({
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
  }).map(([field, value]) => [field, [[value, 1]]])
);

/** A model that is sure of one type a house, and of every field; counts its calls. */
function sureModel(typeOf: (h: House) => string) {
  const seen: { read: string[]; types: Map<string, string> }[] = [];
  const model: FrontsModel = {
    async types(houses) {
      const row = (h: House) =>
        Float64Array.from([...FRONT_TYPES, 'OT'], (t) => (t === typeOf(h) ? 1 : 0));
      const read = houses.filter((h) => h.reading).map((h) => h.bid);
      seen.push({ read, types: new Map() });
      const of = new Map(houses.map((h) => [h.bid, row(h)]));
      return { of, heldOut: of };
    },
    async fields(houses, types) {
      seen.at(-1)!.types = types;
      return new Map(houses.map((h) => [h.bid, SURE_FIELDS])) as Awaited<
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
    expect(filterOf('pipeline/lib/boxes/inputs.ts')).toEqual(fronts);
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

/**
 * Stands in for Python: a fitted model is sure that every house is a `guess`. Held out, a house is
 * what `heldOut` makes of the type read of it.
 */
function pythonOf(guess: string, heldOut: (read: string) => string) {
  const commands: string[] = [];
  const types = [...FRONT_TYPES, 'OT'];
  const run = async (args: string[]) => {
    const command = args[3];
    const [model, csv, out] = ['--model', '--houses', '--out'].map(
      (name) => args[args.indexOf(name) + 1]
    );
    commands.push(command);
    const done = { code: 0, stdout: '', stderr: '' };
    const whole = existsSync(model) ? JSON.parse(readFileSync(model, 'utf8')) : null;
    if (command === 'check')
      return whole.facts === 'these' ? done : { ...done, code: 1, stderr: 'other features\n' };
    const [header, ...rows] = readFileSync(csv, 'utf8')
      .trimEnd()
      .split('\n')
      .map((line) => line.split(','));
    const houses = rows.map((row) => ({ bid: row[0], read: row[header.indexOf('read')] }));
    const answer = (lines: object[]) =>
      writeFileSync(out, lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
    const answerTypes = (some: typeof houses, typeOf: (read: string) => string) =>
      answer([
        { types },
        ...some.map((h) => ({ bid: h.bid, p: types.map((t) => +(t === typeOf(h.read))) }))
      ]);
    if (command === 'fit-types') {
      const fit = { schema: 's', facts: 'these', types: { guess, trees: [[0.1, 2]] }, fields: {} };
      writeFileSync(model, JSON.stringify(fit));
      answerTypes(
        houses.filter((h) => h.read !== ''),
        heldOut
      );
    } else if (command === 'fit-fields') {
      const fields = { tone: { values: ['mid'], trees: [] } };
      writeFileSync(model, JSON.stringify({ ...whole, fields }));
    } else if (command === 'types') answerTypes(houses, () => whole.types.guess);
    else answer(houses.map(({ bid }) => ({ bid, ...SURE_FIELDS })));
    return done;
  };
  return { commands, run };
}

describe('fronts and its fitted model', () => {
  /** The mini's sources as a live run has them, with readings and a model file of its own. */
  const live = (guess = 'PB', heldOut = (read: string) => read) => {
    const made = setup();
    const modelPath = join(made.dir, 'guess-model.json');
    const readingsPath = join(made.dir, 'readings.tsv');
    cpSync(READINGS, readingsPath);
    const python = pythonOf(guess, heldOut);
    const o: FrontsCommandOpts = {
      ...made.o,
      fixture: false,
      modelPath,
      readingsPath,
      python: python.run,
      now: NOW
    };
    return { ...made, o, commands: python.commands, modelPath, readingsPath };
  };
  const locked = async (o: FrontsCommandOpts) =>
    (await readFronts(db, readLock(o.lockPath), o.rawDir, true))!;

  it('--refit writes the model, from which every later run only guesses', async () => {
    const { o, out, err, commands, modelPath, readingsPath } = live();
    expect(await frontsCommand({ ...o, refit: true })).toBe(0);
    expect(commands).toEqual(['fit-types', 'types', 'fit-fields', 'fields']);
    const text = readFileSync(modelPath, 'utf8');
    const fitted = readFitted(modelPath) as Fitted;
    const { sources } = frontsInputsOf(readLock(o.lockPath), '');
    const first = await locked(o);
    const { heldOutTypePct, mix, worstMixPoints } = first.report;
    expect(fitted).toEqual({
      on: '2026-12-24',
      readings: readingsHash(readFileSync(readingsPath, 'utf8')),
      sources,
      numbers: { heldOutTypePct: 100, mix, worstMixPoints }
    });
    expect(heldOutTypePct).toBe(100);
    // a line a tree
    expect(text.split('\n')).toContain('[0.1,2]');
    expect(out).toContain(`wrote the guess model ${modelPath}: commit it`);

    commands.length = 0;
    out.length = 0;
    expect(await frontsCommand(o)).toBe(0);
    expect(commands).toEqual(['check', 'types', 'fields']);
    expect(await locked(o)).toEqual(first);
    expect(out).toContain('fronts.held_out_type_pct 100');
    expect(out).toContain('fronts.model_fitted 2026-12-24');
    expect(readFileSync(modelPath, 'utf8')).toBe(text);
    expect(err).toEqual([]);
  });

  it('--refit leaves the file as it was where the guesses miss a bar', async () => {
    const { o, err, modelPath } = live('PB', () => 'FCB');
    writeFileSync(modelPath, 'as it was');
    expect(await frontsCommand({ ...o, refit: true })).toBe(1);
    expect(err.join()).toMatch(/the bar is 55%[^]*not written$/);
    expect(readFileSync(modelPath, 'utf8')).toBe('as it was');
    expect(frontsEntry(o.lockPath)).toBeUndefined();
  });

  it('stops before anything is read where the model is missing or of other features', async () => {
    const { o, err, commands, modelPath } = live();
    expect(await frontsCommand(o)).toBe(1);
    expect(err).toEqual([`no guess model at ${modelPath}: run npm run pipeline -- fronts --refit`]);
    writeFileSync(modelPath, '{"schema": "cut o');
    expect(await frontsCommand(o)).toBe(1);
    expect(err[1]).toMatch(/is no guess model: run npm run pipeline -- fronts --refit$/);
    expect(commands).toEqual([]);

    expect(await frontsCommand({ ...o, refit: true })).toBe(0);
    const model = JSON.parse(readFileSync(modelPath, 'utf8'));
    writeFileSync(modelPath, JSON.stringify({ ...model, facts: 'those' }));
    commands.length = 0;
    expect(await frontsCommand(o)).toBe(1);
    expect(err[2]).toBe('other features');
    expect(commands).toEqual(['check']);
  });

  it('takes a new reading at once, and says that the guesses do not know of it', async () => {
    const { o, err, readingsPath, indexDir, out } = live();
    expect(await frontsCommand({ ...o, refit: true })).toBe(0);
    const before = (await locked(o)).records;
    // a reading in another block, b03's
    const all = readFileSync(readingsPath, 'utf8');
    const other = all.split('\n')[1].replace('3512001', '8711023C');
    writeFileSync(readingsPath, `${all}${other}\n`);
    expect(await frontsReusing({ ...o, indexDir })).toBe(0);
    const warning = expect.stringMatching(/readings are newer than the guess model of 2026-12-24/);
    expect(err).toEqual([warning]);
    const after = (await locked(o)).records;
    expect(before.get('b03')!.source).toBe('guessed');
    expect(after.get('b03')).toMatchObject({ source: 'read', type: after.get('b01')!.type });
    for (const [bid, r] of before) if (bid !== 'b03') expect(after.get(bid)).toEqual(r);
    // and again where the run is one from before
    expect(await frontsReusing({ ...o, indexDir })).toBe(0);
    expect(out.at(-1)).toMatch(/^fronts: reused /);
    expect(err).toEqual([warning, warning]);
  });

  it('--hide fits a model for itself and leaves the file alone', async () => {
    const { o, err, commands, modelPath, readingsPath } = live();
    const all = readFileSync(readingsPath, 'utf8');
    const other = all.split('\n')[1].replace('3512001', '8711023C');
    writeFileSync(readingsPath, `${all}${other}\n`);
    writeFileSync(modelPath, 'as it was');
    expect(await frontsCommand({ ...o, hide: ['3512'] })).toBe(0);
    expect(commands).toEqual(['fit-types', 'types', 'fit-fields', 'fields']);
    expect(readFileSync(modelPath, 'utf8')).toBe('as it was');
    const { report } = await locked(o);
    expect(report).toMatchObject({ read: 1, heldOutTypePct: 100 });
    expect(report.fittedOn).toBeUndefined();
    expect(err).toEqual([]);
  });

  it('--refit goes with neither --hide nor --fixture, and is never reused', async () => {
    const { o, err, commands, indexDir } = live();
    expect(await frontsReusing({ ...o, indexDir, refit: true, hide: ['3512'] })).toBe(1);
    expect(await frontsReusing({ ...o, indexDir, refit: true, fixture: true })).toBe(1);
    expect(err).toEqual([
      expect.stringMatching(/^--refit .* without --hide$/),
      expect.stringMatching(/^--refit .* without --fixture$/)
    ]);
    for (let run = 1; run <= 2; run++) {
      expect(await frontsReusing({ ...o, indexDir, refit: true })).toBe(0);
      expect(commands.filter((c) => c === 'fit-types')).toHaveLength(run);
    }
    expect(readdirSync(indexDir).length).toBeGreaterThan(0);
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

  it('keeps its day when other code gives the same products, run or reused', async () => {
    const { o, out, indexDir } = setup();
    const { model } = right();
    const opts = { ...o, model, indexDir };
    const [later, latest] = ['2026-12-28T00:00:00.000Z', '2026-12-29T00:00:00.000Z'];
    /** As if the entry were made by other code, on the day of NOW. */
    const recode = () => {
      const lock = readLock(o.lockPath);
      const e = lock.sources.find((s) => s.id === FRONTS_ID)!;
      e.upstreamVersion = e.upstreamVersion.replace(/code=\w+/, 'code=000000000000');
      e.files.find((f) => f.name === FRONTS_FILES.inputs)!.sha256 = 'e'.repeat(64);
      e.retrievedAt = NOW.toISOString();
      writeLock(o.lockPath, lock);
    };
    expect(await frontsReusing({ ...opts, now: new Date(later) })).toBe(0);
    const first = frontsEntry(o.lockPath)!;
    expect(first.retrievedAt).toBe(later);
    recode();
    expect(await frontsReusing(opts)).toBe(0);
    expect(out.at(-1)).toMatch(/^fronts: reused /);
    expect(frontsEntry(o.lockPath)).toEqual({ ...first, retrievedAt: NOW.toISOString() });
    recode();
    expect(await frontsCommand({ ...o, model, now: new Date(latest) })).toBe(0);
    expect(frontsEntry(o.lockPath)).toEqual({ ...first, retrievedAt: NOW.toISOString() });
    // other guesses: another product, and the day of the run
    const { model: other } = sureModel(() => 'FCB');
    expect(await frontsCommand({ ...o, model: other, now: new Date(latest) })).toBe(0);
    expect(frontsEntry(o.lockPath)!.retrievedAt).toBe(latest);
  });

  it('indexes nothing from a run that misses a bar', async () => {
    const { o, indexDir } = setup();
    const { model } = sureModel(() => 'FCB');
    expect(await frontsReusing({ ...o, model, bars: true, indexDir })).toBe(1);
    expect(readdirSync(indexDir)).toEqual([]);
  });
});
