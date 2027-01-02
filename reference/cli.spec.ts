import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { main, READS } from './cli';
import { readBy } from './unchanged';

// The steps are routed, never run, here: they would read and write the repository's data.
const made = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('./group/run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./group/run')>()),
  groupCommand: (o: { check?: boolean }) => {
    made.calls.push(['group', o.check]);
    return 0;
  }
}));
vi.mock('./sizes/cli', () => ({
  sizesCommand: async (args: string[]) => {
    made.calls.push(['sizes', ...args]);
    return 0;
  }
}));
const routed = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
const shown = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }));
vi.mock('./history/show', () => ({
  showHistoryCommand: (o: Record<string, unknown>) => {
    shown.calls.push({ command: 'show', dataDir: o.dataDir, args: o.args });
    return 0;
  },
  sampleHistoryCommand: (o: Record<string, unknown>) => {
    shown.calls.push({ command: 'sample', dataDir: o.dataDir, args: o.args });
    return 0;
  }
}));
vi.mock('./history/report', () => ({
  reportOf: (_root: string, _data: string, o: { markdown?: boolean; unsure?: boolean }) =>
    `report ${o.markdown ? 'markdown' : 'plain'}${o.unsure ? ' all unsure' : ''}`
}));
vi.mock('./history/run', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./history/run')>()),
  historyCommand: (o: Record<string, unknown>) => {
    routed.calls.push({
      repoRoot: o.repoRoot,
      dataDir: o.dataDir,
      check: o.check,
      force: o.force,
      report: typeof o.report === 'function' ? (o.report as () => string)() : undefined
    });
    return 0;
  }
}));

afterEach(() => {
  vi.restoreAllMocks();
});

