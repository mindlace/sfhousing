import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupInputs } from './group/key';
import { readGroupsManifest } from './group/run';
import { loadInputs } from './lib/build';
import { evidenceDir, readEvidenceManifest } from './lib/evidence';
import { evidenceInputs, keyOf } from './lib/key';
import { dataDir } from './lib/store';
import { lotsInputs } from './lots/key';
import { readLotsManifest } from './lots/run';
import { repoRoot } from './test/fixture';

// Reads the committed manifests and notice only, never the evidence itself.
describe('the committed data', () => {
  it('holds evidence built from this tree', () => {
    const m = readEvidenceManifest(dataDir(repoRoot));
    expect(m.key, 'stale: run npx tsx reference/cli.ts build (needs the raw cache)').toBe(
      keyOf(evidenceInputs(repoRoot, loadInputs(repoRoot)))
    );
  });

  it('holds lots mapped from the committed evidence by this tree', () => {
    const m = readLotsManifest(dataDir(repoRoot));
    expect(m.inputs.evidence).toBe(readEvidenceManifest(dataDir(repoRoot)).key);
    expect(
      m.key,
      'stale: run npx tsx reference/cli.ts lots (needs the lot file in the raw cache)'
    ).toBe(keyOf(lotsInputs(repoRoot, m.inputs.evidence, loadInputs(repoRoot).buildLock)));
  });

  it('holds groups made by this tree from the committed evidence, lots, judgments and findings', () => {
    const m = readGroupsManifest(dataDir(repoRoot));
    expect(m.key, 'stale: run npx tsx reference/cli.ts group').toBe(
      keyOf(groupInputs(repoRoot, dataDir(repoRoot)))
    );
  });

  it('names only files that exist, and holds no clock time', () => {
    const dir = evidenceDir(dataDir(repoRoot));
    const m = readEvidenceManifest(dataDir(repoRoot));
    const missing = m.sources.flatMap((s) =>
      s.files.map((f) => `${s.id}/${f.bucket}.ndjson.br`).filter((p) => !existsSync(join(dir, p)))
    );
    expect(m.sources.length).toBeGreaterThan(0);
    expect(missing).toEqual([]);
    const text = readFileSync(join(dir, 'manifest.json'), 'utf8');
    expect(text).not.toMatch(/builtAt/);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
  });

  it('has a notice that names every catalogue source', () => {
    const notice = readFileSync(join(dataDir(repoRoot), 'NOTICE.md'), 'utf8');
    const ids = loadInputs(repoRoot).catalogue.sources.map((s) => s.id);
    expect(ids.filter((id) => !notice.includes(`\`${id}\``))).toEqual([]);
  });
});
