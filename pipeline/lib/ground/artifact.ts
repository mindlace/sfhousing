// The locked `ground-surface` artifact: ground.bin (the grid as encodeGround gives it,
// raw-deflated), far.bin (the coarse ground past it, GROUND.far, the same way; never served),
// refills.json (a record a deck) and inputs.json, written by `npm run pipeline -- ground` and read
// by `build`. Like building-boxes, the lock entry's upstreamVersion carries 12-hex prefixes of
// every recorded input, so the stale checks need only the locks.
import { createHash } from 'node:crypto';
import { GROUND } from '../../ground-config.js';
import { DECKS_FILES, DECKS_ID } from '../decks/artifact.js';
import { entryHash } from '../lidar/artifact.js';
import { canonicalJson, rawPath, type Lock, type LockEntry } from '../lock.js';

export const GROUND_ID = 'ground-surface';
export const GROUND_FILES = {
  ground: 'ground-surface/ground.bin',
  far: 'ground-surface/far.bin',
  refills: 'ground-surface/refills.json',
  inputs: 'ground-surface/inputs.json'
} as const;
/** What the shores, the outskirts and the streets under decks sit on: a mismatch stops `build`. */
export const GROUND_GATED = ['protomaps-basemap', 'usgs-3dep-13', DECKS_ID] as const;
const LIDAR_SOURCE = 'usgs-lidar-sf';
/** Every recorded source; those not gated only warn. usgs-lidar-sf is read from the LiDAR lock. */
const GROUND_RECORDED = [...GROUND_GATED, LIDAR_SOURCE] as const;
/** The shores, piers and lakes are OpenStreetMap's. */
export const GROUND_LICENSE = 'ODbL-1.0';
export const GROUND_LABEL =
  'Ground surface (USGS 3DEP LiDAR 2023, USGS 1/3 arc-second and OpenStreetMap)';
export const GROUND_HOMEPAGE = 'https://www.usgs.gov/3d-elevation-program';

const SCHEMA = 'ground/1';
const HINT = 'run npm run pipeline -- ground';

/** Full sha256 hex of every recorded input; 'none' = the source is absent from its lock. */
export interface GroundInputs {
  code: string;
  config: string;
  sources: Record<string, string>;
}

const entryOf = (lock: Lock | null, id: string): LockEntry | undefined =>
  lock?.sources.find((s) => s.id === id);

/** The decks' is of decks.json alone: their other files are no input here. */
function sourceHash(lock: Lock | null, id: string): string {
  const entry = entryOf(lock, id);
  if (entry && id === DECKS_ID)
    return entryHash({ ...entry, files: entry.files.filter((f) => f.name === DECKS_FILES.decks) });
  return entryHash(entry) || 'none';
}

export function groundInputsOf(lock: Lock, lidarLock: Lock | null, code: string): GroundInputs {
  const sources: Record<string, string> = {};
  for (const id of GROUND_RECORDED)
    sources[id] = sourceHash(id === LIDAR_SOURCE ? lidarLock : lock, id);
  const config = createHash('sha256').update(canonicalJson(GROUND)).digest('hex');
  return { code, config, sources };
}

const prefix = (h: string): string => h.slice(0, 12);

/** 'ground/1 code=<12> config=<12> protomaps-basemap=<12> …' in GROUND_RECORDED order. */
export function groundUpstreamVersion(i: GroundInputs): string {
  const parts = [`code=${prefix(i.code)}`, `config=${prefix(i.config)}`];
  for (const id of GROUND_RECORDED) parts.push(`${id}=${prefix(i.sources[id])}`);
  return `${SCHEMA} ${parts.join(' ')}`;
}

