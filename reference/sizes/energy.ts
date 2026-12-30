/**
 * The City's yearly energy reports (DataSF 96ck-qcfe): a cross-check of the sizes, never a source
 * of one. A report's floor is the whole property's, outside walls, without parking.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { rawPath, readLock, verifyRaw, writeLock, type LockEntry } from '../../pipeline/lib/lock';
import { CannotRun } from '../lib/cannot-run';
import { BUILD_LOCK_PATH, parseCatalogue } from '../lib/catalogue';
import { fetchSocrata } from '../lib/fetch';
import { nodeFetcher, type Fetcher } from '../lib/http';
import { readJson, writeJson } from '../lib/store';
import { readLotRows, readOutlines } from '../lots/file';
import { LOT_SOURCES } from '../lots/key';
import { lotFile, mapLot, type LotFile } from '../lots/map';
import type { Amount } from './form';

export const SIZES_SOURCES_PATH = 'reference/sizes/sources.json';
export const SIZES_LOCK_PATH = 'reference/sizes/sources.lock.json';
const SOURCE = 'datasf-energy-reports';
/** A report this many times a size, or this share of it, is far from it. */
const FAR = 3;

export interface EnergyFloor {
  lot: string;
  squareFeet: number;
  yearBuilt: number | null;
  type: string;
}

export interface EnergyRow {
  parcel_number?: string;
  benchmark_year?: string;
  floor_area?: string;
  property_type?: string;
  year_built?: string;
}

