import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { CannotRun } from '../lib/cannot-run';
import { keyOf } from '../lib/key';
import { repoRoot } from '../test/fixture';
import { candidates, readCandidateRules } from './candidates';
import { kase, permit } from './fixture';
import { groupRepo } from './group-repo';
import { answersFor, DAY, newPermit, parentOf, project, type Said } from './grouping-fixture';
import { judgmentItem, writeJudgments } from './judgments';
import { groupInputs } from './key';
import { POLICY_PATH } from './policy';
import { readQuestions } from './questions';
import {
  groupCommand,
  groupsKeyCommand,
  linksAbout,
  linksBetween,
  load,
  membersOf,
  projectOf,
  readGroupsManifest,
  readList
} from './run';
import { pairState, stateHash } from './state';
import { stated } from './stated';
import { buildIndex } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'group-run-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const Q = readQuestions(repoRoot);
const P1 = '201901010001';
const P2 = '201902020002';
const K1 = '2015-000001PRJ';
const K2 = '2015-000002PRJ';

/** P1 and P2 on one lot (a candidate pair), and K1 whose parent is K2 (a stated join). */
const CLAIMS: Claim[] = [
  ...newPermit(P1, 'L1'),
  ...newPermit(P2, 'L1'),
  ...project(K1),
  ...project(K2),
  parentOf(K1, K2)
];

/** Judgments of candidate pairs under their real state hashes. */
function judge(claims: Claim[], said: [Subject, Subject, Said][]): DerivedItem[] {
  const index = buildIndex(claims, new Map());
  const s = stated(index);
  const { pairs } = candidates(index, s, readCandidateRules(repoRoot));
  return said.map(([x, y, what]) => {
    const [a, b] = [`${x.type}:${x.id}`, `${y.type}:${y.id}`].sort();
    const pair = pairs.find((p) => p.a === a && p.b === b);
    if (!pair) throw new Error(`not a candidate: ${a} ${b}`);
    return judgmentItem({
      a: x,
      b: y,
      rules: pair.rules,
      hash: stateHash(pairState(index, s, a, b), Q),
      answers: answersFor(what),
      q: Q,
      day: DAY,
      from: [index.things.get(a)!.firstClaim, index.things.get(b)!.firstClaim]
    });
  });
}

