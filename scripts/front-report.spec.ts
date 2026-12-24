import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
