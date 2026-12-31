import { mkdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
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
const install = (name: string, version: string, under = ''): void =>
  write(`${under}node_modules/${name}/package.json`, JSON.stringify({ name, version }));
/** These tests write the code after the process started: `started` is after that too. */
const hash = (started = Infinity): string => keptCodeHash(dir, [ENTRY], started);
const ctime = (file: string): number => statSync(join(dir, file)).ctimeMs;
/**
 * A time that no file written so far is later than, and that every file written after it is later
 * than: the time of one more file, by the file system's own clock, once that has moved on.
 */
const later = (): number => {
  const written = (): number => {
    write('clock', '');
    return ctime('clock');
  };
  const now = written();
  while (written() <= now);
  return now;
};

beforeEach(() => {
  dir = tempRepo().dir;
  write(ENTRY, WORK);
  write('pipeline/half.ts', 'export const half = (n: number) => n / 2;\n');
  write('pipeline/work-config.ts', 'export const LIMITS = { most: 5 };\n');
  write('pipeline/rules.json', '{"a":1}\n');
  install('polyclip-ts', '1.0.0');
  install('earcut', '3.0.0');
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
    install('earcut', '3.0.1');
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

  it('changes with the installed version of a package that is imported, and of no other', () => {
    const before = hash();
    install('earcut', '3.0.1');
    write('package-lock.json', '{"packages":{"node_modules/polyclip-ts":{"version":"1.0.1"}}}');
    expect(hash()).toBe(before);
    install('polyclip-ts', '1.0.1');
    expect(hash()).not.toBe(before);
  });

  it('takes the version that the importing file gets', () => {
    install('polyclip-ts', '2.0.0', 'src/');
    const before = hash();
    install('polyclip-ts', '2.0.0', 'pipeline/');
    expect(hash()).not.toBe(before);
  });

  it('stops on a package that is not installed', () => {
    rmSync(join(dir, 'node_modules/polyclip-ts'), { recursive: true });
    expect(hash).toThrow('polyclip-ts, which pipeline/work.ts imports, is not installed');
  });

  it('refuses code that was written after the process started', () => {
    expect(() => keptCodeHash(dir, [ENTRY])).toThrow(
      /^pipeline\/[\w-]+\.\w+ changed since this command started: run it again$/
    );
  });

  it('refuses a module that changed after the start, also one moved into place', () => {
    const started = later();
    expect(hash(started)).toBe(hash());
    write('pipeline/unused.ts', 'export const u = 1;\n');
    expect(hash(started)).toBe(hash());
    // written elsewhere with an old time, then moved: only the ctime tells
    write('new.ts', 'export const half = (n: number) => n / 3;\n');
    utimesSync(join(dir, 'new.ts'), 1, 1);
    renameSync(join(dir, 'new.ts'), join(dir, 'pipeline/half.ts'));
    const refusal = 'pipeline/half.ts changed since this command started: run it again';
    expect(() => hash(started)).toThrow(refusal);
    expect(hash(ctime('pipeline/half.ts'))).toBe(hash());
  });

  it('refuses a package that was installed after the start, if the code imports it', () => {
    const started = later();
    install('earcut', '3.0.1');
    expect(hash(started)).toBe(hash());
    install('polyclip-ts', '1.0.1');
    expect(() => hash(started)).toThrow(
      'node_modules/polyclip-ts/package.json changed since this command started: run it again'
    );
  });

  it('refuses with a plain message, no stack, where a command prints what stopped it', () => {
    const started = later();
    write(ENTRY, `${WORK}export const more = 1;\n`);
    let refusal: unknown;
    try {
      hash(started);
    } catch (e) {
      refusal = e;
    }
    // exit-when-written.ts prints the stack
    expect((refusal as Error).stack).toBe(
      `${ENTRY} changed since this command started: run it again`
    );
  });
});
