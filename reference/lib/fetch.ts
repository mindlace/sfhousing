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
import { CsvError, streamCsv } from './csv';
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

  let failed = false;
  for (const spec of targets) {
    const old = lock.sources.find((s) => s.id === spec.id);
    if (old && !o.refresh && inCache(old, o.rawDir)) {
      o.out(`${spec.id}: cached`);
      continue;
    }
    try {
      const fresh =
        spec.fetch?.type === 'socrata'
          ? await fetchSocrata(spec, o.rawDir, o.http)
          : await fetchFiles(spec, o.rawDir, o.http);
      fresh.retrievedAt = now().toISOString();
      lock = { sources: [...lock.sources.filter((s) => s.id !== spec.id), fresh] };
      writeLock(join(o.repoRoot, REFERENCE_LOCK_PATH), lock);
      o.out(`${spec.id}: ${old && !sameBytes(old, fresh) ? 'changed upstream' : 'fetched'}`);
    } catch (e) {
      failed = true;
      o.err(`${spec.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return failed ? 1 : 0;
}
