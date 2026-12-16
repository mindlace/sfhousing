import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readLock, type Lock, type LockEntry } from '../../pipeline/lib/lock';
import { EVENT_KINDS, MEASURES, type EventKind, type Measure } from './claim';
import { CannotRun } from './cannot-run';

export interface MeasureSpec {
  default: Measure;
  byEvent?: Partial<Record<EventKind, Measure>>;
}
export interface SocrataFetch {
  type: 'socrata';
  domain: string;
  dataset: string;
  select: string;
  where?: string;
}
export interface FilesFetch {
  type: 'files';
  files: { name: string; url: string }[];
  headerRows?: number;
}
/** The rows of one dataset whose `column` is one of a list of ids (fetchByIds). */
export interface IdsFetch {
  type: 'socrata-ids';
  domain: string;
  dataset: string;
  select: string;
  column: string;
}
export type Held = 'build' | 'reference' | 'hand';
export interface SourceSpec {
  id: string;
  label: string;
  held: Held;
  measure: MeasureSpec;
  license?: string;
  homepage?: string;
  fetch?: SocrataFetch | FilesFetch | IdsFetch;
  /** Repo-relative path of a hand-keyed file; ending in '/', a directory of *.json files. */
  path?: string;
  /** false: locked for its bytes only (a document behind a hand file); no reader. */
  claims?: boolean;
  /** A build-held file a later step reads (`lots`); it has no reader and is not in the evidence key. */
  feeds?: 'lots';
}
export interface Catalogue {
  sources: SourceSpec[];
}

export const CATALOGUE_PATH = 'reference/sources.json';
export const BUILD_LOCK_PATH = 'pipeline/sources.lock.json';
export const REFERENCE_LOCK_PATH = 'reference/sources.lock.json';

/** A file name that stays inside the raw dir: no separators, no leading dot. */
const PLAIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** A dataset column's name, as it goes into a query unquoted. */
const COLUMN = /^[a-z_][a-z0-9_]*$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v !== '';

function measureProblems(m: unknown): string[] {
  if (!isObj(m)) return ['measure must be an object with a default'];
  const out: string[] = [];
  if (!(MEASURES as readonly unknown[]).includes(m.default)) {
    out.push(`measure.default must be one of ${MEASURES.join(', ')}`);
  }
  if (m.byEvent !== undefined) {
    if (!isObj(m.byEvent)) out.push('measure.byEvent must be an object');
    else {
      for (const [event, measure] of Object.entries(m.byEvent)) {
        if (!(EVENT_KINDS as readonly string[]).includes(event)) {
          out.push(`measure.byEvent names an unknown event ${event}`);
        }
        if (!(MEASURES as readonly unknown[]).includes(measure)) {
          out.push(`measure.byEvent.${event} must be one of ${MEASURES.join(', ')}`);
        }
      }
    }
  }
  return out;
}

function fetchProblems(f: unknown): string[] {
  if (!isObj(f)) return ['fetch must be an object'];
  if (f.type === 'socrata') {
    const out = ['domain', 'dataset', 'select']
      .filter((k) => !isStr(f[k]))
      .map((k) => `fetch.${k} is required`);
    if (f.where !== undefined && typeof f.where !== 'string') out.push('fetch.where must be text');
    return out;
  }
  if (f.type === 'socrata-ids') {
    const out = ['domain', 'dataset', 'select', 'column']
      .filter((k) => !isStr(f[k]))
      .map((k) => `fetch.${k} is required`);
    if (isStr(f.column) && !COLUMN.test(f.column)) {
      out.push(`fetch.column ${JSON.stringify(f.column)} is not a column name`);
    }
    if (f.where !== undefined) out.push('a socrata-ids fetch has no where');
    return out;
  }
  if (f.type === 'files') {
    const out: string[] = [];
    if (!Array.isArray(f.files) || f.files.length === 0) out.push('fetch.files must list files');
    else {
      for (const x of f.files) {
        if (!isObj(x) || !isStr(x.name) || !isStr(x.url)) {
          out.push('fetch.files entries need a name and a url');
          break;
        }
        if (!PLAIN_NAME.test(x.name)) {
          out.push(`fetch.files name ${JSON.stringify(x.name)} is not a plain file name`);
        }
      }
    }
    if (
      f.headerRows !== undefined &&
      !(Number.isInteger(f.headerRows) && (f.headerRows as number) >= 0)
    ) {
      out.push('fetch.headerRows must be a whole number');
    }
    return out;
  }
  return ['fetch.type must be socrata, socrata-ids or files'];
}

