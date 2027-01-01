// The proof that a step which keeps results by building gives what a full run gives
// (docs/dev/pipeline.md, "Kept results"). It works on scratch locks in a folder of its own:
//
//   npx tsx scripts/kept-proof.ts prepare --out <dir>
//   npx tsx scripts/kept-proof.ts run boxes|solids|outlines base|changed --out <dir>
//       [--code <root>] [--kept <dir>] [--answers <tsv>]
//   npx tsx scripts/kept-proof.ts compare <runA> <runB> [--without <column,…>]
//
// `prepare` writes base.lock.json, changed.lock.json, shapes/ and shapes-changed/ into <dir>: the
// live lock without house fronts, and the same with an outline cut, two joined and one removed, and
// with one hand-made model gone, one new and one with a corner moved. It puts the changed outlines
// into the raw cache. `run` runs one step on one of them, `--code` with another tree's step,
// `--kept` with another folder of kept results, `--answers` with another table of the readers' answers
// (for `outlines`), and leaves <dir>/runs/<name>/ with its lock, its
// files and what it said; `changed` needs `run boxes changed` before `run solids changed`.
// `compare` holds two runs' files to each other by sha256 and then row by row; exit 1 on a
// difference, each told by building, column and both values, and on columns of another type or in
// another order, with `--without` too. Exit 2: it cannot run, also when the names of the runs' files
// differ.
// Neither pipeline/towers nor the live lock is ever written to.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sharedCache } from '../pipeline/lib/cache-root';
import { productsOf } from '../pipeline/lib/derived-entry';
import { openDuck, type Duck } from '../pipeline/lib/duck';
import { FRONTS_ID } from '../pipeline/lib/fronts/artifact';
import { keeperFor } from '../pipeline/lib/kept';
import { BOXES_FILES, BOXES_ID } from '../pipeline/lib/lidar/artifact';
import { rawPath, readLock, sha256File, writeLock, type Lock } from '../pipeline/lib/lock';
import {
  loadOutlines,
  OUTLINES_FILES,
  OUTLINES_ID,
  sourceHash
} from '../pipeline/lib/outlines/artifact';
import { outlinesParquet } from '../pipeline/lib/outlines/table';
import { storeFile } from '../pipeline/lib/raw';
import { ROOF_FITS_GATED, ROOF_FITS_ID, roofFitsFileOf } from '../pipeline/lib/roofs/artifact';
import { SOLIDS_FILES, SOLIDS_ID } from '../pipeline/lib/solids/artifact';
import { unpackPieces } from '../pipeline/lib/solids/today';
import { todayOf } from '../pipeline/lib/solids/today-inputs';
import { comparisonHashes, staleComparison } from '../pipeline/lib/towers/comparison';
import { towerProblems } from '../pipeline/lib/towers/draw';
import {
  formatShapeFile,
  parseShapeFile,
  readShapeFiles,
  shapeFileName,
  TOWERS_DIR,
  type ShapeFile
} from '../pipeline/lib/towers/shape';
import { replacedBy, sitesOf } from '../pipeline/lib/towers/site';
import { LIDAR_LOCK } from '../pipeline/sources/lidar';
import type { BridgeBuilding } from '../pipeline/lib/towers/bridges';
import { loadSolidsDb, solidsWorkCode } from '../pipeline/steps/solids';

const ROOT = resolve(import.meta.dirname, '..');
const STEPS = ['boxes', 'solids', 'outlines'] as const;
const LOCKS = ['base', 'changed'] as const;
type Step = (typeof STEPS)[number];
type Which = (typeof LOCKS)[number];
const ARTIFACT: Record<Step, string> = {
  boxes: BOXES_ID,
  solids: SOLIDS_ID,
  outlines: OUTLINES_ID
};

/** The buildings that `prepare` changes. */
export interface Changes {
  /** Loses the fifth of its outline that lies farthest east. */
  cut: string;
  /** The first takes the outline of the second, which goes. */
  join: [string, string];
  removed: string;
  /** Three models that replace a neighbour: only in `base`, only in `changed`, and one in both. */
  gone: string;
  added: string;
  /** Its first corner is moved in `changed`. */
  moved: string;
  /** How many models `base` has, and how many of them at least replace a neighbour. */
  models: number;
  replacing: number;
}

