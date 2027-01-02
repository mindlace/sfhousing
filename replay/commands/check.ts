import { resolve } from 'node:path';
import { isRuntimeAsOn } from '../../reference/runtime';
import type { Io } from '../cli';
import { lotsProblems } from './lots';
import { marketProblems } from './market';
import { salesProblems } from './sales';
import { selftestProblems } from './selftest';
import { START_ENTRIES, startKeyProblems, startProblems } from './start';

type Check = (repoRoot: string) => string[];

/** Each check gives the problems with one set of committed files. */
export const CHECKS = {
  files: [lotsProblems, salesProblems, marketProblems] as Check[],
  /** By its key, or built again, which takes most of a minute. */
  startByKey: startKeyProblems as Check,
  startBuilt: ((repoRoot) => startProblems(repoRoot)) as Check,
  isRuntimeOnMain: (repoRoot: string): boolean => isRuntimeAsOn(repoRoot, START_ENTRIES)
};

/** The start is built again with `--full`, or where Node or a package is not as on main. */
export async function run(args: string[], io: Io, checks = CHECKS): Promise<number> {
  const isFull = args.length === 1 && args[0] === '--full';
  if (args.length > 0 && !isFull) {
    io.err('check takes --full or nothing');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const start = isFull || !checks.isRuntimeOnMain(repoRoot) ? checks.startBuilt : checks.startByKey;
  const stale = [...checks.files, start].flatMap((check) => check(repoRoot));
  // The self-test reads the committed files, so only current ones are worth it.
  const problems = stale.length > 0 ? stale : await selftestProblems(repoRoot);
  for (const problem of problems) io.err(problem);
  if (problems.length > 0) return 1;
  io.out('replay: every committed file is current and the self-test passes');
  return 0;
}
