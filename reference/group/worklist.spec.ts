import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import type { ListEntry, ListFile } from './assemble';
import { candidates, readCandidateRules } from './candidates';
import { permit } from './fixture';
import { groupRepo } from './group-repo';
import { answersFor, DAY, newPermit, type Said } from './grouping-fixture';
import { judgmentItem, writeJudgments } from './judgments';
import { readQuestions } from './questions';
import { groupCommand } from './run';
import { pairState, stateHash } from './state';
import { stated } from './stated';
import { buildIndex } from './things';
import { formatWorklist, worklistCommand } from './worklist';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'group-worklist-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const Q = readQuestions(repoRoot);

const entry = (id: string, homes: number, o: Partial<ListEntry> = {}): ListEntry => ({
  id,
  reasons: ['unsettled'],
  homes,
  projects: [id],
  things: [id, 'permit:201901010009'],
  pairs: [
    {
      a: id,
      b: 'permit:201901010009',
      rule: 'policy',
      verdict: 'unsettled',
      relation: null,
      reason: 'the relation is not clear',
      judgment: 'judgment#x'
    }
  ],
  searches: [],
  findings: [],
  ...o
});

describe('formatWorklist', () => {
  it('prints the list by homes and cuts it at --top', () => {
    const list: ListFile = {
      entries: [
        entry('case:2007.0946', 10672, {
          reasons: ['unsettled', 'not-told-apart'],
          searches: ['s-1'],
          findings: ['f-1', 'f-2']
        }),
        entry('case:2013.0659', 7217),
        entry('permit:8308598', 5540, { reasons: ['no-planning-project'], pairs: [] })
      ],
      findings: [],
      refused: []
    };
    const all = formatWorklist(list, {}).split('\n');
    expect(all).toHaveLength(3);
    expect(all[0]).toBe(
      'case:2007.0946 homes 10672 unsettled,not-told-apart things 2 pairs 1 searches 1 findings 2'
    );
    expect(all.map((l) => l.split(' ')[0])).toEqual([
      'case:2007.0946',
      'case:2013.0659',
      'permit:8308598'
    ]);
    expect(all[2]).toContain('no-planning-project things 2 pairs 0');

    expect(formatWorklist(list, { top: 2 }).split('\n')).toEqual(all.slice(0, 2));
    const json = JSON.parse(formatWorklist(list, { top: 1, json: true })) as ListEntry[];
    expect(json).toEqual([list.entries[0]]);
  });
});

const P1 = '201901010001';
const P2 = '201902020002';
const CLAIMS: Claim[] = [...newPermit(P1, 'L1', 9), ...newPermit(P2, 'L1', 9)];

/** Judgments of candidate pairs under their real state hashes. */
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

/** A grouped repository whose one list entry is P1 and P2, unsettled, with one earlier search. */
function grouped(): { root: string; dataDir: string } {
  const root = temp();
  const dataDir = groupRepo(root, CLAIMS);
  writeJudgments(dataDir, judge(CLAIMS, [[permit(P1), permit(P2), 'unclear']]));
  writeJson(join(root, 'reference/findings/searches.json'), {
    entries: [
      {
        id: 'search-1',
        kind: 'search',
        records: [permit(P1)],
        looked: ['sfplanning.org case page'],
        asked: ['is the second permit the first one filed again?'],
        day: '2026-12-10',
        by: 'agent',
        case: null
      }
    ]
  });
  const code = groupCommand({ repoRoot: root, dataDir, out: () => {}, err: () => {} });
  expect(code).toBe(0);
  return { root, dataDir };
}

function run(root: string, dataDir: string, args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = worklistCommand({
    repoRoot: root,
    dataDir,
    args,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, text: out.join('\n'), err: err.join('\n') };
}

describe('worklist', () => {
  it('prints one case in full, with the searches already made and where they looked', () => {
    const { root, dataDir } = grouped();
    const listed = run(root, dataDir, []);
    expect(listed.code).toBe(0);
    expect(listed.text).toBe(
      `permit:${P1} homes 9 unsettled things 2 pairs 1 searches 1 findings 0`
    );

    const r = run(root, dataDir, [`permit:${P1}`]);
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    // Each thing with its kind and homes.
    expect(r.text).toContain(`permit:${P1}`);
    expect(r.text).toContain(`permit:${P2}`);
    expect(r.text).toContain('new-building permit');
    expect(r.text).toMatch(/homes 9\b/);
    // The pair with its verdict, reason and Jev's answers.
    expect(r.text).toContain('unsettled');
    expect(r.text).toContain('the relation is not clear');
    expect(r.text).toMatch(/answers relation same/);
    // The search, where it looked, what it asked, the day.
    expect(r.text).toContain('search-1');
    expect(r.text).toContain('sfplanning.org case page');
    expect(r.text).toContain('is the second permit the first one filed again?');
    expect(r.text).toContain('2026-12-10');
  });

  it('prints a finding the grouping holds no standing for as not yet grouped', () => {
    const { root, dataDir } = grouped();
    // Added after the last group run: the committed list names no standing for it.
    writeJson(join(root, 'reference/findings/late.json'), {
      entries: [
        {
          id: 'owner-late',
          kind: 'finding',
          records: [permit(P1), permit(P2)],
          relation: 'same',
          document: {
            title: 'Notice of Public Hearing',
            publisher: 'San Francisco Planning',
            url: 'https://example.org/notice.pdf',
            retrieved: '2026-12-11',
            sha256: 'b'.repeat(64),
            text: null
          },
          quote: 'the same building',
          by: 'owner',
          case: null
        }
      ]
    });
    const r = run(root, dataDir, [`permit:${P1}`]);
    expect(r.code).toBe(0);
    const line = r.text.split('\n').find((l) => l.trim().startsWith('owner-late'))!;
    expect(line).toContain('not yet grouped');
    expect(line).not.toContain('counts');
  });

  it('exits 2 for a case that is not on the list', () => {
    const { root, dataDir } = grouped();
    const r = run(root, dataDir, [`permit:${P2}`]);
    expect(r.code).toBe(2);
    expect(r.err).toContain(`permit:${P2} is not on the list`);
    expect(run(root, dataDir, ['--top', 'x']).code).toBe(2);
  });
});
