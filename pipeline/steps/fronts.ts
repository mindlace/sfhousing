// `npm run pipeline -- fronts [--refit] [--fixture]`: find every building's street sides, give each
// house one front record from its photo reading or a guess (pipeline/lib/fronts), and lock the
// records and sides as the `building-fronts` artifact. The guesses come from the fitted model in
// pipeline/fronts; `--refit` fits it anew (pipeline/fronts-model) and holds it to the readings.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { decodeGround, groundAt, type GroundGrid } from '../../src/lib/data/ground-codec';
import { area, fromGeoJson, type Poly } from '../geom.js';
import { withKeptDay } from '../lib/derived-entry.js';
import type { Duck } from '../lib/duck.js';
import {
  FRONTS_FILES,
  FRONTS_HOMEPAGE,
  FRONTS_ID,
  FRONTS_LABEL,
  FRONTS_LICENSE,
  FRONTS_RECORDED,
  frontsInputsOf,
  frontsUpstreamVersion
} from '../lib/fronts/artifact.js';
import { citySides } from '../lib/fronts/city.js';
import { housesOf, lotsOfBuildings, type House } from '../lib/fronts/houses.js';
import { lngLatOf } from '../lib/fronts/place.js';
import {
  GUESS_MODEL,
  newerReadings,
  readFitted,
  readingsHash,
  writeGuessModel,
  type Fitted
} from '../lib/fronts/guess-model.js';
import {
  fitFields,
  fitTypes,
  frontsRun,
  guessFields,
  guessTypes,
  modelProblem,
  type FieldGuess,
  type TypeLikelihoods
} from '../lib/fronts/python.js';
import { readReadings, type Reading } from '../lib/fronts/readings.js';
import type { FrontRecord } from '../lib/fronts/record.js';
import {
  barsMissed,
  guessNumbers,
  reportLines,
  reportOf,
  type GuessNumbers
} from '../lib/fronts/report.js';
import { drawTypes, recordOf, runsOf } from '../lib/fronts/rules.js';
import { addressesByLot, lotsByPlace, type Street } from '../lib/fronts/sides.js';
import { FRONT_TYPES } from '../fronts-config.js';
import { GROUND_ID, groundFileOf, groundLockProblem } from '../lib/ground/artifact.js';
import { BOXES_ID, boxesLockProblem } from '../lib/lidar/artifact.js';
import {
  canonicalJson,
  isCommittedLock,
  readLock,
  verifyRaw,
  writeLock,
  type Lock,
  type LockFile
} from '../lib/lock.js';
import { outlinesRefusal } from '../lib/outlines/gate.js';
import { storeDerivedFile } from '../lib/raw.js';
import { SOLIDS_ID } from '../lib/solids/artifact.js';
import { readShapeFiles, TOWERS_DIR } from '../lib/towers/shape.js';
import { frontsCodeHash } from '../lib/version.js';
import { loadAddresses } from '../sources/normalise-addresses.js';
import { loadSolidsDb } from './solids.js';

const READINGS = join(import.meta.dirname, '../fronts/readings.tsv');
const MINI = join(import.meta.dirname, '../test/fixtures/mini');
/** The mini fixture's fixed retrieval date, as `boxes --fixture` stamps it (make-fixture.ts). */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';

/** Where the guesses come from: the model in the repository, one fitted now, the mini's file. */
export interface FrontsModel {
  /**
   * The likelihoods of every house, and how good such guesses are: numbers that came with the
   * model, or, for one fitted now, the likelihoods of each read house from models that never saw
   * its block.
   */
  types(
    houses: House[],
    work: string
  ): Promise<{ of: TypeLikelihoods } & ({ heldOut: TypeLikelihoods } | { numbers: GuessNumbers })>;
  fields(
    houses: House[],
    types: Map<string, string>,
    work: string
  ): Promise<Map<string, FieldGuess>>;
  /** The day it was fitted, where that was in an earlier run. */
  fittedOn?: string;
}

