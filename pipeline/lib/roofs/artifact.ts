// The locked `building-roof-fits` artifact: fits.parquet and inputs.json, one row a roof-fit
// candidate, written by `npm run pipeline -- roofs` and read by `solids`. As for building-solids,
// the lock entry's upstreamVersion carries 12-hex prefixes of every recorded input, so the stale
// checks need only the locks.
import { createHash } from 'node:crypto';
import { ROOF_FITS } from '../../roof-fits-config.js';
import { canonicalJson, rawPath, type Lock, type LockEntry } from '../lock.js';
import { OUTLINES_ID, sourceHash } from '../outlines/artifact.js';
import { readRooferPin, rooferPlatform } from './roofer.js';

export const ROOF_FITS_ID = 'building-roof-fits';
export const ROOF_FITS_FILES = {
  fits: 'building-roof-fits/fits.parquet',
  inputs: 'building-roof-fits/inputs.json'
} as const;
/** Inputs a fit sits on (the main lock): a mismatch stops the solids step. */
export const ROOF_FITS_GATED = [OUTLINES_ID, 'building-boxes', 'overture-buildings'] as const;
/** The raster lock's entries the fits read: they only warn. */
export const ROOF_FITS_RASTER = ['usgs-lidar-sf', 'sf-irg-2023'] as const;
export const ROOF_FITS_RECORDED = [...ROOF_FITS_GATED, ...ROOF_FITS_RASTER] as const;
export const ROOF_FITS_LICENSE = 'ODbL-1.0';
export const ROOF_FITS_LABEL = 'Building roof fits (roofer on the USGS 3DEP LiDAR)';
export const ROOF_FITS_HOMEPAGE = 'https://github.com/3DBAG/roofer';

const SCHEMA = 'roof-fits/2';
const HINT = 'run npm run pipeline -- roofs';

/** Full sha256 hex of every recorded input; '' = absent. */
export interface RoofFitsInputs {
  schema: 2;
  code: string;
  config: string;
  /** The roofer archive's pinned sha256 for the platform that ran. */
  roofer: string;
  /** 1: only ROOF_SAMPLE_AREAS were fitted. */
  sample: 0 | 1;
  sources: Record<string, string>;
}

/** sha256(canonicalJson(ROOF_FITS)). */
export function roofFitsConfigHash(): string {
  return createHash('sha256').update(canonicalJson(ROOF_FITS)).digest('hex');
}

/** The pinned roofer archive's sha256 for this machine, '' on a platform with no pin. */
export function rooferPinSha256(): string {
  const platform = rooferPlatform();
  return platform ? readRooferPin().platforms[platform].sha256 : '';
}

const entryOf = (lock: Lock | null, id: string): LockEntry | undefined =>
  lock?.sources.find((s) => s.id === id);

export function roofFitsInputsOf(
  lock: Lock,
  rasterLock: Lock | null,
  o: { code: string; roofer: string; sample: boolean }
): RoofFitsInputs {
  const sources: Record<string, string> = {};
  for (const id of ROOF_FITS_GATED) sources[id] = sourceHash(lock, id);
  for (const id of ROOF_FITS_RASTER) sources[id] = sourceHash(rasterLock, id);
  return {
    schema: 2,
    code: o.code,
    config: roofFitsConfigHash(),
    roofer: o.roofer,
    sample: o.sample ? 1 : 0,
    sources
  };
}

const prefix = (h: string): string => (h === '' ? '-' : h.slice(0, 12));

/**
 * 'roof-fits/2 code=<12> config=<12> roofer=<12> sample=0|1 building-outlines=<12> …' in
 * ROOF_FITS_RECORDED order ('-' when absent).
 */
export function roofFitsUpstreamVersion(i: RoofFitsInputs): string {
  const parts = [
    `code=${prefix(i.code)}`,
    `config=${prefix(i.config)}`,
    `roofer=${prefix(i.roofer)}`,
    `sample=${i.sample}`
  ];
  for (const id of ROOF_FITS_RECORDED) parts.push(`${id}=${prefix(i.sources[id] ?? '')}`);
  return `${SCHEMA} ${parts.join(' ')}`;
}

export interface ParsedRoofFitsVersion {
  code: string;
  config: string;
  roofer: string;
  sample: boolean;
  /** An absent source is omitted. */
  sources: Record<string, string>;
}

