import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { CannotRun } from '../../reference/lib/cannot-run';
import type { Fetcher } from '../../reference/lib/http';
import { fetchSources, lockedFile, type ReplaySource } from './sources';

const SOURCE: ReplaySource = {
  id: 'bls-rent',
  label: 'Rent index',
  license: 'public-domain',
  homepage: 'https://example.test',
  fetch: { type: 'files', files: [{ name: 'rent.json', url: 'https://example.test/rent' }] },
  mustHold: 'REQUEST_SUCCEEDED'
};

let root: string;
let lockPath: string;
let asked: number;

const io = {
  outText: '',
  errText: '',
  out(line: string) {
    this.outText += `${line}\n`;
  },
  err(line: string) {
    this.errText += `${line}\n`;
  }
};

const answering = (body: string): Fetcher => ({
  get: async () => {
    throw new Error('not used');
  },
  download: async (_url, dest) => {
    asked += 1;
    writeFileSync(dest, body);
    return { status: 200, headers: new Headers() };
  }
});

const sources = (...list: unknown[]) =>
  writeFileSync(join(root, 'replay/sources.json'), JSON.stringify({ sources: list }));

const options = (body: string) => ({
  repoRoot: root,
  ids: ['bls-rent'],
  rawDir: sharedCache().raw,
  http: answering(body),
  io
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'replay-sources-'));
  lockPath = join(root, 'replay/sources.lock.json');
  vi.stubEnv('SFH_CACHE_DIR', join(root, 'cache'));
  mkdirSync(join(root, 'replay'));
  mkdirSync(join(root, 'pipeline'));
  writeFileSync(join(root, 'pipeline/sources.lock.json'), '{"sources":[]}');
  sources(SOURCE);
  asked = 0;
  io.outText = io.errText = '';
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("the replay's sources", () => {
  const good = '{"status":"REQUEST_SUCCEEDED"}';

  it('locks a file by its hash and fetches a cached one no more', async () => {
    expect(await fetchSources(options(good))).toBe(0);
    const [entry] = JSON.parse(readFileSync(lockPath, 'utf8')).sources;
    expect(entry).toMatchObject({ id: 'bls-rent', license: 'public-domain' });
    expect(entry.files[0].sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(lockedFile(root, 'bls-rent', 'rent.json').toString()).toBe(good);
    expect(await fetchSources(options(good))).toBe(0);
    expect(asked).toBe(1);
    expect(io.outText).toContain('bls-rent: cached');
  });

  it('says when a source fetched again has other bytes', async () => {
    await fetchSources(options(good));
    rmSync(sharedCache().raw, { recursive: true });
    expect(await fetchSources(options(good))).toBe(0);
    expect(io.outText).not.toContain('changed upstream');
    rmSync(sharedCache().raw, { recursive: true });
    expect(await fetchSources(options(`${good} `))).toBe(0);
    expect(io.outText).toContain('bls-rent: changed upstream');
  });

  it('locks nothing when an answer lacks the text it must hold', async () => {
    expect(await fetchSources(options('{"status":"REQUEST_NOT_PROCESSED"}'))).toBe(1);
    expect(io.errText).toContain('bls-rent');
    expect(existsSync(lockPath)).toBe(false);
  });

  it('refuses a source with no license', async () => {
    sources({ ...SOURCE, license: undefined });
    await expect(fetchSources(options(good))).rejects.toThrow(/bls-rent: .*license/);
    expect(asked).toBe(0);
  });

  it('names the fetch command when a locked file is not in the cache', async () => {
    await fetchSources(options(good));
    rmSync(sharedCache().raw, { recursive: true });
    expect(() => lockedFile(root, 'bls-rent', 'rent.json')).toThrow(CannotRun);
    expect(() => lockedFile(root, 'bls-rent', 'rent.json')).toThrow('npx tsx replay/cli.ts fetch');
    expect(() => lockedFile(root, 'nothing', 'x')).toThrow('npx tsx replay/cli.ts fetch nothing');
  });

  it("reads a file the pipeline locked, and names the pipeline's fetch for it", async () => {
    await fetchSources(options(good));
    writeFileSync(join(root, 'pipeline/sources.lock.json'), readFileSync(lockPath));
    rmSync(lockPath);
    expect(lockedFile(root, 'bls-rent', 'rent.json').toString()).toBe(good);
    rmSync(sharedCache().raw, { recursive: true });
    expect(() => lockedFile(root, 'bls-rent', 'rent.json')).toThrow('npm run pipeline -- fetch');
  });

  it("reads a file the record locked, and names the record's fetch for it", async () => {
    await fetchSources(options(good));
    mkdirSync(join(root, 'reference'));
    writeFileSync(join(root, 'reference/sources.lock.json'), readFileSync(lockPath));
    rmSync(lockPath);
    expect(lockedFile(root, 'bls-rent', 'rent.json').toString()).toBe(good);
    rmSync(sharedCache().raw, { recursive: true });
    expect(() => lockedFile(root, 'bls-rent', 'rent.json')).toThrow(
      'npx tsx reference/cli.ts fetch bls-rent'
    );
  });
});