export interface FrontsCommandOpts {
  /** The lock read and written: the committed one, the mini's, or a scratch lock (`--lock`). */
  lockPath: string;
  rawDir: string;
  /** Raw files are `<rawDir>/<name>` (the mini fixture), and the artifact is stored by name. */
  byName: boolean;
  repoRoot: string;
  /** The mini fixture: its readings, guesses, tower and fixed retrievedAt. */
  fixture?: boolean;
  /** Lock nothing when the guesses miss a bar (default yes; no with `fixture`, two readings). */
  bars?: boolean;
  /**
   * Blocks whose readings count as unread; for scratch locks only. The guesses are then of a model
   * fitted without them, which is not kept.
   */
  hide?: readonly string[];
  /** Fit the guess model anew and write its file, unless it misses a bar. */
  refit?: boolean;
  /**
   * The lock entry's retrievedAt (default now; with `fixture`, the mini fixture's date), unless the
   * products are the locked ones (`withKeptDay`).
   */
  now?: Date;
  out?: (line: string) => void;
  err?: (line: string) => void;
  /** Tests swap the model (default the fitted one, the mini's guesses.json with `fixture`). */
  model?: FrontsModel;
  /** The fitted model's file (default the committed one), and what runs its Python. */
  modelPath?: string;
  python?: typeof frontsRun;
  /** The photo readings (default the committed ones, the mini's own with `fixture`). */
  readingsPath?: string;
}

/** The lock as the command reads it: neither its own artifact nor the solids made after it. */
const sourcesOf = (lock: Lock): Lock => ({
  sources: lock.sources.filter((s) => s.id !== FRONTS_ID && s.id !== SOLIDS_ID)
});

/** Why the command cannot start, or null. */
export async function frontsProblem(o: FrontsCommandOpts): Promise<string | null> {
  const committed =
    isCommittedLock(o.lockPath, o.repoRoot) ||
    resolve(o.lockPath) === join(MINI, 'sources.lock.json');
  if (o.hide?.length && committed)
    return '--hide makes records with readings left out: it needs a scratch lock (--lock <path>)';
  if (o.refit && o.hide?.length)
    return '--refit writes the guess model from every reading: it goes without --hide';
  if (o.refit && o.fixture) return '--refit needs the live readings: it goes without --fixture';
  if (!existsSync(o.lockPath)) return `no ${o.lockPath}: run npm run pipeline -- fetch first`;
  const lock = readLock(o.lockPath);
  const refused = outlinesRefusal(lock, o.byName);
  if (refused) return refused;
  const missing = FRONTS_RECORDED.filter((id) => !lock.sources.some((s) => s.id === id));
  if (missing.length > 0)
    return missing
      .map((id) => {
        if (id === BOXES_ID) return `no ${id} artifact: run npm run pipeline -- boxes`;
        if (id === GROUND_ID) return `no ${id} artifact: run npm run pipeline -- ground`;
        return `${id} is not locked: run npm run pipeline -- fetch --only ${id}`;
      })
      .join('\n');
  const stale = boxesLockProblem(lock) ?? groundLockProblem(lock);
  if (stale) return stale;
  const bad = await verifyRaw(sourcesOf(lock), o.rawDir, { byName: o.byName });
  if (bad.length === 0) return null;
  return (
    `raw files do not match the lock:\n  ${bad.join('\n  ')}\n` +
    'run npm run pipeline -- fetch --restore'
  );
}

/** The mini fixture's guesses: of each house its types and fields, over the `default` ones. */
function fixtureModel(file: string): FrontsModel {
  type Guesses = { types: Record<string, number>; fields: FieldGuess };
  const guesses = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Partial<Guesses>>;
  const types = [...FRONT_TYPES, 'OT'];
  return {
    async types(houses) {
      const of = new Map(
        houses.map((h) => {
          const p = guesses[h.bid]?.types ?? guesses.default.types!;
          return [h.bid, Float64Array.from(types, (t) => p[t] ?? 0)] as const;
        })
      );
      return { of, heldOut: of };
    },
    async fields(houses) {
      const all = guesses.default.fields!;
      return new Map(houses.map((h) => [h.bid, { ...all, ...guesses[h.bid]?.fields }]));
    }
  };
}

/** The model of the repository, which only answers. */
function fittedModel(file: string, { on, numbers }: Fitted, run: typeof frontsRun): FrontsModel {
  return {
    fittedOn: on,
    types: async (houses, work) => ({
      of: await guessTypes({ houses, model: file, work }, { run }),
      numbers
    }),
    fields: (houses, types, work) => guessFields({ houses, model: file, work }, types, { run })
  };
}

