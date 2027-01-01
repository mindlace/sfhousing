/**
 * The tax rolls and the building shapes by today's lot: `sizes lots` reads the build's raw files
 * into a small committed extract, and every later step reads that.
 */
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { keptCodeHash } from '../../pipeline/lib/kept-code';
import {
  canonicalJson,
  rawPath,
  readLock,
  verifyRaw,
  type Lock,
  type LockEntry
} from '../../pipeline/lib/lock';
import { HISTORY_DIR, readThingsManifest, thingsDir } from '../history/store';
import { BUILD_LOCK_PATH } from '../lib/catalogue';
import { CannotRun } from '../lib/cannot-run';
import { DATA_DIR, readBuckets, readJson, writeJson, type FileEntry } from '../lib/store';
import { readLotsManifest } from '../lots/run';
import { cmp } from './common';
import { rollRunSchema, shapePieceSchema, type RollRun, type ShapePiece } from './form';
import { readPieces } from './pieces';
import { BUILD_RESTORE, checkRaw, cityLots, entryOf } from './raw-files';
import { readRollRuns } from './roll-runs';
import { readRows, writeRows } from './store';

const ROLL = 'datasf-assessor-roll';
const PIECES = 'building-solids/pieces.parquet';
const BUILDINGS = 'building-solids/buildings.parquet';
const ROOFS = 'building-boxes/roofs.parquet';
/** The tree of the code that runs, whatever folder the data is in. */
const CODE_ROOT = resolve(import.meta.dirname, '../..');
/** The modules whose code decides what a run on the roll, and a piece's measures, are. */
const ROLLS_CODE = 'reference/sizes/roll-runs.ts';
const SHAPES_CODE = 'reference/sizes/pieces.ts';
/** How many of the pieces taken as they are committed are measured again. */
const CHECKED_AGAIN = 300;
const RUN_HINT = 'run npx tsx reference/cli.ts sizes lots';

interface SourceFiles {
  id: string;
  files: { name: string; sha256: string }[];
}

/** reference/data/sizes/extract.json */
interface ExtractManifest {
  form: 1;
  /** The files of the build's lock it was made from. */
  sources: SourceFiles[];
  /** The lots step's key, which holds the City's lot file, and the history's lots by their hash. */
  lots: { key: string; wanted: string };
  /** `code`: the hash of the code that made them (keptCodeHash). */
  rolls: { code: string; lots: number; runs: number; files: FileEntry[] };
  shapes: { code: string; lots: number; pieces: number; files: FileEntry[] };
}

const sizesDir = (dataDir: string): string => join(dataDir, 'sizes');
const manifestPath = (dataDir: string): string => join(sizesDir(dataDir), 'extract.json');

function readManifest(dataDir: string): ExtractManifest {
  const m = readJson<ExtractManifest>(manifestPath(dataDir));
  if (!m) throw new CannotRun(`${manifestPath(dataDir)}: missing; ${RUN_HINT}`);
  return m;
}

/** The files the extract is made from: every page of the rolls, and those named of the others. */
function filesRead(lock: Lock): Record<'roll' | 'solids' | 'boxes', LockEntry> {
  const only = (source: string, names: string[]): LockEntry => {
    const entry = entryOf(lock, source);
    const files = names.map((name) => {
      const file = entry.files.find((f) => f.name === name);
      if (!file) throw new CannotRun(`${source}: no ${name} in the build lock`);
      return file;
    });
    return { ...entry, files };
  };
  return {
    roll: entryOf(lock, ROLL),
    solids: only('building-solids', [PIECES, BUILDINGS]),
    boxes: only('building-boxes', [ROOFS])
  };
}

const sourcesOf = (read: Record<string, LockEntry>): SourceFiles[] =>
  Object.values(read).map(({ id, files }) => ({
    id,
    files: files.map(({ name, sha256 }) => ({ name, sha256 }))
  }));

/** Today's lots of every permit of the history, in order: the history gives them so. */
function lotsOfHistory(dataDir: string): string[] {
  const lots = new Set<string>();
  const { files } = readThingsManifest(dataDir);
  for (const { values } of readBuckets(join(thingsDir(dataDir), 'things'), files.things)) {
    if (values.kind === 'planning-case') continue;
    for (const lot of (values.lots ?? '').split(',')) if (lot !== '') lots.add(lot);
  }
  return [...lots].sort(cmp);
}

