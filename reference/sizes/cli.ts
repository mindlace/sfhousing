import { CannotRun } from '../lib/cannot-run';
import { CASE_OF_WORK } from './case-of-work';
import { questionCommand } from './commands';
import { energyCommand } from './energy';
import { lotsCommand } from './extract';
import { FIGURES } from './figures';
import { knownCommand, makeCommand, reportCommand, showCommand } from './made-commands';
import { ROOMS } from './rooms';
import { SAME_FLOOR } from './same-floor';
import { spreadsCommand } from './spreads';
import { WHOLE_BUILDING } from './whole-building';

type At = { repoRoot: string; dataDir: string };
type SizesCommand = (args: string[], at: At) => Promise<number>;

/** `sizes <name>`, a line each; the name `''` is `sizes` with none, or with flags only. */
export const SIZES_COMMANDS: Record<string, SizesCommand> = {};

SIZES_COMMANDS.fetch = energyCommand;
SIZES_COMMANDS.lots = lotsCommand;
SIZES_COMMANDS.case = questionCommand(CASE_OF_WORK);
SIZES_COMMANDS.rooms = questionCommand(ROOMS);
SIZES_COMMANDS.floor = questionCommand(SAME_FLOOR);
SIZES_COMMANDS.figures = questionCommand(FIGURES);
SIZES_COMMANDS.whole = questionCommand(WHOLE_BUILDING);
SIZES_COMMANDS.spreads = spreadsCommand;
SIZES_COMMANDS[''] = makeCommand;
SIZES_COMMANDS.report = reportCommand;
SIZES_COMMANDS.known = knownCommand;
SIZES_COMMANDS.show = showCommand;

export async function sizesCommand(args: string[], at: At): Promise<number> {
  const named = args.length > 0 && !args[0].startsWith('--');
  const name = named ? args[0] : '';
  if (!Object.hasOwn(SIZES_COMMANDS, name)) {
    const names = Object.keys(SIZES_COMMANDS).filter(Boolean).join(' | ') || '(none yet)';
    console.error(`usage: npx tsx reference/cli.ts sizes <command>; commands: ${names}`);
    return 2;
  }
  try {
    return await SIZES_COMMANDS[name](named ? args.slice(1) : args, at);
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    console.error(e.message);
    return 2;
  }
}
