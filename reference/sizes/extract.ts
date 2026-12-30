/**
 * The tax rolls and the building shapes by today's lot: `sizes lots` reads the build's raw files
 * into a small committed extract, and every later step reads that.
 */
import { DuckDBInstance } from '@duckdb/node-api';
import { join } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import {
  canonicalJson,
  rawPath,
  readLock,
  verifyRaw,
  type Lock,
  type LockEntry
} from '../../pipeline/lib/lock';
import { readThingsManifest, thingsDir } from '../history/store';
import { BUILD_LOCK_PATH } from '../lib/catalogue';
import { CannotRun } from '../lib/cannot-run';
import { csvCannotRun, streamCsv } from '../lib/csv';
import { readBuckets, readJson, writeJson, type FileEntry } from '../lib/store';
import { readLotRows, readOutlines } from '../lots/file';
import { LOT_SOURCES } from '../lots/key';
import { lotFile, mapLot } from '../lots/map';
import { rollRunSchema, shapePieceSchema, type RollRun, type ShapePiece } from './form';
import { boxesVolume, meshVolume } from './mesh-volume';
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

const entryOf = (lock: Lock, id: string): LockEntry | undefined =>
  lock.sources.find((s) => s.id === id);

/** The files the extract is made from: every page of the rolls, the pieces and the roofs. */
function filesRead(lock: Lock): SourceFiles[] {
  const named = ({ source, name }: { source: string; name: string }): SourceFiles => ({
    id: source,
    files: (entryOf(lock, source)?.files ?? []).filter((f) => f.name === name)
  });
  const roll = { id: ROLL, files: entryOf(lock, ROLL)?.files ?? [] };
  return [roll, named(PIECES), named(ROOFS)].map(({ id, files }) => ({
    id,
    files: files.map(({ name, sha256 }) => ({ name, sha256 }))
  }));
}

