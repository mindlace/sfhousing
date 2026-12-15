import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main } from './cli';

// `history` is routed, never run, here: it would read and write the repository's data.
const routed = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock('./history/run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./history/run')>()),
  historyCommand: (o: Record<string, unknown>) => {
    routed.calls.push({
      repoRoot: o.repoRoot,
      dataDir: o.dataDir,
      check: o.check,
      force: o.force
    });
    return 0;
  }
}));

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

  it('names history [--check] in its usage', async () => {
    const { err } = await run([]);
    expect(err).toContain('history [--check] [--force]');
    expect(err).toContain('key [--files evidence|lots|groups|history-things|history-projects]');
  });

  it('routes history and history --check to the history step', async () => {
    routed.calls = [];
    expect((await run(['history'])).code).toBe(0);
    expect((await run(['history', '--check'])).code).toBe(0);
    expect((await run(['history', '--force'])).code).toBe(0);
    const at = { repoRoot: resolve(import.meta.dirname, '..') };
    const dataDir = join(at.repoRoot, 'reference/data');
    expect(routed.calls).toEqual([
      { ...at, dataDir, check: false, force: false },
      { ...at, dataDir, check: true, force: false },
      { ...at, dataDir, check: false, force: true }
    ]);
  });

  it('refuses history with another step or argument, with the usage', async () => {
    routed.calls = [];
    for (const argv of [
      ['history', 'bogus'],
      ['history', '--check', '--limit']
    ]) {
      const { code, err, out } = await run(argv);
      expect(code).toBe(2);
      expect(err).toContain('history takes --check, --force, ask or known');
      expect(out).toEqual([]);
    }
    expect(routed.calls).toEqual([]);
  });

  it('lists the files a history key covers', async () => {
    for (const step of ['history-things', 'history-projects']) {
      const { code, out } = await run(['key', '--files', step]);
      expect(code).toBe(0);
      expect(out).toContain(
        `reference/history/${step === 'history-things' ? 'things' : 'projects'}.ts`
      );
    }
    expect((await run(['key', '--files', 'history-bogus'])).code).toBe(2);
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
