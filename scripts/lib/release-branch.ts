import { execFileSync } from 'node:child_process';

/** Whether release-please made this branch: it holds the next release's pull request. */
export const isReleaseBranch = (branch: string | null): boolean =>
  branch !== null && branch.startsWith('release-please--');

/** The branch checked out at `cwd`; null when HEAD is on none. */
export function currentBranch(cwd: string): string | null {
  try {
    return execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  } catch (e) {
    // git's answer for a detached HEAD; anything else is a fault.
    if ((e as { status?: number }).status === 1) return null;
    throw e;
  }
}
