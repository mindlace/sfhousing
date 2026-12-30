// The locked `building-fronts` artifact: fronts.parquet (a FrontRecord a house), sides.parquet (the
// street sides of every building), report.json and inputs.json, written by `npm run pipeline --
// fronts`. Like building-boxes, the lock entry's upstreamVersion carries 12-hex prefixes of every
// recorded input, so the stale checks need only the lock.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { FRONTS, FRONT_TYPES, FRONT_TYPE_YEARS } from '../../fronts-config.js';
import { BuildError } from '../build-error.js';
import type { Duck } from '../duck.js';
import { canonicalJson, rawPath, type Lock, type LockEntry } from '../lock.js';
import { OUTLINES_ID, sourceHash } from '../outlines/artifact.js';
import type { FrontRecord } from './record.js';
import type { FrontsReport } from './report.js';
import type { StreetSide } from './sides.js';

export const FRONTS_ID = 'building-fronts';
export const FRONTS_FILES = {
  records: 'building-fronts/fronts.parquet',
  sides: 'building-fronts/sides.parquet',
  report: 'building-fronts/report.json',
  inputs: 'building-fronts/inputs.json'
} as const;
/** Inputs a front stands on: a mismatch stops `build`. */
export const FRONTS_GATED = [
  OUTLINES_ID,
  'building-boxes',
  'overture-buildings',
  'datasf-parcels',
  'ground-surface'
] as const;
/** Every recorded source; those not gated only warn. */
export const FRONTS_RECORDED = [
  ...FRONTS_GATED,
  'datasf-streets',
  'datasf-assessor-roll',
  'datasf-landuse-2023',
  'datasf-parcel-attrs',
  'datasf-addresses'
] as const;
/** Overture's footprints are among the outlines. */
export const FRONTS_LICENSE = 'ODbL-1.0';
export const FRONTS_LABEL = 'House fronts (read from Mapillary photos or estimated)';
export const FRONTS_HOMEPAGE = 'https://www.mapillary.com';

const SCHEMA = 'fronts/2';
const HINT = 'run npm run pipeline -- fronts';

