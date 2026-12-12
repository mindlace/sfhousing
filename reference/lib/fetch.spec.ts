import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Lock } from '../../pipeline/lib/lock';
import type { SourceSpec } from './catalogue';
import { fetchCommand, fetchFiles, fetchSocrata, MAX_PAGES } from './fetch';
import { DOWNLOAD_TIMEOUT_MS, GET_TIMEOUT_MS, nodeFetcher, USER_AGENT, type Fetcher } from './http';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

interface Fake extends Fetcher {
  urls: string[];
  calls: number;
}

/** A fake Fetcher: `get` answers by the page offset, `download` writes a body by URL. */
function fake(o: {
  pages?: string[];
  pageSize?: number;
  files?: Record<string, string>;
  failOn?: (url: string) => boolean;
  headers?: Record<string, string>;
}): Fake {
  const f: Fake = {
    urls: [],
    calls: 0,
    async get(url) {
      f.urls.push(url);
      f.calls++;
      if (o.failOn?.(url)) throw new Error('network down');
      const offset = Number(new URL(url).searchParams.get('$offset') ?? 0);
      const page = o.pages?.[offset / (o.pageSize ?? 2)] ?? '[]';
      return {
        status: 200,
        headers: new Headers(o.headers ?? { 'X-SODA2-Truth-Last-Modified': 'truth-1' }),
        body: new TextEncoder().encode(page)
      };
    },
    async download(url, dest) {
      f.urls.push(url);
      f.calls++;
      if (o.failOn?.(url)) {
        writeFileSync(dest, 'partial');
        throw new Error('network down');
      }
      writeFileSync(dest, o.files?.[url] ?? '');
      return { status: 200, headers: new Headers(o.headers ?? { 'Last-Modified': 'lm-1' }) };
    }
  };
  return f;
}

const rows = (n: number, from = 0) =>
  JSON.stringify(Array.from({ length: n }, (_, i) => ({ a: String(from + i) })));
const social: SourceSpec = {
  id: 'x',
  label: 'X',
  held: 'reference',
  measure: { default: 'permit-desk' },
  license: 'PDDL',
  homepage: 'https://example.org/x',
  fetch: {
    type: 'socrata',
    domain: 'data.example.org',
    dataset: 'abcd-1234',
    select: 'a,b',
    where: 'a > 1'
  }
};
const filesSpec: SourceSpec = {
  id: 'f',
  label: 'F',
  held: 'reference',
  measure: { default: 'permit-desk' },
  license: 'PDDL',
  homepage: 'https://example.org/f',
  fetch: {
    type: 'files',
    headerRows: 1,
    files: [
      { name: 'one.csv', url: 'https://example.org/one.csv' },
      { name: 'two.csv', url: 'https://example.org/two.csv' }
    ]
  }
};
const fileBodies = {
  'https://example.org/one.csv': 'A,B\n1,x\n2,"y\nz"\n3,w\n',
  'https://example.org/two.csv': 'A,B\n4,u\n5,v'
};

const tmp = () => mkdtempSync(join(tmpdir(), 'ref-fetch-'));

