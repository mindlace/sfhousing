import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { keyOf } from '../lib/key';
import { writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import {
  HISTORY_PROJECTS_ENTRIES,
  HISTORY_THINGS_ENTRIES,
  historyProjectsInputs,
  historyThingsInputs
} from './key';
import { HAND_READ_STRUCTURE_PATH } from './new-structure';
import { HISTORY_RULE_PATHS } from './rules';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'history-key-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** A data folder holding only the manifests the keys read. */
function dataWith(groupsKey: string, thingsKey?: string): string {
  const dir = temp();
  writeJson(join(dir, 'evidence', 'manifest.json'), { form: 2, key: 'evidence-key' });
  writeJson(join(dir, 'lots', 'manifest.json'), { form: 1, key: 'lots-key', files: [] });
  writeJson(join(dir, 'groups', 'manifest.json'), { form: 1, key: groupsKey });
  if (thingsKey) writeJson(join(dir, 'history', 'things', 'manifest.json'), { key: thingsKey });
  return dir;
}

describe('the history keys', () => {
  it("does not move the things' key when the groups change", () => {
    const before = dataWith('groups-1', 'things-1');
    const after = dataWith('groups-2', 'things-1');
    expect(historyThingsInputs(repoRoot, after)).toEqual(historyThingsInputs(repoRoot, before));
    expect(keyOf(historyProjectsInputs(repoRoot, after))).not.toBe(
      keyOf(historyProjectsInputs(repoRoot, before))
    );
  });

  it("moves the projects' key when the things' key moves", () => {
    const one = dataWith('groups-1', 'things-1');
    const two = dataWith('groups-1', 'things-2');
    expect(historyProjectsInputs(repoRoot, one).things).toBe('things-1');
    expect(keyOf(historyProjectsInputs(repoRoot, two))).not.toBe(
      keyOf(historyProjectsInputs(repoRoot, one))
    );
    expect(historyProjectsInputs(repoRoot, one, 'given').things).toBe('given');
  });

  it('names an absent manifest none', () => {
    const dir = temp();
    expect(historyThingsInputs(repoRoot, dir)).toMatchObject({
      evidence: 'none',
      lots: 'none',
      notHomes: 'none',
      space: 'none',
      areaWords: 'none'
    });
    expect(historyProjectsInputs(repoRoot, dir)).toMatchObject({ things: 'none', groups: 'none' });
  });

  it("moves the things' key with the answers on floor area and the answers on words", () => {
    const keys = [null, 'space', 'area-words'].map((folder) => {
      const dir = dataWith('groups-1');
      const file = { bucket: '2018', lines: 1, bytes: 1, sha256: 'a' };
      if (folder) writeJson(join(dir, folder, 'manifest.json'), { form: 1, files: [file] });
      return keyOf(historyThingsInputs(repoRoot, dir));
    });
    expect(new Set(keys).size).toBe(3);
  });

  it("covers the rule files and the things step's imports, and not projects.ts", () => {
    const paths = historyThingsInputs(repoRoot, temp()).files.map((f) => f.path);
    for (const rule of Object.values(HISTORY_RULE_PATHS)) expect(paths).toContain(rule);
    expect(paths).toContain('reference/history/things.ts');
    expect(paths).toContain('reference/history/resolve.ts');
    expect(paths).toContain('reference/history/trace.ts');
    expect(paths).not.toContain('reference/history/projects.ts');
    expect(paths).not.toContain('reference/group/run.ts');
    expect(HISTORY_THINGS_ENTRIES).toEqual([
      'reference/history/things.ts',
      'reference/history/output.ts'
    ]);
  });

  it('covers the hand-read alterations, by their contents', () => {
    const files = historyThingsInputs(repoRoot, temp()).files;
    const hand = files.find((f) => f.path === HAND_READ_STRUCTURE_PATH);
    const bytes = readFileSync(join(repoRoot, HAND_READ_STRUCTURE_PATH));
    expect(hand?.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('covers the code that buckets, packs and shapes the output, and no grouping code', () => {
    const paths = historyThingsInputs(repoRoot, temp()).files.map((f) => f.path);
    expect(paths).toContain('reference/history/output.ts');
    expect(paths).toContain('reference/history/load.ts');
    // The shared index and pair-state code is in by design; the grouping's own code is not.
    expect(paths).toContain('reference/group/things.ts');
    for (const grouping of ['assemble', 'policy', 'candidates', 'judgments', 'run'])
      expect(paths, grouping).not.toContain(`reference/group/${grouping}.ts`);
    expect(paths).not.toContain('reference/history/projects.ts');
    expect(paths).not.toContain('reference/history/projects-step.ts');
    expect(paths).not.toContain('reference/history/store.ts');
  });

  it("covers the projects step's imports and none of the rule files", () => {
    const paths = historyProjectsInputs(repoRoot, temp()).files.map((f) => f.path);
    expect(paths).toContain('reference/history/projects.ts');
    expect(paths).toContain('reference/group/run.ts');
    expect(paths).not.toContain(HISTORY_RULE_PATHS.events);
    expect(paths).toContain('reference/history/projects-step.ts');
    expect(paths).toContain('reference/history/output.ts');
    expect(HISTORY_PROJECTS_ENTRIES).toEqual([
      'reference/history/projects.ts',
      'reference/history/projects-step.ts',
      'reference/history/output.ts'
    ]);
  });
});
