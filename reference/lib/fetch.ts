import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tempSibling } from '../../pipeline/lib/atomic';
import {
  rawPath,
  readLock,
  writeLock,
  type Lock,
  type LockEntry,
  type LockFile
} from '../../pipeline/lib/lock';
import { storeBytes, storeFile } from '../../pipeline/lib/raw';
import {
  BUILD_LOCK_PATH,
  readCatalogue,
  readReferenceLock,
  REFERENCE_LOCK_PATH,
  type SourceSpec
} from './catalogue';
import { CannotRun } from './cannot-run';
import { citedPermitNumbers } from './claim';
import { CsvError, streamCsv } from './csv';
import { allClaims, SPACE_SOURCES } from './evidence';
import type { Fetcher } from './http';

export const PAGE_SIZE = 50_000;
/** A dataset longer than this many pages is a server that never stops; the fetch gives up. */
export const MAX_PAGES = 1000;

function entryOf(
  spec: SourceSpec,
  files: LockFile[],
  upstreamVersion: string,
  rowCount: number
): LockEntry {
  return {
    id: spec.id,
    files,
    retrievedAt: new Date().toISOString(),
    upstreamVersion,
    rowCount,
    license: spec.license ?? '',
    label: spec.label,
    homepage: spec.homepage ?? ''
  };
}

/** SODA 2 paging until a page comes back short; each page is stored by its hash. */
export async function fetchSocrata(
  spec: SourceSpec,
  rawDir: string,
  http: Fetcher,
  pageSize: number = PAGE_SIZE
): Promise<LockEntry> {
  const f = spec.fetch;
  if (f?.type !== 'socrata') throw new Error(`${spec.id}: not a socrata source`);
  const files: LockFile[] = [];
  let rowCount = 0;
  let upstreamVersion = '';
  if (!(Number.isInteger(pageSize) && pageSize >= 1)) {
    throw new Error(`${spec.id}: pageSize must be a whole number of at least 1`);
  }
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams();
    params.set('$select', f.select);
    if (f.where) params.set('$where', f.where);
    params.set('$order', ':id');
    params.set('$limit', String(pageSize));
    params.set('$offset', String(page * pageSize));
    const url = `https://${f.domain}/resource/${f.dataset}.json?${params}`;
    const res = await http.get(url);
    if (res.status !== 200) throw new Error(`GET ${url}: HTTP ${res.status}`);
    const parsed: unknown = JSON.parse(new TextDecoder().decode(res.body));
    if (!Array.isArray(parsed)) throw new Error(`GET ${url}: expected a JSON array of rows`);
    const n = parsed.length;
    if (page === 0) {
      upstreamVersion =
        res.headers.get('X-SODA2-Truth-Last-Modified') ?? res.headers.get('ETag') ?? 'unknown';
    }
    // A trailing empty page (a row count that is an exact multiple of the page size) is not locked.
    if (n > 0 || page === 0) {
      const name = `${spec.id}.page-${String(page).padStart(3, '0')}.json`;
      const stored = storeBytes(rawDir, name, url, res.body);
      if (n >= pageSize && stored.sha256 === files.at(-1)?.sha256) {
        throw new Error(
          `${spec.id}: page ${page} repeats page ${page - 1}; the server ignores $offset`
        );
      }
      files.push(stored);
      rowCount += n;
    }
    if (n < pageSize) return entryOf(spec, files, upstreamVersion, rowCount);
  }
  throw new Error(`${spec.id}: more than ${MAX_PAGES} pages; stopped`);
}

/** How many numbers one request of fetchByIds asks for. */
export const IDS_PER_REQUEST = 200;
/** A number as it may go into a query: digits and at most one capital letter (permitNumberOf's). */
const ID = /^\d+[A-Z]?$/;

/**
 * The rows of a dataset whose column is one of `ids`, `perRequest` numbers a request. The sorted
 * list is locked first (file 0, `<id>.asked.json`, address `asked:<count>`); each page after it
 * is locked with the request's address, the list written `asked[<from>,<to>)`. A request that
 * comes back with a full page of rows (more rows than one request may return) throws.
 */
