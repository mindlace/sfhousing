import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  archiveCommand,
  archiveGroups,
  markerKey,
  restoreCommand,
  type TransferOpts
} from './archive';
import { repoRoot as realRoot } from './test/fixture';

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'reference-archive-spec-'));
  temps.push(d);
  return d;
};
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

const write = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

const finding = (id: string, url: string, bytes: string, text: string | null = null) => ({
  id,
  kind: 'finding',
  records: [
    { type: 'permit', id: `${id}1` },
    { type: 'permit', id: `${id}2` }
  ],
  relation: 'same',
  document: {
    title: 't',
    publisher: 'p',
    url,
    retrieved: '2026-12-01',
    sha256: sha(bytes),
    text: text === null ? null : sha(text)
  },
  quote: 'q',
  by: 'agent',
  case: null
});

/** A repo with one source of two pages, two City documents (one with its text) and one article. */
function setup() {
  const repoRoot = temp();
  const rawDir = join(temp(), 'raw');
  const pages = ['page 0', 'page 1'];
  write(
    join(repoRoot, 'reference/sources.lock.json'),
    JSON.stringify({
      sources: [
        {
          id: 'src',
          files: pages.map((p, i) => ({
            url: 'u',
            sha256: sha(p),
            bytes: p.length,
            archiveKey: `sources/${sha(p)}.json`,
            name: `page-${i}.json`
          })),
          retrievedAt: '2026-12-01T00:00:00.000Z',
          upstreamVersion: '',
          rowCount: 2,
          license: '',
          homepage: ''
        }
      ]
    })
  );
  const entries = [
    finding('a', 'https://commissions.sfplanning.org/a.pdf', 'pdf', 'pdf text'),
    finding('b', 'https://data.sfgov.org/b.json', 'rows'),
    finding('c', 'https://notsf.gov.example.com/c', 'article')
  ];
  write(join(repoRoot, 'reference/findings/f.json'), JSON.stringify({ entries }));
  for (const s of [...pages, 'pdf', 'pdf text', 'rows', 'article']) write(join(rawDir, sha(s)), s);
  return { repoRoot, rawDir };
}

function fakeR2() {
  const store = new Map<string, Buffer>();
  const puts: { key: string; cache: string }[] = [];
  const gets: string[] = [];
  const fail = new Map<string, number>();
  let now = 0;
  let most = 0;
  const flaky = async (key: string) => {
    most = Math.max(most, ++now);
    await new Promise((r) => setImmediate(r)); // the other transfers start meanwhile
    now--;
    const n = fail.get(key) ?? 0;
    if (n > 0) {
      fail.set(key, n - 1);
      throw new Error('flaky');
    }
  };
  const target: NonNullable<TransferOpts['target']> = {
    exists: async (key) => store.has(key),
    get: async (key, file) => {
      gets.push(key);
      await flaky(key);
      const b = store.get(key);
      if (b) writeFileSync(file, b);
      return b !== undefined;
    },
    put: async (key, file, _type, cache) => {
      await flaky(key);
      puts.push({ key, cache });
      store.set(key, readFileSync(file));
    }
  };
  return { target, store, puts, gets, fail, most: () => most };
}

function lines() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      out: (l: string) => void out.push(l),
      err: (l: string) => void err.push(l),
      sleep: async () => {}
    }
  };
}

const sentKeys = [
  `sources/${sha('page 0')}.json`,
  `sources/${sha('page 1')}.json`,
  `sources/${sha('pdf')}`,
  `sources/${sha('pdf text')}`,
  `sources/${sha('rows')}`
].sort();

