import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isAsOnMain, readBy, sameAs } from './unchanged';

const FILES: Record<string, string> = {
  // Built from parts, so that the boundaries' scan sees no import in this file's own text.
  'tool/cli.ts': 'import ' + "'./lib/step';\n",
  'tool/lib/step.ts': 'export const a = 1;\n',
  'tool/other.ts': 'export const b = 1;\n',
  'data/a.json': '{}\n',
  'data/deep/b.json': '{}\n',
  'data/check.spec.ts': 'export {};\n',
  'package-lock.json': '{}\n',
  'package.json': '{}\n',
  '.nvmrc': '24\n',
  'tsconfig.json': '{}\n',
  'svelte.config.js': 'export default {};\n',
  '.gitignore': '*.log\n'
};
const READS = { entry: 'tool/cli.ts', folders: ['data'] };

let dir: string;
const git = (...args: string[]): void => {
  const own = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false'];
  execFileSync('git', [...own, ...args], { cwd: dir, stdio: 'ignore' });
};
const write = (file: string, text: string): void => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const same = (): boolean => sameAs(dir, readBy(dir, READS.entry, READS.folders));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-unchanged-'));
  git('init', '-q');
  for (const [file, text] of Object.entries(FILES)) write(file, text);
  git('add', '.');
  git('commit', '-q', '-m', 'main');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('what a command reads, held to origin/main', () => {
  it('is the same with nothing changed, or only what the command does not read', () => {
    expect(same()).toBe(true);
    write('tool/other.ts', 'export const b = 2;\n');
    write('notes.md', 'new\n');
    expect(same()).toBe(true);
  });

  it('is the same when a spec is edited, added or deleted', () => {
    write('data/check.spec.ts', 'export const c = 1;\n');
    write('data/deep/new.spec.ts', 'export {};\n');
    expect(same()).toBe(true);
    rmSync(join(dir, 'data/check.spec.ts'));
    expect(same()).toBe(true);
  });

  it.each(['tool/cli.ts', 'tool/lib/step.ts', 'data/a.json', 'data/deep/b.json'])(
    'differs when %s is edited, in the tree, the index or a commit',
    (file) => {
      write(file, `${FILES[file]}\n`);
      expect(same()).toBe(false);
      git('add', '.');
      expect(same()).toBe(false);
      git('commit', '-q', '-m', 'edit');
      expect(same()).toBe(false);
    }
  );

  it('is the same again once an edit is taken back', () => {
    write('data/a.json', '[]\n');
    write('data/a.json', FILES['data/a.json']);
    expect(same()).toBe(true);
  });

  it.each(['data/new.json', 'data/deep/new.json', 'data/ignored.log'])(
    'differs when %s is there and untracked',
    (file) => {
      write(file, '{}\n');
      expect(same()).toBe(false);
    }
  );

  it("is the same beside the Finder's own files", () => {
    write('data/deep/.DS_Store', 'x');
    expect(same()).toBe(true);
  });

  it('differs when a file is deleted, committed or not', () => {
    rmSync(join(dir, 'data/deep/b.json'));
    expect(same()).toBe(false);
    git('add', '-A');
    git('commit', '-q', '-m', 'gone');
    expect(same()).toBe(false);
  });

  it.each(['package-lock.json', 'package.json', '.nvmrc', 'tsconfig.json', 'svelte.config.js'])(
    'differs when %s changes, whatever the command reads',
    (file) => {
      write(file, `${FILES[file]}\n`);
      expect(same()).toBe(false);
      expect(sameAs(dir, [])).toBe(false);
    }
  );

  it('differs when main has gone on without the branch', () => {
    write('data/a.json', '[]\n');
    git('commit', '-q', '-a', '-m', 'later');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    git('reset', '-q', '--hard', 'HEAD~1');
    expect(same()).toBe(false);
  });

  it('is never the same when git cannot tell', () => {
    expect(sameAs(dir, ['data'], 'origin/none')).toBe(false);
    git('update-ref', '-d', 'refs/remotes/origin/main');
    expect(same()).toBe(false);
    rmSync(join(dir, '.git'), { recursive: true });
    expect(same()).toBe(false);
  });

  it('is compared with the ref it is given', () => {
    write('data/a.json', '[]\n');
    git('commit', '-q', '-a', '-m', 'edit');
    expect(same()).toBe(false);
    expect(sameAs(dir, ['data'], 'HEAD')).toBe(true);
  });

  it('is never the same when a spec is among the files read', () => {
    expect(sameAs(dir, ['data/check.spec.ts'])).toBe(false);
  });

  it('takes a name with brackets as it is', () => {
    write('data/[id].json', '{}\n');
    expect(sameAs(dir, ['data/[id].json'])).toBe(false);
    git('add', '.');
    git('commit', '-q', '-m', 'brackets');
    expect(sameAs(dir, ['data/[id].json'])).toBe(false);
  });
});

describe('isAsOnMain', () => {
  it('asks of the code and the folders', () => {
    expect(isAsOnMain(dir, READS)).toBe(true);
    write('tool/lib/step.ts', 'export const a = 2;\n');
    expect(isAsOnMain(dir, READS)).toBe(false);
  });

  it('is false when the code cannot be followed', () => {
    expect(isAsOnMain(dir, { ...READS, entry: 'tool/none.ts' })).toBe(false);
  });
});
