import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keptCodeHash } from '../lib/kept-code';
import { tempRepo } from './helpers/temp-repo';

const ENTRY = 'pipeline/work.ts';
const WORK = [
  "import union from 'polyclip-ts';",
  "import { half } from './half';",
  "import { LIMITS } from './work-config';",
  "import rules from './rules.json';",
  'export const work = (n: number) => union(half(n), LIMITS.most, rules);',
  ''
].join('\n');

let dir: string;
const write = (file: string, text: string): void => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
};
const writePackages = (versions: Record<string, string>): void =>
  write(
    'package-lock.json',
    JSON.stringify({
      packages: Object.fromEntries(
        Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }])
      )
    })
  );
const hash = (): string => keptCodeHash(dir, [ENTRY]);

beforeEach(() => {
  dir = tempRepo().dir;
  write(ENTRY, WORK);
  write('pipeline/half.ts', 'export const half = (n: number) => n / 2;\n');
  write('pipeline/work-config.ts', 'export const LIMITS = { most: 5 };\n');
  write('pipeline/rules.json', '{"a":1}\n');
  writePackages({ 'polyclip-ts': '1.0.0', earcut: '3.0.0' });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('keptCodeHash', () => {
  it('does not change with a comment, a blank line or a type', () => {
    const before = hash();
    expect(before).toMatch(/^[0-9a-f]{64}$/);
    write(
      ENTRY,
      `// Halves, as earcut does: from 'earcut'.\n\n${WORK}\nexport type Half = number;\n`
    );
    write(
      'pipeline/half.ts',
      '/** Half of it. */\nexport const half = (n: number): number => n / 2; // half\n'
    );
    expect(hash()).toBe(before);
    writePackages({ 'polyclip-ts': '1.0.0', earcut: '3.0.1' });
    expect(hash()).toBe(before);
  });

  it('changes with a line that runs, in the entry or in a module it imports', () => {
    const before = hash();
    write(ENTRY, `${WORK}export const more = 1;\n`);
    const entry = hash();
    expect(entry).not.toBe(before);
    write('pipeline/half.ts', 'export const half = (n: number) => n / 3;\n');
    expect(hash()).not.toBe(entry);
    write('pipeline/half.ts', 'export const half = (n: number) => n / 2;\n');
    write(ENTRY, WORK);
    expect(hash()).toBe(before);
    write('pipeline/unused.ts', 'export const u = 1;\n');
    expect(hash()).toBe(before);
  });

  it('changes with a settings module that the work imports', () => {
    const before = hash();
    write('pipeline/work-config.ts', 'export const LIMITS = { most: 6 };\n');
    const settings = hash();
    expect(settings).not.toBe(before);
    write('pipeline/rules.json', '{"a":2}\n');
    expect(hash()).not.toBe(settings);
  });

  it('changes with the locked version of a package that is imported, and of no other', () => {
    const before = hash();
    writePackages({ 'polyclip-ts': '1.0.0', earcut: '3.0.1' });
    expect(hash()).toBe(before);
    writePackages({ 'polyclip-ts': '1.0.1', earcut: '3.0.1' });
    expect(hash()).not.toBe(before);
  });
});
