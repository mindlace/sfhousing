import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentBranch, isReleaseBranch } from './release-branch';

const RELEASE = 'release-please--branches--main--components--sfhousing';

describe('isReleaseBranch', () => {
  it("takes release-please's branch alone", () => {
    expect(isReleaseBranch(RELEASE)).toBe(true);
    for (const other of ['main', 'feat/release-please', null])
      expect(isReleaseBranch(other), String(other)).toBe(false);
  });
});

describe('currentBranch', () => {
  let root: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'release-branch-'));
    git('init', '-q', '-b', RELEASE);
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'one'); // prettier-ignore
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('gives the branch, and null once HEAD is on none', () => {
    expect(currentBranch(root)).toBe(RELEASE);
    git('checkout', '-q', '--detach');
    expect(currentBranch(root)).toBeNull();
  });

  it('throws outside a repository', () => {
    rmSync(join(root, '.git'), { recursive: true });
    expect(() => currentBranch(root)).toThrow();
  });
});
