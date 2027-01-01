// How `npm run pipeline -- <command>` finds its command, and what it says for `--help`.

export interface ParsedArgs {
  cmd: string | undefined;
  positional: string[];
  flags: Record<string, string | true>;
}

/** Parse `<cmd> [positional] [--flag value|--flag]`. */
export function parseArgs(argv: string[]): ParsedArgs {
  const [cmd, ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[a.slice(2)] = next;
        i++;
      } else flags[a.slice(2)] = true;
    } else positional.push(a);
  }
  return { cmd, positional, flags };
}

export interface Command {
  help: string;
  /** Waits for a turn in chreode's queue before it runs. */
  heavy?: boolean | ((args: ParsedArgs) => boolean);
  /**
   * Looks at the line before any turn: for one that `run` cannot take, says why and gives the exit
   * code, else null.
   */
  refuse?: (args: ParsedArgs) => number | null;
  run: (args: ParsedArgs) => Promise<number>;
}

/**
 * The commands that load the machine, so that many agents at once would overload it. Every command
 * is here or in `LIGHT` (pipeline/test/cli.test.ts).
 */
export const HEAVY: Readonly<Record<string, NonNullable<Command['heavy']>>> = {
  outlines: true,
  boxes: true,
  solids: true,
  roofs: true,
  decks: true,
  ground: true,
  fronts: true,
  build: true,
  all: true,
  check: true,
  checks: true,
  fixture: true,
  // The two sources it computes, in parallel; the rest of a fetch waits for the network. Only the
  // LiDAR has a dry run.
  fetch: ({ flags }) =>
    typeof flags.only === 'string' &&
    flags.only
      .split(',')
      .some((id) => id === 'sf-irg-2023' || (id === 'usgs-lidar-sf' && flags['dry-run'] !== true))
};

/**
 * The rest, which mostly wait for the network or read a file. `towers` starts `npm run test:towers`,
 * which waits for its own turn, and nothing when a pass is recorded.
 */
export const LIGHT: readonly string[] = [
  'version',
  'doctor',
  'refiles',
  'roofer-install',
  'cache',
  'upload',
  'verify',
  'quality-doc',
  'towers'
];

const HELP = /^(-h|--help(=.*)?)$/;

function usage(commands: Record<string, Command>): string {
  const lines = Object.entries(commands).map(([n, c]) => `  ${n.padEnd(12)} ${c.help}`);
  return `Usage: npm run pipeline -- <command> [args] [--flag value]\n\nCommands:\n${lines.join('\n')}`;
}

/**
 * Runs the command `argv` names and gives its exit code; 2, with the usage, for one that is not
 * there. `--help` anywhere on the line prints what the command takes and starts nothing: some
 * commands work for an hour or write the lock.
 */
export async function dispatch(
  argv: string[],
  commands: Record<string, Command>,
  a: {
    /** Runs before a command that runs. */
    before: (name: string) => void;
    /** Blocks until a heavy command may run. */
    turn: (label: string) => void;
    out: (text: string) => void;
    err: (text: string) => void;
  }
): Promise<number> {
  const [name] = argv;
  if (name !== undefined && HELP.test(name)) {
    a.out(usage(commands));
    return 0;
  }
  if (name === undefined || !Object.hasOwn(commands, name)) {
    a.err(usage(commands));
    return 2;
  }
  if (argv.some((arg) => HELP.test(arg))) {
    a.out(`Usage: npm run pipeline -- ${name} [args] [--flag value]\n\n${commands[name].help}`);
    return 0;
  }
  a.before(name);
  const args = parseArgs(argv);
  const { heavy, refuse, run } = commands[name];
  const code = refuse?.(args) ?? null;
  if (code !== null) return code;
  if (typeof heavy === 'function' ? heavy(args) : heavy) a.turn(`pipeline:${name}`);
  return run(args);
}
