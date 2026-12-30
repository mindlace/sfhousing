/** `sizes`, `sizes report`, `sizes known` and `sizes show`, as the command line runs them. */
import { CannotRun } from '../lib/cannot-run';
import { keyOf } from '../lib/key';
import { readJson } from '../lib/store';
import { join } from 'node:path';
import { SIZES_MANIFEST, sizesDir, sizesInputs } from './key';
import { knownSizes, linesOfKnown } from './known-sizes';
import { questionsLeft } from './all-questions';
import { projectSizes } from './projects';
import { readSizes } from './read';
import { linesOf, reportOf } from './report';
import { linesOfSize } from './show';
import { readSources } from './spreads';
import { readAllSources, sizesStep, type At } from './step';

const RUN = 'npx tsx reference/cli.ts sizes';
const out = (l: string): void => console.log(l);
const err = (l: string): void => console.error(l);
const usage = (rest: string): CannotRun => new CannotRun(`usage: ${RUN} ${rest}`);

/** `sizes [--check]` */
export async function makeCommand(args: string[], at: At): Promise<number> {
  const check = args[0] === '--check';
  if (args.length > (check ? 1 : 0)) throw usage('[--check]');
  return sizesStep({ ...at, check, out, err });
}

/** Says so where the committed sizes are not of today's inputs; they are read all the same. */
function sayWhenStale({ repoRoot, dataDir }: At): void {
  const committed = readJson<{ key: string }>(join(sizesDir(dataDir), SIZES_MANIFEST))?.key;
  if (committed !== undefined && committed !== keyOf(sizesInputs(repoRoot, dataDir)))
    err(`the committed sizes are not of these inputs: run ${RUN}`);
}

/** `sizes report [--markdown]`: of the committed sizes. */
export async function reportCommand(args: string[], at: At): Promise<number> {
  const markdown = args[0] === '--markdown';
  if (args.length > (markdown ? 1 : 0)) throw usage('report [--markdown]');
  const sizes = readSizes(at.dataDir);
  sayWhenStale(at);
  const from = readSources(at);
  const { leftOut } = projectSizes(from, sizes.spreads, sizes.things);
  const { things } = from.history;
  const tables = reportOf(sizes, { things, costs: from.costs, leftOut });
  for (const line of linesOf(tables, markdown)) out(line);
  return 0;
}

/** `sizes known`: makes the sizes anew without those read by hand. A report, never a gate. */
export async function knownCommand(args: string[], at: At): Promise<number> {
  if (args.length > 0) throw usage('known');
  const left = questionsLeft(at);
  if (left.length > 0) throw new CannotRun(left.join('\n'));
  for (const line of linesOfKnown(knownSizes(at))) out(line);
  return 0;
}

/** `sizes show <permit:id>`: exit 1 where the thing has no size. */
export async function showCommand(args: string[], at: At): Promise<number> {
  const [key] = args;
  if (args.length !== 1 || !/^[a-z]+:./.test(key)) throw usage('show <permit:id>');
  const sizes = readSizes(at.dataDir);
  sayWhenStale(at);
  const lines = linesOfSize(key, sizes, readAllSources(at));
  if (!lines) {
    err(`${key}: no building, demolition or job of the sizes`);
    return 1;
  }
  for (const line of lines) out(line);
  return 0;
}
