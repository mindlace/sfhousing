import { copyFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import type { FileEntry } from '../lib/store';
import { readAnswerFolder, writeAnswerFolder } from './answer-folder';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'answers-'));
  dirs.push(dir);
  return dir;
};
const item = (id: string, chance = 0.5): DerivedItem => ({
  id: `space#permit:${id}`,
  origin: 'derived',
  about: { type: 'permit', id },
  event: 'judgment',
  when: { day: '2026-12-28' },
  rawWhen: null,
  implausible: null,
  figures: { chance },
  values: { state: id },
  link: null,
  rule: { id: 'history/space', version: 1 },
  from: ['a']
});
function problemOf(dir: string): string {
  try {
    readAnswerFolder(dir);
  } catch (e) {
    expect(e).toBeInstanceOf(CannotRun);
    return (e as Error).message;
  }
  throw new Error('read did not fail');
}

describe('readAnswerFolder', () => {
  it('says how to keep the answers of a run stopped before it wrote the manifest', () => {
    const [dir, later] = [tempDir(), tempDir()];
    const first = [item('201001010001'), item('201101010001')];
    writeAnswerFolder(dir, first);
    cpSync(dir, later, { recursive: true });
    const all = [...first, item('201001010002'), item('201201010001')];
    writeAnswerFolder(later, all);
    // The buckets of the later save, and the manifest of the one before.
    for (const year of ['2010', '2012'])
      copyFileSync(join(later, `${year}.ndjson.br`), join(dir, `${year}.ndjson.br`));

    const message = problemOf(dir);
    expect(message).toContain('2010.ndjson.br: does not hash to');
    expect(message).toContain('manifest.json');
    // Done as it says, every answer is there again.
    const path = join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as { files: FileEntry[] };
    const said = message
      .split('\n')
      .filter((l) => l.startsWith('{'))
      .map((l) => JSON.parse(l) as FileEntry);
    expect(said.map((f) => [f.bucket, f.items])).toEqual([
      ['2010', 2],
      ['2012', 1]
    ]);
    const names = new Set(said.map((f) => f.bucket));
    manifest.files = [...manifest.files.filter((f) => !names.has(f.bucket)), ...said];
    writeFileSync(path, JSON.stringify(manifest));
    expect(
      readAnswerFolder(dir)
        .map((i) => i.id)
        .sort()
    ).toEqual(all.map((i) => i.id).sort());
  });

  it('offers no such repair for a bucket that does not decode', () => {
    const dir = tempDir();
    writeAnswerFolder(dir, [item('201001010001')]);
    writeFileSync(join(dir, '2010.ndjson.br'), 'cut');
    const message = problemOf(dir);
    expect(message).toContain('2010.ndjson.br: does not decode');
    expect(message).not.toContain('manifest.json');
  });
});