/** Files of the build's lock that differ from those the extract was made from. */
export function extractBehind(repoRoot: string, dataDir: string): string[] {
  const hashes = (sources: SourceFiles[]): Map<string, string> =>
    new Map(sources.flatMap((s) => s.files.map((f) => [f.name, f.sha256])));
  const made = hashes(readManifest(dataDir).sources);
  const now = hashes(filesRead(readLock(join(repoRoot, BUILD_LOCK_PATH))));
  return [...new Set([...made.keys(), ...now.keys()])]
    .filter((name) => made.get(name) !== now.get(name))
    .sort(cmp);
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

/** By lot; a building on several lots has a piece on each. */
export function readShapes(dataDir: string): Map<string, ShapePiece[]> {
  const { files } = readManifest(dataDir).shapes;
  return listOf(readRows(join(sizesDir(dataDir), 'shapes'), files, shapePieceSchema));
}

/** The run a year lies in; null when the roll of that year does not list the lot. */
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
type LotYear = Omit<RollRun, 'lot' | 'first' | 'last'>;
/** A lot on each year's roll, its parcels summed. */
export type LotYears = Map<number, LotYear>;

export function addRollRow(lot: LotYears, year: number, row: RollRow): void {
  let held = lot.get(year);
  if (!held) {
    held = { floor: 0, built: 0, builtFirst: 0, stories: 0, homes: 0, parcels: 0, useCodes: {} };
    lot.set(year, held);
  }
  held.parcels++;
  held.floor += row.floor;
  held.homes += row.homes;
  held.stories = Math.max(held.stories, row.stories);
  held.useCodes[row.useCode] = (held.useCodes[row.useCode] ?? 0) + row.floor;
  if (row.floor === 0 || row.built === 0) return;
  held.built = Math.max(held.built, row.built);
  held.builtFirst = held.builtFirst === 0 ? row.built : Math.min(held.builtFirst, row.built);
}

/**
 * A lot's years as runs of the same roll. A year that lists fewer parcels than the years on both
 * sides is a short list, not floor taken away, and stays in the run before it; but not where the
 * year built has changed, since there the old building went and another came.
 */
export function runsOf(lot: string, years: LotYears): RollRun[] {
  const listed = [...years].sort((a, b) => a[0] - b[0]);
  const short = (i: number): boolean => {
    const [before, now, after] = [listed[i - 1]?.[1], listed[i][1], listed[i + 1]?.[1]];
    if (!before || !after) return false;
    const fewer = now.parcels < before.parcels && now.parcels < after.parcels;
    return fewer && before.built === after.built;
  };
  const out: RollRun[] = [];
  let state = '';
  listed.forEach(([year, held], i) => {
    const same = canonicalJson(held);
    if (out.length > 0 && (same === state || short(i))) {
      out[out.length - 1].last = year;
      return;
    }
    state = same;
    out.push({ lot, first: year, last: year, ...held });
  });
  return out;
}

/** Today's lots of every permit of the history: the history gives them so. */
function lotsOfHistory(dataDir: string): Set<string> {
  const lots = new Set<string>();
  const { files } = readThingsManifest(dataDir);
  for (const { values } of readBuckets(join(thingsDir(dataDir), 'things'), files.things)) {
    if (values.kind === 'planning-case') continue;
    for (const lot of (values.lots ?? '').split(',')) if (lot !== '') lots.add(lot);
  }
  return lots;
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
  o: { roll: LockEntry; rows: LockEntry; outlines: LockEntry; rawDir: string },
  lots: ReadonlySet<string>
): Promise<RollRun[]> {
  const parcels = lotFile(
    await readLotRows(o.rows, o.rawDir),
    readOutlines(o.outlines, o.rawDir).outlines
  );
  const currentOf = new Map<string, string>();
  const years = new Map<string, LotYears>();
  for (const f of o.roll.files) {
    let at: number[] = [];
    await streamCsv(rawPath(o.rawDir, f), (fields, i) => {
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
      addRollRow(held, Number(year), {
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
  fallback: string | null;
  open_edges: number;
  centre_y: number;
  boxes: { base_m: number | null }[];
  vertices: Uint8Array;
  indices: Uint8Array;
  new_building: boolean;
}
const PIECE_COLUMNS =
  'parcel_id, bid, fallback, open_edges, centre_y, boxes, vertices, indices, ' +
  'bid IN (SELECT bid FROM read_parquet($roofs) WHERE fallback = $flown) AS new_building';

const tenth = (n: number): number => Math.round(n * 10) / 10;

function shapeOf(row: PieceRow): ShapePiece {
  const mesh = { vertices: row.vertices, indices: row.indices, centreY: row.centre_y };
  const asBoxes = row.fallback !== null || row.open_edges > 0;
  const { volume, footprint, top } = asBoxes ? boxesVolume(mesh, row.boxes) : meshVolume(mesh);
  return {
    lot: row.parcel_id,
    building: row.bid,
    volume: tenth(volume),
    footprint: tenth(footprint),
    top: tenth(top),
    afterFlight: row.new_building
  };
}

/** Every building's piece on every lot; one on no lot is left out. */
async function readPieces(pieces: string, roofs: string): Promise<ShapePiece[]> {
  const db = await DuckDBInstance.create();
  const conn = await db.connect();
  try {
    const found = await conn.stream(
      `SELECT ${PIECE_COLUMNS} FROM read_parquet($pieces) WHERE parcel_id IS NOT NULL`,
      { pieces, roofs, flown: 'new_building' }
    );
    const out: ShapePiece[] = [];
    for await (const rows of found.yieldRowObjectJs())
      for (const row of rows) out.push(shapeOf(row as unknown as PieceRow));
    return out;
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
  const sources = filesRead(lock);
  /** The entry with the files that are read alone. */
  const entry = (id: string): LockEntry => {
    const locked = entryOf(lock, id);
    const read = sources.find((s) => s.id === id)?.files.map((f) => f.name);
    const files = locked?.files.filter((f) => !read || read.includes(f.name)) ?? [];
    if (!locked || files.length === 0)
      throw new CannotRun(`${id}: not in the build lock; run npm run pipeline -- fetch`);
    return { ...locked, files };
  };
  const roll = entry(ROLL);
  const rows = entry(LOT_SOURCES.rows);
  const outlines = entry(LOT_SOURCES.outlines);
  const pieces = entry(PIECES.source);
  const roofs = entry(ROOFS.source);
  const problems = await verifyRaw({ sources: [roll, rows, outlines, pieces, roofs] }, rawDir);
  if (problems.length > 0) {
    const lines = problems.map((p) => `  ${p}`).join('\n');
    throw new CannotRun(
      `cannot read the rolls and the shapes:\n${lines}\n  run npm run pipeline -- fetch --restore`
    );
  }

  const runs = await readRollRuns({ roll, rows, outlines, rawDir }, lotsOfHistory(dataDir));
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
    sources,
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