/** In the live outlines and models. Each outline stands within 12 m of a model of the 61. */
const LIVE_CHANGES: Changes = {
  cut: '78300513-ff51-471f-9051-471ee7e41cfa',
  join: ['7af2665b-058c-4485-8d5c-2c24574d86f2', '5c12fbdf-4ec3-4e77-ab0e-6bad3e017c52'],
  removed: 'c6455858-bf47-459a-81bb-90151a69b8cf',
  gone: '11eaf1fd-7b58-48d2-a6ac-599ee9c71eb6',
  added: '1cd3b2e7-ea0c-4f51-adfe-29dcc79f4219',
  moved: '08e74834-c48d-4e82-850a-ccc2dfbf82e4',
  models: 60,
  replacing: 14
};

export interface ProofOpts {
  out: string;
  lockPath: string;
  lidarLockPath: string;
  rawDir: string;
  shapesDir: string;
  /** The store that the runs use unless told of another. */
  keptDir: string;
  changes: Changes;
  /** The buildings that a bridge's model stands for, in other data than the city's. */
  bridgeBuildings?: readonly BridgeBuilding[];
  say: (line: string) => void;
}

/** What `run` leaves of a run, for `compare` and for the table of a report. */
export interface RunRecord {
  step: Step;
  which: Which;
  /** The step's files by name, but the record of its inputs. */
  files: Record<string, string>;
  seconds: number;
  /** The most memory the process ever held, GB. */
  peakGb: number;
  lines: string[];
}

const lockOf = (o: ProofOpts, which: Which): string => join(o.out, `${which}.lock.json`);
const shapesOf = (o: ProofOpts, which: Which): string =>
  join(o.out, which === 'base' ? 'shapes' : 'shapes-changed');
const rawFiles = (o: ProofOpts, which: Which) => ({
  lockPath: lockOf(o, which),
  rawDir: o.rawDir,
  byName: false,
  repoRoot: ROOT,
  lidarLockPath: o.lidarLockPath
});

/** What the roof fits say they were made on, as the lock has it now: that check is not proved here. */
function fitRoofs(lockPath: string): void {
  const lock = readLock(lockPath);
  const fits = lock.sources.find((s) => s.id === ROOF_FITS_ID);
  if (!fits) return;
  for (const id of ROOF_FITS_GATED)
    fits.upstreamVersion = fits.upstreamVersion.replace(
      new RegExp(` ${id}=\\S+`),
      ` ${id}=${sourceHash(lock, id).slice(0, 12)}`
    );
  writeLock(lockPath, lock);
}

/** The table of outlines with the changes made. */
async function changeOutlines(db: Duck, { cut, join: [into, from], removed }: Changes) {
  const known = await db.all<{ bid: string }>(
    'SELECT bid FROM src_outlines WHERE geom IS NOT NULL'
  );
  const bids = new Set(known.map((r) => r.bid));
  for (const bid of [cut, into, from, removed])
    if (!bids.has(bid)) throw new Error(`the outlines have none drawn for ${bid}`);
  const shape = (bid: string) =>
    `(SELECT ST_GeomFromWKB(geom) FROM src_outlines WHERE bid = '${bid}')`;
  await db.run(`
    CREATE TEMP TABLE new_shapes AS
    SELECT '${cut}' AS bid, ST_AsWKB(ST_CollectionExtract(ST_Intersection(g, ST_MakeEnvelope(
             ST_XMin(g) - 1, ST_YMin(g) - 1,
             ST_XMin(g) + 0.8 * (ST_XMax(g) - ST_XMin(g)), ST_YMax(g) + 1)), 3))::BLOB AS geom
    FROM (SELECT ${shape(cut)} AS g)
    UNION ALL
    SELECT '${into}', ST_AsWKB(ST_CollectionExtract(
      ST_Union(${shape(into)}, ${shape(from)}), 3))::BLOB;
    UPDATE src_outlines SET geom = n.geom FROM new_shapes n WHERE src_outlines.bid = n.bid;
    UPDATE src_outlines SET geom = NULL, source = 'none' WHERE bid IN ('${from}', '${removed}')`);
}

