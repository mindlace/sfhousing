// The locked `building-outlines` artifact: outlines.parquet, one placed outline a building with the
// columns of src_outlines (mapped.ts), and inputs.json, written by `npm run pipeline -- outlines`.
// The lock entry's upstreamVersion carries 12-hex prefixes of every recorded input, so the checks
// need only the lock, the answers and the moves.
import type { Duck } from '../duck.js';
import { entryHash, rawPath, type Lock, type LockEntry } from '../lock.js';
import { OUTLINES_COLUMNS } from './mapped.js';

export const OUTLINES_ID = 'building-outlines';
export const OUTLINES_FILES = {
  outlines: 'building-outlines/outlines.parquet',
  inputs: 'building-outlines/inputs.json'
} as const;
/** A mismatch stops every later step; so do other answers or moves. */
export const OUTLINES_GATED = ['overture-buildings', 'datasf-footprints'] as const;
const LIDAR_SOURCE = 'usgs-lidar-sf';
/** Every recorded source; those not gated only warn. The survey is read from the LiDAR lock. */
export const OUTLINES_RECORDED = [
  ...OUTLINES_GATED,
  LIDAR_SOURCE,
  'datasf-parcels',
  'datasf-neighborhoods',
  'protomaps-basemap'
] as const;
export const OUTLINES_LICENSE = 'ODbL-1.0';
export const OUTLINES_LABEL = 'Building outlines (DataSF and Overture, placed by the 2023 LiDAR)';
export const OUTLINES_HOMEPAGE = 'https://data.sfgov.org/d/ynuv-fyni';

const SCHEMA = 'outlines/1';
const HINT = 'run npm run pipeline -- outlines';

/**
 * Full sha256 hex of every recorded input; '' = the source is absent from its lock. The settings
 * are part of the code.
 */
export interface OutlinesInputs {
  schema: 1;
  code: string;
  answers: string;
  sources: Record<string, string>;
}

const entryOf = (lock: Lock | null, id: string): LockEntry | undefined =>
  lock?.sources.find((s) => s.id === id);

/** `answers`: `answersHash` of the two tables; `code`: `outlinesCodeHash`. */
export function outlinesInputsOf(
  lock: Lock,
  lidarLock: Lock | null,
  answers: string,
  code: string
): OutlinesInputs {
  const hashOf = (id: string): string =>
    entryHash(entryOf(id === LIDAR_SOURCE ? lidarLock : lock, id));
  return {
    schema: 1,
    code,
    answers,
    sources: Object.fromEntries(OUTLINES_RECORDED.map((id) => [id, hashOf(id)]))
  };
}

const prefix = (hash: string): string => (hash === '' ? '-' : hash.slice(0, 12));

/** 'outlines/1 code=<12> answers=<12> overture-buildings=<12> …' in OUTLINES_RECORDED order. */
export function outlinesUpstreamVersion(i: OutlinesInputs): string {
  const parts = [
    `code=${prefix(i.code)}`,
    `answers=${prefix(i.answers)}`,
    ...OUTLINES_RECORDED.map((id) => `${id}=${prefix(i.sources[id])}`)
  ];
  return `${SCHEMA} ${parts.join(' ')}`;
}

/** The prefixes of outlinesUpstreamVersion by key; throws on another format. */
function recordedOf(text: string): (key: string) => string {
  const [schema, ...fields] = text.split(' ');
  if (schema !== SCHEMA)
    throw new Error(`${OUTLINES_ID} upstreamVersion is not ${SCHEMA}: ${text}`);
  const values = new Map<string, string>();
  for (const field of fields) {
    const m = /^([a-z0-9-]+)=([0-9a-f]{12}|-)$/.exec(field);
    if (!m) throw new Error(`${OUTLINES_ID} upstreamVersion has a bad field '${field}'`);
    values.set(m[1], m[2]);
  }
  for (const key of ['code', 'answers', ...OUTLINES_RECORDED])
    if (!values.has(key)) throw new Error(`${OUTLINES_ID} upstreamVersion lacks '${key}'`);
  return (key) => values.get(key)!;
}

