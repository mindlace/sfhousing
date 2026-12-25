// `npm run pipeline -- checks <v>`: the three checks a dataset has to pass before it is uploaded,
// run at the same time, and once for a simulation and the code that checks it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseManifest } from '../../src/lib/data/manifest';
import { productsDir } from '../groups/saved';
import { writeFileAtomic } from '../lib/atomic';
import type { RunResult, run } from '../lib/exec';
import { fileHashes } from '../lib/group-key';
import { importClosure, treeReader, type ReadFile } from '../lib/import-closure';
import { canonicalJson } from '../lib/lock';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/** The checks, in the order their output is printed. */
const CHECKS = [
  { name: 'record check', script: 'scripts/record-check.ts' },
  { name: 'effect audit', script: 'scripts/effect-audit.ts' },
  { name: 'reach check', script: 'scripts/reach-check.ts' }
] as const;

/**
 * The files whose text can change what a check says of a simulation, sorted: the three scripts and
 * all they import, so the engine, the verdicts and the accepted misses. By path the scripts read
 * only the simulation's own files and the manifest, of which no map file's address counts.
 */
export function checksFiles(repoRoot: string, read: ReadFile = treeReader(repoRoot)): string[] {
  const scripts = CHECKS.map((check) => check.script);
  return importClosure(repoRoot, scripts, read);
}

/**
 * What a pass of the checks is recorded under: 16 hex over the simulation's key and the bytes of
 * `checksFiles` on the tree at `repoRoot`. As in a group's key, installed packages are not in it.
 */
export function checksKey(
  repoRoot: string,
  simulationKey: string,
  read: ReadFile = treeReader(repoRoot)
): string {
  const body = {
    form: 1,
    simulation: simulationKey,
    files: fileHashes(checksFiles(repoRoot, read), read)
  };
  return createHash('sha256').update(canonicalJson(body)).digest('hex').slice(0, 16);
}

/** Where a pass under `key` is recorded: on this machine, for every worktree. */
export const passFile = (key: string): string => join(productsDir(), 'checks', `${key}.json`);

/** Whether the three checks are recorded as passed under `key`; false for a damaged record. */
export function checksPassed(key: string): boolean {
  if (!existsSync(passFile(key))) return false;
  try {
    const record = JSON.parse(readFileSync(passFile(key), 'utf8')) as { key?: unknown } | null;
    return record?.key === key;
  } catch {
    return false;
  }
}

/** Records that the three checks passed under `key`, on the simulation of the version `on` names. */
export function recordPass(key: string, on: { simulation: string; version: string }): void {
  mkdirSync(dirname(passFile(key)), { recursive: true });
  const record = { schema: 1, key, ...on, passedAt: new Date().toISOString() };
  writeFileAtomic(passFile(key), JSON.stringify(record));
}

type Outcome = 'passed' | 'did not pass' | 'could not run';

/**
 * What a check's end says. A check prints its report whatever it finds, so an exit 1 without one
 * is no miss: Node ends with 1 too when an error stops it, and `run` gives 1 for a killed process.
 */
function outcomeOf({ code, stdout }: RunResult): Outcome {
  if (code === 0) return 'passed';
  return code === 1 && stdout.trim() !== '' ? 'did not pass' : 'could not run';
}

/**
 * Runs the three checks at once, each in a process of its own, on `<outRoot>/<version>` and prints
 * the whole output of each, one after another. Records the pass when all three exit 0; with one
 * recorded for this simulation and this tree's checks it runs nothing. 1: a check did not pass;
 * 2: one could not run, or the dataset is none that a pass can be recorded for.
 */
export async function runChecks(a: {
  version: string;
  run: typeof run;
  /** The tree whose checks run (default: this one). */
  repoRoot?: string;
  /** The folder of built datasets (default: the tree's `pipeline/out`). */
  outRoot?: string;
  log?: (line: string) => void;
}): Promise<0 | 1 | 2> {
  const { version } = a;
  const log = a.log ?? ((line: string) => console.log(line));
  const repoRoot = a.repoRoot ?? REPO_ROOT;
  const dir = join(a.outRoot ?? join(repoRoot, 'pipeline/out'), version);
  if (!existsSync(join(dir, 'manifest.json'))) {
    log(`no built dataset ${version} at ${dir}`);
    return 2;
  }
  let simulation: string | undefined;
  try {
    simulation = parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))).groups
      ?.simulation;
  } catch (e) {
    log(`cannot read ${dir}/manifest.json: ${(e as Error).message}`);
    return 2;
  }
  if (simulation === undefined) {
    log(`the manifest of ${version} names no groups, so no pass can be recorded: rebuild`);
    return 2;
  }
  const key = checksKey(repoRoot, simulation);
  if (checksPassed(key)) {
    log(
      `the checks passed for simulation ${simulation} with this code, nothing to run ` +
        `(delete ${passFile(key)} to run them again)`
    );
    return 0;
  }

  const names = CHECKS.map((check) => check.name).join(', ');
  log(`${names}: running together on ${version}, simulation ${simulation} (about 4 minutes)`);
  const ends = await Promise.all(
    CHECKS.map(async ({ script }): Promise<RunResult> => {
      try {
        return await a.run('npx', ['tsx', script, dir], { cwd: repoRoot });
      } catch (e) {
        return { stdout: '', stderr: (e as Error).message, code: 2 };
      }
    })
  );
  const outcomes = ends.map(outcomeOf);
  ends.forEach(({ stdout, stderr }, i) => {
    log(`${CHECKS[i].name}: ${outcomes[i]}`);
    for (const text of [stdout, stderr]) if (text !== '') log(text.replace(/\n$/, ''));
  });

  if (outcomes.some((outcome) => outcome !== 'passed')) {
    const summary = CHECKS.map(({ name }, i) => `${name} ${outcomes[i]}`).join(', ');
    log(`${summary}: nothing is recorded`);
    return outcomes.includes('could not run') ? 2 : 1;
  }
  // The processes read the code after the key did.
  if (checksKey(repoRoot, simulation) !== key) {
    log('the checks passed, but their code changed while they ran: nothing is recorded. Run again');
    return 2;
  }
  recordPass(key, { simulation, version });
  log(`the three checks passed: recorded in ${passFile(key)}`);
  return 0;
}
