import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CannotRun } from '../reference/lib/cannot-run';

export interface Io {
  out(line: string): void;
  err(line: string): void;
}
export interface Command {
  run(args: string[], io: Io): Promise<number>;
}

/** Each command's file is loaded only when it is asked for. */
const COMMANDS: Record<string, () => Promise<Command>> = {
  fetch: () => import('./commands/fetch'),
  lots: () => import('./commands/lots'),
  sales: () => import('./commands/sales'),
  market: () => import('./commands/market'),
  record: () => import('./commands/record'),
  measures: () => import('./commands/measures'),
  selftest: () => import('./commands/selftest'),
  start: () => import('./commands/start'),
  'start-check': () => import('./commands/start-check'),
  run: () => import('./commands/run'),
  check: () => import('./commands/check'),
  'homes-lines': () => import('./commands/homes-lines')
};

const USAGE = `usage: npx tsx replay/cli.ts ${Object.keys(COMMANDS).join(' | ')}`;

/** Runs one command and returns the exit code: 0 ran, 1 failed, 2 could not run. */
export async function main(argv: string[], io: Io): Promise<number> {
  const [name = '', ...args] = argv;
  if (!Object.hasOwn(COMMANDS, name)) {
    io.err(USAGE);
    return 2;
  }
  try {
    return await (await COMMANDS[name]()).run(args, io);
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    io.err(e.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2), {
    out: (l) => console.log(l),
    err: (l) => console.error(l)
  });
}