/** Checks the catalogue and lists every problem at once (CannotRun). */
export function parseCatalogue(json: unknown, buildLock: Lock): Catalogue {
  if (!isObj(json) || !Array.isArray(json.sources)) {
    throw new CannotRun(`${CATALOGUE_PATH}: expected { "sources": [...] }`);
  }
  const buildIds = new Set(buildLock.sources.map((s) => s.id));
  const seen = new Set<string>();
  const problems: string[] = [];
  const sources: SourceSpec[] = [];
  json.sources.forEach((raw: unknown, i: number) => {
    if (!isObj(raw)) {
      problems.push(`source #${i}: not an object`);
      return;
    }
    const id = isStr(raw.id) ? raw.id : `source #${i}`;
    const bad = (msg: string) => problems.push(`${id}: ${msg}`);
    if (!isStr(raw.id)) bad('id is required');
    else if (seen.has(raw.id)) problems.push(`duplicate id ${raw.id}`);
    else seen.add(raw.id);
    if (!isStr(raw.label)) bad('label is required');
    const has = (k: string) => raw[k] !== undefined;
    if (raw.held === 'build') {
      if (!buildIds.has(id))
        bad(`held by the build but not in the build lock (${BUILD_LOCK_PATH})`);
      for (const k of ['fetch', 'path', 'license']) if (has(k)) bad(`a build source has no ${k}`);
    } else if (raw.held === 'reference') {
      if (buildIds.has(id)) bad(`is in the build lock, so the build holds it`);
      if (!has('fetch')) bad('a reference source needs a fetch');
      else for (const p of fetchProblems(raw.fetch)) bad(p);
      for (const k of ['license', 'homepage'])
        if (!isStr(raw[k])) bad(`a reference source needs a ${k}`);
      if (has('path')) bad('a reference source has no path');
    } else if (raw.held === 'hand') {
      if (!isStr(raw.path)) bad('a hand source needs a path');
      for (const k of ['fetch', 'license']) if (has(k)) bad(`a hand source has no ${k}`);
    } else {
      bad('held must be build, reference or hand');
    }
    if (raw.claims !== undefined && typeof raw.claims !== 'boolean')
      bad('claims must be true or false');
    if (raw.feeds !== undefined) {
      if (raw.feeds !== 'lots') bad('feeds must be lots');
      else if (raw.held !== 'build' || raw.claims !== false)
        bad('feeds is only for a build-held source with claims: false');
    }
    for (const p of measureProblems(raw.measure)) bad(p);
    sources.push(raw as unknown as SourceSpec);
  });
  if (problems.length > 0) {
    throw new CannotRun(`${CATALOGUE_PATH}:\n${problems.map((p) => `  ${p}`).join('\n')}`);
  }
  return { sources };
}

export function readCatalogue(repoRoot: string, buildLock: Lock): Catalogue {
  const p = join(repoRoot, CATALOGUE_PATH);
  if (!existsSync(p)) throw new CannotRun(`${CATALOGUE_PATH} is missing`);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    throw new CannotRun(`${CATALOGUE_PATH} is not JSON: ${(e as Error).message}`);
  }
  return parseCatalogue(json, buildLock);
}

export function measureOf(spec: MeasureSpec, event: EventKind): Measure {
  return spec.byEvent?.[event] ?? spec.default;
}

/** The record's own lock; `{ sources: [] }` when the file is absent. */
export function readReferenceLock(repoRoot: string): Lock {
  const p = join(repoRoot, REFERENCE_LOCK_PATH);
  return existsSync(p) ? readLock(p) : { sources: [] };
}

/** The lock entry that holds a source's files: the build's for a build source, else the record's. */
export function locate(spec: SourceSpec, buildLock: Lock, refLock: Lock): LockEntry {
  const lock = spec.held === 'build' ? buildLock : refLock;
  const found = lock.sources.find((s) => s.id === spec.id);
  if (found) return found;
  throw new CannotRun(
    spec.held === 'build'
      ? `${spec.id}: not in the build lock; run npm run pipeline -- fetch`
      : `${spec.id}: not fetched yet; run npx tsx reference/cli.ts fetch ${spec.id}`
  );
}