const lotsState = (dataDir: string, wanted: string[]): ExtractManifest['lots'] => ({
  key: readLotsManifest(dataDir).key,
  wanted: createHash('sha256').update(wanted.join('\n')).digest('hex')
});

/**
 * What has moved on since the extract was made: files of the build's lock by name, and the
 * folders of the history (when it names other lots) and of the lots step.
 */
export function extractBehind(repoRoot: string, dataDir: string): string[] {
  const hashes = (sources: SourceFiles[]): Map<string, string> =>
    new Map(sources.flatMap((s) => s.files.map((f) => [f.name, f.sha256])));
  const made = readManifest(dataDir);
  const was = hashes(made.sources);
  const now = hashes(sourcesOf(filesRead(readLock(join(repoRoot, BUILD_LOCK_PATH)))));
  const files = [...new Set([...was.keys(), ...now.keys()])].filter(
    (name) => was.get(name) !== now.get(name)
  );
  const lots = lotsState(dataDir, lotsOfHistory(dataDir));
  if (lots.wanted !== made.lots.wanted) files.push(`${DATA_DIR}/${HISTORY_DIR}/things`);
  if (lots.key !== made.lots.key) files.push(`${DATA_DIR}/lots`);
  return files.sort(cmp);
}

const listOf = <T extends { lot: string }>(rows: T[]): Map<string, T[]> => {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const held = out.get(row.lot);
    if (held) held.push(row);
    else out.set(row.lot, [row]);
  }
  return out;
};

/** By lot, in order of years. */
export function readRolls(dataDir: string): Map<string, RollRun[]> {
  const { files } = readManifest(dataDir).rolls;
  return listOf(readRows(join(sizesDir(dataDir), 'rolls'), files, rollRunSchema));
}

/**
 * By lot. A building on several lots has a piece on each: its cut to the lot, or, where lots share
 * one outline, the whole building again (`sameAs`). To add up several lots, take `eachOnce`.
 */
export function readShapes(dataDir: string): Map<string, ShapePiece[]> {
  const { files } = readManifest(dataDir).shapes;
  return listOf(readRows(join(sizesDir(dataDir), 'shapes'), files, shapePieceSchema));
}

/** The pieces with a building that is whole on several of their lots taken once. */
export function eachOnce(pieces: ShapePiece[]): ShapePiece[] {
  const seen = new Set<string>();
  return pieces.filter((p) => {
    const mesh = `${p.building}:${p.sameAs ?? p.lot}`;
    if (seen.has(mesh)) return false;
    seen.add(mesh);
    return true;
  });
}

/**
 * The run a year lies in. A year in which the roll does not list the lot lies in one when the lot
 * is the same on both sides of it, else in none: null.
 */
export function rollAt(runs: RollRun[], year: number): RollRun | null {
  return runs.find((r) => r.first <= year && year <= r.last) ?? null;
}

/** The rows of a committed part; null where a file of it is missing or not as `extract.json` says. */
function rowsIn<T>(read: (dataDir: string) => Map<string, T[]>, dataDir: string): T[] | null {
  try {
    return [...read(dataDir).values()].flat();
  } catch (e) {
    if (e instanceof CannotRun) return null;
    throw e;
  }
}

/** Why the roll is to be read again, or null where the committed runs are what it gives. */
function rollMoved(
  before: ExtractManifest | null,
  now: Pick<ExtractManifest, 'sources' | 'lots'> & { code: string },
  dataDir: string
): string | null {
  if (!before) return 'there were none';
  const rollIn = (sources: SourceFiles[]) => sources.filter((s) => s.id === ROLL);
  if (canonicalJson(rollIn(before.sources)) !== canonicalJson(rollIn(now.sources)))
    return 'the roll changed';
  if (canonicalJson(before.lots) !== canonicalJson(now.lots)) return 'the lots changed';
  if (before.rolls.code !== now.code) return 'its code changed';
  return rowsIn(readRolls, dataDir) === null ? 'its files are damaged' : null;
}

/**
 * The file that the committed shapes were made from, by its hash in the raw cache: null where it
 * is not there as it was, or other code measured them.
 */
