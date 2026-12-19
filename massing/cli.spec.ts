import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CannotRun } from './lib/cannot-run';

vi.mock('./population/build', () => ({
  buildPopulation: vi.fn(async () => {
    throw new CannotRun(
      'datasf-parcels: missing raw file\nrun npm run pipeline -- fetch --restore'
    );
  }),
  writeSample: vi.fn()
}));

const { main, picksSets, readRuns, reportRefusal, roundTripReport } = await import('./cli');
const { syntheticPopulation } = await import('./test/fixtures');
const { CannotRun: CannotRunError } = await import('./lib/cannot-run');
const { runFileName } = await import('./judge/run-files');
const { STRATEGIES } = await import('./strategies/registry');

describe('the massing judge command line', () => {
  afterEach(() => vi.restoreAllMocks());

  it('exits 2 with the usage for an unknown command', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['nope'])).toBe(2);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    for (const command of ['build', 'score', 'pairs', 'proof', 'imagery']) {
      expect(text).toContain(command);
    }
  });

  it('exits 2 for mesh with no way, no lot or a way it does not know', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['mesh'])).toBe(2);
    expect(await main(['mesh', 'refit'])).toBe(2);
    expect(await main(['mesh', 'nope', 'L0001'])).toBe(2);
    expect(await main(['mesh', 'copy', '--bad'])).toBe(2);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).toContain('mesh takes: <strategy|copy|round-trip> <lot>...');
    expect(text).toContain('no way named nope');
  });

  it('exits 2 for sides with no subcommand, a missing reader or an unknown sheet', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['sides'])).toBe(2);
    expect(await main(['sides', 'report', 'x-sheet.json'])).toBe(2);
    expect(await main(['sides', 'sheet', '--seed', 'a'])).toBe(2);
    expect(await main(['sides', 'report', 'no-such-sheet.json', '--reader', 'r'])).toBe(2);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).toContain('sides takes: sheet');
    expect(text).toContain('no sides sheet named no-such-sheet.json');
  });

  it('exits 2 for a flair flag it does not know or one with no value', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['flair', '--bad'])).toBe(2);
    expect(await main(['flair', '--run'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('flair [--run');
  });

  it('refuses --write-report with --group, and a group out of range', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['score', '--group', '0', '--write-report'])).toBe(2);
    expect(await main(['score', '--group', '7'])).toBe(2);
    expect(err).toHaveBeenCalledTimes(2);
    err.mockRestore();
  });

  it('refuses --reuse with an unknown strategy before loading anything', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['score', 'nope', '--reuse'])).toBe(2);
    expect(err).toHaveBeenCalled();
  });

  it('exits 2 for a roundtrip flag it does not know, a group out of range or a stage it lacks', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['roundtrip', '--bad'])).toBe(2);
    expect(await main(['roundtrip', '--group', '7'])).toBe(2);
    expect(await main(['roundtrip', '--stage', 'nope'])).toBe(2);
    expect(await main(['roundtrip', '--stage'])).toBe(2);
    expect(err).toHaveBeenCalledTimes(4);
  });

  it('prints the round trip beside refit and the gate, scoring refit when it has no run file', () => {
    const lines: string[] = [];
    const empty = mkdtempSync(join(tmpdir(), 'roundtrip-'));
    try {
      const code = roundTripReport(syntheticPopulation(), empty, 'volume', undefined, (l) =>
        lines.push(l)
      );
      expect([0, 1]).toContain(code);
      const text = lines.join('\n');
      expect(text).toContain('| Band | Round trip | Refit |');
      expect(text).toContain('| All bands |');
      expect(text).toContain('builds:');
      expect(text).toMatch(/round trip gate: (passed|failed)/);
      expect(code).toBe(text.includes('round trip gate: failed') ? 1 : 0);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  }, 60_000);

  it('scores refit again from its stored run: the stored score is never printed', async () => {
    const pop = syntheticPopulation();
    const { refit } = await import('./strategies/refit');
    const { runStrategy } = await import('./judge/run');
    const { scoreRun } = await import('./judge/score');
    const { writeJsonGz } = await import('./lib/gz');
    const run = runStrategy(pop, refit, 0);
    const fresh = scoreRun(pop, run);
    const stale = JSON.parse(JSON.stringify(fresh));
    stale.tellingApart.headline.estimate = 0.01;
    stale.tellingApart.byBand = stale.tellingApart.byBand.map((i: object) => ({
      ...i,
      estimate: 0.01
    }));
    const dir = mkdtempSync(join(tmpdir(), 'roundtrip-stale-'));
    try {
      writeJsonGz(join(dir, runFileName(refit)), { run, score: stale });
      const lines: string[] = [];
      roundTripReport(pop, dir, 'volume', undefined, (l) => lines.push(l));
      const overall = lines.find((l) => l.startsWith('| All bands |')) ?? '';
      const printed = overall.split('|')[3].trim();
      expect(printed).toBe(fresh.tellingApart.headline.estimate.toFixed(2));
      expect(printed).not.toBe('0.01');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it('prints the lots that gave nothing and the rear yards skipped', () => {
    const lines: string[] = [];
    const empty = mkdtempSync(join(tmpdir(), 'roundtrip-'));
    try {
      roundTripReport(syntheticPopulation(), empty, 'volume', undefined, (l) => lines.push(l));
      const text = lines.join('\n');
      expect(text).toContain('gave nothing');
      expect(text).toContain('rear yards skipped');
      expect(text).toContain('outline fallbacks');
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  }, 60_000);

  it('exits 2 for the pieces stage with the message: it cannot run yet', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['roundtrip', '--stage', 'pieces'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('Task 35');
    expect(() =>
      roundTripReport(syntheticPopulation(), tmpdir(), 'pieces', undefined, () => {})
    ).toThrow(CannotRunError);
  });

  it('exits 2 for imagery without look and a tile index', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['imagery'])).toBe(2);
    expect(await main(['imagery', 'look'])).toBe(2);
    expect(await main(['imagery', 'look', '--sizes'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'look [--sizes <file>] <tile-index>'
    );
  });

  it('exits 2 with the message when a command cannot run', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['build'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('fetch --restore');
  });

  it('exits 2 on a flag build does not know', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['build', '--fast'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('--fast');
  });

  it('exits 2 on a strategy or a check it does not know', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['score', 'nope'])).toBe(2);
    expect(await main(['score', '--seed', '-1'])).toBe(2);
    expect(await main(['proof', '--checks', '1,5'])).toBe(2);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).toContain('unknown strategy: nope');
    expect(text).toContain('no check 5');
  });

  it('exits 2 on a pairs flag it does not know, a bad port or the preview port', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['pairs', '--fast'])).toBe(2);
    expect(await main(['pairs', '--port', 'x'])).toBe(2);
    expect(await main(['pairs', '--port', '4173'])).toBe(2);
    expect(await main(['pairs', '--file'])).toBe(2);
    const text = err.mock.calls.map((c) => String(c[0])).join('\n');
    expect(text).toContain('unknown flag: --fast');
    expect(text).toContain('--port takes a port number');
    expect(text).toContain('4173 belongs to the preview server');
    expect(text).toContain('--file needs a path');
  });

  it('orders the sets of picks by the day made, then by number', () => {
    const dir = mkdtempSync(join(tmpdir(), 'picks-'));
    for (const name of [
      '2026-12-18-building-boxes.json',
      '2026-12-17-2-building-boxes.json',
      '2026-12-17-building-boxes.json',
      'notes.txt'
    ])
      writeFileSync(join(dir, name), '{}');
    expect(picksSets(dir).map((f) => basename(f))).toEqual([
      '2026-12-17-building-boxes.json',
      '2026-12-17-2-building-boxes.json',
      '2026-12-18-building-boxes.json'
    ]);
    expect(picksSets(join(dir, 'none'))).toEqual([]);
  });

  it('refuses --write-report unless every strategy is scored', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['score', 'refit', '--write-report'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      '--write-report needs every strategy scored (today refit pieces parts layout-volume): ' +
        'the report would hold refit alone and replace the committed one'
    );
    expect(reportRefusal(['parts', 'today'])).toBe(
      '--write-report needs every strategy scored (today refit pieces parts layout-volume): ' +
        'the report would hold today parts alone and replace the committed one'
    );
    // none named is every strategy; all five named, in any order, is too
    expect(reportRefusal([])).toBeNull();
    expect(reportRefusal(['layout-volume', 'parts', 'pieces', 'refit', 'today'])).toBeNull();
  });

  it('exits 2 when --checks has no value', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['proof', '--checks'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('--checks needs a value');
  });

  it('refuses proof --file without check 4', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['proof', '--checks', '1', '--file', 'x.json'])).toBe(2);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('exits 2 when proof --file has no value', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['proof', '--checks', '4', '--file'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('--file needs a value');
    err.mockRestore();
  });

  it('exits 2 for a pairs keep flag it does not know', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main(['pairs', 'keep', '--rejudge', '--fast'])).toBe(2);
    expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('pairs keep takes');
    err.mockRestore();
  });

  it('exits 2 for spot and pairs flags it does not take, before loading anything', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const argv of [
      ['spot'],
      ['spot', 'sheet'],
      ['spot', 'sheet', 'nope'],
      ['spot', 'sheet', 'refit', '--group', '9'],
      ['spot', 'sheet', 'refit', '--fast'],
      ['spot', 'pictures'],
      ['spot', 'take'],
      ['spot', 'take', 'set.json', '--reader', 'x'],
      ['spot', 'take', 'set.json', 'file.txt'],
      ['spot', 'take', 'set.json', '--reader', 'x', '--fast', 'file.txt'],
      ['spot', 'leads'],
      ['spot', 'leads', 'set.json'],
      ['spot', 'leads', 'set.json', '--reader', 'x', 'extra'],
      ['pairs', '--new', '--per-strategy', '15'],
      ['pairs', '--new', '--strategies', 'nope'],
      ['pairs', '--per-strategy', '20']
    ])
      expect(await main(argv)).toBe(2);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('reads only the run files of the strategies named', () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-runs-'));
    try {
      expect(() => readRuns(dir, ['refit'])).toThrow(/no refit run/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exits 2 for --new with a --file that exists', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const dir = mkdtempSync(join(tmpdir(), 'massing-set-'));
    try {
      const file = join(dir, 'set.json');
      writeFileSync(file, '{}');
      expect(await main(['pairs', '--new', '--file', file])).toBe(2);
      expect(err.mock.calls.map((c) => String(c[0])).join('\n')).toContain('do not go with');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names the strategy and its run file when a run is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-runs-'));
    try {
      expect(() => readRuns(dir)).toThrow(CannotRun);
      expect(() => readRuns(dir)).toThrow(
        `no today run for these measures (${runFileName(STRATEGIES[0])} in ${dir}): ` +
          'run npx tsx massing/cli.ts score'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
