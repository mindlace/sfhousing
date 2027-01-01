// The locked `building-solids` artifact: buildings.parquet, pieces.parquet, fronts.parquet and
// inputs.json, the closed per-lot building meshes made from the building boxes and the houses'
// bodies with their carved fronts, written by `npm run pipeline --
// solids` and read by `build`. Like building-boxes, the lock entry's upstreamVersion carries
// 12-hex prefixes of every recorded input, so the stale checks need only the lock.
import { createHash } from 'node:crypto';
import { SOLIDS, TOWERS } from '../../solids-config.js';
import { canonicalJson, rawPath, type Lock, type LockEntry } from '../lock.js';
import { OUTLINES_ID, sourceHash } from '../outlines/artifact.js';

export const SOLIDS_ID = 'building-solids';
export const SOLIDS_FILES = {
  buildings: 'building-solids/buildings.parquet',
  pieces: 'building-solids/pieces.parquet',
  fronts: 'building-solids/fronts.parquet',
  inputs: 'building-solids/inputs.json'
} as const;
/** Inputs a solid sits on: a mismatch stops `build`. */
export const SOLIDS_GATED = [
  OUTLINES_ID,
  'building-boxes',
  'overture-buildings',
  'datasf-parcels',
  'protomaps-basemap',
  'building-roof-fits',
  'building-fronts',
  'ground-surface'
] as const;
/**
 * Held in the LiDAR lock: the towers' scores were measured on it, and the bodies behind the houses'
 * fronts are chosen by it.
 */
const LIDAR_SOURCE = 'usgs-lidar-sf';
/**
 * Every recorded source (the SQL through 50_clip.sql reads them, plus the boxes, plus the survey);
 * the rest only warn.
 */
export const SOLIDS_RECORDED = [
  ...SOLIDS_GATED,
  'overture-building-parts',
  'datasf-landuse-2023',
  'datasf-neighborhoods',
  LIDAR_SOURCE
] as const;
export const SOLIDS_LICENSE = 'ODbL-1.0';
export const SOLIDS_LABEL = 'Building solids (from the building boxes)';
export const SOLIDS_HOMEPAGE = 'https://www.usgs.gov/3d-elevation-program';

const SCHEMA = 'solids/5';
const HINT = 'run npm run pipeline -- solids';

/** Full sha256 hex of every recorded input; '' = the source is absent from the lock. */
export interface SolidsInputs {
  schema: 5;
  code: string;
  config: string;
  /** `shapesHash` (lib/towers/shapes-hash.ts) of the hand-made shapes. */
  shapes: string;
  sources: Record<string, string>;
}

/** sha256 of the canonical JSON of SOLIDS and TOWERS. */
export function solidsConfigHash(): string {
  return createHash('sha256')
    .update(canonicalJson({ solids: SOLIDS, towers: TOWERS }))
    .digest('hex');
}

const entryOf = (lock: Lock, id: string): LockEntry | undefined =>
  lock.sources.find((s) => s.id === id);

/** The inputs of a run on `lock`, the survey's hash from `lidarLock`; `shapes`: `shapesHash`. */
export function solidsInputsOf(
  lock: Lock,
  lidarLock: Lock | null,
  code: string,
  shapes: string
): SolidsInputs {
  const sources: Record<string, string> = {};
  for (const id of SOLIDS_RECORDED)
    sources[id] = sourceHash(id === LIDAR_SOURCE ? lidarLock : lock, id);
  return { schema: 5, code, config: solidsConfigHash(), shapes, sources };
}

const prefix = (h: string): string => (h === '' ? '-' : h.slice(0, 12));

/**
 * 'solids/5 code=<12> config=<12> shapes=<12> building-outlines=<12> …' in SOLIDS_RECORDED order
 * ('-' when absent).
 */
export function solidsUpstreamVersion(i: SolidsInputs): string {
  const parts = [`code=${prefix(i.code)}`, `config=${prefix(i.config)}`];
  parts.push(`shapes=${prefix(i.shapes)}`);
  for (const id of SOLIDS_RECORDED) parts.push(`${id}=${prefix(i.sources[id] ?? '')}`);
  return `${SCHEMA} ${parts.join(' ')}`;
}

/** The prefixes of solidsUpstreamVersion; an absent source is omitted. Throws on another format. */
export function parseSolidsUpstreamVersion(s: string): {
  code: string;
  config: string;
  shapes: string;
  sources: Record<string, string>;
} {
  const [schema, ...fields] = s.split(' ');
  if (schema !== SCHEMA) throw new Error(`${SOLIDS_ID} upstreamVersion is not ${SCHEMA}: ${s}`);
  const kv = new Map<string, string>();
  for (const f of fields) {
    const m = /^([a-z0-9-]+)=([0-9a-f]{12}|-)$/.exec(f);
    if (!m) throw new Error(`${SOLIDS_ID} upstreamVersion has a bad field '${f}'`);
    kv.set(m[1], m[2]);
  }
  for (const k of ['code', 'config', 'shapes', ...SOLIDS_RECORDED])
    if (!kv.has(k)) throw new Error(`${SOLIDS_ID} upstreamVersion lacks '${k}'`);
  const sources: Record<string, string> = {};
  for (const id of SOLIDS_RECORDED) {
    const hash = kv.get(id)!;
    if (hash !== '-') sources[id] = hash;
  }
  const [code, config, shapes] = ['code', 'config', 'shapes'].map((k) => kv.get(k)!);
  return { code, config, shapes, sources };
}