/** The fields of roofFitsUpstreamVersion. Throws on another format. */
export function parseRoofFitsUpstreamVersion(s: string): ParsedRoofFitsVersion {
  const [schema, ...fields] = s.split(' ');
  if (schema !== SCHEMA) throw new Error(`${ROOF_FITS_ID} upstreamVersion is not ${SCHEMA}: ${s}`);
  const kv = new Map<string, string>();
  for (const f of fields) {
    const m = /^([a-z0-9-]+)=([0-9a-f]{12}|-)$/.exec(f) ?? /^(sample)=([01])$/.exec(f);
    if (!m) throw new Error(`${ROOF_FITS_ID} upstreamVersion has a bad field '${f}'`);
    kv.set(m[1], m[2]);
  }
  for (const k of ['code', 'config', 'roofer', 'sample', ...ROOF_FITS_RECORDED])
    if (!kv.has(k)) throw new Error(`${ROOF_FITS_ID} upstreamVersion lacks '${k}'`);
  const sources: Record<string, string> = {};
  for (const id of ROOF_FITS_RECORDED) if (kv.get(id) !== '-') sources[id] = kv.get(id)!;
  return {
    code: kv.get('code')!,
    config: kv.get('config')!,
    roofer: kv.get('roofer')!,
    sample: kv.get('sample') === '1',
    sources
  };
}

const recorded = (rec: { sources: Record<string, string> }, id: string): string =>
  rec.sources[id] ?? '-';

/**
 * null without a building-roof-fits entry or when every ROOF_FITS_GATED prefix matches the lock;
 * else one clause per differing gated source, joined by '; ' and ending `: run npm run pipeline
 * -- roofs`. Lock-only.
 */
export function roofFitsLockProblem(lock: Lock): string | null {
  const entry = entryOf(lock, ROOF_FITS_ID);
  if (!entry) return null;
  let rec: ParsedRoofFitsVersion;
  try {
    rec = parseRoofFitsUpstreamVersion(entry.upstreamVersion);
  } catch (e) {
    return `${(e as Error).message}: ${HINT}`;
  }
  const clauses: string[] = [];
  for (const id of ROOF_FITS_GATED) {
    const now = prefix(sourceHash(lock, id));
    if (recorded(rec, id) !== now)
      clauses.push(
        `${ROOF_FITS_ID} were derived from ${id} ${recorded(rec, id)}, the lock has ${now}`
      );
  }
  return clauses.length ? `${clauses.join('; ')}: ${HINT}` : null;
}

/**
 * One warning per differing code, config, roofer pin (when `also.roofer` is given) and raster
 * source (when `also.rasterLock` is given: the main lock does not hold them), each ending `: run
 * npm run pipeline -- roofs to refresh`. [] without an entry; a malformed one is
 * roofFitsLockProblem's to report.
 */
export function roofFitsStaleWarnings(
  lock: Lock,
  code: string,
  also: { rasterLock?: Lock | null; roofer?: string } = {}
): string[] {
  const entry = entryOf(lock, ROOF_FITS_ID);
  if (!entry) return [];
  let rec: ParsedRoofFitsVersion;
  try {
    rec = parseRoofFitsUpstreamVersion(entry.upstreamVersion);
  } catch {
    return [];
  }
  const tail = `: ${HINT} to refresh`;
  const out: string[] = [];
  if (also.rasterLock !== undefined)
    for (const id of ROOF_FITS_RASTER) {
      const is = prefix(sourceHash(also.rasterLock, id));
      if (recorded(rec, id) !== is)
        out.push(
          `${ROOF_FITS_ID} were derived from ${id} ${recorded(rec, id)}, the raster lock has ${is}${tail}`
        );
    }
  if (rec.code !== prefix(code))
    out.push(
      `${ROOF_FITS_ID} were derived from roof-fit code ${rec.code}, this tree has ${prefix(code)}${tail}`
    );
  const config = prefix(roofFitsConfigHash());
  if (rec.config !== config)
    out.push(
      `${ROOF_FITS_ID} were derived from ROOF_FITS config ${rec.config}, this tree has ${config}${tail}`
    );
  if (also.roofer !== undefined && rec.roofer !== prefix(also.roofer))
    out.push(
      `${ROOF_FITS_ID} were derived by roofer ${rec.roofer}, this machine pins ${prefix(also.roofer)}${tail}`
    );
  return out;
}

/** The artifact's fits.parquet path (see rawPath), or null without a building-roof-fits entry. */
export function roofFitsFileOf(lock: Lock, rawDir: string, byName: boolean): string | null {
  const entry = entryOf(lock, ROOF_FITS_ID);
  if (!entry) return null;
  const f = entry.files.find((x) => x.name === ROOF_FITS_FILES.fits);
  if (!f) throw new Error(`the ${ROOF_FITS_ID} lock entry lists no ${ROOF_FITS_FILES.fits}`);
  return rawPath(rawDir, f, byName);
}