const fitFile = (work: string): string => join(work, 'guess-model.json');

/**
 * A model fitted to the readings of this run. Its guesses are read back from its file, so that they
 * are those of every later run.
 */
function fittingModel(run: typeof frontsRun): FrontsModel {
  return {
    async types(houses, work) {
      const asked = { houses, model: fitFile(work), work };
      const heldOut = await fitTypes(asked, { run });
      return { heldOut, of: await guessTypes(asked, { run }) };
    },
    async fields(houses, types, work) {
      const asked = { houses, model: fitFile(work), work };
      await fitFields(asked, types, { run });
      return guessFields(asked, types, { run });
    }
  };
}

/** The model the run guesses with, or why it cannot. */
async function modelOf(o: FrontsCommandOpts): Promise<FrontsModel | { problem: string }> {
  if (o.model) return o.model;
  if (o.fixture) return fixtureModel(join(MINI, 'fronts/guesses.json'));
  const run = o.python ?? frontsRun;
  if (o.refit || o.hide?.length) return fittingModel(run);
  const file = o.modelPath ?? GUESS_MODEL;
  const fitted = readFitted(file);
  if ('problem' in fitted) return fitted;
  const problem = await modelProblem(file, { run });
  return problem === null ? fittedModel(file, fitted, run) : { problem };
}

const readingsOf = (o: FrontsCommandOpts): string =>
  readFileSync(
    o.readingsPath ?? (o.fixture ? join(MINI, 'fronts/readings.tsv') : READINGS),
    'utf8'
  );

/** That the photo readings are newer than the guess model the run takes; null when they are not. */
export function readingsWarning(o: FrontsCommandOpts): string | null {
  if (o.model || o.fixture || o.refit || o.hide?.length) return null;
  const fitted = readFitted(o.modelPath ?? GUESS_MODEL);
  return 'problem' in fitted ? null : newerReadings(fitted, readingsHash(readingsOf(o)));
}

/** Public centrelines as steps/boxes.ts chooses them; its query is in the boxes' code hash. */
const PUBLIC_STREETS = `
  coalesce(layer, '') NOT IN ('FREEWAYS', 'PRIVATE', 'PRIVATE_PARKING', 'PAPER_WATER')
  AND coalesce(layer, '') NOT LIKE 'PARKS%'`;
const PRIVATE_STREETS = `layer = 'PRIVATE'`;
/** The last word of a street's name is its type: no house fronts on a tunnel's centreline. */
const TUNNELS = `regexp_matches(coalesce(streetname, ''), ' (TUNL|TUNNEL)$')`;

/** The centrelines that `which` picks, less the tunnels. */
export async function streetsWhere(db: Duck, which: string): Promise<Street[]> {
  const rows = await db.all<{ cnn: string; name: string; g: string }>(`
    SELECT cnn, coalesce(streetname, '') AS name, ST_AsGeoJSON(geom) AS g FROM src_streets
    WHERE geom IS NOT NULL AND cnn IS NOT NULL AND ${which} AND NOT ${TUNNELS}
    ORDER BY cnn, ST_AsHEXWKB(geom)`);
  return rows.flatMap(({ cnn, name, g }) => {
    const shape = JSON.parse(g) as { type: string; coordinates: number[][] | number[][][] };
    const lines = (
      shape.type === 'LineString' ? [shape.coordinates] : shape.coordinates
    ) as number[][][];
    return lines.map((line) => ({
      cnn,
      name,
      line: line.map(([x, y]): [number, number] => [x, y])
    }));
  });
}

/**
 * The street sides of every building but the towers, by building, and whose the second try found.
 */
