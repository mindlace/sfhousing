import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { copyFiles } from '../lib/copy-file';
import { namesUnder } from '../lib/content-address';

const NAMES = ['a.bin', 'fonts/One/0-255.pbf', 'fonts/One/256-511.pbf', 'fonts/Two/0-255.pbf'];
let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-copy-'));
  for (const name of [...NAMES, 'fonts/left.txt']) {
    mkdirSync(dirname(join(dir, 'from', name)), { recursive: true });
    writeFileSync(join(dir, 'from', name), `the bytes of ${name}`);
  }
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('copyFiles', () => {
  it.each([
    ['as the machine can', undefined],
    ['plainly where nothing can be cloned', () => false]
  ])('copies the files named, in their folders, %s', (_, clone) => {
    const [from, to] = [join(dir, 'from'), join(dir, 'to')];
    copyFiles(from, to, NAMES, clone);
    expect(namesUnder(to)).toEqual(NAMES);
    for (const name of NAMES)
      expect(readFileSync(join(to, name), 'utf8')).toBe(`the bytes of ${name}`);
    writeFileSync(join(to, 'a.bin'), 'changed');
    expect(readFileSync(join(from, 'a.bin'), 'utf8')).toBe('the bytes of a.bin');
  });

  it('throws for a file that is not there', () => {
    const copy = () => copyFiles(join(dir, 'from'), join(dir, 'to'), ['a.bin', 'gone.bin']);
    expect(copy).toThrow(/ENOENT.*gone\.bin/);
  });
});