export interface EnergyData {
  /** Rows read: a building has one a year. */
  rows: number;
  /** Rows with no floor area. */
  skipped: number;
  /** Buildings read, one for each parcel field. */
  reports: number;
  /** Parcels the City's lot file does not hold; kept under the number as read. */
  unmatched: number;
  lots: Record<string, Omit<EnergyFloor, 'lot'>[]>;
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Each building's latest floor, on each of its lots once. A parcel is written `block/lot`, with
 * `-A`, `-B` and so on for a further building of the same parcel.
 */
export function energyOf(rows: EnergyRow[], file: LotFile): EnergyData {
  const latest = new Map<string, EnergyRow>();
  let skipped = 0;
  for (const r of rows) {
    const parcels = r.parcel_number?.trim().toUpperCase() ?? '';
    if (parcels === '' || !(Number(r.floor_area) > 0)) {
      skipped++;
      continue;
    }
    const held = latest.get(parcels);
    if (!held || (r.benchmark_year ?? '') > (held.benchmark_year ?? '')) latest.set(parcels, r);
  }
  const lots: EnergyData['lots'] = {};
  const unmatched = new Set<string>();
  for (const [parcels, r] of [...latest].sort(([a], [b]) => order(a, b))) {
    const own = new Set<string>();
    for (const parcel of parcels.split(/[,;&\s]+/).filter(Boolean)) {
      const m = mapLot(parcel.replace(/-[A-Z]$/, '').replace('/', ''), file);
      if (m.how === 'unmatched') unmatched.add(m.current);
      own.add(m.current);
    }
    const year = r.year_built ?? '';
    for (const lot of own) {
      (lots[lot] ??= []).push({
        squareFeet: Number(r.floor_area),
        yearBuilt: /^\d{4}$/.test(year) ? Number(year) : null,
        type: r.property_type ?? ''
      });
    }
  }
  return { rows: rows.length, skipped, reports: latest.size, unmatched: unmatched.size, lots };
}

const energyFile = (data: string): string => join(data, 'sizes', 'energy.json');

/** `dataDir` is reference/data. The floors by today's lot. */
export function readEnergy(data: string): Map<string, EnergyFloor[]> {
  const path = energyFile(data);
  const json = readJson<EnergyData>(path);
  if (!json) {
    throw new CannotRun(`${path}: missing; make it with npx tsx reference/cli.ts sizes fetch`);
  }
  return new Map(
    Object.entries(json.lots).map(([lot, floors]) => [lot, floors.map((f) => ({ lot, ...f }))])
  );
}

/**
 * Whether the reports are far from a size: outside a third to three times it, once the measured
 * lean (the reports' floor over Planning's) is taken off. A lot may report one building or several,
 * so it is far only when no one report and not their sum is within that. No report is not far.
 */
export function energyFar(size: Amount, floors: EnergyFloor[], lean: number): boolean {
  if (floors.length === 0) return false;
  const sum = floors.reduce((n, f) => n + f.squareFeet, 0);
  return [...floors.map((f) => f.squareFeet), sum].every((reported) => {
    const times = reported / lean / size.squareFeet;
    return times > FAR || times < 1 / FAR;
  });
}

/** The City's lot file, from the raw cache, checked against the build's lock. */
async function cityLots(repoRoot: string, rawDir: string): Promise<LotFile> {
  const lock = readLock(join(repoRoot, BUILD_LOCK_PATH));
  const [rows, outlines] = Object.values(LOT_SOURCES).map((id) => {
    const entry = lock.sources.find((s) => s.id === id);
    if (!entry) throw new CannotRun(`${id}: not in the build lock; run npm run pipeline -- fetch`);
    return entry;
  });
  const problems = await verifyRaw({ sources: [rows, outlines] }, rawDir);
  if (problems.length > 0) {
    throw new CannotRun(
      `cannot read the City's lot file:\n${problems.map((p) => `  ${p}`).join('\n')}\n` +
        '  run npm run pipeline -- fetch --restore'
    );
  }
  return lotFile(await readLotRows(rows, rawDir), readOutlines(outlines, rawDir).outlines);
}

export interface FetchEnergyOptions {
  repoRoot: string;
  dataDir: string;
  rawDir: string;
  http: Fetcher;
  lots?: () => Promise<LotFile>;
  out: (l: string) => void;
  err: (l: string) => void;
}

/** The locked entry, fetched first when the lock lacks it; null when that fetch fails. */
async function locked(o: FetchEnergyOptions): Promise<LockEntry | null> {
  const lockPath = join(o.repoRoot, SIZES_LOCK_PATH);
  const lock = existsSync(lockPath) ? readLock(lockPath) : { sources: [] };
  const held = lock.sources.find((s) => s.id === SOURCE);
  if (held) {
    if (!held.files.every((f) => existsSync(rawPath(o.rawDir, f)))) {
      throw new CannotRun(`${SOURCE}: not in the raw cache; run npx tsx reference/cli.ts restore`);
    }
    o.out(`${SOURCE}: cached`);
    return held;
  }
  const spec = parseCatalogue(readJson<unknown>(join(o.repoRoot, SIZES_SOURCES_PATH)), {
    sources: []
  }).sources.find((s) => s.id === SOURCE);
  if (!spec) throw new CannotRun(`${SIZES_SOURCES_PATH}: no source ${SOURCE}`);
  try {
    const fresh = await fetchSocrata(spec, o.rawDir, o.http);
    writeLock(lockPath, { sources: [...lock.sources, fresh] });
    o.out(`${SOURCE}: fetched`);
    return fresh;
  } catch (e) {
    o.err(`${SOURCE}: ${e instanceof Error ? e.message : String(e)}`);
    return null;
  }
}

/** `sizes fetch`: 0 ran, 1 the fetch failed; CannotRun when a file it needs is not here. */
export async function fetchEnergy(o: FetchEnergyOptions): Promise<number> {
  const entry = await locked(o);
  if (!entry) return 1;
  const rows = entry.files.flatMap(
    (f) => JSON.parse(readFileSync(rawPath(o.rawDir, f), 'utf8')) as EnergyRow[]
  );
  const file = await (o.lots ?? (() => cityLots(o.repoRoot, o.rawDir)))();
  const data = energyOf(rows, file);
  writeJson(energyFile(o.dataDir), data);
  o.out(
    `${data.reports} buildings on ${Object.keys(data.lots).length} lots, from ${data.rows} rows; ` +
      `${data.skipped} rows with no floor area, ${data.unmatched} parcels not matched`
  );
  return 0;
}

/** `sizes fetch` as the command line runs it. */
export function energyCommand(
  args: string[],
  at: { repoRoot: string; dataDir: string }
): Promise<number> {
  if (args.length > 0) throw new CannotRun('sizes fetch takes nothing');
  return fetchEnergy({
    repoRoot: at.repoRoot,
    dataDir: at.dataDir,
    rawDir: sharedCache().raw,
    http: nodeFetcher,
    out: (l) => console.log(l),
    err: (l) => console.error(l)
  });
}