async function piecesBefore(
  before: ExtractManifest,
  o: { code: string; solids: LockEntry; rawDir: string }
): Promise<string | null> {
  if (before.shapes.code !== o.code) return null;
  const was = before.sources.flatMap((s) => s.files).find((f) => f.name === PIECES);
  if (!was) return null;
  const file = { ...o.solids.files[0], ...was };
  const problems = await verifyRaw({ sources: [{ ...o.solids, files: [file] }] }, o.rawDir);
  return problems.length > 0 ? null : rawPath(o.rawDir, file);
}

/**
 * `sizes lots`: makes the extract from the raw files, and only what moved since the committed one
 * was made, or has a damaged file; `--force` makes all of it. CannotRun (exit 2) when a file it
 * reads is missing.
 */
export async function lotsCommand(
  args: string[],
  at: { repoRoot: string; dataDir: string }
): Promise<number> {
  const force = args.length === 1 && args[0] === '--force';
  if (args.length > 0 && !force)
    throw new CannotRun('usage: npx tsx reference/cli.ts sizes lots [--force]');
  const code = {
    rolls: keptCodeHash(CODE_ROOT, [ROLLS_CODE]),
    shapes: keptCodeHash(CODE_ROOT, [SHAPES_CODE])
  };
  const { repoRoot, dataDir } = at;
  const rawDir = sharedCache().raw;
  const lock = readLock(join(repoRoot, BUILD_LOCK_PATH));
  const { roll, solids, boxes } = filesRead(lock);
  const sources = sourcesOf({ roll, solids, boxes });
  const wanted = lotsOfHistory(dataDir);
  const lots = lotsState(dataDir, wanted);
  const before = readJson<ExtractManifest>(manifestPath(dataDir));
  const moved = force ? '--force' : rollMoved(before, { sources, lots, code: code.rolls }, dataDir);
  await checkRaw(moved === null ? [solids, boxes] : [roll, solids, boxes], rawDir, BUILD_RESTORE);

  const runs =
    moved === null
      ? null
      : await readRollRuns(roll, rawDir, await cityLots(lock, rawDir), new Set(wanted));
  const [pieces, buildings] = solids.files.map((f) => rawPath(rawDir, f));
  const older =
    force || !before ? null : await piecesBefore(before, { code: code.shapes, solids, rawDir });
  const committed = older === null ? null : rowsIn(readShapes, dataDir);
  const { shapes, measured, kept, checked } = await readPieces({
    pieces,
    buildings,
    roofs: rawPath(rawDir, boxes.files[0]),
    before: older !== null && committed ? { pieces: older, shapes: committed } : null,
    sample: CHECKED_AGAIN
  });
  const why = older !== null && committed === null ? ' (their files are damaged)' : '';
  console.log(`pieces: ${kept} kept, ${measured} measured, ${checked} checked again${why}`);
  console.log(moved === null ? 'rolls: kept' : `rolls: read (${moved})`);

  // A part made whole writes every file again, a listed one too: it may be damaged.
  const write = <T>(
    folder: 'rolls' | 'shapes',
    found: T[],
    idOf: (row: T) => string,
    sound: FileEntry[] = []
  ): FileEntry[] => writeRows(join(sizesDir(dataDir), folder), found, idOf, sound);
  const count = (found: { lot: string }[]): number => new Set(found.map((r) => r.lot)).size;
  const manifest: ExtractManifest = {
    form: 1,
    sources,
    lots,
    rolls:
      runs === null
        ? before!.rolls
        : {
            code: code.rolls,
            lots: count(runs),
            runs: runs.length,
            files: write('rolls', runs, (r) => `${r.lot}:${r.first}`)
          },
    shapes: {
      code: code.shapes,
      lots: count(shapes),
      pieces: shapes.length,
      files: write(
        'shapes',
        shapes,
        (p) => `${p.lot}:${p.building}`,
        committed ? before!.shapes.files : []
      )
    }
  };
  writeJson(manifestPath(dataDir), manifest);
  console.log(`lots with rolls ${manifest.rolls.lots}, runs ${manifest.rolls.runs}`);
  console.log(`lots with shapes ${manifest.shapes.lots}, pieces ${manifest.shapes.pieces}`);
  return 0;
}