/** The first corner of the first outline or box moved by 0.4 m. */
function withCornerMoved(file: ShapeFile): ShapeFile {
  const value = JSON.parse(formatShapeFile(file)) as { shape: unknown };
  const moved = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return false;
    const { outline, box } = node as { outline?: [number, number][]; box?: number[] };
    if (Array.isArray(outline)) outline[0][0] -= 0.4;
    else if (Array.isArray(box)) box[0] -= 0.4;
    else return Object.values(node).some(moved);
    return true;
  };
  const name = shapeFileName(file);
  if (!moved(value.shape)) throw new Error(`${name}: no outline and no box to move a corner of`);
  return parseShapeFile(JSON.stringify(value), name);
}

const STALE = /: scored before a change of /;

/** The files' faults on a lock, by building, and what each comparison is to be held to there. */
async function heldTo(o: ProofOpts, which: Which, files: ReadonlyMap<string, ShapeFile>) {
  const raw = rawFiles(o, which);
  const db = await loadSolidsDb(raw);
  const keeper = keeperFor({ keptDir: o.keptDir, out: () => {} });
  try {
    const named = [...files].flatMap(([bid, file]) => [bid, ...replacedBy(file)]);
    const from = {
      fitsParquet: roofFitsFileOf(readLock(raw.lockPath), o.rawDir, false),
      code: solidsWorkCode(ROOT).today
    };
    const today = await todayOf(db, from, { ...keeper, sample: 0 }, named);
    const pieces = (bid: string) => unpackPieces(today.read(bid));
    const sites = await sitesOf(db, new Map([...files].map(([b, f]) => [b, replacedBy(f)])));
    const problems = await towerProblems(db, raw, files, sites, pieces);
    const faults = problems.filter((p) => !STALE.test(p));
    const stale = new Map<string, { file: ShapeFile; why: string }>();
    for (const [bid, file] of files) {
      if (!problems.some((p) => STALE.test(p) && p.startsWith(`${shapeFileName(file)}: `)))
        continue;
      const site = sites.get(bid)!;
      if ('problem' in site) continue;
      const hashes = comparisonHashes(raw, file, site, [bid, ...replacedBy(file)].flatMap(pieces));
      const why = staleComparison(file, hashes)!;
      stale.set(bid, { file: { ...file, comparison: { ...file.comparison!, hashes } }, why });
    }
    return { faults, stale };
  } finally {
    keeper.close();
    db.close();
  }
}

/** Makes a lock and its shapes ones that `solids` takes; the errors of a comparison stay. */
async function readyForSolids(o: ProofOpts, which: Which): Promise<void> {
  fitRoofs(lockOf(o, which));
  const dir = shapesOf(o, which);
  const { faults, stale } = await heldTo(o, which, readShapeFiles(dir));
  if (faults.length) throw new Error(`${which}: ${faults.join('\n  ')}`);
  for (const { file, why } of stale.values()) {
    writeFileSync(join(dir, shapeFileName(file)), formatShapeFile(file));
    o.say(`${which}: ${shapeFileName(file)}: hashes stamped, as it was ${why}`);
  }
  o.say(`${which}: ${stale.size} shape files stamped`);
}

/** The models of `base`: the three that change, then others in the order of their ids. */
async function pickModels(o: ProofOpts): Promise<ShapeFile[]> {
  const { gone, added, moved, models, replacing } = o.changes;
  const all = readShapeFiles(o.shapesDir);
  for (const bid of [gone, added, moved])
    if (!replacedBy(all.get(bid)).length) throw new Error(`no model of ${bid} replaces a building`);
  const { faults } = await heldTo(o, 'base', all);
  const good = [...all.values()]
    .filter((f) => f.comparison && !faults.some((p) => p.startsWith(`${shapeFileName(f)}: `)))
    .sort((a, b) => (a.bid < b.bid ? -1 : 1));
  const set = good.filter((f) => f.bid === gone || f.bid === moved);
  const others = good.filter((f) => ![gone, added, moved].includes(f.bid));
  const does = (f: ShapeFile) => replacedBy(f).length > 0;
  const first = others.filter(does).slice(0, Math.max(0, replacing - set.length));
  const picked = [...set, ...first];
  picked.push(...others.filter((f) => !does(f)).slice(0, models - picked.length));
  if (picked.length !== models || !good.some((f) => f.bid === added))
    throw new Error(`${good.length} models have no fault, too few to pick ${models} and ${added}`);
  return picked;
}

