// Which towers a run of the tower tests checks: all, or those changed since a commit and a sample
// of the rest, as signoff asks for a change that is not of the code that checks them.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { basename, resolve } from 'node:path';
import { canonicalJson } from '../lib/lock';
import { fileHashes } from '../lib/group-key';
import { treeReader } from '../lib/import-closure';
import { readShapeFiles, shapeFileName, TOWERS_DIR, type ShapeFile } from '../lib/towers/shape';
import { towerCheckFiles } from '../steps/tower-check-files';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
const TOWERS = 'pipeline/towers';
/** Towers checked beside the changed ones. */
const OTHERS = 200;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** The names in `changed`, and the `others` names whose sha256 of `${seed} ${name}` is least. */
export function sampleOf(
  names: readonly string[],
  changed: ReadonlySet<string>,
  seed: string,
  others: number = OTHERS
): Set<string> {
  const rest = names
    .filter((name) => !changed.has(name))
    .map((name) => ({ name, hash: sha256(`${seed} ${name}`) }))
    .sort((a, b) => (a.hash < b.hash ? -1 : 1))
    .slice(0, others);
  return new Set([...names.filter((name) => changed.has(name)), ...rest.map(({ name }) => name)]);
}

/**
 * The names of the files in the towers' folder that are not as they were at `commit`: edited, new,
 * renamed (both names) or gone, committed or not. Throws when git cannot say: no sample may be
 * short of a changed tower by accident.
 */
export function changedTowers(commit: string, repoRoot: string): Set<string> {
  const git = (...args: string[]): string[] =>
    execFileSync('git', [...args, '-z', '--', TOWERS], {
      cwd: repoRoot,
      encoding: 'utf8',
      // In the error's message, not on this process's own.
      stdio: ['ignore', 'pipe', 'pipe']
    })
      .split('\0')
      .filter((path) => path !== '');
  const paths = [
    ...git('diff', '--name-only', '--no-renames', `${commit}^{commit}`),
    ...git('ls-files', '--others', '--exclude-standard')
  ];
  return new Set(paths.map((path) => basename(path)));
}

/** A hash of what the tower tests read but the towers: a change of it draws another sample. */
export function sampleSeed(repoRoot: string): string {
  const read = treeReader(repoRoot);
  const files = towerCheckFiles(repoRoot, read).filter((file) => !file.startsWith(`${TOWERS}/`));
  return sha256(canonicalJson(fileHashes(files, read)));
}

/**
 * The towers to check by their building's id, and the line that says how many: all, or with
 * `SFH_TOWERS_SAMPLE_FROM=<commit>` those changed since it and 200 others. All are read, so a file
 * that does not parse fails a sample too.
 */
export function towersToCheck(): { files: Map<string, ShapeFile>; said: string } {
  const all = readShapeFiles(TOWERS_DIR);
  const count = (n: number) => n.toLocaleString('en-US');
  const from = process.env.SFH_TOWERS_SAMPLE_FROM;
  if (from === undefined) return { files: all, said: `towers: all ${count(all.size)} checked` };
  const names = [...all.values()].map(shapeFileName);
  const changed = changedTowers(from, REPO_ROOT);
  const sample = sampleOf(names, changed, sampleSeed(REPO_ROOT));
  const files = new Map([...all].filter(([, file]) => sample.has(shapeFileName(file))));
  const edited = names.filter((name) => changed.has(name)).length;
  const said = `towers: ${count(files.size)} of ${count(all.size)} checked, ${count(edited)} of them changed`;
  return { files, said };
}
