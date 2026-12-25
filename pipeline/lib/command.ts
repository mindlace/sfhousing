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
  run: (args: ParsedArgs) => Promise<number>;
}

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
  return commands[name].run(parseArgs(argv));
}
