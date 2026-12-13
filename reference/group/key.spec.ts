import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { evidenceDir, MANIFEST } from '../lib/evidence';
import { keyOf } from '../lib/key';
import { writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { FINDINGS_DIR } from './findings';
import { judgmentOf, newPermit } from './grouping-fixture';
import { writeJudgments } from './judgments';
import { groupInputs } from './key';
import { POLICY_PATH } from './policy';
import { groupRepo } from './group-repo';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'group-key-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('groupInputs', () => {
  it("moves with a rule file, a findings file, the judgments and the evidence's key", () => {
    const root = temp();
    const dataDir = groupRepo(root, [...newPermit('201901010001', 'L1')]);
    const first = groupInputs(root, dataDir);
    expect(first.step).toBe('groups');
    expect(first.evidence).toBe('k');
    expect(first.lots).toBe('k');
    expect(first.judgments).toBe('none');
    expect(first.checks).toBe('none');
    const keys = [keyOf(first)];
    const next = (): void => {
      keys.push(keyOf(groupInputs(root, dataDir)));
    };

    writeJson(join(root, POLICY_PATH), { version: 4 });
    next();
    mkdirSync(join(root, FINDINGS_DIR, 'worked'), { recursive: true });
    writeFileSync(join(root, FINDINGS_DIR, 'worked', 'a.json'), '{ "entries": [] }\n');
    next();
    writeJudgments(dataDir, [judgmentOf('permit:201901010001', 'permit:201902020002', 'same')]);
    next();
    writeJson(join(evidenceDir(dataDir), MANIFEST), {
      form: 2,
      key: 'k2',
      inputs: {},
      sources: []
    });
    next();

    expect(new Set(keys).size).toBe(5);
    const files = groupInputs(root, dataDir).files.map((f) => f.path);
    expect(files).toContain('reference/findings/worked/a.json');
  });

  it('does not move with the report, show, the worklist, the commands or a reader', () => {
    const tmp = temp();
    writeJson(join(evidenceDir(tmp), MANIFEST), { form: 2, key: 'ek', inputs: {}, sources: [] });
    writeJson(join(tmp, 'lots', 'manifest.json'), { form: 1, key: 'lk', files: [] });
    const inputs = groupInputs(repoRoot, tmp);
    expect(inputs.evidence).toBe('ek');
    expect(inputs.lots).toBe('lk');
    const files = inputs.files.map((f) => f.path);
    expect(files).toEqual(
      expect.arrayContaining([
        'reference/group/assemble.ts',
        'reference/group/policy.ts',
        'reference/rules/policy.json',
        'reference/rules/questions.json',
        'reference/rules/candidates.json',
        'reference/group/run.ts',
        'reference/findings/multiphase.json'
      ])
    );
    expect(files.filter((f) => /report|show|worklist|against|cli\.ts|readers\//.test(f))).toEqual(
      []
    );
    expect(files.filter((f) => f.endsWith('.spec.ts'))).toEqual([]);
  });
});
