import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './cli';

afterEach(() => {
  vi.restoreAllMocks();
});

const run = async (argv: string[]) => {
  const err: string[] = [];
  const out: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((l: unknown) => void err.push(String(l)));
  vi.spyOn(console, 'log').mockImplementation((l: unknown) => void out.push(String(l)));
  const code = await main(argv);
  return { code, err: err.join('\n'), out };
};

describe('the command line', () => {
  it('names lots in its usage', async () => {
    const { code, err } = await run([]);
    expect(code).toBe(2);
    expect(err).toContain('lots [--force]');
  });

  it('refuses key with an argument other than --files <step>, with the usage', async () => {
    for (const argv of [
      ['key', 'bogus'],
      ['key', '--files', 'groups', 'more'],
      ['key', '--files']
    ]) {
      const { code, err, out } = await run(argv);
      expect(code).toBe(2);
      expect(err).toContain('usage:');
      expect(out).toEqual([]);
    }
  });

  it('names history ask and history known in its usage', async () => {
    const { code, err } = await run([]);
    expect(code).toBe(2);
    expect(err).toContain('history ask [--dry-run] [--concurrency <n>]');
    expect(err).toContain('history known [--sample [--seed <n>]]');
  });

  it('refuses history with no step or another, with the usage', async () => {
    for (const argv of [['history'], ['history', 'bogus']]) {
      const { code, err, out } = await run(argv);
      expect(code).toBe(2);
      expect(err).toContain('history takes ask or known');
      expect(out).toEqual([]);
    }
  });

  it('refuses history ask and history known arguments they do not take, before reading anything', async () => {
    for (const argv of [
      ['history', 'ask', '--limit', '5'],
      ['history', 'ask', '--concurrency'],
      ['history', 'ask', '--concurrency', '0'],
      ['history', 'known', '--bogus'],
      ['history', 'known', '--seed', '3'],
      ['history', 'known', '--sample', '--seed', 'x']
    ]) {
      const { code, err, out } = await run(argv);
      expect(code).toBe(2);
      expect(err).toContain('usage:');
      expect(out).toEqual([]);
    }
  });
});
