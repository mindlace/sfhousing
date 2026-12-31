import { resolve } from 'node:path';
import type { Io } from '../cli';
import { lotsProblems } from './lots';
import { marketProblems } from './market';
import { salesProblems } from './sales';
import { selftestProblems } from './selftest';
import { startProblems } from './start';

/** Each gives the problems with one set of committed files. */
const CHECKS: ((repoRoot: string) => string[])[] = [
  lotsProblems,
  salesProblems,
  marketProblems,
  (repoRoot) => startProblems(repoRoot)
];

export async function run(args: string[], io: Io, checks = CHECKS): Promise<number> {
  if (args.length > 0) {
    io.err('check takes nothing');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const stale = checks.flatMap((check) => check(repoRoot));
  // The self-test reads the committed files, so only current ones are worth it.
  const problems = stale.length > 0 ? stale : await selftestProblems(repoRoot);
  for (const problem of problems) io.err(problem);
  if (problems.length > 0) return 1;
  io.out('replay: every committed file is current and the self-test passes');
  return 0;
}
