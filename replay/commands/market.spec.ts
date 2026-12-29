import { appendFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../cli';
import { marketInputs, marketProblems } from './market';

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
  // The whole of `check` is a signoff step of its own (replay:check).
  it('finds the committed market current, with no raw file', () => {
    expect(marketProblems(repoRoot)).toEqual([]);
  });

  it('cannot gather, and names fetch', async () => {
    expect(await main(['market'], io)).toBe(2);
    expect(err).toContain('npx tsx replay/cli.ts fetch replay-bls-prices');
    expect(out).toBe('');
  });
});

describe('what the market is made from', () => {
  it.each([
    'replay/hand/asking-rent.json',
    'replay/hand/office-market.json',
    'replay/hand/hotels-and-shops.json',
    'replay/data/sales/by-year.ndjson.br'
  ])('changes with %s', (path) => {
    // The temporary cache folder stands in for a repository.
    for (const held of [
      'pipeline/enrichment/market.json',
      'pipeline/sources.lock.json',
      'reference/sources.lock.json',
      'replay/commands/market.ts',
      'replay/data/sales',
      'replay/hand',
      'replay/market',
      'replay/sources.lock.json'
    ]) {
      cpSync(join(repoRoot, held), join(cache, held), { recursive: true });
    }
    const before = marketInputs(cache);
    expect(before).toEqual(marketInputs(repoRoot));
    appendFileSync(join(cache, path), '\n');
    expect(marketInputs(cache)).not.toEqual(before);
  });

  it('names every source the new series are read from', () => {
    expect(marketInputs(repoRoot).sources.map((source) => source.id)).toEqual(
      expect.arrayContaining([
        'replay-office-older',
        'replay-downtown-plan',
        'replay-office-broker',
        'replay-office-scorecard',
        'replay-acs-vacant-homes',
        'replay-hvs-metro'
      ])
    );
  });
});
