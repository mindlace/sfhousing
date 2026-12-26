import { describe, expect, it } from 'vitest';
import { dispatch, HEAVY, parseArgs, type Command } from '../lib/command';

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
      turn: (label) => void ran.push(`turn ${label}`),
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

/** What happens, in order, when `argv` names a command of this weight. */
async function weighed(argv: string[], heavy?: Command['heavy']) {
  const done: string[] = [];
  const solids: Command = {
    help: 'makes solids',
    heavy,
    run: async () => {
      done.push('run');
      return 0;
    }
  };
  await dispatch(
    argv,
    { solids },
    {
      before: () => void done.push('before'),
      turn: (label) => void done.push(`turn ${label}`),
      out: () => {},
      err: () => {}
    }
  );
  return done;
}

describe('the turn a heavy command waits for', () => {
  it('is taken once, after what runs before and before the command runs', async () => {
    expect(await weighed(['solids'], true)).toEqual(['before', 'turn pipeline:solids', 'run']);
  });

  it('is not taken by a light command', async () => {
    for (const heavy of [undefined, false])
      expect(await weighed(['solids'], heavy)).toEqual(['before', 'run']);
  });

  it('is taken as a function of the arguments says', async () => {
    const heavy: Command['heavy'] = (args) => args.flags.force === true;
    expect(await weighed(['solids', '--force'], heavy)).toContain('turn pipeline:solids');
    expect(await weighed(['solids'], heavy)).toEqual(['before', 'run']);
  });

  it('is not taken for --help or for a command that is not there', async () => {
    for (const argv of [['solids', '--help'], ['--help'], ['sollids'], []])
      expect(await weighed(argv, true)).toEqual([]);
  });
});

describe('a line that a command refuses', () => {
  const run = async (argv: string[]) => {
    const done: string[] = [];
    const solids: Command = {
      help: 'makes solids',
      heavy: true,
      refuse: (args) => (args.flags.forse === true ? 2 : null),
      run: async () => {
        done.push('run');
        return 0;
      }
    };
    const code = await dispatch(
      argv,
      { solids },
      {
        before: () => void done.push('before'),
        turn: () => void done.push('turn'),
        out: () => {},
        err: () => {}
      }
    );
    return { code, done };
  };

  it('gives its code, takes no turn and does not run', async () => {
    expect(await run(['solids', '--forse'])).toEqual({ code: 2, done: ['before'] });
  });

  it('a sound line goes on', async () => {
    expect(await run(['solids'])).toEqual({ code: 0, done: ['before', 'turn', 'run'] });
  });
});

describe('which commands are heavy', () => {
  const takes = (line: string) => {
    const args = parseArgs(line.split(' '));
    const heavy = HEAVY[args.cmd!];
    return typeof heavy === 'function' ? heavy(args) : heavy === true;
  };

  it.each([
    'towers new 3735063',
    'towers check 3735063',
    'towers score --all',
    'towers --work dir look 3735063',
    'boxes --probe a',
    'ground --fixture',
    'fetch --only usgs-lidar-sf',
    'fetch --only sf-irg-2023 --jobs 8',
    'fetch --only sf-irg-2023 --dry-run',
    'fetch --only datasf-streets,usgs-lidar-sf'
  ])('%s is heavy', (line) => {
    expect(takes(line)).toBe(true);
  });

  it.each([
    'towers list',
    'towers list --json',
    'towers list 3735063',
    'towers',
    'version',
    'fetch',
    'fetch --only datasf-streets',
    'fetch --only usgs-lidar-sf --dry-run',
    'fetch --restore --lidar'
  ])('%s is not', (line) => {
    expect(takes(line)).toBe(false);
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