export async function fetchByIds(
  spec: SourceSpec,
  ids: string[],
  rawDir: string,
  http: Fetcher,
  perRequest: number = IDS_PER_REQUEST
): Promise<LockEntry> {
  const f = spec.fetch;
  if (f?.type !== 'socrata-ids') throw new Error(`${spec.id}: not a socrata-ids source`);
  if (!(Number.isInteger(perRequest) && perRequest >= 1)) {
    throw new Error(`${spec.id}: perRequest must be a whole number of at least 1`);
  }
  const bad = ids.find((id) => !ID.test(id));
  if (bad !== undefined) {
    throw new Error(`${spec.id}: ${JSON.stringify(bad)} is not a permit number; nothing asked`);
  }
  const asked = [...new Set(ids)].sort();
  const query = (where: string) => {
    const params = new URLSearchParams();
    params.set('$select', f.select);
    params.set('$where', where);
    params.set('$order', `${f.column},:id`);
    params.set('$limit', String(PAGE_SIZE));
    return `https://${f.domain}/resource/${f.dataset}.json?${params}`;
  };
  const files: LockFile[] = [
    storeBytes(
      rawDir,
      `${spec.id}.asked.json`,
      `asked:${asked.length}`,
      new TextEncoder().encode(JSON.stringify(asked))
    )
  ];
  let rowCount = 0;
  let upstreamVersion = 'unknown';
  for (let from = 0, page = 0; from < asked.length; from += perRequest, page++) {
    const to = Math.min(from + perRequest, asked.length);
    const list = asked
      .slice(from, to)
      .map((id) => `'${id}'`)
      .join(',');
    const url = query(`${f.column} in(${list})`);
    const res = await http.get(url);
    if (res.status !== 200) throw new Error(`${spec.id}: request ${page}: HTTP ${res.status}`);
    const parsed: unknown = JSON.parse(new TextDecoder().decode(res.body));
    if (!Array.isArray(parsed)) {
      throw new Error(`${spec.id}: request ${page}: expected a JSON array of rows`);
    }
    if (parsed.length >= PAGE_SIZE) {
      throw new Error(
        `${spec.id}: request ${page} came back with ${parsed.length} rows, a full page; stopped`
      );
    }
    if (page === 0) {
      upstreamVersion =
        res.headers.get('X-SODA2-Truth-Last-Modified') ?? res.headers.get('ETag') ?? 'unknown';
    }
    const address = query(`${f.column} in(LIST)`).replace('LIST', `asked[${from},${to})`);
    const name = `${spec.id}.page-${String(page).padStart(3, '0')}.json`;
    files.push(storeBytes(rawDir, name, address, res.body));
    rowCount += parsed.length;
  }
  return entryOf(spec, files, upstreamVersion, rowCount);
}

