import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cacheKept } from '../steps/cache-kept';

const DAY = 24 * 3600 * 1000;
const NOW = Date.UTC(2026, 11, 30);

let root: string;
let lines: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sfh-cache-kept-'));
  lines = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A file of the cache, last used so many days ago. */
function put(path: string, days: number, bytes = 1): string {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.alloc(bytes));
  const then = new Date(NOW - days * DAY);
  utimesSync(file, then, then);
  return file;
}
const run = (clean: boolean): number =>
  cacheKept({ root, clean, now: NOW, out: (line) => lines.push(line) });

const OLD = `kept/boxes/aa/${'a'.repeat(64)}`;
const USED = `kept/boxes/bb/${'b'.repeat(64)}`;

describe('cache kept', () => {
  it('prints a line for each step and the size of the roofs work, and removes nothing', () => {
    const old = put(OLD, 31, 60_000_000);
    put(USED, 29, 60_000_000);
    const temporary = put(`${USED}.tmp-1-ab`, 2);
    put(`kept/solids/cc/${'c'.repeat(64)}`, 0);
    put('roofs-work/k/1_2/points.bin', 90, 50_000_000);
    expect(run(false)).toBe(0);
    expect(lines).toEqual([
      'boxes 2 results 0.1 GB, 1 not used for 30 days',
      'solids 1 results 0.0 GB, 0 not used for 30 days',
      'roofs-work 0.1 GB, not cleared here'
    ]);
    expect([old, temporary].map((f) => existsSync(f))).toEqual([true, true]);
  });

  it('with --clean removes what was not used for 30 days and old temporary files', () => {
    const old = put(OLD, 31);
    const used = put(USED, 29);
    const temporary = put(`${USED}.123.tmp`, 2);
    const writing = put(`${USED}.tmp-1-ab`, 0.5);
    const roofs = put('roofs-work/k/1_2/points.bin', 90);
    expect(run(true)).toBe(0);
    expect([old, used, temporary].map((f) => existsSync(f))).toEqual([false, true, false]);
    expect([writing, roofs].map((f) => existsSync(f))).toEqual([true, true]);
    expect(lines).toContain('boxes: removed 1 not used and 1 temporary');
  });

  it('says so of a cache that holds nothing', () => {
    expect(run(true)).toBe(0);
    expect(lines).toEqual(['roofs-work 0.0 GB, not cleared here']);
  });
});