function writeShapes(dir: string, files: readonly ShapeFile[]): void {
  mkdirSync(dir, { recursive: true });
  for (const file of files) writeFileSync(join(dir, shapeFileName(file)), formatShapeFile(file));
}

/** The two locks and the two folders of shapes. */
export async function prepare(o: ProofOpts): Promise<void> {
  if (existsSync(o.out)) throw new Error(`${o.out} is there already: remove it or name another`);
  mkdirSync(o.out, { recursive: true });
  const without = [FRONTS_ID, SOLIDS_ID];
  const { sources } = readLock(o.lockPath);
  const base: Lock = { sources: sources.filter((s) => !without.includes(s.id)) };
  writeLock(lockOf(o, 'base'), base);

  const { cut, join: joined, removed, gone, added, moved } = o.changes;
  const work = mkdtempSync(join(tmpdir(), 'sfh-kept-proof-'));
  const db = await openDuck();
  try {
    await loadOutlines(db, base, o.rawDir, false);
    await changeOutlines(db, o.changes);
    const local = join(work, 'outlines.parquet');
    await outlinesParquet(db, local);
    const name = OUTLINES_FILES.outlines;
    const file = await storeFile(o.rawDir, name, `derived:${name}`, local);
    const changed: Lock = {
      sources: base.sources.map((s) =>
        s.id === OUTLINES_ID ? { ...s, files: s.files.map((f) => (f.name === name ? file : f)) } : s
      )
    };
    writeLock(lockOf(o, 'changed'), changed);
    o.say(`outlines: ${cut} cut, ${joined[1]} joined to ${joined[0]}, ${removed} removed`);
    o.say(`outlines: wrote ${rawPath(o.rawDir, file)} (${file.bytes} B)`);
  } finally {
    db.close();
    rmSync(work, { recursive: true, force: true });
  }

  fitRoofs(lockOf(o, 'base'));
  const picked = await pickModels(o);
  writeShapes(shapesOf(o, 'base'), picked);
  const all = readShapeFiles(o.shapesDir);
  writeShapes(shapesOf(o, 'changed'), [
    ...picked.filter((f) => f.bid !== gone && f.bid !== moved),
    all.get(added)!,
    withCornerMoved(all.get(moved)!)
  ]);
  o.say(`models: ${gone} gone, ${added} new, ${moved} with a corner moved`);
  const does = picked.filter((f) => replacedBy(f).length).length;
  o.say(`models: ${picked.length} in base, ${does} of them replace a building:`);
  for (const file of picked) o.say(`  ${shapeFileName(file)}`);
  await readyForSolids(o, 'base');
}

type Command = (o: Record<string, unknown>) => Promise<number>;

/** A step of the tree at `root`. */
async function commandOf(step: Step, root: string): Promise<Command> {
  const url = pathToFileURL(join(root, 'pipeline/steps', `${step}.ts`)).href;
  return ((await import(url)) as Record<string, Command>)[`${step}Command`];
}

/**
 * What a folder of kept results is for a step: a run is a full one only on an empty one. `outlines`
 * keeps its work as `outline-fit`, `outline-match` and `outline-ground`.
 */
export function storeName(kept: string, step: Step): string {
  const of = step === 'outlines' ? 'outline' : step;
  const own = (name: string) => name === of || name.startsWith(`${of}-`);
  const filled =
    existsSync(kept) &&
    readdirSync(kept).some((name) => own(name) && readdirSync(join(kept, name)).length > 0);
  return filled ? 'filled-store' : 'empty-store';
}

