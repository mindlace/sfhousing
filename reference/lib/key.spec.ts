import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LockEntry } from '../../pipeline/lib/lock';
import { repoRoot } from '../test/fixture';
import { tempRepoWithHand } from '../test/temp-repo';
import { loadInputs, type Inputs } from './build';
import { CannotRun } from './cannot-run';
import type { SourceSpec } from './catalogue';
import {
  EVIDENCE_ENTRIES,
  evidenceFiles,
  evidenceInputs,
  handFiles,
  hashFiles,
  keyOf,
  retrievedDayOf
} from './key';
import { PRIVATE_NAMES_PATH } from './redact-names';

const entry = (id: string, shas: string[], retrievedAt = '2026-12-04T00:00:00Z'): LockEntry => ({
  id,
  files: shas.map((sha256, i) => ({ url: 'u', sha256, bytes: 1, archiveKey: 'k', name: `f${i}` })),
  retrievedAt,
  upstreamVersion: '',
  rowCount: 0,
  license: '',
  homepage: ''
});
const build = (id: string): SourceSpec => ({
  id,
  label: id,
  held: 'build',
  measure: { default: 'permit-desk' }
});
const hand = (id: string, path: string): SourceSpec => ({
  id,
  label: id,
  held: 'hand',
  path,
  measure: { default: 'own-document' }
});

const base = loadInputs(repoRoot);
/** Two build sources and a hand source, with the build lock given. */
function inputs(lock: LockEntry[]): Inputs {
  return {
    ...base,
    catalogue: {
      sources: [build('b'), build('a'), hand('h', 'reference/hand/outside-permits.json')]
    },
    buildLock: { sources: lock },
    refLock: { sources: [] }
  };
}
const LOCK = [entry('a', ['a'.repeat(64), 'c'.repeat(64)]), entry('b', ['b'.repeat(64)])];

const temps: string[] = [];
afterEach(() => {
  for (const t of temps.splice(0)) rmSync(t, { recursive: true, force: true });
});

