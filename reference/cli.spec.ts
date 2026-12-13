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
});
