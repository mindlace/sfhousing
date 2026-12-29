import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../cli';
import { readSeries } from '../market/series';
import { readHomeSales } from '../sales/by-year';
import { salesProblems } from './sales';

const repoRoot = resolve(import.meta.dirname, '../..');
let cache: string;
let out: string;
let err: string;
const io = {
  out: (l: string) => (out += `${l}\n`),
  err: (l: string) => (err += `${l}\n`)
};

beforeEach(() => {
  cache = mkdtempSync(join(tmpdir(), 'replay-sales-'));
  vi.stubEnv('SFH_CACHE_DIR', cache);
  out = '';
  err = '';
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(cache, { recursive: true, force: true });
});

/** Pearson's correlation of two series of one length. */
function correlation(a: number[], b: number[]): number {
  const off = (xs: number[]) => {
    const mean = xs.reduce((sum, x) => sum + x, 0) / xs.length;
    return xs.map((x) => x - mean);
  };
  const [x, y] = [off(a), off(b)];
  const dot = (p: number[], q: number[]) => p.reduce((sum, v, i) => sum + v * q[i], 0);
  return dot(x, y) / Math.sqrt(dot(x, x) * dot(y, y));
}

const changes = (xs: number[]) => xs.slice(1).map((x, i) => x / xs[i] - 1);

describe('the committed sales by year', () => {
  it("move as the county's home prices do", () => {
    const sales = readHomeSales(repoRoot);
    expect(sales.map((s) => s.year)).toEqual(Array.from({ length: 18 }, (_, i) => 2007 + i));
    const index = new Map(
      readSeries(repoRoot)
        .filter((p) => p.series === 'home-price-county')
        .map((p) => [Number(p.period), p.value])
    );
    const middle = sales.map((s) => s.middleValue!);
    const price = sales.map((s) => index.get(s.year)!);
    expect(correlation(middle, price)).toBeGreaterThanOrEqual(0.95);
    expect(correlation(changes(middle), changes(price))).toBeGreaterThanOrEqual(0.7);
  });
});

describe('the sales with an empty cache', () => {
  // The whole of `check` is a signoff step of its own (replay:check).
  it('finds the committed sales current, with no raw file', () => {
    expect(salesProblems(repoRoot)).toEqual([]);
  });

  it('cannot read the rolls, and names fetch', async () => {
    expect(await main(['sales'], io)).toBe(2);
    expect(err).toContain('npx tsx replay/cli.ts fetch replay-assessor-roll');
    expect(out).toBe('');
  });
});
