// A copy of this tree in the temporary folder for the scripts that change or swap shape files and run
// `scripts/assay try` on them, so that no committed file changes.
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { copyFiles } from '../pipeline/lib/copy-file.js';

export const ROOT = resolve(import.meta.dirname, '..');
export const TOWERS = 'pipeline/towers';

/** Runs `scripts/assay try <building> --all` in the copy and gives what it prints. */
export type TryIt = (bid: string) => Promise<string>;

/**
 * `run` is given the copy's folder and `try` in it. The copy is gone after it. `prepare` may change the
 * copy first and gives the variables that its assayer is to have beside this process's own.
 */
export async function inCopy<T>(
  run: (tree: string, tryIt: TryIt, env: NodeJS.ProcessEnv) => Promise<T>,
  prepare?: (tree: string) => Promise<Record<string, string>>
): Promise<T> {
  const tree = realpathSync(mkdtempSync('/tmp/assay-copy-'));
  const program = join(tree, 'scripts/assay');
  let env = process.env;
  const now = (...words: string[]) =>
    spawnSync(program, words, { cwd: tree, env, encoding: 'utf8' });
  // it may serve another worktree with the same code
  let ran = true;
  try {
    const paths = ['pipeline', 'src', 'scripts', 'rust', 'package.json', 'package-lock.json'];
    const listed = execFileSync(
      'git',
      ['ls-files', '-coz', '--exclude-standard', ...paths, 'tsconfig.json', '.nvmrc', '.npmrc'],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 28 }
    );
    copyFiles(ROOT, tree, listed.split('\0').filter(Boolean));
    symlinkSync(join(ROOT, 'node_modules'), join(tree, 'node_modules'));
    symlinkSync(join(ROOT, '.svelte-kit'), join(tree, '.svelte-kit'));
    if (prepare) env = { ...env, ...(await prepare(tree)) };
    ran = now('status').stdout.includes("(this worktree's)");
    const tryIt: TryIt = (bid) =>
      new Promise((done, failed) => {
        execFile(program, ['try', bid, '--all'], { cwd: tree, env }, (error, stdout, stderr) => {
          // 1 is a fault of the shape, told in the answer
          if (!error || error.code === 1) done(stdout);
          else failed(new Error(`try ${bid} ended with ${error.code}: ${stderr}`));
        });
      });
    return await run(tree, tryIt, env);
  } finally {
    if (!ran) now('stop');
    rmSync(tree, { recursive: true, force: true });
  }
}
