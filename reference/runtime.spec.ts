import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { installed, isRuntimeAsOn } from './runtime';

const lockOf = (versions: Record<string, string> = {}): string => {
  const at = (path: string, more = {}) => ({
    [path]: { version: versions[path] ?? '1.0.0', integrity: `sha-${path}`, ...more }
  });
  return JSON.stringify({
    packages: {
      '': { name: 'made', version: versions[''] ?? '1.0.0' },
      ...at('node_modules/used', {
        dependencies: { deep: '1' },
        optionalDependencies: { no: '1' }
      }),
      ...at('node_modules/deep'),
      ...at('node_modules/used/node_modules/deep', { dependencies: { deepest: '1' } }),
      ...at('node_modules/deepest'),
      ...at('node_modules/linter')
    }
  });
};

const ENTRIES = ['tool/cli.ts'];
let dir: string;
const git = (...args: string[]): void => {
  const own = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false'];
  execFileSync('git', [...own, ...args], { cwd: dir, stdio: 'ignore' });
};
const write = (file: string, text: string): void => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const isSame = (): boolean => isRuntimeAsOn(dir, ENTRIES);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-runtime-'));
  git('init', '-q');
  // Built from parts, so that the boundaries' scan sees no import in this file's own text.
  write('tool/cli.ts', 'import ' + "'./step';\n");
  write('tool/step.ts', 'import { a } from ' + "'used';\n");
  write('package-lock.json', lockOf());
  write('.nvmrc', '26\n');
  git('add', '.');
  git('commit', '-q', '-m', 'main');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('takes a package with all it depends on, the nearest copy of each', () => {
  expect(installed(lockOf(), ['used', 'absent'])).toEqual([
    'node_modules/deepest 1.0.0 sha-node_modules/deepest',
    'node_modules/used 1.0.0 sha-node_modules/used',
    'node_modules/used/node_modules/deep 1.0.0 sha-node_modules/used/node_modules/deep'
  ]);
});

describe('Node and the packages a command runs on, held to origin/main', () => {
  it('are the same when another package, the version of the app or the code changes', () => {
    expect(isSame()).toBe(true);
    write('package-lock.json', lockOf({ '': '2.0.0', 'node_modules/linter': '2.0.0' }));
    write('tool/step.ts', 'export const b = 1;\nimport { a } from ' + "'used';\n");
    expect(isSame()).toBe(true);
  });

  it.each(['used', 'used/node_modules/deep', 'deepest'])('differ when %s changes', (name) => {
    write('package-lock.json', lockOf({ [`node_modules/${name}`]: '1.0.1' }));
    expect(isSame()).toBe(false);
    git('commit', '-q', '-a', '-m', 'update');
    expect(isSame()).toBe(false);
  });

  it('differ when Node does', () => {
    write('.nvmrc', '28\n');
    expect(isSame()).toBe(false);
  });

  it('are never the same when it cannot be told', () => {
    expect(isRuntimeAsOn(dir, ['tool/none.ts'])).toBe(false);
    expect(isRuntimeAsOn(dir, ENTRIES, 'origin/none')).toBe(false);
    rmSync(join(dir, '.git'), { recursive: true });
    expect(isSame()).toBe(false);
  });
});