/** Full sha256 hex of every recorded input; 'none' = the source is absent from the lock. */
export interface FrontsInputs {
  code: string;
  config: string;
  /** The blocks whose readings the run took as unread (`--hide`), sorted. */
  hide: string[];
  sources: Record<string, string>;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

const entryOf = (lock: Lock): LockEntry | undefined => lock.sources.find((s) => s.id === FRONTS_ID);

const hashOf = (lock: Lock, id: string): string => sourceHash(lock, id) || 'none';

export function frontsInputsOf(
  lock: Lock,
  code: string,
  hide: readonly string[] = []
): FrontsInputs {
  return {
    code,
    config: sha256(canonicalJson({ FRONTS, FRONT_TYPES, FRONT_TYPE_YEARS })),
    hide: [...hide].sort(),
    sources: Object.fromEntries(FRONTS_RECORDED.map((id) => [id, hashOf(lock, id)]))
  };
}

const prefix = (h: string): string => h.slice(0, 12);
const hideHash = (hide: string[]): string => (hide.length > 0 ? sha256(hide.join()) : 'none');

/** 'fronts/2 code=<12> config=<12> hide=<12> building-outlines=<12> …' in FRONTS_RECORDED order. */
export function frontsUpstreamVersion(i: FrontsInputs): string {
  const parts = [
    `code=${prefix(i.code)}`,
    `config=${prefix(i.config)}`,
    `hide=${prefix(hideHash(i.hide))}`,
    ...FRONTS_RECORDED.map((id) => `${id}=${prefix(i.sources[id])}`)
  ];
  return `${SCHEMA} ${parts.join(' ')}`;
}

/** The prefixes of frontsUpstreamVersion by key; throws on another format. */
function recordedOf(s: string): (key: string) => string {
  const [schema, ...fields] = s.split(' ');
  if (schema !== SCHEMA) throw new Error(`${FRONTS_ID} upstreamVersion is not ${SCHEMA}: ${s}`);
  const values = new Map<string, string>();
  for (const f of fields) {
    const m = /^([a-z0-9-]+)=([0-9a-f]{12}|none)$/.exec(f);
    if (!m) throw new Error(`${FRONTS_ID} upstreamVersion has a bad field '${f}'`);
    values.set(m[1], m[2]);
  }
  for (const key of ['code', 'config', 'hide', ...FRONTS_RECORDED])
    if (!values.has(key)) throw new Error(`${FRONTS_ID} upstreamVersion lacks '${key}'`);
  return (key) => values.get(key)!;
}

/**
 * null without a building-fronts entry or when every FRONTS_GATED prefix matches the lock; else one
 * clause per differing gated source, joined by '; ' and ending `: run npm run pipeline -- fronts`.
 * Lock-only: needs no raw files.
 */
export function frontsLockProblem(lock: Lock): string | null {
  const entry = entryOf(lock);
  if (!entry) return null;
  let recorded: (key: string) => string;
  try {
    recorded = recordedOf(entry.upstreamVersion);
  } catch (e) {
    return `${(e as Error).message}: ${HINT}`;
  }
  const clauses = FRONTS_GATED.flatMap((id) => {
    const [was, now] = [recorded(id), prefix(hashOf(lock, id))];
    return was === now ? [] : [`${FRONTS_ID} were derived from ${id} ${was}, the lock has ${now}`];
  });
  return clauses.length > 0 ? `${clauses.join('; ')}: ${HINT}` : null;
}

/**
 * Why a live build that is not scratch cannot be made of the lock's fronts, or null: it has none,
 * and every house would go without one, or they were made with readings hidden, which only compares
 * guesses with photos. A malformed entry is frontsLockProblem's to report.
 */
export function frontsLiveProblem(lock: Lock): string | null {
  const entry = entryOf(lock);
  if (!entry) return `no ${FRONTS_ID} in the lock: ${HINT}, then npm run pipeline -- solids`;
  try {
    if (recordedOf(entry.upstreamVersion)('hide') === 'none') return null;
  } catch {
    return null;
  }
  return (
    `${FRONTS_ID} were made with readings hidden: ` +
    'build them only from a scratch lock (--lock <path>)'
  );
}

/**
 * One warning each for a source not gated, the code or the config that moved, and for a run with
 * readings hidden. [] without a building-fronts entry; a malformed one is frontsLockProblem's to
 * report.
 */
export function frontsStaleWarnings(lock: Lock, code: string): string[] {
  const entry = entryOf(lock);
  if (!entry) return [];
  let recorded: (key: string) => string;
  try {
    recorded = recordedOf(entry.upstreamVersion);
  } catch {
    return [];
  }
  const now = frontsInputsOf(lock, code);
  const out: string[] = [];
  const compare = (what: string, was: string, is: string, holder: string): void => {
    if (was !== prefix(is))
      out.push(
        `${FRONTS_ID} were derived from ${what} ${was}, ${holder} has ${prefix(is)}: ` +
          `${HINT} to refresh`
      );
  };
  for (const id of FRONTS_RECORDED)
    if (!(FRONTS_GATED as readonly string[]).includes(id))
      compare(id, recorded(id), now.sources[id], 'the lock');
  compare('fronts code', recorded('code'), now.code, 'this tree');
  compare('FRONTS config', recorded('config'), now.config, 'this tree');
  if (recorded('hide') !== 'none')
    out.push(`${FRONTS_ID} were made with some readings hidden: ${HINT}`);
  return out;
}

const q = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/**
 * The locked records by building, the street sides by building (the main one first; none for a
 * building with no side or a tower) and the report; null without a building-fronts entry.
 */
export async function readFronts(
  db: Duck,
  lock: Lock,
  rawDir: string,
  byName: boolean
): Promise<{
  records: Map<string, FrontRecord>;
  sides: Map<string, StreetSide[]>;
  report: FrontsReport;
} | null> {
  const entry = entryOf(lock);
  if (!entry) return null;
  const file = (name: string): string => {
    const f = entry.files.find((x) => x.name === name);
    if (!f) throw new Error(`the ${FRONTS_ID} lock entry lists no ${name}`);
    return rawPath(rawDir, f, byName);
  };
  const records = await db.all<FrontRecord>(
    `SELECT * FROM read_parquet(${q(file(FRONTS_FILES.records))}) ORDER BY bid`
  );
  const rows = await db.all<StreetSide>(
    `SELECT * FROM read_parquet(${q(file(FRONTS_FILES.sides))}) ORDER BY bid, ordinal`
  );
  const sides = new Map<string, StreetSide[]>();
  for (const side of rows) {
    const list = sides.get(side.bid);
    if (list) list.push(side);
    else sides.set(side.bid, [side]);
  }
  return {
    records: new Map(records.map((r) => [r.bid, r])),
    sides,
    report: JSON.parse(readFileSync(file(FRONTS_FILES.report), 'utf8')) as FrontsReport
  };
}

/**
 * What V47 holds of the locked fronts' own report: how well a hidden type was guessed, and how far
 * the drawn mix of types is from the read one. {} without a building-fronts entry; a report without
 * either number is a BuildError, or V47 would take the build for a fixture's and hold it to
 * neither.
 */
export function frontsReportCounts(
  lock: Lock,
  rawDir: string,
  byName: boolean
): Record<string, number> {
  const entry = entryOf(lock);
  if (!entry) return {};
  const file = entry.files.find((f) => f.name === FRONTS_FILES.report);
  if (!file) throw new BuildError(`the ${FRONTS_ID} lock entry lists no ${FRONTS_FILES.report}`);
  const report = JSON.parse(readFileSync(rawPath(rawDir, file, byName), 'utf8')) as FrontsReport;
  const { heldOutTypePct, worstMixPoints } = report;
  for (const [name, value] of Object.entries({ heldOutTypePct, worstMixPoints }))
    if (!Number.isFinite(value))
      throw new BuildError(`${FRONTS_FILES.report} has no ${name}: ${HINT}`);
  return {
    'fronts.held_out_type_pct': heldOutTypePct,
    'fronts.worst_mix_points': worstMixPoints
  };
}

/**
 * How many houses have a record in the locked fronts, to which V47 holds the houses of the solids.
 * {} without a building-fronts entry.
 */
export function frontsRecordCounts(lock: Lock): Record<string, number> {
  const entry = entryOf(lock);
  return entry ? { 'fronts.records': entry.rowCount } : {};
}