/** Downloads each file beside the raw dir's own files, then stores it by hash. */
export async function fetchFiles(
  spec: SourceSpec,
  rawDir: string,
  http: Fetcher
): Promise<LockEntry> {
  const f = spec.fetch;
  if (f?.type !== 'files') throw new Error(`${spec.id}: not a files source`);
  mkdirSync(rawDir, { recursive: true });
  const files: LockFile[] = [];
  let rowCount = 0;
  let upstreamVersion = '';
  for (const [i, file] of f.files.entries()) {
    const tmp = tempSibling(join(rawDir, file.name));
    try {
      const res = await http.download(file.url, tmp);
      if (res.status !== 200) throw new Error(`GET ${file.url}: HTTP ${res.status}`);
      if (i === 0) {
        upstreamVersion = res.headers.get('Last-Modified') ?? res.headers.get('ETag') ?? 'unknown';
      }
      if (f.headerRows !== undefined) {
        let records: number;
        try {
          records = await streamCsv(tmp, () => {});
        } catch (e) {
          if (e instanceof CsvError) throw new Error(`${file.name}: ${e.message}`, { cause: e });
          throw e;
        }
        rowCount += Math.max(0, records - f.headerRows);
      }
      files.push(await storeFile(rawDir, file.name, file.url, tmp));
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return entryOf(spec, files, upstreamVersion, rowCount);
}

const inCache = (entry: LockEntry, rawDir: string) =>
  entry.files.every((x) => existsSync(rawPath(rawDir, x)));

const sameBytes = (old: LockEntry, now: LockEntry) =>
  old.files.length === now.files.length &&
  old.files.every((x, i) => x.name === now.files[i].name && x.sha256 === now.files[i].sha256);

export async function fetchCommand(o: {
  repoRoot: string;
  /** The committed data folder, whose evidence names the numbers a socrata-ids source asks for. */
  dataDir: string;
  ids: string[];
  rawDir: string;
  http: Fetcher;
  refresh?: boolean;
  out: (l: string) => void;
  err: (l: string) => void;
  now?: () => Date;
}): Promise<number> {
  const now = o.now ?? (() => new Date());
  let targets: SourceSpec[];
  let lock: Lock;
  try {
    const buildLock = readLock(join(o.repoRoot, BUILD_LOCK_PATH));
    const catalogue = readCatalogue(o.repoRoot, buildLock);
    lock = readReferenceLock(o.repoRoot);
    if (o.ids.length === 0) targets = catalogue.sources.filter((s) => s.held === 'reference');
    else {
      targets = o.ids.map((id) => {
        const spec = catalogue.sources.find((s) => s.id === id);
        if (!spec) throw new CannotRun(`${id}: unknown source; see ${'reference/sources.json'}`);
        if (spec.held !== 'reference') {
          throw new CannotRun(
            `${id}: held by ${spec.held === 'build' ? 'the build' : 'a hand file'}, ` +
              `not fetched here${spec.held === 'build' ? ' (npm run pipeline -- fetch fills it)' : ''}`
          );
        }
        return spec;
      });
    }
  } catch (e) {
    if (e instanceof CannotRun) {
      o.err(e.message);
      return 2;
    }
    throw e;
  }

  // A source fetched by the ids the committed evidence names goes after the others.
  const byIds = (s: SourceSpec) => (s.fetch?.type === 'socrata-ids' ? 1 : 0);
  targets = [...targets].sort((a, b) => byIds(a) - byIds(b));

  let failed = false;
  let cannot = false;
  for (const spec of targets) {
    const old = lock.sources.find((s) => s.id === spec.id);
    if (old && !o.refresh && inCache(old, o.rawDir)) {
      o.out(`${spec.id}: cached`);
      continue;
    }
    try {
      const type = spec.fetch?.type;
      const fresh =
        type === 'socrata'
          ? await fetchSocrata(spec, o.rawDir, o.http)
          : type === 'socrata-ids'
            ? await fetchByIds(spec, namedIds(o.dataDir, spec, o.out), o.rawDir, o.http)
            : await fetchFiles(spec, o.rawDir, o.http);
      fresh.retrievedAt = now().toISOString();
      lock = { sources: [...lock.sources.filter((s) => s.id !== spec.id), fresh] };
      writeLock(join(o.repoRoot, REFERENCE_LOCK_PATH), lock);
      o.out(`${spec.id}: ${old && !sameBytes(old, fresh) ? 'changed upstream' : 'fetched'}`);
    } catch (e) {
      if (e instanceof CannotRun) cannot = true;
      else failed = true;
      o.err(`${spec.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return cannot ? 2 : failed ? 1 : 0;
}

/** The sources whose claims do not choose the numbers asked for: the asking source itself, the
 *  inspections, which are kept by permit and name no new one, and the two whole-type permit
 *  sources and the sources of floor area and use, which the cited extract is not asked to repeat. */
const NOT_NAMING = [
  'datasf-inspections',
  'datasf-permits-demolition',
  'datasf-permits-unit-change',
  ...SPACE_SOURCES
];

/** The permit numbers the committed evidence of the other sources names (citedPermitNumbers). */
function namedIds(dataDir: string, spec: SourceSpec, out: (l: string) => void): string[] {
  const { ids, refused } = citedPermitNumbers(
    allClaims(dataDir, { except: [spec.id, ...NOT_NAMING] })
  );
  out(`${spec.id}: asking for ${ids.length} permit numbers (${refused} tokens refused)`);
  return ids;
}