describe('the evidence key', () => {
  it('is 16 hex and the same for the same inputs', () => {
    const a = evidenceInputs(repoRoot, inputs(LOCK));
    expect(keyOf(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(keyOf(structuredClone(a))).toBe(keyOf(a));
    expect(a.step).toBe('evidence');
    expect(a.form).toBe(2);
  });

  it('moves when a source hash or its retrieval day moves', () => {
    const a = keyOf(evidenceInputs(repoRoot, inputs(LOCK)));
    const moved = [entry('a', ['a'.repeat(64), 'd'.repeat(64)]), LOCK[1]];
    expect(keyOf(evidenceInputs(repoRoot, inputs(moved)))).not.toBe(a);
    const later = [LOCK[0], entry('b', ['b'.repeat(64)], '2026-12-05T00:00:00Z')];
    expect(keyOf(evidenceInputs(repoRoot, inputs(later)))).not.toBe(a);
    // The day is what a reader sees; the time of day does not move the key.
    const sameDay = [LOCK[0], entry('b', ['b'.repeat(64)], '2026-12-04T23:59:59Z')];
    expect(keyOf(evidenceInputs(repoRoot, inputs(sameDay)))).toBe(a);
  });

  it('moves when a reader, a day rule or a hand file changes', () => {
    const a = evidenceInputs(repoRoot, inputs(LOCK));
    for (const path of [
      'reference/readers/permits.ts',
      'reference/rules/days.json',
      'reference/hand/outside-permits.json'
    ]) {
      expect(a.files.map((f) => f.path)).toContain(path);
      const b = {
        ...a,
        files: a.files.map((f) => (f.path === path ? { ...f, sha256: '0'.repeat(64) } : f))
      };
      expect(keyOf(b)).not.toBe(keyOf(a));
    }
  });

  it('sorts sources by id and lists a hand source with no files and no day', () => {
    const a = evidenceInputs(repoRoot, inputs(LOCK));
    expect(a.sources.map((s) => s.id)).toEqual(['a', 'b', 'h']);
    expect(a.sources[2]).toEqual({ id: 'h', files: [], retrievedDay: null });
    expect(a.sources[0].retrievedDay).toBe('2026-12-04');
  });

  describe('a hand directory', () => {
    const handDir = (files: Record<string, string>): { root: string; spec: SourceSpec } => {
      const root = tempRepoWithHand(
        Object.fromEntries(Object.entries(files).map(([n, t]) => [`x/${n}`, t]))
      );
      temps.push(root);
      return { root, spec: hand('d', 'reference/hand/x/') };
    };
    const cat = (spec: SourceSpec) => ({ sources: [spec] });

    it('lists every json file of a hand directory, sorted, among the evidence files', () => {
      const { root, spec } = handDir({ 'b.json': '{}', 'a.json': '{}', 'notes.txt': 'x' });
      const files = evidenceFiles(root, cat(spec));
      expect(files).toContain('reference/hand/x/a.json');
      expect(files.indexOf('reference/hand/x/a.json')).toBe(
        files.indexOf('reference/hand/x/b.json') - 1
      );
      expect(files).not.toContain('reference/hand/x/notes.txt');
      expect(files).not.toContain('reference/hand/x/');
      expect(handFiles(root, spec)).toEqual(['reference/hand/x/a.json', 'reference/hand/x/b.json']);
    });

    it('moves the evidence key when one file of a hand directory changes', () => {
      const { root, spec } = handDir({ 'a.json': '{}', 'b.json': '{}' });
      const at = () =>
        keyOf({
          ...evidenceInputs(root, { ...base, catalogue: cat(spec) }),
          files: hashFiles(root, handFiles(root, spec))
        });
      const before = at();
      writeFileSync(join(root, 'reference/hand/x/b.json'), '{"a":1}');
      expect(at()).not.toBe(before);
    });

    it('gives no files for an absent hand directory', () => {
      const root = tempRepoWithHand({});
      temps.push(root);
      expect(handFiles(root, hand('d', 'reference/hand/none/'))).toEqual([]);
    });

    it('names a missing hand file as cannot run', () => {
      const root = tempRepoWithHand({});
      temps.push(root);
      expect(() => handFiles(root, hand('d', 'reference/hand/none.json'))).toThrow(CannotRun);
    });
  });

  it('moves with the list of private names', () => {
    const root = tempRepoWithHand({});
    temps.push(root);
    const known = join(root, 'reference/known');
    rmSync(known);
    mkdirSync(known);
    const at = (text: string) => {
      writeFileSync(join(root, PRIVATE_NAMES_PATH), text);
      return keyOf(evidenceInputs(root, inputs(LOCK)));
    };
    expect(at('{"entries":[]}')).not.toBe(at('{"entries":[ ]}'));
  });

  it("does not hold a later step's files, the commands or the tests", () => {
    const files = evidenceFiles(repoRoot, loadInputs(repoRoot).catalogue);
    expect(files).toEqual(
      expect.arrayContaining([
        'reference/lib/claim.ts',
        'reference/readers/permits.ts',
        'reference/rules/days.json',
        'reference/sources.json',
        'reference/hand/outside-permits.json',
        ...EVIDENCE_ENTRIES
      ])
    );
    expect(
      files.filter(
        (f) =>
          /^reference\/(group|lots|data|test|findings|worked)\//.test(f) ||
          f.endsWith('.spec.ts') ||
          [
            'reference/cli.ts',
            'reference/lib/coverage.ts',
            'reference/lib/fetch.ts',
            'reference/sources.lock.json'
          ].includes(f)
      )
    ).toEqual([]);
  });

  it("leaves a source that feeds a later step out of the evidence's sources", () => {
    const real = loadInputs(repoRoot);
    expect(real.catalogue.sources.map((s) => s.id)).toContain('datasf-parcels');
    expect(evidenceInputs(repoRoot, real).sources.map((s) => s.id)).not.toContain('datasf-parcels');
    expect(evidenceInputs(repoRoot, real).sources.map((s) => s.id)).not.toContain(
      'datasf-parcel-attrs'
    );
  });
});

describe('hashFiles', () => {
  it('hashes each file once, sorted, and cannot run on a missing one', () => {
    const root = mkdtempSync(join(tmpdir(), 'key-'));
    temps.push(root);
    mkdirSync(join(root, 'reference'));
    writeFileSync(join(root, 'reference/b.ts'), 'b');
    writeFileSync(join(root, 'reference/a.ts'), 'a');
    const h = hashFiles(root, ['reference/b.ts', 'reference/a.ts', 'reference/b.ts']);
    expect(h.map((f) => f.path)).toEqual(['reference/a.ts', 'reference/b.ts']);
    expect(h[0].sha256).toBe('ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
    expect(() => hashFiles(root, ['reference/gone.ts'])).toThrow(CannotRun);
    expect(() => hashFiles(root, ['reference/gone.ts'])).toThrow('reference/gone.ts');
  });

  it('gives a source with no entry no day', () => {
    expect(retrievedDayOf(null)).toBeNull();
    expect(retrievedDayOf(entry('x', [], '2026-11-30T12:00:00Z'))).toBe('2026-11-30');
  });
});