/**
 * null without a building-outlines entry, or when its gated sources and the answers are those of
 * now; else one clause for each that is not, joined by '; ', and what to run. `answers`:
 * `answersHash` of the two tables. Needs no raw files.
 */
export function outlinesLockProblem(lock: Lock, answers: string): string | null {
  const entry = entryOf(lock, OUTLINES_ID);
  if (!entry) return null;
  let recorded: (key: string) => string;
  try {
    recorded = recordedOf(entry.upstreamVersion);
  } catch (e) {
    return `${(e as Error).message}: ${HINT}`;
  }
  const clauses = OUTLINES_GATED.flatMap((id) => {
    const [was, now] = [recorded(id), prefix(entryHash(entryOf(lock, id)))];
    return was === now
      ? []
      : [`${OUTLINES_ID} were derived from ${id} ${was}, the lock has ${now}`];
  });
  if (recorded('answers') !== prefix(answers))
    clauses.push(
      `${OUTLINES_ID} were chosen by other answers or moves (${recorded('answers')}, ` +
        `now ${prefix(answers)})`
    );
  return clauses.length > 0 ? `${clauses.join('; ')}: ${HINT}` : null;
}

/**
 * One warning for each source that is not gated and for the code, when it is not that of now. []
 * without a building-outlines entry; a malformed one is outlinesLockProblem's to report.
 */
export function outlinesStaleWarnings(
  lock: Lock,
  lidarLock: Lock | null,
  answers: string,
  code: string
): string[] {
  const entry = entryOf(lock, OUTLINES_ID);
  if (!entry) return [];
  let recorded: (key: string) => string;
  try {
    recorded = recordedOf(entry.upstreamVersion);
  } catch {
    return [];
  }
  const now = outlinesInputsOf(lock, lidarLock, answers, code);
  const warnings: string[] = [];
  const compare = (what: string, was: string, is: string, holder: string): void => {
    if (was !== prefix(is))
      warnings.push(
        `${OUTLINES_ID} were derived from ${what} ${was}, ${holder} has ${prefix(is)}: ` +
          `${HINT} to refresh`
      );
  };
  for (const id of OUTLINES_RECORDED)
    if (!(OUTLINES_GATED as readonly string[]).includes(id))
      compare(
        id,
        recorded(id),
        now.sources[id],
        id === LIDAR_SOURCE ? 'the LiDAR lock' : 'the lock'
      );
  compare('outlines code', recorded('code'), now.code, 'this tree');
  return warnings;
}

const outlinesFile = (lock: Lock) =>
  entryOf(lock, OUTLINES_ID)?.files.find((f) => f.name === OUTLINES_FILES.outlines);

/**
 * Hash of outlines.parquet alone, so a new run with the same outlines makes nothing old; '' without
 * one.
 */
export function outlinesHash(lock: Lock): string {
  return outlinesFile(lock)?.sha256 ?? '';
}

/**
 * How a later artifact records one of its sources: the outlines by `outlinesHash`, any other by
 * `entryHash`; '' when the lock has none.
 */
export function sourceHash(lock: Lock | null, id: string): string {
  if (id === OUTLINES_ID) return lock ? outlinesHash(lock) : '';
  return entryHash(entryOf(lock, id));
}

/** Where outlines.parquet is (`rawPath`). Throws when the lock has none. */
export function outlinesFileOf(lock: Lock, rawDir: string, byName: boolean): string {
  const file = outlinesFile(lock);
  if (!file) throw new Error(`no ${OUTLINES_ID} in the lock: ${HINT}`);
  return rawPath(rawDir, file, byName);
}

/** Fills src_outlines, the table 35_outlines.sql reads, with the locked outlines. */
export async function loadOutlines(
  db: Duck,
  lock: Lock,
  rawDir: string,
  byName: boolean
): Promise<void> {
  const file = outlinesFileOf(lock, rawDir, byName).replaceAll("'", "''");
  await db.run(`
    CREATE OR REPLACE TABLE src_outlines(${OUTLINES_COLUMNS});
    INSERT INTO src_outlines BY NAME SELECT * FROM read_parquet('${file}') ORDER BY bid`);
}