async function sidesOf(
  db: Duck,
  ground: GroundGrid,
  readings: ReadonlyMap<string, Reading>,
  towers: ReadonlySet<string>
): Promise<ReturnType<typeof citySides>> {
  const shapes = async (sql: string): Promise<Map<string, Poly[]>> =>
    new Map(
      (await db.all<{ id: string; g: string }>(sql)).map(({ id, g }) => [id, fromGeoJson(g)])
    );
  const buildings = await shapes(
    'SELECT bid AS id, ST_AsGeoJSON(geom) AS g FROM buildings ORDER BY bid'
  );
  const lotsOf = await lotsOfBuildings(db);
  return citySides({
    buildings: [...buildings].map(([bid, polygons]) => ({
      bid,
      // A building in several parts fronts the street with its largest.
      footprint: polygons.reduce((best, p) => (area([p]) > area([best]) ? p : best)),
      lots: lotsOf.get(bid) ?? [],
      tower: towers.has(bid)
    })),
    lotRings: await shapes('SELECT id, ST_AsGeoJSON(geom) AS g FROM parcels ORDER BY id'),
    land: await lotsByPlace(db),
    streets: await streetsWhere(db, PUBLIC_STREETS),
    privateStreets: await streetsWhere(db, PRIVATE_STREETS),
    addresses: await addressesByLot(db),
    readings,
    // To the centimetre: the grid holds decimetres.
    groundAt: (p) => Math.round(100 * groundAt(ground, ...lngLatOf(p))) / 100
  });
}

/** An assessor's block from a lot's id, as SQL_BLOCK_OF (lib/road-lots.ts) has it. */
export const blockOf = (lot: string): string => /^[0-9]{4}[A-Z]?/.exec(lot)?.[0] ?? '';

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** The files' columns: the fields of FrontRecord and of StreetSide. */
const RECORD_COLUMNS = `{bid: 'VARCHAR', lot: 'VARCHAR', source: 'VARCHAR', type: 'VARCHAR',
  floors: 'INTEGER', roof: 'VARCHAR', bay: 'VARCHAR', bays: 'INTEGER', doorSide: 'VARCHAR',
  doorLevel: 'VARCHAR', entry: 'VARCHAR', stair: 'VARCHAR', garage: 'VARCHAR', shop: 'BOOLEAN',
  overhang: 'BOOLEAN', tone: 'VARCHAR'}`;
const SIDE_COLUMNS = `{bid: 'VARCHAR', ordinal: 'INTEGER', cnn: 'VARCHAR', street: 'VARCHAR',
  a: 'DOUBLE[]', b: 'DOUBLE[]', lengthM: 'DOUBLE', strayM: 'DOUBLE', addresses: 'INTEGER',
  role: 'VARCHAR', toLotLineM: 'DOUBLE', pavementM: 'DOUBLE[]'}`;

/**
 * Writes the rows as Parquet, sorted: the same rows give the same bytes (one thread, set before).
 */