/** Main is taken to differ, so that what is routed does not depend on the branch. */
const run = async (argv: string[], isAsOnMain: Parameters<typeof main>[1] = () => false) => {
  const err: string[] = [];
  const out: string[] = [];
  vi.spyOn(console, 'error').mockImplementation((l: unknown) => void err.push(String(l)));
  vi.spyOn(console, 'log').mockImplementation((l: unknown) => void out.push(String(l)));
  const code = await main(argv, isAsOnMain);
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

  it('refuses archive and restore with an argument, before any transfer', async () => {
    for (const command of ['archive', 'restore']) {
      const { code, err, out } = await run([command, 'datasf-inspections']);
      expect(code).toBe(2);
      expect(err).toContain(`${command} takes nothing`);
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
    expect(err).toContain('history [--check] [--force] [--markdown] [--unsure]');
    expect(err).toContain(
      'key [--files evidence|lots|groups|history-things|history-projects|sizes]'
    );
  });

  it('routes history and history --check to the history step', async () => {
    routed.calls = [];
    expect((await run(['history'])).code).toBe(0);
    expect((await run(['history', '--check'])).code).toBe(0);
    expect((await run(['history', '--force'])).code).toBe(0);
    const at = { repoRoot: resolve(import.meta.dirname, '..') };
    const dataDir = join(at.repoRoot, 'reference/data');
    expect(routed.calls).toEqual([
      { ...at, dataDir, check: false, force: false, report: 'report plain' },
      { ...at, dataDir, check: true, force: false },
      { ...at, dataDir, check: false, force: true, report: 'report plain' }
    ]);
  });

  it('prints the report as markdown with history --markdown, and none under --check', async () => {
    routed.calls = [];
    expect((await run(['history', '--markdown'])).code).toBe(0);
    expect((await run(['history', '--check', '--markdown'])).code).toBe(0);
    expect((await run(['history', '--unsure'])).code).toBe(0);
    expect((await run(['history', '--markdown', '--unsure'])).code).toBe(0);
    expect(routed.calls.map((c) => c.report)).toEqual([
      'report markdown',
      undefined,
      'report plain all unsure',
      'report markdown all unsure'
    ]);
  });

  it('routes history show and history sample, with their arguments, to the written history', async () => {
    shown.calls = [];
    routed.calls = [];
    expect((await run(['history', 'show', 'permit:201305015894'])).code).toBe(0);
    expect(
      (await run(['history', 'sample', '--seed', 'x', '--count', '3', '--kind', 'building'])).code
    ).toBe(0);
    const dataDir = join(resolve(import.meta.dirname, '..'), 'reference/data');
    expect(shown.calls).toEqual([
      { command: 'show', dataDir, args: ['permit:201305015894'] },
      { command: 'sample', dataDir, args: ['--seed', 'x', '--count', '3', '--kind', 'building'] }
    ]);
    expect(routed.calls).toEqual([]);
  });

  it('names history show, history sample and --markdown in its usage', async () => {
    const { err } = await run([]);
    expect(err).toContain('history [--check] [--force] [--markdown] [--unsure]');
    expect(err).toContain('history show <permit|case|building>:<id> | project:<id> | lot:<id>');
    expect(err).toContain('history sample [--seed <text>] [--count <n>] [--kind <kind>]');
  });

  it('refuses history with another step or argument, with the usage', async () => {
    routed.calls = [];
    for (const argv of [
      ['history', 'bogus'],
      ['history', '--check', '--limit']
    ]) {
      const { code, err, out } = await run(argv);
      expect(code).toBe(2);
      expect(err).toContain(
        'history takes --check, --force, --markdown, --unsure, show, sample, ask or known'
      );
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

  it('lists the files the key of the sizes covers', async () => {
    const { code, out } = await run(['key', '--files', 'sizes']);
    expect(code).toBe(0);
    expect(out).toContain('reference/sizes/step.ts');
    expect(out).toContain('reference/rules/sizes-whole-building.json');
    expect(out).toContain('reference/known/sizes-rooms.json');
    expect(out).toContain('reference/hand/sizes.json');
    // What only reports on the sizes makes none of them.
    expect(out).not.toContain('reference/sizes/report.ts');
    expect(out).not.toContain('reference/sizes/known-sizes.ts');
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

  it('names imagery list and imagery prepare in its usage', async () => {
    const { code, err } = await run([]);
    expect(code).toBe(2);
    expect(err).toContain('imagery list [--json]');
    expect(err).toContain('imagery prepare [--site <lot>] [--cache-only]');
    expect(err).toContain('imagery greenness <site> --role first|second|earth');
    expect(err).toContain('imagery check [--dir <dir>]');
    expect(err).toContain('imagery take <site> --role first|second|earth');
    expect(err).not.toContain('take <site> --role first|second|earth [--dir');
  });

  it('refuses imagery arguments it does not take, before reading anything', async () => {
    for (const argv of [
      ['imagery'],
      ['imagery', 'bogus'],
      ['imagery', 'list', '--bogus'],
      ['imagery', 'prepare', '--site'],
      ['imagery', 'prepare', '--site', '--cache-only'],
      ['imagery', 'prepare', '--bogus'],
      ['imagery', 'greenness'],
      ['imagery', 'greenness', '--json'],
      ['imagery', 'greenness', '4591D144', 'extra'],
      ['imagery', 'greenness', '4591D144'],
      ['imagery', 'greenness', '4591D144', '--role', 'person'],
      ['imagery', 'check', '--dir'],
      ['imagery', 'check', '--bogus'],
      ['imagery', 'take'],
      ['imagery', 'take', '4591D144'],
      ['imagery', 'take', '4591D144', '--role', 'person'],
      ['imagery', 'take', '4591D144', '--role', 'first', '--dir'],
      ['imagery', 'take', '4591D144', '--role', 'second', '--dir', 'reference/hand/imagery'],
      ['imagery', 'take', '--role', 'first']
    ]) {
      const { code, err, out } = await run(argv);
      expect(code).toBe(2);
      expect(err).toContain('usage:');
      expect(out).toEqual([]);
    }
  });
});

describe('a check of what main has checked', () => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const steps = ['group', 'history', 'sizes'] as const;

  it.each(steps)('%s --check stops when nothing it reads differs from main', async (step) => {
    made.calls = [];
    routed.calls = [];
    const asked: unknown[] = [];
    const got = await run([step, '--check'], (...of) => {
      asked.push(of);
      return true;
    });
    expect(got).toEqual({
      code: 0,
      out: [`${step}: nothing it reads differs from origin/main, whose signoff checked it`],
      err: ''
    });
    expect(asked).toEqual([[repoRoot, READS[step]]]);
    expect([...made.calls, ...routed.calls]).toEqual([]);
  });

  it('runs the step when something does', async () => {
    made.calls = [];
    routed.calls = [];
    for (const step of steps) expect((await run([step, '--check'])).code).toBe(0);
    expect(made.calls).toEqual([
      ['group', true],
      ['sizes', '--check']
    ]);
    expect(routed.calls).toHaveLength(1);
  });

  it('asks nothing of main for a step with no --check, or with more than that', async () => {
    made.calls = [];
    routed.calls = [];
    const never = () => {
      throw new Error('asked');
    };
    for (const argv of [
      ['group'],
      ['group', '--check', '--markdown'],
      ['sizes'],
      ['history'],
      ['history', '--check', '--check'],
      ['history', '--force', '--check']
    ])
      expect((await run(argv, never)).code).toBe(0);
    expect(made.calls).toHaveLength(3);
    expect(routed.calls).toHaveLength(3);
  });

  it('refuses an unknown flag beside --check, as on main as not', async () => {
    for (const step of ['group', 'history'])
      for (const argv of [
        [step, '--check', '--bogus'],
        [step, '--bogus', '--check']
      ])
        expect((await run(argv, () => true)).code).toBe(2);
  });

  it("compares every file that the steps' keys cover", async () => {
    const keys = {
      groups: 'group',
      'history-things': 'history',
      'history-projects': 'history',
      sizes: 'sizes'
    } as const;
    for (const [key, step] of Object.entries(keys)) {
      const { entry, folders } = READS[step];
      const read = readBy(repoRoot, entry, folders);
      const { out } = await run(['key', '--files', key]);
      expect(out.length).toBeGreaterThan(10);
      const isRead = (file: string) => read.some((r) => file === r || file.startsWith(`${r}/`));
      expect(out.filter((file) => !isRead(file))).toEqual([]);
    }
  });
});