/** Runs one step on one of the locks; the step's exit code. */
export async function run(
  o: ProofOpts,
  step: Step,
  which: Which,
  { code, kept, answers }: { code?: string; kept?: string; answers?: string } = {}
): Promise<number> {
  const name = [
    step,
    which,
    ...(answers ? ['other-answers'] : []),
    ...(kept ? [storeName(resolve(kept), step)] : []),
    ...(code ? ['other-code'] : [])
  ];
  const dir = join(o.out, 'runs', name.join('-'));
  if (!existsSync(lockOf(o, which))) throw new Error(`no ${lockOf(o, which)}: run prepare first`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const lockPath = join(dir, 'lock.json');
  copyFileSync(lockOf(o, which), lockPath);
  const root = code ? resolve(code) : ROOT;
  const lines: string[] = [];
  const out = (line: string) => {
    lines.push(line);
    o.say(line);
  };
  const command = await commandOf(step, root);
  const start = performance.now();
  const exit = await command({
    ...{ ...rawFiles(o, which), lockPath, repoRoot: root, out, err: out },
    shapesDir: shapesOf(o, which),
    bridgeBuildings: o.bridgeBuildings,
    reportPath: join(dir, 'report.json'),
    answersPath: answers && resolve(answers),
    // another tree's results are not put among this one's
    keptDir: kept ? resolve(kept) : code ? null : o.keptDir,
    // also of one that is not drawn, which the step's own lines leave out
    onFailedModels: (files: string[]) => out(`models that failed: ${files.join(', ')}`)
  });
  const seconds = Math.round((performance.now() - start) / 100) / 10;
  if (exit !== 0) return exit;
  const entry = readLock(lockPath).sources.find((s) => s.id === ARTIFACT[step])!;
  const record: RunRecord = {
    ...{ step, which },
    files: Object.fromEntries(productsOf(entry).map(([f, sha]) => [f, join(o.rawDir, sha)])),
    seconds,
    peakGb: Math.round(process.resourceUsage().maxRSS / 1e4) / 100,
    lines
  };
  writeFileSync(join(dir, 'run.json'), JSON.stringify(record, null, 2) + '\n');
  o.say(`${dir}: ${seconds} s, at most ${record.peakGb} GB`);
  // what the next step stands on, which takes no outlines chosen by other answers
  if (step !== 'solids' && !code && !answers) {
    copyFileSync(lockPath, lockOf(o, which));
    if (step === 'boxes') await readyForSolids(o, which);
  }
  return exit;
}

/** What tells the rows of each file apart, the building first. */
const KEYS: Record<string, string[]> = {
  [OUTLINES_FILES.outlines]: ['bid'],
  [BOXES_FILES.boxes]: ['bid', 'k'],
  [BOXES_FILES.roofs]: ['bid'],
  [SOLIDS_FILES.buildings]: ['bid'],
  [SOLIDS_FILES.pieces]: ['bid', 'parcel_id', 'ordinal'],
  [SOLIDS_FILES.fronts]: ['bid', 'parcel_id', 'ordinal']
};

export interface FileComparison {
  name: string;
  sha256: [string, string];
  rows: [number, number];
  /** The columns that only one of the two has. */
  onlyIn: [string[], string[]];
  /** The columns of both whose types differ; their values are not held to each other. */
  types: { name: string; a: string; b: string }[];
  /** The first place where the columns of both stand in another order, or null. */
  order: { a: string; b: string } | null;
  /** Of each row that differs, or that one of them lacks. */
  differing: {
    bid: string;
    /** The building and what else tells the row. */
    row: string;
    /** Set for a row that the other lacks. */
    only: 'first' | 'second' | null;
    columns: { name: string; a: string; b: string }[];
  }[];
  /** Rows that are the same and stand at another place. */
  moved: number;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

async function compareFiles(db: Duck, name: string, a: string, b: string): Promise<FileComparison> {
  const from = (path: string) => `read_parquet(${q(path)}, file_row_number = true)`;
  const sha256: [string, string] = [await sha256File(a), await sha256File(b)];
  const count = async (path: string) =>
    (await db.all<{ n: number }>(`SELECT count(*) AS n FROM ${from(path)}`))[0].n;
  const rows: [number, number] = [await count(a), await count(b)];
  const same: FileComparison = {
    ...{ name, sha256, rows, onlyIn: [[], []], types: [], order: null },
    ...{ differing: [], moved: 0 }
  };
  if (sha256[0] === sha256[1]) return same;

  const typesOf = async (path: string) =>
    new Map(
      (
        await db.all<{ column_name: string; column_type: string }>(
          `DESCRIBE SELECT * FROM read_parquet(${q(path)})`
        )
      ).map((c) => [c.column_name, c.column_type])
    );
  const [ofA, ofB] = [await typesOf(a), await typesOf(b)];
  const onlyIn: [string[], string[]] = [
    [...ofA.keys()].filter((c) => !ofB.has(c)),
    [...ofB.keys()].filter((c) => !ofA.has(c))
  ];
  const keys = KEYS[name];
  if (!keys) throw new Error(`${name}: no key known for its rows`);
  const shared = [...ofA.keys()].filter((c) => ofB.has(c));
  const types = shared
    .map((c) => ({ name: c, a: ofA.get(c)!, b: ofB.get(c)! }))
    .filter((c) => c.a !== c.b);
  const sharedB = [...ofB.keys()].filter((c) => ofA.has(c));
  const at = shared.findIndex((c, i) => c !== sharedB[i]);
  const order = at < 0 ? null : { a: shared[at], b: sharedB[at] };
  const both = shared.filter((c) => !keys.includes(c) && ofA.get(c) === ofB.get(c));
  const table = async (as: string, path: string, types: Map<string, string>) => {
    const row = keys.map((k) => `coalesce(${k}::VARCHAR, 'none')`).join(" || ' ' || ");
    const columns = both.map((c) =>
      types.get(c) === 'BLOB'
        ? `md5("${c}") || ' (' || octet_length("${c}") || ' B)' AS "${c}"`
        : `"${c}"`
    );
    await db.run(`CREATE OR REPLACE TEMP TABLE ${as} AS
      SELECT ${[`${row} AS key_of_row`, 'bid', 'file_row_number AS at_row', ...columns].join()}
      FROM ${from(path)}`);
    const [{ twice }] = await db.all<{ twice: number }>(
      `SELECT count(*) - count(DISTINCT key_of_row) AS twice FROM ${as}`
    );
    if (twice) throw new Error(`${path}: ${twice} rows have the key of another (${keys.join()})`);
  };
  await table('rows_a', a, ofA);
  await table('rows_b', b, ofB);
  const told = both.map(
    (c) => `CASE WHEN a."${c}" IS DISTINCT FROM b."${c}" THEN {name: ${q(c)},
      a: coalesce(a."${c}"::VARCHAR, 'none'), b: coalesce(b."${c}"::VARCHAR, 'none')} END`
  );
  const differing = await db.all<FileComparison['differing'][number]>(`
    SELECT * FROM (
      SELECT coalesce(a.bid, b.bid) AS bid, coalesce(a.key_of_row, b.key_of_row) AS "row",
             CASE WHEN b.key_of_row IS NULL THEN 'first'
                  WHEN a.key_of_row IS NULL THEN 'second' END AS "only",
             CASE WHEN a.key_of_row IS NULL OR b.key_of_row IS NULL THEN []
                  ELSE list_filter([${told.join()}], x -> x IS NOT NULL) END AS columns
      FROM rows_a a FULL JOIN rows_b b ON a.key_of_row = b.key_of_row
    ) WHERE "only" IS NOT NULL OR len(columns) > 0 ORDER BY "row"`);
  const [{ moved }] = differing.some((d) => d.only)
    ? [{ moved: 0 }]
    : await db.all<{ moved: number }>(
        `SELECT count(*) AS moved FROM rows_a a JOIN rows_b b USING (key_of_row)
         WHERE a.at_row <> b.at_row`
      );
  return { ...same, onlyIn, types, order, differing, moved };
}

/** Each file that the two runs have, held to the other's. */
export async function compareRuns(a: string, b: string): Promise<FileComparison[]> {
  const [ofA, ofB] = [a, b].map(
    (dir) => (JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8')) as RunRecord).files
  );
  const names = Object.keys(ofA).sort();
  const apart = [
    ...names.filter((n) => !(n in ofB)).map((n) => `${n} only in the first`),
    ...Object.keys(ofB)
      .filter((n) => !(n in ofA))
      .map((n) => `${n} only in the second`)
  ];
  if (apart.length) throw new Error(`${a} and ${b} hold other files: ${apart.join(', ')}`);
  const work = mkdtempSync(join(tmpdir(), 'sfh-kept-proof-'));
  const db = await openDuck();
  try {
    await db.run(`SET temp_directory = ${q(work)}`);
    const files: FileComparison[] = [];
    for (const name of names) files.push(await compareFiles(db, name, ofA[name], ofB[name]));
    return files;
  } finally {
    db.close();
    rmSync(work, { recursive: true, force: true });
  }
}

/** Differences told one by one; the rest are counted. */
const SHOWN = 200;
const count = (n: number, of: string): string => `${n} ${of}${n === 1 ? '' : 's'}`;

/** Prints what was found of a file; whether the two are equal but for the columns `without`. */
function tell(f: FileComparison, without: string[], say: (line: string) => void): boolean {
  const [a, b] = f.sha256.map((s) => s.slice(0, 12));
  if (a === b) {
    say(`${f.name}: the same bytes, ${a}, ${count(f.rows[0], 'row')}`);
    return true;
  }
  say(`${f.name}: ${a} with ${count(f.rows[0], 'row')} | ${b} with ${count(f.rows[1], 'row')}`);
  const missing = f.onlyIn.flatMap((columns, i) =>
    columns.map((name) => ({ name, of: i ? 'second' : 'first' }))
  );
  for (const { name, of } of missing) say(`  the column ${name} is only in the ${of}`);
  for (const t of f.types)
    say(`  the column ${t.name} is ${t.a} in the first and ${t.b} in the second, not compared`);
  if (f.order) say(`  the columns in another order, from ${f.order.a} | ${f.order.b} on`);
  const lines = f.differing.flatMap(({ row, only, columns }) =>
    only
      ? [`  ${row}: only in the ${only}`]
      : columns.map((c) => `  ${row}: ${c.name}: ${c.a} | ${c.b}`)
  );
  for (const line of lines.slice(0, SHOWN)) say(line);
  if (lines.length > SHOWN) say(`  and ${lines.length - SHOWN} more`);
  if (f.differing.length) {
    const buildings = new Set(f.differing.map((d) => d.bid)).size;
    const n = f.differing.length;
    say(
      `  ${count(n, 'row')} of ${count(buildings, 'building')} ${n === 1 ? 'differs' : 'differ'}`
    );
    return false;
  }
  if (f.moved) {
    say(`  every row is there in both, ${f.moved} of them in another order`);
    return false;
  }
  if (f.types.length || f.order) return false;
  if (!missing.length) {
    say('  every row the same, and the bytes are not');
    return false;
  }
  const excused = missing.every(({ name }) => without.includes(name));
  if (excused) say(`  every row the same, without ${missing.map((m) => m.name).join(', ')}`);
  return excused;
}

const USAGE = `usage: kept-proof.ts prepare --out <dir>
       kept-proof.ts run boxes|solids|outlines base|changed --out <dir> [--code <root>] [--kept <dir>]
         [--answers <tsv>]
       kept-proof.ts compare <runA> <runB> [--without <column,…>]`;

export async function main(argv: string[], say: (line: string) => void): Promise<number> {
  const text = { type: 'string' } as const;
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { out: text, code: text, kept: text, answers: text, without: text }
  });
  const [what, one, two, ...more] = positionals;
  const live = (out: string): ProofOpts => ({
    out: resolve(out),
    lockPath: join(ROOT, 'pipeline/sources.lock.json'),
    lidarLockPath: LIDAR_LOCK.live,
    rawDir: sharedCache().raw,
    shapesDir: TOWERS_DIR,
    keptDir: sharedCache().kept,
    changes: LIVE_CHANGES,
    say
  });
  if (what === 'prepare' && !one && values.out) {
    await prepare(live(values.out));
    return 0;
  }
  const step = STEPS.find((s) => s === one);
  const which = LOCKS.find((s) => s === two);
  const fits = !values.answers || step === 'outlines';
  if (what === 'run' && step && which && fits && !more.length && values.out)
    return run(live(values.out), step, which, values);
  if (what === 'compare' && one && two && !more.length) {
    const without = values.without?.split(',') ?? [];
    const files = await compareRuns(one, two);
    return files.map((f) => tell(f, without, say)).every(Boolean) ? 0 : 1;
  }
  say(USAGE);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2), (line) => console.log(line)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(2);
    }
  );