async function writeParquet(
  db: Duck,
  rows: readonly object[],
  columns: string,
  order: string,
  work: string,
  file: string
): Promise<void> {
  const lines = join(work, 'rows.ndjson');
  writeFileSync(lines, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  await db.run(`
    COPY (SELECT * FROM read_json(${q(lines)}, format = 'newline_delimited', columns = ${columns})
          ORDER BY ${order})
    TO ${q(file)} (FORMAT parquet, COMPRESSION zstd)`);
}

/**
 * Refuse without the sources, the building boxes and the ground locked, current and in raw
 * (`frontsProblem`), or a guess model for this code; find the street sides, guess, draw the types
 * and fill a record a house; print the report and lock the artifact. A run that misses a bar
 * (`barsMissed`) locks nothing and leaves the model's file as it was. Returns the exit code.
 */
export async function frontsCommand(o: FrontsCommandOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const t0 = Date.now();
  const problem = await frontsProblem(o);
  if (problem) {
    err(problem);
    return 1;
  }
  const model = await modelOf(o);
  if ('problem' in model) {
    err(model.problem);
    return 1;
  }
  const newer = readingsWarning(o);
  if (newer) err(newer);
  const lock = readLock(o.lockPath);
  const inputsNow = async () => frontsInputsOf(lock, await frontsCodeHash(o.repoRoot), o.hide);
  let inputs = await inputsNow();
  const readingsText = readingsOf(o);
  const read = readReadings(readingsText);
  const hide = new Set(o.hide);
  const unread = [...hide].filter(
    (block) => ![...read.keys()].some((lot) => blockOf(lot) === block)
  );
  if (unread.length > 0) {
    err(`--hide: no reading in block ${unread.join(', ')}`);
    return 1;
  }
  const readings = new Map([...read].filter(([lot]) => !hide.has(blockOf(lot))));
  const towers = new Set(
    [...readShapeFiles(o.fixture ? join(MINI, 'towers') : TOWERS_DIR).values()].flatMap((file) => [
      file.bid,
      ...(file.replaces ?? []).map((r) => r.bid)
    ])
  );
  const ground = decodeGround(
    new Uint8Array(inflateRawSync(readFileSync(groundFileOf(lock, o.rawDir, o.byName)!)))
  );

  const db = await loadSolidsDb(o);
  const work = mkdtempSync(join(tmpdir(), 'sfh-fronts-'));
  try {
    await loadAddresses(db, lock, o.rawDir, work, o.byName);
    const { sides, second } = await sidesOf(db, ground, readings, towers);
    const houses = await housesOf(db, sides, readings);
    const runs = runsOf(houses, sides);
    const { of, ...held } = await model.types(houses, work);
    const numbers =
      'numbers' in held ? held.numbers : guessNumbers({ runs, heldOut: held.heldOut });
    const types = drawTypes(runs, of);
    const guesses = await model.fields(houses, types, work);
    const records: FrontRecord[] = runs.flatMap((run) =>
      run.map((h) => recordOf(h, types.get(h.bid)!, guesses.get(h.bid)!, run))
    );

    const buildings = (await db.all<{ bid: string }>('SELECT bid FROM buildings')).map(
      (r) => r.bid
    );
    const [fronting, housed] = [
      new Set(sides.map((s) => s.bid)),
      new Set(houses.map((h) => h.bid))
    ];
    const none = { no_side: 0, not_residential: 0, tower: 0 };
    for (const bid of buildings) {
      if (housed.has(bid)) continue;
      none[towers.has(bid) ? 'tower' : fronting.has(bid) ? 'not_residential' : 'no_side']++;
    }
    const { fittedOn } = model;
    const report = reportOf({ houses, numbers, fittedOn, second, none });
    for (const line of reportLines(report, records)) out(line);
    const missed = (o.bars ?? !o.fixture) ? barsMissed(report) : [];
    if (missed.length > 0) {
      err(`${missed.join('\n')}\n${FRONTS_ID} not written`);
      return 1;
    }
    if (o.refit) {
      const file = o.modelPath ?? GUESS_MODEL;
      const on = (o.now ?? new Date()).toISOString().slice(0, 10);
      const { sources } = inputs;
      writeGuessModel(file, fitFile(work), {
        on,
        readings: readingsHash(readingsText),
        sources,
        numbers
      });
      report.fittedOn = on;
      // the model is code: what the run is of has changed with it
      inputs = await inputsNow();
      out(`wrote the guess model ${file}: commit it`);
    }

    const local = {
      records: join(work, 'fronts.parquet'),
      sides: join(work, 'sides.parquet'),
      report: join(work, 'report.json'),
      inputs: join(work, 'inputs.json')
    };
    await db.run('SET threads = 1');
    await writeParquet(db, records, RECORD_COLUMNS, 'bid', work, local.records);
    await writeParquet(db, sides, SIDE_COLUMNS, 'bid, ordinal', work, local.sides);
    writeFileSync(local.report, `${canonicalJson(report)}\n`);
    writeFileSync(local.inputs, `${canonicalJson(inputs)}\n`);
    const files: LockFile[] = [];
    for (const key of ['records', 'sides', 'report', 'inputs'] as const)
      files.push(await storeDerivedFile(o.rawDir, o.byName, FRONTS_FILES[key], local[key]));
    // Read again: the lock may have changed during the run, and its other entries stay.
    const now = readLock(o.lockPath);
    const others = now.sources.filter((s) => s.id !== FRONTS_ID);
    const retrievedAt = o.now ?? new Date(o.fixture ? FIXTURE_RETRIEVED_AT : Date.now());
    writeLock(o.lockPath, {
      sources: [
        ...others,
        withKeptDay(now, {
          id: FRONTS_ID,
          files,
          retrievedAt: retrievedAt.toISOString(),
          upstreamVersion: frontsUpstreamVersion(inputs),
          rowCount: records.length,
          license: FRONTS_LICENSE,
          label: FRONTS_LABEL,
          homepage: FRONTS_HOMEPAGE
        })
      ]
    });
    out(`${FRONTS_ID} ${files.map((f) => `${f.name} ${f.bytes} B`).join(', ')}`);
    out(`wrote the ${FRONTS_ID} entry of ${o.lockPath}`);
    return 0;
  } finally {
    db.close();
    rmSync(work, { recursive: true, force: true });
    out(`fronts: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  }
}
