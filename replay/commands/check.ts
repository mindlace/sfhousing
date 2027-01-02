import { resolve } from 'node:path';
import { isAsOnMain, type Reads } from '../../reference/unchanged';
import type { Io } from '../cli';
import { OFFICE_LIST_PATH } from '../record/office';
import { LOST_PATH } from '../start/office';
import { lotsProblems } from './lots';
import { marketProblems } from './market';
import { salesProblems } from './sales';
import { selftestProblems } from './selftest';
import { startProblems } from './start';

type Check = (repoRoot: string) => string[];

/**
 * What the start is built from, and it: the history, the sizes and the lists they are read with,
 * the lots, and the readings by hand.
 */
export const START_READS: Reads = {
  entry: 'replay/commands/check.ts',
  folders: ['replay/data', 'replay/hand', 'reference/data', OFFICE_LIST_PATH, LOST_PATH]
};

/** Each check gives the problems with one set of committed files. */
export const CHECKS = {
  files: [lotsProblems, salesProblems, marketProblems] as Check[],
  /** It is built again, which takes most of the time; left out when it is as main has it. */
  start: ((repoRoot) => startProblems(repoRoot)) as Check,
  isStartAsOnMain: (repoRoot: string): boolean => isAsOnMain(repoRoot, START_READS)
};

export async function run(args: string[], io: Io, checks = CHECKS): Promise<number> {
  if (args.length > 0) {
    io.err('check takes nothing');
    return 2;
  }
  const repoRoot = resolve(import.meta.dirname, '../..');
  const stale = checks.files.flatMap((check) => check(repoRoot));
  if (checks.isStartAsOnMain(repoRoot))
    io.out('start: nothing it reads differs from origin/main, whose signoff checked it');
  else stale.push(...checks.start(repoRoot));
  // The self-test reads the committed files, so only current ones are worth it.
  const problems = stale.length > 0 ? stale : await selftestProblems(repoRoot);
  for (const problem of problems) io.err(problem);
  if (problems.length > 0) return 1;
  io.out('replay: every committed file is current and the self-test passes');
  return 0;
}
