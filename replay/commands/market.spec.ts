import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../cli';
import { marketProblems } from './market';

const repoRoot = resolve(import.meta.dirname, '../..');
let cache: string;
let out: string;
let err: string;
const io = {
  out: (l: string) => (out += `${l}\n`),
  err: (l: string) => (err += `${l}\n`)
};

beforeEach(() => {
  cache = mkdtempSync(join(tmpdir(), 'replay-market-'));
  vi.stubEnv('SFH_CACHE_DIR', cache);
  out = '';
  err = '';
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(cache, { recursive: true, force: true });
});

describe('the market with an empty cache', () => {
  // check builds the start state again, from the history gathered afresh into this empty cache.
  it('passes the check, which needs no raw file', { timeout: 90_000 }, async () => {
    expect(marketProblems(repoRoot)).toEqual([]);
    expect(await main(['check'], io)).toBe(0);
    expect(err).toBe('');
  });

  it('cannot gather, and names fetch', async () => {
    expect(await main(['market'], io)).toBe(2);
    expect(err).toContain('npx tsx replay/cli.ts fetch replay-bls-prices');
    expect(out).toBe('');
  });
});
