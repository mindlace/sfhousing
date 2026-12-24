import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDuck } from '../pipeline/lib/duck';
import { readLock, writeLock } from '../pipeline/lib/lock';
import { main } from './front-report';

const MINI = resolve(import.meta.dirname, '../pipeline/test/fixtures/mini');
const LOCK = join(MINI, 'sources.lock.json');
const RAW = { rawDir: join(MINI, 'raw'), byName: true };

describe('front-report', () => {
  let lines: { out: string[]; err: string[] };
  beforeEach(() => {
    lines = { out: [], err: [] };
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.out.push(l));
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.err.push(l));
  });
  afterEach(() => vi.restoreAllMocks());

  it('prints the locked report, one line a count', async () => {
    expect(await main([LOCK], RAW)).toBe(0);
    const text = lines.out.join('\n').split('\n');
    expect(text).toEqual(
      expect.arrayContaining([
        'fronts.houses 7',
        'fronts.read 2',
        'fronts.guessed 5',
        'fronts.second_try 0',
        'fronts.none.tower 1',
        'fronts.type.AP read 1, guessed 1',
        'fronts.mix_pct.AP read 50, guessed 0',
        'fronts.sides.main 8',
        'fronts.sides.corner 0'
      ])
    );
    expect(text.some((l) => l.startsWith('fronts.held_out_type_pct '))).toBe(true);
  });

  it('counts the houses drawn and names the first ten that are not, by why and type', async () => {
    expect(await main([LOCK], RAW)).toBe(0);
    expect(lines.out).toEqual(expect.arrayContaining(['fronts.drawn 7', 'fronts.drawn.AP 2']));
    expect(lines.out.filter((l) => l.startsWith('fronts.fallback'))).toEqual([]);

    const dir = mkdtempSync(join(tmpdir(), 'sfh-front-report-'));
    const db = await openDuck();
    try {
      cpSync(join(RAW.rawDir, 'building-fronts'), join(dir, 'building-fronts'), {
        recursive: true
      });
      mkdirSync(join(dir, 'building-solids'));
      // two pieces a building, eleven of them bent
      await db.run(
        `COPY (SELECT 'b' || lpad(i::VARCHAR, 2, '0') AS bid, 'FCB' AS type,
                      CASE WHEN i < 11 THEN 'bent' WHEN i = 11 THEN 'no_kit' END AS fallback
               FROM range(13) t(i), range(2))
         TO '${join(dir, 'building-solids/fronts.parquet')}' (FORMAT parquet)`
      );
      lines.out.length = 0;
      expect(await main([LOCK], { rawDir: dir, byName: true })).toBe(0);
      expect(lines.out.slice(-4)).toEqual([
        'fronts.drawn 1',
        'fronts.drawn.FCB 1',
        'fronts.fallback.bent.FCB 11: b00 b01 b02 b03 b04 b05 b06 b07 b08 b09',
        'fronts.fallback.no_kit.FCB 1: b11'
      ]);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says so of a lock with no solids or with older ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-front-report-'));
    const path = join(dir, 'sources.lock.json');
    const { sources } = readLock(LOCK);
    try {
      writeLock(path, { sources: sources.filter((s) => s.id !== 'building-solids') });
      expect(await main([path], RAW)).toBe(0);
      expect(lines.out.at(-1)).toBe('no building-solids: run npm run pipeline -- solids');
      writeLock(path, {
        sources: sources.map((s) =>
          s.id === 'building-solids' ? { ...s, upstreamVersion: 'solids/2 code=-' } : s
        )
      });
      expect(await main([path], RAW)).toBe(0);
      expect(lines.out.at(-1)).toMatch(/is not solids\/3: .*: run npm run pipeline -- solids$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('prints the report as JSON', async () => {
    expect(await main([LOCK, '--json'], RAW)).toBe(0);
    expect(JSON.parse(lines.out[0])).toMatchObject({ houses: 7, read: 2, none: { tower: 1 } });
  });

  it('exits 2 without a lock, and without fronts in it', async () => {
    expect(await main([], RAW)).toBe(2);
    expect(lines.err[0]).toMatch(/^usage: front-report\.ts <lockPath> \[--json\]$/);
    const without = join(MINI, 'lidar.lock.json');
    expect(await main([without], RAW)).toBe(2);
    expect(lines.err[1]).toContain('run npm run pipeline -- fronts');
  });
});
