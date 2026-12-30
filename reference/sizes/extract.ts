/**
 * The tax rolls and the building shapes by today's lot: `sizes lots` reads the build's raw files
 * into a small committed extract, and every later step reads that.
 */
import { DuckDBInstance } from '@duckdb/node-api';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import {
  canonicalJson,
  rawPath,
  readLock,
  type Lock,
  type LockEntry
} from '../../pipeline/lib/lock';
import { HISTORY_DIR, readThingsManifest, thingsDir } from '../history/store';
import { BUILD_LOCK_PATH } from '../lib/catalogue';
import { CannotRun } from '../lib/cannot-run';
import { csvCannotRun, streamCsv } from '../lib/csv';
import { DATA_DIR, readBuckets, readJson, writeJson, type FileEntry } from '../lib/store';
import { mapLot, type LotFile } from '../lots/map';
import { readLotsManifest } from '../lots/run';
import { rollRunSchema, shapePieceSchema, type RollRun, type ShapePiece } from './form';
import { meshVolume } from './mesh-volume';
import { BUILD_RESTORE, checkRaw, cityLots, entryOf } from './raw-files';
import { readRows, writeRows } from './store';

const ROLL = 'datasf-assessor-roll';
const PIECES = { source: 'building-solids', name: 'building-solids/pieces.parquet' };
const ROOFS = { source: 'building-boxes', name: 'building-boxes/roofs.parquet' };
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
  rolls: { lots: number; runs: number; files: FileEntry[] };
  shapes: { lots: number; pieces: number; files: FileEntry[] };
}

const sizesDir = (dataDir: string): string => join(dataDir, 'sizes');
const manifestPath = (dataDir: string): string => join(sizesDir(dataDir), 'extract.json');
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function readManifest(dataDir: string): ExtractManifest {
  const m = readJson<ExtractManifest>(manifestPath(dataDir));
  if (!m) throw new CannotRun(`${manifestPath(dataDir)}: missing; ${RUN_HINT}`);
  return m;
}

