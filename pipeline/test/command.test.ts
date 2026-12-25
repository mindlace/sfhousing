import { describe, expect, it } from 'vitest';
import { dispatch, parseArgs } from '../lib/command';

/** Runs `argv` on two commands that only say that they ran. */
async function dispatched(argv: string[]) {
  const ran: string[] = [];
  const [out, err]: string[][] = [[], []];
  const step = (name: string) => ({
    help: `makes ${name} [--force]`,
    run: async () => {
      ran.push(name);
      return 3;
    }
  });
  const code = await dispatch(
    argv,
    { solids: step('solids'), build: step('build') },
    {
      before: (cmd) => void ran.push(`before ${cmd}`),
      out: (line) => void out.push(line),
      err: (line) => void err.push(line)
    }
  );
  return { code, ran, out: out.join('\n'), err: err.join('\n') };
}

describe('dispatch', () => {
  it('runs the command and gives its exit code', async () => {
    expect(await dispatched(['solids', '--force'])).toEqual({
      code: 3,
      ran: ['before solids', 'solids'],
      out: '',
      err: ''
    });
  });

  it.each([
    [['solids', '--help']],
    [['solids', '-h']],
    [['solids', '--lock', '--help']],
    [['solids', 'grade', '--force', '--help']],
    [['solids', '--help=true']]
  ])('%j prints that command, and starts nothing', async (argv) => {
    const { code, ran, out, err } = await dispatched(argv);
    expect({ code, ran, err }).toEqual({ code: 0, ran: [], err: '' });
    expect(out).toContain('npm run pipeline -- solids');
    expect(out).toContain('makes solids [--force]');
    expect(out).not.toContain('makes build');
  });

  it('prints every command for --help alone, and with exit 2 for one it does not know', async () => {
    const help = await dispatched(['--help']);
    expect(help).toMatchObject({ code: 0, ran: [], err: '' });
    expect(help.out).toMatch(/^Usage:[^]*makes solids[^]*makes build/);
    for (const argv of [[], ['sollids'], ['sollids', '--help'], ['toString']]) {
      const unknown = await dispatched(argv);
      expect(unknown).toMatchObject({ code: 2, ran: [], out: '' });
      expect(unknown.err).toBe(help.out);
    }
  });
});

describe('parseArgs', () => {
  it('keeps a flag with its value, and the rest in order', () => {
    expect(parseArgs(['roofs', 'grade', '--json', '--lock', 'a.json'])).toEqual({
      cmd: 'roofs',
      positional: ['grade'],
      flags: { json: true, lock: 'a.json' }
    });
  });
});