/** A recorded prefix, '-' for a source the artifact was derived without. */
const recorded = (rec: { sources: Record<string, string> }, id: string): string =>
  rec.sources[id] ?? '-';

/**
 * null without a building-solids entry or when every SOLIDS_GATED prefix matches the lock; else
 * one clause per differing gated source, joined by '; ' and ending `: run npm run pipeline --
 * solids`. Lock-only: needs no raw files.
 */
export function solidsLockProblem(lock: Lock): string | null {
  const entry = entryOf(lock, SOLIDS_ID);
  if (!entry) return null;
  let rec: ReturnType<typeof parseSolidsUpstreamVersion>;
  try {
    rec = parseSolidsUpstreamVersion(entry.upstreamVersion);
  } catch (e) {
    return `${(e as Error).message}: ${HINT}`;
  }
  const clauses: string[] = [];
  for (const id of SOLIDS_GATED) {
    const now = prefix(sourceHash(lock, id));
    if (recorded(rec, id) !== now)
      clauses.push(
        `${SOLIDS_ID} were derived from ${id} ${recorded(rec, id)}, the lock has ${now}`
      );
  }
  return clauses.length ? `${clauses.join('; ')}: ${HINT}` : null;
}

/**
 * Why a live build that is not scratch cannot be made of the lock's solids, or null: its houses
 * have fronts, and the bodies behind them were chosen without the LiDAR, so that every one is
 * today's. A malformed entry is solidsLockProblem's to report.
 */
export function solidsLiveProblem(lock: Lock): string | null {
  const entry = entryOf(lock, SOLIDS_ID);
  if (!entry || !entryOf(lock, 'building-fronts')) return null;
  try {
    if (LIDAR_SOURCE in parseSolidsUpstreamVersion(entry.upstreamVersion).sources) return null;
  } catch {
    return null;
  }
  return (
    `${SOLIDS_ID} were made without the LiDAR, every house with today's body: ` +
    'run npm run pipeline -- fetch --restore --lidar, then npm run pipeline -- solids'
  );
}

/**
 * One warning per differing non-gated source, code or config, each ending `: run npm run
 * pipeline -- solids to refresh`, and one when the hand-made shapes are others (`shapes`). []
 * without a building-solids entry; a malformed entry is solidsLockProblem's to report.
 */
export function solidsStaleWarnings(
  lock: Lock,
  lidarLock: Lock | null,
  code: string,
  shapes: string
): string[] {
  const entry = entryOf(lock, SOLIDS_ID);
  if (!entry) return [];
  let rec: ReturnType<typeof parseSolidsUpstreamVersion>;
  try {
    rec = parseSolidsUpstreamVersion(entry.upstreamVersion);
  } catch {
    return [];
  }
  const now = solidsInputsOf(lock, lidarLock, code, shapes);
  const out: string[] = [];
  const tail = `: ${HINT} to refresh`;
  for (const id of SOLIDS_RECORDED) {
    if ((SOLIDS_GATED as readonly string[]).includes(id)) continue;
    const is = prefix(now.sources[id]);
    if (recorded(rec, id) !== is)
      out.push(
        `${SOLIDS_ID} were derived from ${id} ${recorded(rec, id)}, ` +
          `the ${id === LIDAR_SOURCE ? 'LiDAR lock' : 'lock'} has ${is}${tail}`
      );
  }
  if (rec.code !== prefix(now.code))
    out.push(
      `${SOLIDS_ID} were derived from solids code ${rec.code}, this tree has ${prefix(now.code)}${tail}`
    );
  if (rec.config !== prefix(now.config))
    out.push(
      `${SOLIDS_ID} were derived from SOLIDS and TOWERS config ${rec.config}, this tree has ${prefix(now.config)}${tail}`
    );
  if (rec.shapes !== prefix(now.shapes))
    out.push(`${SOLIDS_ID} was made with other hand-made shapes: ${HINT}`);
  return out;
}

/** The artifact's three parquet paths (see rawPath), or null without a building-solids entry. */
export function solidsFilesOf(
  lock: Lock,
  rawDir: string,
  byName: boolean
): { buildings: string; pieces: string; fronts: string } | null {
  const entry = entryOf(lock, SOLIDS_ID);
  if (!entry) return null;
  const file = (name: string): string => {
    const f = entry.files.find((x) => x.name === name);
    if (!f) throw new Error(`the ${SOLIDS_ID} lock entry lists no ${name}`);
    return rawPath(rawDir, f, byName);
  };
  return {
    buildings: file(SOLIDS_FILES.buildings),
    pieces: file(SOLIDS_FILES.pieces),
    fronts: file(SOLIDS_FILES.fronts)
  };
}