describe('fetchSocrata', () => {
  it('pages a Socrata dataset and stores each page by hash', async () => {
    const rawDir = tmp();
    const f = fake({ pages: [rows(2), rows(2, 2), rows(1, 4)] });
    const e = await fetchSocrata(social, rawDir, f, 2);
    expect(e.files.map((x) => x.name)).toEqual([
      'x.page-000.json',
      'x.page-001.json',
      'x.page-002.json'
    ]);
    expect(e.rowCount).toBe(5);
    expect(e.upstreamVersion).toBe('truth-1');
    expect(e.license).toBe('PDDL');
    expect(e.homepage).toBe('https://example.org/x');
    expect(f.urls[0]).toContain('https://data.example.org/resource/abcd-1234.json?');
    expect(f.urls[0]).toContain('%24order=%3Aid');
    expect(f.urls[1]).toContain('%24offset=2');
    expect(f.urls[0]).toContain('%24where=a+%3E+1');
    expect(existsSync(join(rawDir, e.files[0].sha256))).toBe(true);
    expect(e.files[0].sha256).toBe(sha(rows(2)));
  });

  it('does not lock a trailing empty page', async () => {
    const e = await fetchSocrata(social, tmp(), fake({ pages: [rows(2), rows(2, 2), '[]'] }), 2);
    expect(e.files.map((x) => x.name)).toEqual(['x.page-000.json', 'x.page-001.json']);
    expect(e.rowCount).toBe(4);
  });

  it('falls back from the truth stamp to the ETag, then unknown', async () => {
    const etag = await fetchSocrata(
      social,
      tmp(),
      fake({ pages: [rows(1)], headers: { ETag: 'e1' } }),
      2
    );
    expect(etag.upstreamVersion).toBe('e1');
    const none = await fetchSocrata(social, tmp(), fake({ pages: [rows(1)], headers: {} }), 2);
    expect(none.upstreamVersion).toBe('unknown');
  });

  it('refuses a page size below 1', async () => {
    const f = fake({ pages: [rows(2)] });
    await expect(fetchSocrata(social, tmp(), f, 0)).rejects.toThrow(/pageSize/);
    expect(f.calls).toBe(0);
  });

  it('stops when a full page repeats the one before it', async () => {
    const f = fake({ pages: Array.from({ length: 10 }, () => rows(2)) });
    await expect(fetchSocrata(social, tmp(), f, 2)).rejects.toThrow(/repeat/);
    expect(f.calls).toBe(2);
  });

  it('stops past the page cap', async () => {
    const pages = Array.from({ length: MAX_PAGES + 5 }, (_, i) => JSON.stringify([{ a: i }]));
    const f = fake({ pages, pageSize: 1 });
    await expect(fetchSocrata(social, tmp(), f, 1)).rejects.toThrow(/pages/);
    expect(f.calls).toBe(MAX_PAGES);
  });

  it('refuses a source that is not a Socrata fetch', async () => {
    await expect(fetchSocrata(filesSpec, tmp(), fake({}))).rejects.toThrow(/socrata/);
  });
});

