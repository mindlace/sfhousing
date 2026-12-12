import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LockEntry } from '../../pipeline/lib/lock';
import { repoRoot } from '../test/fixture';
import { codeFiles, keyInputs, referenceKey } from './key';
import { PLUMBING } from './plumbing';

const entry = (id: string, shas: string[]): LockEntry => ({
  id,
  files: shas.map((sha256, i) => ({
    url: 'u',
    sha256,
    bytes: 1,
    archiveKey: 'k',
    name: `f${i}`
  })),
  retrievedAt: '2026-12-04T00:00:00Z',
  upstreamVersion: '',
  rowCount: 0,
  license: '',
  homepage: ''
});

const sources = [
  { id: 'b', entry: entry('b', ['b'.repeat(64)]) },
  { id: 'a', entry: entry('a', ['a'.repeat(64), 'c'.repeat(64)]) },
  { id: 'h', entry: null }
];

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

describe('the key', () => {
  it('moves the key when a rule file changes', () => {
    const a = keyInputs(repoRoot, sources);
    expect(referenceKey(a)).toBe(referenceKey(structuredClone(a)));
    expect(referenceKey(a)).toMatch(/^[0-9a-f]{16}$/);
    const b = {
      ...a,
      files: a.files.map((f) =>
        f.path === 'reference/rules/days.json' ? { ...f, sha256: '0'.repeat(64) } : f
      )
    };
    expect(referenceKey(b)).not.toBe(referenceKey(a));
  });

  it('hashes the code and the plumbing, not specs, fixtures or the lock', () => {
    const paths = codeFiles(repoRoot).map((f) => f.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'reference/lib/claim.ts',
        'reference/rules/days.json',
        'reference/sources.json',
        ...PLUMBING
      ])
    );
    expect(
      paths.filter(
        (p) =>
          p.endsWith('.spec.ts') ||
          p.startsWith('reference/test/') ||
          p === 'reference/sources.lock.json'
      )
    ).toEqual([]);
  });

  it('moves when a source hash moves', () => {
    const a = keyInputs(repoRoot, sources);
    const moved = sources.map((s) =>
      s.id === 'a' ? { id: 'a', entry: entry('a', ['a'.repeat(64), 'd'.repeat(64)]) } : s
    );
    expect(referenceKey(keyInputs(repoRoot, moved))).not.toBe(referenceKey(a));
  });

  it("moves when a source's retrieval day moves and its bytes do not", () => {
    const a = keyInputs(repoRoot, sources);
    const later = sources.map((s) =>
      s.id === 'b' && s.entry
        ? { id: 'b', entry: { ...s.entry, retrievedAt: '2026-12-05T00:00:00Z' } }
        : s
    );
    const sameDay = sources.map((s) =>
      s.id === 'b' && s.entry
        ? { id: 'b', entry: { ...s.entry, retrievedAt: '2026-12-04T23:59:59Z' } }
        : s
    );
    expect(keyInputs(repoRoot, later).sources.find((s) => s.id === 'b')?.files).toEqual(
      a.sources.find((s) => s.id === 'b')?.files
    );
    expect(referenceKey(keyInputs(repoRoot, later))).not.toBe(referenceKey(a));
    // The day is what a reader sees; the time of day does not move the key.
    expect(referenceKey(keyInputs(repoRoot, sameDay))).toBe(referenceKey(a));
  });

  it('sorts sources by id and lists a hand source with no files', () => {
    const a = keyInputs(repoRoot, sources);
    expect(a.sources.map((s) => s.id)).toEqual(['a', 'b', 'h']);
    expect(a.sources[2].files).toEqual([]);
    expect(a.sources[2].retrievedDay).toBeNull();
    expect(referenceKey(keyInputs(repoRoot, [...sources].reverse()))).toBe(referenceKey(a));
  });

  it('ignores files that are not .ts or .json', () => {
    const root = mkdtempSync(join(tmpdir(), 'key-'));
    temps.push(root);
    mkdirSync(join(root, 'reference'));
    writeFileSync(join(root, 'reference/a.ts'), 'x');
    writeFileSync(join(root, 'reference/.DS_Store'), 'junk');
    writeFileSync(join(root, 'reference/notes.md'), 'junk');
    for (const p of PLUMBING) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), p);
    }
    const before = codeFiles(root);
    writeFileSync(join(root, 'reference/.DS_Store'), 'other junk');
    expect(codeFiles(root)).toEqual(before);
    expect(before.map((f) => f.path)).toContain('reference/a.ts');
    expect(before.map((f) => f.path)).not.toContain('reference/.DS_Store');
    expect(before.map((f) => f.path)).not.toContain('reference/notes.md');
  });
});
