import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { candidates, readCandidateRules } from './candidates';
import { checkItem, writeChecks, type Finding } from './findings';
import { claim, kase, permit } from './fixture';
import { groupRepo } from './group-repo';
import { answersFor, DAY, newPermit, parentOf, project, type Said } from './grouping-fixture';
import { judgmentItem, writeJudgments } from './judgments';
import { readQuestions } from './questions';
import { groupCommand } from './run';
import { showCommand, thingLines } from './show';
import { pairState, stateHash } from './state';
import { stated } from './stated';
import { buildIndex } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'group-show-'));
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

const FINDING: Finding = {
  id: 'owner-k1-p1',
  kind: 'finding',
  records: [kase(K1), permit(P1)],
  relation: 'same',
  document: {
    title: 'Notice of Public Hearing',
    publisher: 'San Francisco Planning',
    url: 'https://example.org/notice.pdf',
    retrieved: '2026-12-11',
    sha256: 'b'.repeat(64),
    text: null
  },
  quote: 'the building permit for the project',
  by: 'owner',
  case: null
};

function judge(claims: Claim[], said: [Subject, Subject, Said][]): DerivedItem[] {
  const index = buildIndex(claims, new Map());
  const s = stated(index);
  const { pairs } = candidates(index, s, readCandidateRules(repoRoot));
  return said.map(([x, y, what]) => {
    const [a, b] = [`${x.type}:${x.id}`, `${y.type}:${y.id}`].sort();
    const pair = pairs.find((p) => p.a === a && p.b === b)!;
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

/** P1 and P2 told apart as unrelated; an owner's finding joins K1 and P1, its line found. */
function grouped(): { root: string; dataDir: string } {
  const root = temp();
  const dataDir = groupRepo(root, CLAIMS);
  writeJudgments(dataDir, judge(CLAIMS, [[permit(P1), permit(P2), 'unrelated']]));
  writeJson(join(root, 'reference/findings/owner.json'), { entries: [FINDING] });
  writeChecks(dataDir, [
    checkItem({ finding: FINDING, text: 'found', supports: null, q: Q, day: DAY })
  ]);
  expect(groupCommand({ repoRoot: root, dataDir, out: () => {}, err: () => {} })).toBe(0);
  return { root, dataDir };
}

function run(root: string, dataDir: string, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = showCommand({
    repoRoot: root,
    dataDir,
    args,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, text: out.join('\n'), err: err.join('\n') };
}

describe('thingLines', () => {
  it('prints the first text and only the days of a stage', () => {
    const p = permit('201901010009');
    const t = buildIndex(
      [
        claim('datasf-permits-cited', p, 'filed', {
          day: '2019-01-01',
          values: { description: 'Erect a building' }
        }),
        claim('datasf-inspections', p, 'inspection', {
          day: '2020-01-01',
          values: { kind: 'final', result: 'approved' }
        }),
        claim('datasf-permits-cited', p, 'activity', { day: '2020-02-01' }),
        claim('datasf-permits-cited', p, 'completed', { day: '2021-01-02' })
      ],
      new Map()
    ).things.get('permit:201901010009')!;
    expect(t.days).toHaveLength(4);
    expect(thingLines(t, 3)).toEqual([
      '  permit:201901010009  permit  -  homes 3',
      '    Erect a building',
      '    filed 2019-01-01, completed 2021-01-02'
    ]);
  });
});

describe('show', () => {
  it("prints a project's members and every link with its reason, the turned-down ones too", () => {
    const { root, dataDir } = grouped();
    const byThing = run(root, dataDir, [`permit:${P1}`]);
    expect(byThing.err).toBe('');
    expect(byThing.code).toBe(0);
    const byProject = run(root, dataDir, [`case:${K1}`]);
    expect(byProject.text).toBe(byThing.text);
    const t = byThing.text;
    expect(t).toContain(`project case:${K1}`);
    expect(t).toMatch(/project case:\S+ unsettled members 3/);
    expect(t).toMatch(/members 3/);
    for (const k of [`case:${K1}`, `case:${K2}`, `permit:${P1}`]) expect(t).toContain(k);
    // The stated link, the policy link turned down (P2 is not a member) and the ruling.
    expect(t).toMatch(/stated\/parent\s+same\s+joined/);
    expect(t).toContain('stated by datasf-planning-projects');
    expect(t).toMatch(/policy\s+unrelated\s+turned-down/);
    expect(t).toContain('different work on the lot');
    expect(t).toContain(`permit:${P2}`);
    expect(t).toMatch(/ruling\s+same\s+joined/);
    expect(t).toContain('rests on finding#owner-k1-p1');
  });

  it('prints a ruling with its document and quoted line', () => {
    const { root, dataDir } = grouped();
    const t = run(root, dataDir, [`case:${K2}`]).text;
    expect(t).toContain('owner-k1-p1');
    expect(t).toContain('counts');
    expect(t).toContain('Notice of Public Hearing');
    expect(t).toContain('San Francisco Planning');
    expect(t).toContain('https://example.org/notice.pdf');
    expect(t).toContain('2026-12-11');
    expect(t).toContain('"the building permit for the project"');
  });

  it('prints the state Jev saw for a pair, its hash and the answers', () => {
    const { root, dataDir } = grouped();
    const r = run(root, dataDir, [`permit:${P2}`, `permit:${P1}`]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    const index = buildIndex(CLAIMS, new Map());
    const s = stated(index);
    const state = pairState(index, s, `permit:${P1}`, `permit:${P2}`);
    const hash = stateHash(state, Q);
    expect(r.text).toContain(`hash ${hash} judgment found`);
    expect(r.text).toContain(JSON.stringify(state, null, 2));
    expect(r.text).toMatch(/policy\s+unrelated\s+turned-down/);
    expect(r.text).toMatch(/answers relation unrelated/);
    expect(r.text).toMatch(/unrelated 0\.9/);
    expect(r.text).toContain('outcome turned-down unrelated: different work on the lot');

    // A pair that is no candidate: its state, and "not a candidate".
    const none = run(root, dataDir, [`case:${K1}`, `permit:${P2}`]);
    expect(none.code).toBe(0);
    expect(none.text).toContain('"earlier"');
    expect(none.text).toContain('not a candidate');
  });

  it('prints a finding the grouping holds no standing for as not yet grouped', () => {
    const { root, dataDir } = grouped();
    // Added after the last group run: the committed groups hold no standing for it.
    const late: Finding = { ...FINDING, id: 'owner-k2-p1', records: [kase(K2), permit(P1)] };
    writeJson(join(root, 'reference/findings/late.json'), { entries: [late] });
    const lines = run(root, dataDir, [`case:${K2}`]).text.split('\n');
    const line = lines.find((l) => l.trim().startsWith('owner-k2-p1'))!;
    expect(line).toContain('not yet grouped');
    expect(line).not.toContain('counts');
    // The finding that was grouped still counts.
    expect(lines.find((l) => l.trim().startsWith('owner-k1-p1'))).toContain('counts');
  });

  it('exits 2 for a thing no claim is about', () => {
    const { root, dataDir } = grouped();
    const r = run(root, dataDir, ['permit:201907070007']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('no claim is about permit:201907070007');
    expect(run(root, dataDir, [`permit:${P1}`, 'permit:201907070007']).code).toBe(2);
    expect(run(root, dataDir, []).code).toBe(2);
  });
});
