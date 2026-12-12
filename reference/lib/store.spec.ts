import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sourceClaim, type Evidence, type RowRef } from './claim';
import {
  evidenceDir,
  evidenceRoot,
  readEvidence,
  readManifest,
  writeEvidence,
  writeManifest,
  type EvidenceManifest
} from './store';

const ref = (n: number): RowRef => ({ source: 's', file: 'ab'.repeat(32), row: n, key: null });
const claim = (n: number) =>
  sourceClaim({
    row: ref(n),
    tag: 'filed',
    about: { type: 'permit', id: `P${n}` },
    event: 'filed',
    day: { when: { day: '2020-01-02' }, rawWhen: '2020-01-02', implausible: null },
    field: 'filed',
    measure: 'permit-desk'
  });

async function collect(dir: string, source: string): Promise<Evidence[]> {
  const back: Evidence[] = [];
  for await (const e of readEvidence(dir, source)) back.push(e);
  return back;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'store-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the evidence store', () => {
  it('writes and reads back evidence in order', async () => {
    const c1 = claim(1);
    const c2 = claim(2);
    await writeEvidence(dir, 's', [c1, c2]);
    expect(await collect(dir, 's')).toEqual([c1, c2]);
  });

  it('refuses to write an item the form rejects, and leaves no file', async () => {
    const c1 = claim(1);
    const bad = { ...c1, when: { day: 'x' } } as Evidence;
    await expect(writeEvidence(dir, 's', [bad])).rejects.toThrow(c1.id);
    await expect(collect(dir, 's')).rejects.toThrow();
  });

  it('writes an empty source as an empty file', async () => {
    await writeEvidence(dir, 's', []);
    expect(await collect(dir, 's')).toEqual([]);
  });

  it('writes and reads the manifest, and reads null when absent', () => {
    expect(readManifest(dir)).toBeNull();
    const m: EvidenceManifest = {
      key: 'k',
      inputs: { sources: [], files: [] },
      sources: [{ id: 's', rows: 1, claims: 1, skipped: { a: 2 } }],
      builtAt: '2026-12-12T00:00:00.000Z'
    };
    writeManifest(dir, m);
    expect(readManifest(dir)).toEqual(m);
  });

  it('places evidence under reference/evidence/<key> of the cache', () => {
    expect(evidenceRoot('/c')).toBe(join('/c', 'reference', 'evidence'));
    expect(evidenceDir('abc', '/c')).toBe(join('/c', 'reference', 'evidence', 'abc'));
  });
});