describe('archive', () => {
  it('sends each file once, private, several at a time, then a marker for each group', async () => {
    const at = setup();
    const r2 = fakeR2();
    const l = lines();
    expect(await archiveCommand({ ...at, target: r2.target, ...l.io })).toBe(0);
    const markers = archiveGroups(at.repoRoot).groups.map(markerKey);
    expect(r2.puts.map((p) => p.key).sort()).toEqual([...sentKeys, ...markers].sort());
    expect(new Set(r2.puts.map((p) => p.cache))).toEqual(new Set(['private, no-store']));
    expect(r2.most()).toBeGreaterThan(1);
    expect(l.err).toEqual([]);
    expect(l.out).toEqual([
      'src: 2 sent, 0 archived before',
      'documents: 3 sent, 0 archived before',
      `held back, terms unclear: ${sha('article')} https://notsf.gov.example.com/c`
    ]);
  });

  it('probes nothing and sends nothing when the markers are there', async () => {
    const at = setup();
    const r2 = fakeR2();
    await archiveCommand({ ...at, target: r2.target, ...lines().io });
    r2.puts.length = 0;
    r2.gets.length = 0;
    expect(await archiveCommand({ ...at, target: r2.target, ...lines().io })).toBe(0);
    expect(r2.puts).toEqual([]);
    expect(r2.gets).toEqual([]);
  });

  it('never sends over a file already there, and reports one that is not what its name says', async () => {
    const at = setup();
    const r2 = fakeR2();
    r2.store.set(`sources/${sha('page 0')}.json`, Buffer.from('page 0'));
    r2.store.set(`sources/${sha('page 1')}.json`, Buffer.from('other bytes'));
    const l = lines();
    expect(await archiveCommand({ ...at, target: r2.target, ...l.io })).toBe(1);
    expect(r2.puts.map((p) => p.key)).not.toContain(`sources/${sha('page 0')}.json`);
    expect(r2.store.get(`sources/${sha('page 1')}.json`)?.toString()).toBe('other bytes');
    expect(l.err).toEqual([expect.stringMatching(/^page-1\.json: .* hashes to /)]);
    // No marker for the source that failed; the documents have theirs.
    const [src, documents] = archiveGroups(at.repoRoot).groups.map(markerKey);
    expect(r2.store.has(src)).toBe(false);
    expect(r2.store.has(documents)).toBe(true);
  });

  it('tries a flaky call again, and refuses raw bytes that are missing or damaged', async () => {
    const at = setup();
    const r2 = fakeR2();
    r2.fail.set(`sources/${sha('rows')}`, 2);
    rmSync(join(at.rawDir, sha('page 0')));
    writeFileSync(join(at.rawDir, sha('page 1')), 'damaged');
    const l = lines();
    expect(await archiveCommand({ ...at, target: r2.target, ...l.io })).toBe(1);
    expect(r2.store.has(`sources/${sha('rows')}`)).toBe(true);
    expect(l.err.sort()).toEqual([
      expect.stringContaining('neither archived nor in the raw cache'),
      expect.stringMatching(/^page-1\.json: .* hashes to /)
    ]);
    expect(r2.store.has(`sources/${sha('page 1')}.json`)).toBe(false);
  });

  it('archives the files of both locks', async () => {
    const at = setup();
    const page = 'energy page';
    const file = { sha256: sha(page), archiveKey: `sources/${sha(page)}.json`, name: 'p.json' };
    write(
      join(at.repoRoot, 'reference/sizes/sources.lock.json'),
      JSON.stringify({ sources: [{ id: 'sizes-src', files: [file] }] })
    );
    write(join(at.rawDir, sha(page)), page);
    const r2 = fakeR2();
    expect(await archiveCommand({ ...at, target: r2.target, ...lines().io })).toBe(0);
    expect(r2.store.has(`sources/${sha('page 0')}.json`)).toBe(true);
    expect(r2.store.has(file.archiveKey)).toBe(true);
  });
});

describe('restore', () => {
  it('fills an empty cache with what was archived, and names what was held back', async () => {
    const at = setup();
    const r2 = fakeR2();
    await archiveCommand({ ...at, target: r2.target, ...lines().io });
    const rawDir = join(temp(), 'fresh/raw');
    const l = lines();
    expect(await restoreCommand({ ...at, rawDir, target: r2.target, ...l.io })).toBe(0);
    expect(readdirSync(rawDir).sort()).toEqual(
      ['page 0', 'page 1', 'pdf', 'pdf text', 'rows'].map(sha).sort()
    );
    for (const f of readdirSync(rawDir)) expect(sha(readFileSync(join(rawDir, f), 'utf8'))).toBe(f);
    expect(l.out.at(-1)).toBe(
      `not archived, terms unclear: ${sha('article')} https://notsf.gov.example.com/c`
    );
  });

  it('downloads only what is missing', async () => {
    const at = setup();
    const r2 = fakeR2();
    await archiveCommand({ ...at, target: r2.target, ...lines().io });
    const rawDir = temp();
    copyFileSync(join(at.rawDir, sha('page 0')), join(rawDir, sha('page 0')));
    r2.gets.length = 0;
    const l = lines();
    expect(await restoreCommand({ ...at, rawDir, target: r2.target, ...l.io })).toBe(0);
    expect(r2.gets).not.toContain(`sources/${sha('page 0')}.json`);
    expect(l.out[0]).toBe('src: 1 downloaded, 1 here before');
  });

  it('keeps no file whose bytes are not what its hash says, or that is not there', async () => {
    const at = setup();
    const r2 = fakeR2();
    await archiveCommand({ ...at, target: r2.target, ...lines().io });
    r2.store.set(`sources/${sha('page 0')}.json`, Buffer.from('damaged'));
    r2.store.delete(`sources/${sha('pdf')}`);
    const rawDir = temp();
    const l = lines();
    expect(await restoreCommand({ ...at, rawDir, target: r2.target, ...l.io })).toBe(1);
    expect(readdirSync(rawDir).sort()).toEqual(['page 1', 'pdf text', 'rows'].map(sha).sort());
    expect(l.err.sort()).toEqual([
      expect.stringContaining('is not in the archive'),
      expect.stringMatching(/^page-0\.json: .* hashes to /)
    ]);
  });
});

describe('the committed files', () => {
  it('give a key the private folder holds for every source and document', () => {
    const { groups, held } = archiveGroups(realRoot);
    const items = groups.flatMap((g) => g.items);
    expect(items.length).toBeGreaterThan(500);
    expect(items.filter((i) => !/^sources\/[0-9a-f]{64}(\.\w+)?$/.test(i.archiveKey))).toEqual([]);
    expect(held.every((h) => !items.some((i) => i.sha256 === h.sha256))).toBe(true);
  });
});
