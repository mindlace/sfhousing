// `npm run pipeline -- checks <v>`: what a dataset has to pass before it is uploaded, run at the
// same time: three checks of its simulation, once for a simulation and the code that checks it, and
// the tests of every hand-made tower (tower-checks.ts), which have a record of their own.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { manifestFiles, parseManifest, type Manifest } from '../../src/lib/data/manifest';
import {
  changedFile,
  productsDir,
  savedGroup,
  type GroupFolders,
  type GroupList
} from '../groups/saved';
import { writeFileAtomic } from '../lib/atomic';
import { addressFiles } from '../lib/content-address';
import type { RunResult, run } from '../lib/exec';
import { fileHashes } from '../lib/group-key';
import { importClosure, treeReader, type ReadFile } from '../lib/import-closure';
import { installedPackages, otherVersions } from '../lib/installed-packages';
import { canonicalJson } from '../lib/lock';
import { runTowerChecks } from './tower-checks';

const REPO_ROOT = resolve(import.meta.dirname, '../..');

/** The checks of the simulation, in the order their output is printed. */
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
 * `checksFiles` on the tree at `repoRoot`. As in a group's key, installed packages are not in it: a
 * pass names them (`checksMadeWith`).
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

/**
 * One hash of every file the checks read of a simulation: name and sha256 of each published file
 * and each of the record check's. Two builds may make other files under one key.
 */