function run(root: string, dataDir: string, check = false) {
  const out: string[] = [];
  const err: string[] = [];
  const code = groupCommand({
    repoRoot: root,
    dataDir,
    check,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
}

/** Every file under `dir`, relative, sorted. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

describe('group', () => {
  it('writes links, members, projects, the list and the manifest, and reads them back', () => {
    const root = temp();
    const dataDir = groupRepo(root, CLAIMS);
    writeJudgments(dataDir, judge(CLAIMS, [[permit(P1), permit(P2), 'apart']]));
    const r = run(root, dataDir);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    // K1 and K2 are a candidate pair under stated/projects, not asked.
    expect(r.out[0]).toBe('not asked 1');
    const key = keyOf(groupInputs(root, dataDir));
    expect(r.out.at(-1)).toBe(key);

    const m = readGroupsManifest(dataDir);
    expect(m.form).toBe(1);
    expect(m.key).toBe(key);
    expect(m.counts.things).toBe(4);
    expect(m.counts.notAsked).toBe(1);
    expect(m.files.links.map((f) => f.bucket)).toEqual(['2015', '2019']);
    expect(m.files.members.map((f) => f.bucket)).toEqual(['2015', '2019']);
    expect(m.files.projects.map((f) => f.bucket)).toEqual(['2015', '2019']);
    expect(m.files.list).toMatchObject({ bucket: 'list', items: 1 });
    expect(filesUnder(join(dataDir, 'groups'))).toEqual([
      'links/2015.ndjson.br',
      'links/2019.ndjson.br',
      'list.json.br',
      'manifest.json',
      'members/2015.ndjson.br',
      'members/2019.ndjson.br',
      'projects/2015.ndjson.br',
      'projects/2019.ndjson.br'
    ]);

    const list = readList(dataDir);
    expect(list.entries.map((e) => [e.id, e.reasons])).toEqual([
      [`permit:${P1}`, ['not-told-apart']]
    ]);
    expect(list.findings).toEqual([]);
    expect(membersOf(dataDir, `case:${K1}`).map((i) => i.id)).toEqual([
      `member#case:${K1}`,
      `member#case:${K2}`
    ]);
    expect(linksAbout(dataDir, new Set([`permit:${P1}`])).map((i) => i.id)).toEqual([
      `link#permit:${P1}|permit:${P2}#policy`
    ]);
    expect(projectOf(dataDir, kase(K2))).toBe(`case:${K1}`);

    const loaded = load(root, dataDir);
    expect(loaded.q.version).toBe(Q.version);
    expect(loaded.input.pairs).toHaveLength(2);
    expect(loaded.input.judgments.size).toBe(1);
  });

  it('gives the same bytes in two folders and rewrites nothing on a second run', () => {
    const judged = judge(CLAIMS, [[permit(P1), permit(P2), 'same']]);
    const roots = [temp(), temp()];
    const data = roots.map((root) => {
      const dataDir = groupRepo(root, CLAIMS);
      writeJudgments(dataDir, judged);
      expect(run(root, dataDir).code).toBe(0);
      return dataDir;
    });
    const [a, b] = data.map((d) => join(d, 'groups'));
    expect(filesUnder(a)).toEqual(filesUnder(b));
    for (const f of filesUnder(a))
      expect(readFileSync(join(a, f)), f).toEqual(readFileSync(join(b, f)));

    const before = filesUnder(a).map((f) => [f, statSync(join(a, f)).ino]);
    expect(run(roots[0], data[0]).code).toBe(0);
    expect(filesUnder(a).map((f) => [f, statSync(join(a, f)).ino])).toEqual(before);
  });

  it('exits 1 under --check when a committed file is not what the inputs give, naming it', () => {
    const root = temp();
    const dataDir = groupRepo(root, CLAIMS);
    expect(run(root, dataDir).code).toBe(0);
    const clean = run(root, dataDir, true);
    expect(clean.err).toEqual([]);
    expect(clean.code).toBe(0);

    const manifest = readFileSync(join(dataDir, 'groups', 'manifest.json'));
    writeJudgments(dataDir, judge(CLAIMS, [[permit(P1), permit(P2), 'apart']]));
    const r = run(root, dataDir, true);
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toContain('groups/links/2019.ndjson.br');
    expect(r.err.join('\n')).toContain('groups/list.json.br');
    expect(r.err.join('\n')).toMatch(/key/);
    expect(r.err.join('\n')).not.toContain('groups/links/2015.ndjson.br');
    expect(readFileSync(join(dataDir, 'groups', 'manifest.json'))).toEqual(manifest);

    const none = temp();
    const empty = groupRepo(none, CLAIMS);
    const absent = run(none, empty, true);
    expect(absent.code).toBe(1);
    expect(existsSync(join(empty, 'groups'))).toBe(false);
  });

  it('exits 2 naming the file when a rule file cannot be applied, and writes nothing', () => {
    const root = temp();
    const dataDir = groupRepo(root, CLAIMS, { rules: { [POLICY_PATH]: { version: 3 } } });
    const r = run(root, dataDir);
    expect(r.code).toBe(2);
    expect(r.err.join('\n')).toContain('reference/rules/policy.json');
    expect(existsSync(join(dataDir, 'groups'))).toBe(false);

    const noLots = temp();
    const bare = groupRepo(noLots, CLAIMS);
    rmSync(join(bare, 'lots'), { recursive: true });
    const r2 = run(noLots, bare);
    expect(r2.code).toBe(2);
    expect(r2.err.join('\n')).toMatch(/lots/);
    expect(existsSync(join(bare, 'groups'))).toBe(false);
  });

  it('runs with no judgments at all: every candidate not asked, nothing joined beyond the stated', () => {
    const root = temp();
    const dataDir = groupRepo(root, CLAIMS);
    const r = run(root, dataDir);
    expect(r.code).toBe(0);
    expect(r.out[0]).toBe('not asked 2');
    const m = readGroupsManifest(dataDir);
    expect(m.counts.projects).toEqual({ settled: 0, unsettled: 3, contradicted: 0 });
    expect(m.inputs.judgments).toBe('none');
    expect(projectOf(dataDir, permit(P1))).toBe(`permit:${P1}`);
    expect(projectOf(dataDir, permit(P2))).toBe(`permit:${P2}`);
    expect(projectOf(dataDir, kase(K2))).toBe(`case:${K1}`);
    expect(readList(dataDir).entries).toEqual([]);
  });

  it("finds one thing's project and one pair's links by reading a single bucket", () => {
    const root = temp();
    const claims = [...CLAIMS, ...newPermit('202001010001', 'L9')];
    const dataDir = groupRepo(root, claims);
    writeJudgments(dataDir, judge(claims, [[permit(P1), permit(P2), 'same']]));
    expect(run(root, dataDir).code).toBe(0);
    const groups = join(dataDir, 'groups');
    // Every other bucket goes: a read of one would fail.
    for (const dir of ['members', 'links'])
      for (const f of readdirSync(join(groups, dir)))
        if (f !== '2019.ndjson.br') rmSync(join(groups, dir, f));
    expect(projectOf(dataDir, permit(P2))).toBe(`permit:${P1}`);
    expect(projectOf(dataDir, permit('201907070007'))).toBeNull();
    expect(linksBetween(dataDir, permit(P2), permit(P1)).map((l) => l.id)).toEqual([
      `link#permit:${P1}|permit:${P2}#policy`
    ]);
    expect(linksBetween(dataDir, permit(P1), permit('201907070007'))).toEqual([]);
    expect(() => projectOf(dataDir, kase(K1))).toThrow(CannotRun);
  });

  it('says whether the groups are current, stale or absent, and lists the files they cover', () => {
    const root = temp();
    const dataDir = groupRepo(root, CLAIMS);
    const line = (files = false): string[] => {
      const out: string[] = [];
      expect(
        groupsKeyCommand({ repoRoot: root, dataDir, files, out: (l) => out.push(l), err: () => {} })
      ).toBe(0);
      return out;
    };
    const key = keyOf(groupInputs(root, dataDir));
    expect(line()).toEqual([`groups ${key} absent`]);
    run(root, dataDir);
    expect(line()).toEqual([`groups ${key} current`]);
    writeJudgments(dataDir, judge(CLAIMS, [[permit(P1), permit(P2), 'same']]));
    expect(line()[0]).toMatch(/^groups [0-9a-f]{16} stale$/);
    expect(line(true)).toEqual(groupInputs(root, dataDir).files.map((f) => f.path));
    expect(() => readGroupsManifest(temp())).toThrow(/run npx tsx reference\/cli.ts group/);
  });
});