/** The files the extract is made from: every page of the rolls, the pieces and the roofs. */
function filesRead(lock: Lock): Record<'roll' | 'pieces' | 'roofs', LockEntry> {
  const alone = ({ source, name }: { source: string; name: string }): LockEntry => {
    const entry = entryOf(lock, source);
    const files = entry.files.filter((f) => f.name === name);
    if (files.length === 0) throw new CannotRun(`${source}: no ${name} in the build lock`);
    return { ...entry, files };
  };
  return { roll: entryOf(lock, ROLL), pieces: alone(PIECES), roofs: alone(ROOFS) };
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

/** One parcel on one year's roll. */
export interface RollRow {
  floor: number;
  built: number;
  stories: number;
  homes: number;
  useCode: string;
}
/** A lot's parcels, by id, on each year's roll. */
export type LotYears = Map<number, Map<string, RollRow>>;
type LotYear = Omit<RollRun, 'lot' | 'first' | 'last'>;

const floorOf = (rows: [string, RollRow][]): number =>
  rows.reduce((sum, [, r]) => sum + r.floor, 0);

/**
 * The rows of each year, each floor once. In the year a lot is split or merged the roll lists the
 * old parcel for the last time and the new ones for the first, both with the building's floor, or
 * the new ones with a part of it so far: of the two, the one that lists more floor is kept. A split
 * in the roll's last year is not seen, since no later year shows which parcels stay.
 */
function rowsOnce(years: LotYears): [year: number, rows: RollRow[]][] {
  const listed = [...years].sort((a, b) => a[0] - b[0]);
  const first = new Map<string, number>();
  const last = new Map<string, number>();
  for (const [year, parcels] of listed)
    for (const id of parcels.keys()) {
      if (!first.has(id)) first.set(id, year);
      last.set(id, year);
    }
  return listed.map(([year, parcels]) => {
    const rows = [...parcels];
    const comes = rows.filter(([id]) => first.get(id) === year && last.get(id)! > year);
    const goes = rows.filter(([id]) => first.get(id)! < year && last.get(id) === year);
    const twice = comes.length > 0 && goes.length > 0;
    const less = new Set(!twice ? [] : floorOf(comes) < floorOf(goes) ? comes : goes);
    return [year, rows.filter((row) => !less.has(row)).map(([, row]) => row)];
  });
}

function sumOf(rows: RollRow[]): LotYear {
  const years = rows.filter((r) => r.floor > 0 && r.built > 0).map((r) => r.built);
  const useCodes: Record<string, number> = {};
  for (const r of rows) useCodes[r.useCode] = (useCodes[r.useCode] ?? 0) + r.floor;
  return {
    floor: rows.reduce((sum, r) => sum + r.floor, 0),
    built: Math.max(0, ...years),
    builtFirst: years.length > 0 ? Math.min(...years) : 0,
    stories: Math.max(...rows.map((r) => r.stories)),
    homes: rows.reduce((sum, r) => sum + r.homes, 0),
    parcels: rows.length,
    useCodes
  };
}

/**
 * Whether a year is a gap in the roll and not floor taken away: it lists fewer parcels than the
 * years on both sides, or leaves the floor blank. Not where the year built has changed, since
 * there the old building went and another came.
 */
function isGap(before: LotYear | undefined, now: LotYear, after: LotYear | undefined): boolean {
  if (!before || !after || before.built !== after.built) return false;
  const fewer = now.parcels < before.parcels && now.parcels < after.parcels;
  const blank = now.floor === 0 && before.floor > 0 && after.floor > 0;
  return fewer || (blank && now.parcels >= before.parcels);
}

/** A lot's years as runs of the same roll; a gap stays in the run before it. */
export function runsOf(lot: string, years: LotYears): RollRun[] {
  const listed = rowsOnce(years).map(([year, rows]) => ({ year, sum: sumOf(rows) }));
  const out: RollRun[] = [];
  let state = '';
  listed.forEach(({ year, sum }, i) => {
    const same = canonicalJson(sum);
    if (out.length > 0 && (same === state || isGap(listed[i - 1]?.sum, sum, listed[i + 1]?.sum))) {
      out[out.length - 1].last = year;
      return;
    }
    state = same;
    out.push({ lot, first: year, last: year, ...sum });
  });
  return out;
}

const ROLL_COLUMNS = [
  'closed_roll_year',
  'parcel_number',
  'use_code',
  'year_property_built',
  'number_of_stories',
  'number_of_units',
  'property_area'
];

/** The runs of the lots named, each parcel on today's lot as the history's own lots are mapped. */
async function readRollRuns(
  roll: LockEntry,
  rawDir: string,
  parcels: LotFile,
  lots: ReadonlySet<string>
): Promise<RollRun[]> {
  const currentOf = new Map<string, string>();
  const years = new Map<string, LotYears>();
  for (const f of roll.files) {
    let at: number[] = [];
    await streamCsv(rawPath(rawDir, f), (fields, i) => {
      if (i === 0) {
        at = ROLL_COLUMNS.map((c) => fields.indexOf(c));
        if (at.includes(-1)) throw new CannotRun(`${ROLL}: ${f.name} lacks a column`);
        return;
      }
      const [year, parcel, useCode, built, stories, homes, floor] = at.map((k) => fields[k] ?? '');
      if (parcel === '') return;
      let lot = currentOf.get(parcel);
      if (lot === undefined) currentOf.set(parcel, (lot = mapLot(parcel, parcels).current));
      if (!lots.has(lot)) return;
      let held = years.get(lot);
      if (!held) years.set(lot, (held = new Map()));
      let listed = held.get(Number(year));
      if (!listed) held.set(Number(year), (listed = new Map()));
      listed.set(parcel, {
        floor: Number(floor),
        built: Number(built),
        stories: Number(stories),
        homes: Number(homes),
        useCode
      });
    }).catch(csvCannotRun(ROLL, f.name));
  }
  return [...years].flatMap(([lot, held]) => runsOf(lot, held));
}

interface PieceRow {
  parcel_id: string;
  bid: string;
  centre_y: number;
  vertices: Uint8Array;
  indices: Uint8Array;
  new_building: boolean;
}
const PIECE_COLUMNS =
  'parcel_id, bid, centre_y, vertices, indices, ' +
  'bid IN (SELECT bid FROM read_parquet($roofs) WHERE fallback = $flown) AS new_building';

const tenth = (n: number): number => Math.round(n * 10) / 10;

/** Every building's piece on every lot; one on no lot is left out. */
async function readPieces(pieces: string, roofs: string): Promise<ShapePiece[]> {
  const db = await DuckDBInstance.create();
  const conn = await db.connect();
  try {
    const found = await conn.stream(
      `SELECT ${PIECE_COLUMNS} FROM read_parquet($pieces) WHERE parcel_id IS NOT NULL`,
      { pieces, roofs, flown: 'new_building' }
    );
    const out: { piece: ShapePiece; mesh: string }[] = [];
    /** A building's mesh -> the first lot that holds it; not of a piece that draws nothing. */
    const holder = new Map<string, string>();
    for await (const rows of found.yieldRowObjectJs())
      for (const row of rows as unknown as PieceRow[]) {
        const { vertices, indices } = row;
        const { volume, footprint, top } = meshVolume({ vertices, indices, centreY: row.centre_y });
        const hash = createHash('sha256').update(row.bid).update(vertices).update(indices);
        const mesh = hash.digest('base64');
        const first = holder.get(mesh);
        if (vertices.length > 0 && (first === undefined || row.parcel_id < first))
          holder.set(mesh, row.parcel_id);
        const piece = {
          lot: row.parcel_id,
          building: row.bid,
          volume: tenth(volume),
          footprint: tenth(footprint),
          top: tenth(top),
          afterFlight: row.new_building
        };
        out.push({ piece, mesh });
      }
    return out.map(({ piece, mesh }) => {
      const first = holder.get(mesh) ?? piece.lot;
      return first === piece.lot ? piece : { ...piece, sameAs: first };
    });
  } finally {
    conn.closeSync();
    db.closeSync();
  }
}

/** `sizes lots`: reads the raw files, writes the extract. CannotRun (exit 2) when one is missing. */
export async function lotsCommand(
  args: string[],
  at: { repoRoot: string; dataDir: string }
): Promise<number> {
  if (args.length > 0) throw new CannotRun('usage: npx tsx reference/cli.ts sizes lots');
  const { repoRoot, dataDir } = at;
  const rawDir = sharedCache().raw;
  const lock = readLock(join(repoRoot, BUILD_LOCK_PATH));
  const { roll, pieces, roofs } = filesRead(lock);
  await checkRaw([roll, pieces, roofs], rawDir, BUILD_RESTORE);
  const wanted = lotsOfHistory(dataDir);

  const runs = await readRollRuns(roll, rawDir, await cityLots(lock, rawDir), new Set(wanted));
  const path = (e: LockEntry): string => rawPath(rawDir, e.files[0]);
  const shapes = await readPieces(path(pieces), path(roofs));

  const before = readJson<ExtractManifest>(manifestPath(dataDir));
  const write = <T>(
    folder: 'rolls' | 'shapes',
    found: T[],
    idOf: (row: T) => string
  ): FileEntry[] =>
    writeRows(join(sizesDir(dataDir), folder), found, idOf, before?.[folder].files ?? []);
  const count = (found: { lot: string }[]): number => new Set(found.map((r) => r.lot)).size;
  const manifest: ExtractManifest = {
    form: 1,
    sources: sourcesOf({ roll, pieces, roofs }),
    lots: lotsState(dataDir, wanted),
    rolls: {
      lots: count(runs),
      runs: runs.length,
      files: write('rolls', runs, (r) => `${r.lot}:${r.first}`)
    },
    shapes: {
      lots: count(shapes),
      pieces: shapes.length,
      files: write('shapes', shapes, (p) => `${p.lot}:${p.building}`)
    }
  };
  writeJson(manifestPath(dataDir), manifest);
  console.log(`lots with rolls ${manifest.rolls.lots}, runs ${manifest.rolls.runs}`);
  console.log(`lots with shapes ${manifest.shapes.lots}, pieces ${manifest.shapes.pieces}`);
  return 0;
}
