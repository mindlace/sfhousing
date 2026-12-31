import { afterEach, describe, expect, it, vi } from 'vitest';
import { SIZES_COMMANDS, sizesCommand } from './cli';

const at = { repoRoot: '.', dataDir: '.' };
const added: string[] = [];
const add = (name: string, run: (typeof SIZES_COMMANDS)[string]) => {
  added.push(name);
  SIZES_COMMANDS[name] = run;
};
afterEach(() => {
  for (const name of added.splice(0)) delete SIZES_COMMANDS[name];
  vi.restoreAllMocks();
});

describe('sizes commands', () => {
  it('prints the usage and exits 2 with no command or an unknown one', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await sizesCommand(['constructor'], at)).toBe(2);
    expect(err.mock.calls[0][0]).toContain('usage: npx tsx reference/cli.ts sizes');
  });

  it('runs a command of the table with the arguments after it', async () => {
    const run = vi.fn(async () => 0);
    add('try-named', run);
    expect(await sizesCommand(['try-named', '--force'], at)).toBe(0);
    expect(run.mock.calls).toEqual([[['--force'], at]]);
  });

  it('gives the flags to the command of no name', async () => {
    const run = vi.fn(async () => 0);
    const before = SIZES_COMMANDS[''];
    SIZES_COMMANDS[''] = run;
    try {
      expect(await sizesCommand(['--check'], at)).toBe(0);
      expect(run.mock.calls).toEqual([[['--check'], at]]);
    } finally {
      if (before) SIZES_COMMANDS[''] = before;
      else delete SIZES_COMMANDS[''];
    }
  });
});