describe('fetchFiles', () => {
  it('downloads files and counts their records past the header', async () => {
    const rawDir = tmp();
    const e = await fetchFiles(filesSpec, rawDir, fake({ files: fileBodies }));
    expect(e.rowCount).toBe(5);
    expect(e.files.map((x) => x.name)).toEqual(['one.csv', 'two.csv']);
    expect(e.files.map((x) => x.sha256)).toEqual(Object.values(fileBodies).map(sha));
    expect(e.upstreamVersion).toBe('lm-1');
    for (const x of e.files) expect(existsSync(join(rawDir, x.sha256))).toBe(true);
    expect(readdirSync(rawDir).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('fails a download that ends inside a quoted field, naming the file', async () => {
    const rawDir = tmp();
    const files = { ...fileBodies, 'https://example.org/two.csv': 'A,B\n4,"u\n5,v\n' };
    await expect(fetchFiles(filesSpec, rawDir, fake({ files }))).rejects.toThrow(
      /two\.csv.*ends inside a quoted field/
    );
    expect(readdirSync(rawDir).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('counts no rows when headerRows is not set', async () => {
    const spec = {
      ...filesSpec,
      fetch: { type: 'files', files: [{ name: 'one.csv', url: 'https://example.org/one.csv' }] }
    } as SourceSpec;
    const e = await fetchFiles(spec, tmp(), fake({ files: fileBodies }));
    expect(e.rowCount).toBe(0);
  });
});

describe('fetchCommand', () => {
  function setup(sources: SourceSpec[]) {
    const repoRoot = tmp();
    mkdirSync(join(repoRoot, 'reference'));
    mkdirSync(join(repoRoot, 'pipeline'));
    writeFileSync(join(repoRoot, 'reference/sources.json'), JSON.stringify({ sources }));
    writeFileSync(join(repoRoot, 'pipeline/sources.lock.json'), '{"sources":[]}\n');
    const rawDir = join(repoRoot, 'raw');
    const out: string[] = [];
    const err: string[] = [];
    const lockPath = join(repoRoot, 'reference/sources.lock.json');
    const opts = {
      repoRoot,
      ids: [] as string[],
      rawDir,
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      now: () => new Date('2026-12-12T00:00:00.000Z')
    };
    return { repoRoot, rawDir, out, err, lockPath, opts };
  }
  const readRefLock = (p: string) => JSON.parse(readFileSync(p, 'utf8')) as Lock;

  it('fetches, writes the record lock and stamps the retrieval time', async () => {
    const s = setup([filesSpec]);
    const code = await fetchCommand({ ...s.opts, http: fake({ files: fileBodies }) });
    expect(code).toBe(0);
    const lock = readRefLock(s.lockPath);
    expect(lock.sources.map((x) => x.id)).toEqual(['f']);
    expect(lock.sources[0].retrievedAt).toBe('2026-12-12T00:00:00.000Z');
    expect(lock.sources[0].rowCount).toBe(5);
    expect(s.out).toContain('f: fetched');
  });

  it('makes no request for a source that is locked and in the cache', async () => {
    const s = setup([filesSpec]);
    await fetchCommand({ ...s.opts, http: fake({ files: fileBodies }) });
    const lockBefore = readFileSync(s.lockPath, 'utf8');
    s.out.length = 0;
    const never = fake({ failOn: () => true });
    expect(await fetchCommand({ ...s.opts, http: never })).toBe(0);
    expect(never.calls).toBe(0);
    expect(s.out).toContain('f: cached');
    expect(readFileSync(s.lockPath, 'utf8')).toBe(lockBefore);
  });

  it('fetches again with refresh', async () => {
    const s = setup([filesSpec]);
    await fetchCommand({ ...s.opts, http: fake({ files: fileBodies }) });
    const counting = fake({ files: fileBodies });
    expect(await fetchCommand({ ...s.opts, refresh: true, http: counting })).toBe(0);
    expect(counting.calls).toBe(2);
    expect(s.out.filter((l) => l === 'f: cached')).toEqual([]);
  });

  it('fetches a locked source whose file is missing, and says when it changed upstream', async () => {
    const s = setup([filesSpec]);
    await fetchCommand({ ...s.opts, http: fake({ files: fileBodies }) });
    const lock = readRefLock(s.lockPath);
    rmSync(join(s.rawDir, lock.sources[0].files[0].sha256));
    s.out.length = 0;
    const same = fake({ files: fileBodies });
    expect(await fetchCommand({ ...s.opts, http: same })).toBe(0);
    expect(same.calls).toBe(2);
    expect(s.out).toEqual(['f: fetched']);

    rmSync(join(s.rawDir, readRefLock(s.lockPath).sources[0].files[0].sha256));
    s.out.length = 0;
    const changed = fake({
      files: { ...fileBodies, 'https://example.org/one.csv': 'A,B\n9,new\n' }
    });
    expect(await fetchCommand({ ...s.opts, http: changed })).toBe(0);
    expect(s.out).toEqual(['f: changed upstream']);
    expect(readRefLock(s.lockPath).sources[0].files[0].sha256).toBe(sha('A,B\n9,new\n'));
  });

  it('leaves the lock alone when a download fails, and goes on with the others', async () => {
    const good = { ...social, id: 'a-good' };
    const s = setup([filesSpec, good]);
    const f = fake({
      files: fileBodies,
      pages: [rows(1)],
      pageSize: 50_000,
      failOn: (u) => u === 'https://example.org/two.csv'
    });
    const code = await fetchCommand({ ...s.opts, http: f });
    expect(code).toBe(1);
    expect(readRefLock(s.lockPath).sources.map((x) => x.id)).toEqual(['a-good']);
    expect(s.err.join('\n')).toMatch(/f: network down/);
    expect(readdirSync(s.rawDir).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('keeps the old entry when page 2 fails after page 1 is stored', async () => {
    const s = setup([social]);
    await fetchCommand({ ...s.opts, http: fake({ pages: [rows(1)], pageSize: 50_000 }) });
    const before = readFileSync(s.lockPath, 'utf8');
    const full = rows(50_000);
    const code = await fetchCommand({
      ...s.opts,
      refresh: true,
      http: fake({
        pages: [full],
        pageSize: 50_000,
        failOn: (u) => new URL(u).searchParams.get('$offset') === '50000'
      })
    });
    expect(code).toBe(1);
    expect(existsSync(join(s.rawDir, sha(full)))).toBe(true);
    expect(readFileSync(s.lockPath, 'utf8')).toBe(before);
    expect(readdirSync(s.rawDir).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('exits 2 for an unknown id and for a build-held id, fetching nothing', async () => {
    const s = setup([
      filesSpec,
      { id: 'b', label: 'B', held: 'build', measure: { default: 'permit-desk' } }
    ]);
    writeFileSync(
      join(s.repoRoot, 'pipeline/sources.lock.json'),
      JSON.stringify({ sources: [{ id: 'b', files: [] }] })
    );
    const f = fake({ files: fileBodies });
    expect(await fetchCommand({ ...s.opts, ids: ['nothing-of-the-kind'], http: f })).toBe(2);
    expect(s.err.join('\n')).toMatch(/nothing-of-the-kind/);
    s.err.length = 0;
    expect(await fetchCommand({ ...s.opts, ids: ['b'], http: f })).toBe(2);
    expect(s.err.join('\n')).toMatch(/b: .*pipeline/);
    expect(f.calls).toBe(0);
  });

  it('exits 2 when the catalogue is bad', async () => {
    const s = setup([]);
    writeFileSync(join(s.repoRoot, 'reference/sources.json'), '{"sources":[{"id":"a"}]}');
    expect(await fetchCommand({ ...s.opts, http: fake({}) })).toBe(2);
    expect(s.err.length).toBeGreaterThan(0);
  });
});

describe('the client name', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is generic', () => {
    expect(USER_AGENT).toBe('open-data-reader/1.0');
  });

  it('is the only identifying header sent by get and download', async () => {
    const seen: (HeadersInit | undefined)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        seen.push(init?.headers);
        return new Response('A,B\n1,2\n', { status: 200 });
      })
    );
    const res = await nodeFetcher.get('https://example.org/a');
    expect(new TextDecoder().decode(res.body)).toBe('A,B\n1,2\n');
    const dest = join(tmp(), 'd.csv');
    const dl = await nodeFetcher.download('https://example.org/a', dest);
    expect(dl.status).toBe(200);
    expect(readFileSync(dest, 'utf8')).toBe('A,B\n1,2\n');
    expect(seen).toEqual([{ 'user-agent': USER_AGENT }, { 'user-agent': USER_AGENT }]);
  });

  it('gives every request a timeout signal', () => {
    expect(GET_TIMEOUT_MS).toBe(120_000);
    expect(DOWNLOAD_TIMEOUT_MS).toBe(30 * 60_000);
  });

  it('passes an abort signal to get and download', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        signals.push(init?.signal);
        return new Response('x', { status: 200 });
      })
    );
    await nodeFetcher.get('https://example.org/a');
    await nodeFetcher.download('https://example.org/a', join(tmp(), 'd.csv'));
    expect(signals).toHaveLength(2);
    for (const s of signals) expect(s).toBeInstanceOf(AbortSignal);
  });
});