export function listHash(list: Pick<GroupList, 'files' | 'checkFiles'>): string {
  const hashes = (files: GroupList['files']) =>
    files.map((f) => [f.name, f.sha256]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = { files: hashes(list.files), checkFiles: hashes(list.checkFiles) };
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}

/** What runs the checks here that `checksKey` does not cover, as a group's list names it. */
export function checksMadeWith(
  repoRoot: string,
  read: ReadFile = treeReader(repoRoot)
): Record<string, string> {
  return {
    ...installedPackages(repoRoot, checksFiles(repoRoot, read), read),
    node: process.versions.node,
    platform: `${process.platform}-${process.arch}`
  };
}

const passSchema = z.object({
  key: z.string(),
  /** `listHash` of the files that were checked. */
  files: z.string(),
  packages: z.record(z.string(), z.string())
});
type Pass = z.infer<typeof passSchema>;

/**
 * The recorded pass of the three checks under `key` on the files whose `listHash` is `files`; null
 * when there is none, when it is for other files or does not say for which, and when it is damaged.
 */
export function recordedPass(key: string, files: string): Pass | null {
  if (!existsSync(passFile(key))) return null;
  try {
    const pass = passSchema.parse(JSON.parse(readFileSync(passFile(key), 'utf8')));
    return pass.key === key && pass.files === files ? pass : null;
  } catch {
    return null;
  }
}

/** Says which versions here are not those `pass` was made with; null when all are the same. */
export function otherChecksNote(pass: Pass, repoRoot: string): string | null {
  const others = otherVersions(pass.packages, checksMadeWith(repoRoot));
  if (others.length === 0) return null;
  return (
    `the checks passed with ${others.join(', ')}: ` +
    `delete ${passFile(pass.key)} to run them again with what is here`
  );
}

/** Records under `key` that the three checks passed on the version and the files `on` names. */
export function recordPass(
  key: string,
  on: Omit<Pass, 'key'> & { simulation: string; version: string }
): void {
  mkdirSync(dirname(passFile(key)), { recursive: true });
  const record = { schema: 1, key, ...on, passedAt: new Date().toISOString() };
  writeFileAtomic(passFile(key), JSON.stringify(record));
}

/** The manifest's fields for the files the simulation makes; the others are the map's. */
const OF_SIMULATION = /^(neighborhoods|transit|scenarios\.|chunks\.)/;

const readManifest = (dir: string): Manifest =>
  parseManifest(JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')));

/**
 * Names the first file in the folders `at` that is not the one `list` names, or that the manifest
 * and `list` do not name by the same address; null when there is none. The checks find a file by
 * the manifest, whose code no key of theirs covers: one it leaves out would go unchecked.
 */
async function otherFile(list: GroupList, at: GroupFolders): Promise<string | null> {
  const manifest = join(at.outDir, 'manifest.json');
  let named: Map<string, string>;
  try {
    const own = manifestFiles(readManifest(at.outDir)).filter((f) => OF_SIMULATION.test(f.key));
    named = new Map(own.map((f) => [f.name, f.url]));
  } catch (e) {
    return `${manifest} cannot be read (${(e as Error).message})`;
  }
  const listed = new Map(list.files.map((f) => [f.name, f.url]));
  const other = [...listed.keys(), ...named.keys()].find((n) => named.get(n) !== listed.get(n));
  if (other !== undefined)
    return `${manifest} and the saved list do not name ${other} by the same address`;
  const folders = [
    { dir: at.outDir, files: list.files },
    { dir: at.workingDir, files: list.checkFiles }
  ];
  for (const { dir, files } of folders) {
    const missing = files.find((f) => !existsSync(join(dir, f.name)));
    if (missing) return `${join(dir, missing.name)} is missing`;
    const names = files.map((f) => f.name);
    const changed = changedFile(files, await addressFiles(dir, names));
    if (changed !== null) return `${join(dir, changed)} is not the file that was saved`;
  }
  return null;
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
 * Runs the three checks and the towers' tests at once, each in a process of its own, the three on
 * `<outRoot>/<version>`, and prints the whole output of each, one after another. Records the pass
 * of the three when all of them exit 0, and the towers' apart; what has a pass recorded, the three
 * for these files and this tree's checks, is not run. The files, and what the manifest names, have
 * to be those of the saved simulation, before the checks and after them.
 * 1: a check or a tower did not pass; 2: one could not run, or the dataset is none that a pass can
 * be recorded for.
 */
export async function runChecks(a: {
  version: string;
  run: typeof run;
  /** The tree whose checks run (default: this one). */
  repoRoot?: string;
  /** The folder of built datasets (default: the tree's `pipeline/out`). */
  outRoot?: string;
  /** The folder of the builds' working files (default: the tree's `pipeline/.cache/derived`). */
  derivedRoot?: string;
  /** Checks every tower (default: `runTowerChecks` on the same tree). */
  towers?: () => Promise<0 | 1 | 2>;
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
    simulation = readManifest(dir).groups?.simulation;
  } catch (e) {
    log(`cannot read ${dir}/manifest.json: ${(e as Error).message}`);
    return 2;
  }
  if (simulation === undefined) {
    log(`the manifest of ${version} names no groups, so no pass can be recorded: rebuild`);
    return 2;
  }
  let list: GroupList;
  try {
    const saved = await savedGroup('simulation', simulation);
    if (!saved) {
      log(`simulation ${simulation} is not saved on this machine, so there is no list: rebuild`);
      return 2;
    }
    list = saved.list;
  } catch (e) {
    log((e as Error).message);
    return 2;
  }
  // The record check reads its two files where the build of this tree wrote them.
  const derivedRoot = a.derivedRoot ?? join(repoRoot, 'pipeline/.cache/derived');
  const folders = { outDir: dir, workingDir: join(derivedRoot, version) };
  const before = await otherFile(list, folders);
  if (before !== null) {
    log(`${before} for simulation ${simulation}, so no pass can be recorded: rebuild`);
    return 2;
  }
  const towersSaid: string[] = [];
  const towers =
    a.towers ??
    (() => runTowerChecks({ run: a.run, repoRoot, log: (line) => void towersSaid.push(line) }));
  const three = { list, folders, simulation, version, repoRoot, run: a.run, log };
  const ends = await Promise.all([runThree(three), towers()]);
  for (const line of towersSaid) log(line);
  return ends.includes(2) ? 2 : ends.includes(1) ? 1 : 0;
}

/** Runs the three checks on the files of `list` in `folders`, or nothing when they have a pass. */
async function runThree(a: {
  list: GroupList;
  folders: GroupFolders;
  simulation: string;
  version: string;
  repoRoot: string;
  run: typeof run;
  log: (line: string) => void;
}): Promise<0 | 1 | 2> {
  const { list, folders, simulation, version, repoRoot, log } = a;
  const files = listHash(list);
  const key = checksKey(repoRoot, simulation);
  const pass = recordedPass(key, files);
  if (pass) {
    log(
      `the three checks passed for simulation ${simulation} with this code, nothing to run ` +
        `(delete ${passFile(key)} to run them again)`
    );
    const note = otherChecksNote(pass, repoRoot);
    if (note !== null) log(note);
    return 0;
  }
  const packages = checksMadeWith(repoRoot);

  const names = CHECKS.map((check) => check.name).join(', ');
  log(`${names}: running together on ${version}, simulation ${simulation} (about 4 minutes)`);
  const ends = await Promise.all(
    CHECKS.map(async ({ script }): Promise<RunResult> => {
      try {
        return await a.run('npx', ['tsx', script, folders.outDir], { cwd: repoRoot });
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
  // The processes read the files and the code after they were looked at above.
  const after = await otherFile(list, folders);
  if (after !== null) {
    log(`the checks passed, but by now ${after}: nothing is recorded. Rebuild and run again`);
    return 2;
  }
  if (checksKey(repoRoot, simulation) !== key) {
    log('the checks passed, but their code changed while they ran: nothing is recorded. Run again');
    return 2;
  }
  recordPass(key, { files, packages, simulation, version });
  log(`the three checks passed: recorded in ${passFile(key)}`);
  return 0;
}
