import { mkdtempSync, rmSync } from 'node:fs';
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
      notHomes: 'none'
    });
    expect(historyProjectsInputs(repoRoot, dir)).toMatchObject({ things: 'none', groups: 'none' });
  });

  it("covers the six rule files and the things step's imports, and not projects.ts", () => {
    const paths = historyThingsInputs(repoRoot, temp()).files.map((f) => f.path);
    for (const rule of Object.values(HISTORY_RULE_PATHS)) expect(paths).toContain(rule);
    expect(paths).toContain('reference/history/things.ts');
    expect(paths).toContain('reference/history/resolve.ts');
    expect(paths).toContain('reference/history/trace.ts');
    expect(paths).not.toContain('reference/history/projects.ts');
    expect(paths).not.toContain('reference/group/run.ts');
    expect(HISTORY_THINGS_ENTRIES).toEqual(['reference/history/things.ts']);
  });

  it("covers the projects step's imports and none of the rule files", () => {
    const paths = historyProjectsInputs(repoRoot, temp()).files.map((f) => f.path);
    expect(paths).toContain('reference/history/projects.ts');
    expect(paths).toContain('reference/group/run.ts');
    expect(paths).not.toContain(HISTORY_RULE_PATHS.events);
    expect(HISTORY_PROJECTS_ENTRIES).toEqual(['reference/history/projects.ts']);
  });
});