/** The prefixes of groundUpstreamVersion; throws on another format. */
function parseGroundUpstreamVersion(s: string): GroundInputs {
  const [schema, ...fields] = s.split(' ');
  if (schema !== SCHEMA) throw new Error(`${GROUND_ID} upstreamVersion is not ${SCHEMA}: ${s}`);
  const values = new Map<string, string>();
  for (const f of fields) {
    const m = /^([a-z0-9-]+)=([0-9a-f]{12}|none)$/.exec(f);
    if (!m) throw new Error(`${GROUND_ID} upstreamVersion has a bad field '${f}'`);
    values.set(m[1], m[2]);
  }
  const value = (key: string): string => {
    const v = values.get(key);
    if (v === undefined) throw new Error(`${GROUND_ID} upstreamVersion lacks '${key}'`);
    return v;
  };
  return {
    code: value('code'),
    config: value('config'),
    sources: Object.fromEntries(GROUND_RECORDED.map((id) => [id, value(id)]))
  };
}

/**
 * null without a ground-surface entry or when every GROUND_GATED prefix matches the lock; else one
 * clause per differing gated source, joined by '; ' and ending `: run npm run pipeline -- ground`.
 * Lock-only: needs no raw files.
 */
export function groundLockProblem(lock: Lock): string | null {
  const entry = entryOf(lock, GROUND_ID);
  if (!entry) return null;
  let recorded: GroundInputs;
  try {
    recorded = parseGroundUpstreamVersion(entry.upstreamVersion);
  } catch (e) {
    return `${(e as Error).message}: ${HINT}`;
  }
  const clauses: string[] = [];
  for (const id of GROUND_GATED) {
    const now = prefix(sourceHash(lock, id));
    if (recorded.sources[id] !== now)
      clauses.push(
        `${GROUND_ID} was derived from ${id} ${recorded.sources[id]}, the lock has ${now}`
      );
  }
  return clauses.length ? `${clauses.join('; ')}: ${HINT}` : null;
}

/**
 * One warning each for another LiDAR lock, code or config, ending `: run npm run pipeline -- ground
 * to refresh`. [] without a ground-surface entry; a malformed entry is groundLockProblem's to
 * report.
 */
export function groundStaleWarnings(lock: Lock, lidarLock: Lock | null, code: string): string[] {
  const entry = entryOf(lock, GROUND_ID);
  if (!entry) return [];
  let recorded: GroundInputs;
  try {
    recorded = parseGroundUpstreamVersion(entry.upstreamVersion);
  } catch {
    return [];
  }
  const now = groundInputsOf(lock, lidarLock, code);
  const out: string[] = [];
  const compare = (what: string, was: string, is: string, holder: string) => {
    if (was !== prefix(is))
      out.push(
        `${GROUND_ID} was derived from ${what} ${was}, ${holder} has ${prefix(is)}: ${HINT} to refresh`
      );
  };
  compare(
    LIDAR_SOURCE,
    recorded.sources[LIDAR_SOURCE],
    now.sources[LIDAR_SOURCE],
    'the LiDAR lock'
  );
  compare('ground code', recorded.code, now.code, 'this tree');
  compare('GROUND config', recorded.config, now.config, 'this tree');
  return out;
}

/**
 * The path of the locked far.bin, or null: no ground-surface entry, or one with no far grid (the
 * mini fixture's, and an artifact locked before there was one).
 */
export function groundFarFileOf(lock: Lock, rawDir: string, byName: boolean): string | null {
  const f = entryOf(lock, GROUND_ID)?.files.find((x) => x.name === GROUND_FILES.far);
  return f ? rawPath(rawDir, f, byName) : null;
}

/** The path of the locked ground.bin (see rawPath), or null without a ground-surface entry. */
export function groundFileOf(lock: Lock, rawDir: string, byName: boolean): string | null {
  const entry = entryOf(lock, GROUND_ID);
  if (!entry) return null;
  const f = entry.files.find((x) => x.name === GROUND_FILES.ground);
  if (!f) throw new Error(`the ${GROUND_ID} lock entry lists no ${GROUND_FILES.ground}`);
  return rawPath(rawDir, f, byName);
}
