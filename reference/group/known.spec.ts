import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import { repoRoot } from '../test/fixture';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import type { JevAnswer } from './jev';
import { judgmentItem, writeJudgments, writeRepeats } from './judgments';
import {
  formatKnown,
  importRefiles,
  knownCommand,
  knownWanted,
  refilePairs,
  REFILES_PATH,
  repeatShare,
  scoreKnown,
  statedHidden,
  type KnownPair
} from './known';
import type { Outcome, Policy } from './policy';
import { readQuestions, type Relation } from './questions';
import { pairState, stateHash } from './state';
import { stated } from './stated';
import { writeRepo } from './test-repo';
import { buildIndex } from './things';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'known-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const PRJ = 'datasf-planning-projects';
const NEW = 'datasf-permits-newcon';
const Q = readQuestions(repoRoot);
/** A policy of its own, so the counts do not move with the committed file. */
const POLICY: Policy = {
  version: 2,
  recordsSay: 0.3,
  same: { relation: 0.8, sameWork: 0.5 },
  part: { relation: 0.9, sameWork: 0.5 },
  resumed: { relation: 0.9, sameBuilding: 0.75 },
  replaced: { relation: 0.7, sameBuilding: 0.25 },
  unrelated: { relation: 0.7 },
  refiling: 0.7,
  supports: 0.7,
  ownerNeedsSupport: false
};

const project = (id: string, at: string, day = '2015-03-01'): Claim[] => [
  claim(PRJ, kase(id), 'filed', { day, values: { description: `Project ${id}` } }),
  linkClaim(PRJ, kase(id), lot(at), 'blklot')
];
const building = (id: string, at: string): Claim[] => [
  claim(NEW, permit(id), 'filed', {
    day: '2019-10-07',
    values: { description: `Erect a building under permit ${id}` },
    figures: { proposedHomes: 20 }
  }),
  linkClaim(NEW, permit(id), lot(at), 'blklot')
];
const names = (c: string, p: string): Claim =>
  linkClaim(PRJ, kase(c), permit(p), 'building_permits');

/** P1, named by C1 alone, on lot L1 with the projects C2 and C3 and C4 (a child of C1). P2 is
 *  named by C5 with no other project on its lot. P3 is named by two cases. */
function site(): Claim[] {
  return [
    ...project('2015-000001PRJ', 'L1'),
    ...project('2016-000002PRJ', 'L1'),
    ...project('2017-000003PRJ', 'L1'),
    ...project('2015-000004CUA', 'L1'),
    linkClaim(PRJ, kase('2015-000004CUA'), kase('2015-000001PRJ'), 'parent_id'),
    ...building('201910070001', 'L1'),
    names('2015-000001PRJ', '201910070001'),
    ...project('2015-000005PRJ', 'L2'),
    ...building('201910070002', 'L2'),
    names('2015-000005PRJ', '201910070002'),
    ...project('2015-000006PRJ', 'L3'),
    ...project('2015-000007PRJ', 'L3'),
    ...building('201910070003', 'L3'),
    names('2015-000006PRJ', '201910070003'),
    names('2015-000007PRJ', '201910070003')
  ];
}
const world = (cs: Claim[]) => {
  const index = buildIndex(cs, new Map());
  return { index, s: stated(index) };
};

describe('statedHidden', () => {
  it('hides the statement and asks about the permit with its case and with each other project', () => {
    const { index, s } = world(site());
    const pairs = statedHidden(index, s, 100);
    const hide = { permit: 'permit:201910070001', cases: ['case:2015-000001PRJ'] };
    expect(pairs).toEqual([
      {
        set: 'stated-hidden',
        label: 'stated',
        a: 'permit:201910070001',
        b: 'case:2015-000001PRJ',
        expect: ['same', 'part'],
        hide
      },
      {
        set: 'stated-hidden',
        label: 'other',
        a: 'permit:201910070001',
        b: 'case:2016-000002PRJ',
        expect: ['part', 'resumed', 'replaced', 'unrelated'],
        hide
      },
      {
        set: 'stated-hidden',
        label: 'other',
        a: 'permit:201910070001',
        b: 'case:2017-000003PRJ',
        expect: ['part', 'resumed', 'replaced', 'unrelated'],
        hide
      }
    ]);
    // The statement is gone from what Jev is shown, and the permit's number is masked.
    const st = pairState(index, s, pairs[0].a, pairs[0].b, pairs[0].hide);
    const permitSide = st.earlier.id === '201910070001' ? st.earlier : st.later;
    expect(permitSide.with).toEqual([]);
    expect(permitSide.descriptions).toEqual(['Erect a building under permit [permit]']);
    expect(stateHash(st, Q)).not.toBe(stateHash(pairState(index, s, pairs[0].a, pairs[0].b), Q));
  });

  it('takes the same sample whatever the order of the claims', () => {
    const cs: Claim[] = [];
    const ids: string[] = [];
    for (let i = 1; i <= 8; i++) {
      const p = `20191007${String(i).padStart(4, '0')}`;
      ids.push(p);
      cs.push(
        ...project(`2015-00010${i}PRJ`, `L${i}`),
        ...project(`2016-00010${i}PRJ`, `L${i}`),
        ...building(p, `L${i}`),
        names(`2015-00010${i}PRJ`, p)
      );
    }
    const a = world(cs);
    const b = world([...cs].reverse());
    const sample = statedHidden(a.index, a.s, 3);
    expect(statedHidden(b.index, b.s, 3)).toEqual(sample);
    const sha = (k: string) => createHash('sha256').update(k).digest('hex');
    const first3 = ids
      .map((p) => `permit:${p}`)
      .sort((x, y) => (sha(x) < sha(y) ? -1 : 1))
      .slice(0, 3);
    expect([...new Set(sample.map((k) => k.a))]).toEqual(first3);
    expect(sample).toHaveLength(6);
  });
});

describe('importRefiles and refilePairs', () => {
  const index = buildIndex(
    [
      ...project('2016-008812PRJ', 'L1'),
      ...project('2021-000191PRJ', 'L1'),
      ...building('201708316553', 'L1')
    ],
    new Map()
  );
  const entries = [
    {
      earlier: 'PRJ:2016-008812PRJ',
      later: 'PRJ:2021-000191PRJ',
      label: 'refile',
      confidence: 'high',
      reason: 'Some prose the reviews wrote',
      inputHash: 'e3a7'
    },
    {
      earlier: 'PRJ:2017-015572PRJ:BP:201708316553',
      later: 'PRJ:2021-000191PRJ',
      label: 'unrelated',
      confidence: 'low',
      reason: 'More prose',
      inputHash: 'e3a8'
    },
    {
      earlier: 'PRJ:2099-000001PRJ',
      later: 'PRJ:2016-008812PRJ',
      label: 'addition',
      confidence: 'high',
      reason: 'Prose again',
      inputHash: 'e3a9'
    }
  ];

  it("matches a review's ids to subjects and lists what it cannot match", () => {
    const f = importRefiles(entries, index, 'abc');
    const C1: Subject = { type: 'case', id: '2016-008812PRJ' };
    const C2: Subject = { type: 'case', id: '2021-000191PRJ' };
    const P: Subject = { type: 'permit', id: '201708316553' };
    expect(f).toEqual({
      source: 'pipeline/enrichment/refiles.json',
      sha256: 'abc',
      pairs: [
        { a: C1, b: C2, label: 'refile', confidence: 'high' },
        { a: P, b: C2, label: 'unrelated', confidence: 'low' }
      ],
      unmatched: [
        {
          earlier: 'PRJ:2099-000001PRJ',
          later: 'PRJ:2016-008812PRJ',
          why: 'case:2099-000001PRJ is not held'
        }
      ]
    });
    const text = JSON.stringify(f);
    expect(text).not.toContain('prose');
    expect(text).not.toContain('Prose');
    expect(text).not.toContain('e3a');
    expect(importRefiles([{ ...entries[0], earlier: 'BP:1' }], index, 'x').unmatched[0].why).toBe(
      'BP:1 is not an id this reads'
    );
    expect(() => importRefiles({ not: 'a list' }, index, 'x')).toThrow(CannotRun);
    expect(() => importRefiles([{ earlier: 'PRJ:1' }], index, 'x')).toThrow(CannotRun);
  });

  it('reads the copied reviews as known pairs, each label with what it allows', () => {
    const root = temp();
    mkdirSync(join(root, 'reference/known'), { recursive: true });
    writeFileSync(join(root, REFILES_PATH), JSON.stringify(importRefiles(entries, index, 'abc')));
    expect(refilePairs(root)).toEqual([
      {
        set: 'refiles',
        label: 'refile',
        a: 'case:2016-008812PRJ',
        b: 'case:2021-000191PRJ',
        expect: ['same', 'resumed', 'replaced']
      },
      {
        set: 'refiles',
        label: 'unrelated',
        a: 'permit:201708316553',
        b: 'case:2021-000191PRJ',
        expect: ['unrelated']
      }
    ]);
    expect(() => refilePairs(temp())).toThrow(CannotRun);
  });
});

const outcome = (
  verdict: Outcome['verdict'],
  relation: Relation | null,
  reason = 'x'
): Outcome => ({
  verdict,
  relation,
  mark: null,
  reason
});
const kp = (label: string, expect: Relation[], n: number): KnownPair => ({
  set: 'refiles',
  label,
  a: `case:A${n}`,
  b: `case:B${n}`,
  expect
});

describe('scoreKnown and formatKnown', () => {
  it('scores a pair as agree, disagree, unsettled or not asked against what its label allows', () => {
    const known = [
      kp('refile', ['same', 'resumed', 'replaced'], 1),
      kp('refile', ['same', 'resumed', 'replaced'], 2),
      kp('unrelated', ['unrelated'], 3),
      kp('unrelated', ['unrelated'], 4),
      kp('unrelated', ['unrelated'], 5)
    ];
    const by: Record<string, Outcome> = {
      'case:A1': outcome('tied', 'replaced'),
      'case:A2': outcome('turned-down', 'unrelated'),
      'case:A3': outcome('joined', 'same'),
      'case:A4': outcome('unsettled', null, 'the answers disagree'),
      'case:A5': outcome('unsettled', null, 'not asked')
    };
    const rows = scoreKnown(known, (k) => by[k.a]);
    expect(rows).toEqual([
      {
        set: 'refiles',
        label: 'refile',
        pairs: 2,
        joined: 0,
        tied: 1,
        turnedDown: 1,
        unsettled: 0,
        notAsked: 0,
        agree: 1,
        disagree: 1
      },
      {
        set: 'refiles',
        label: 'unrelated',
        pairs: 3,
        joined: 1,
        tied: 0,
        turnedDown: 0,
        unsettled: 1,
        notAsked: 1,
        agree: 0,
        disagree: 1
      }
    ]);
  });

  it('counts each row by verdict and prints the shares joined, tied, turned down and unsettled', () => {
    const known = [1, 2, 3, 4, 5].map((n) => ({
      ...kp('stated', ['same', 'part'], n),
      set: 'stated-hidden' as const
    }));
    const by: Record<string, Outcome> = {
      'case:A1': outcome('joined', 'same'),
      'case:A2': outcome('tied', 'replaced'),
      'case:A3': outcome('turned-down', 'unrelated'),
      'case:A4': outcome('unsettled', null, 'the relation is not clear'),
      'case:A5': outcome('unsettled', null, 'not asked')
    };
    const rows = scoreKnown(known, (k) => by[k.a]);
    expect(rows[0]).toMatchObject({
      pairs: 5,
      joined: 1,
      tied: 1,
      turnedDown: 1,
      unsettled: 1,
      notAsked: 1,
      agree: 1,
      disagree: 2
    });
    const text = formatKnown(rows);
    const lines = text.split('\n');
    expect(lines[0]).toMatch(/joined.*tied.*turned down.*unsettled.*not asked.*agree.*disagree/);
    expect(lines[1]).toMatch(
      /^stated-hidden\s+stated\s+5\s+25\.0%\s+25\.0%\s+25\.0%\s+25\.0%\s+1\s+1\s+2$/
    );
    // A row with nothing asked has no shares.
    const none = scoreKnown([kp('refile', ['same'], 9)], () =>
      outcome('unsettled', null, 'not asked')
    );
    expect(formatKnown(none).split('\n')[1]).toMatch(/^refiles\s+refile\s+1(\s+-){4}\s+1\s+0\s+0$/);
  });
});

const jev = (relation: Relation, p: number, sameWork: number): Record<string, JevAnswer> => {
  const rest = (1 - p) / 4;
  const probabilities: Record<string, number> = {
    same: rest,
    part: rest,
    resumed: rest,
    replaced: rest,
    unrelated: rest
  };
  probabilities[relation] = p;
  return {
    relation: { type: 'choice', choice: relation, confidence: p, probabilities },
    records_say: { type: 'noul', noul: 0.9 },
    same_work: { type: 'noul', noul: sameWork },
    takes_place: { type: 'noul', noul: 0.1 },
    same_building: {
      type: 'score',
      score: 1,
      confidence: 1,
      probabilities: { '0': 0, '1': 1, '2': 0 }
    },
    earlier_built: { type: 'noul', noul: 0.5 },
    earlier_stopped: { type: 'noul', noul: 0.5 }
  };
};
const itemOf = (hash: string, answers: Record<string, JevAnswer>): DerivedItem =>
  judgmentItem({
    a: { type: 'case', id: '2015-000001PRJ' },
    b: { type: 'permit', id: '201910070001' },
    rules: ['r'],
    hash,
    answers,
    q: Q,
    day: '2026-12-12',
    from: ['x', 'y']
  });

describe('repeatShare', () => {
  it('counts the repeats whose outcome differs', () => {
    const h = (n: number) => String(n).repeat(64);
    const first = new Map([
      [h(1), itemOf(h(1), jev('same', 0.9, 0.9))],
      [h(2), itemOf(h(2), jev('same', 0.9, 0.9))],
      [h(3), itemOf(h(3), jev('same', 0.9, 0.9))]
    ]);
    const again = new Map([
      [h(1), itemOf(h(1), jev('same', 0.88, 0.95))], // joined both times
      [h(2), itemOf(h(2), jev('same', 0.6, 0.9))], // unsettled now
      [h(4), itemOf(h(4), jev('same', 0.9, 0.9))] // never asked first
    ]);
    expect(repeatShare(first, again, POLICY)).toEqual({ pairs: 2, differ: 1 });
  });
});

describe('knownCommand', () => {
  const claims = (): Claim[] => [
    ...project('2015-000001PRJ', 'L1'),
    ...project('2016-000002PRJ', 'L1', '2016-01-01'),
    ...building('201910070001', 'L1'),
    names('2015-000001PRJ', '201910070001')
  ];
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      o: { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) }
    };
  };

  it('copies the reviews in, keeping ids, labels and confidence only', () => {
    const root = temp();
    writeRepo(root, claims());
    const review = (earlier: string, later: string) => ({
      earlier,
      later,
      label: 'unrelated',
      confidence: 'high',
      reason: 'A reason in prose',
      inputHash: 'ffff'
    });
    mkdirSync(join(root, 'pipeline/enrichment'), { recursive: true });
    const body = JSON.stringify([
      review('PRJ:2015-000001PRJ', 'PRJ:2016-000002PRJ'),
      review('PRJ:2015-000001PRJ', 'PRJ:2030-000009PRJ')
    ]);
    writeFileSync(join(root, 'pipeline/enrichment/refiles.json'), body);
    const t = io();
    const code = knownCommand({
      repoRoot: root,
      dataDir: join(root, 'reference/data'),
      args: ['import-refiles'],
      ...t.o
    });
    expect(code).toBe(0);
    expect(t.out).toEqual(['refiles 2 matched 1 unmatched 1']);
    const written = readFileSync(join(root, REFILES_PATH), 'utf8');
    expect(written).not.toContain('prose');
    expect(written).not.toContain('ffff');
    expect(JSON.parse(written).sha256).toBe(createHash('sha256').update(body).digest('hex'));
    expect(refilePairs(root)).toHaveLength(1);
  });

  it('prints the known table at the committed policy, the worked line and the repeats', () => {
    const root = temp();
    const refiles = {
      source: 'pipeline/enrichment/refiles.json',
      sha256: '0',
      pairs: [
        {
          a: { type: 'case', id: '2015-000001PRJ' },
          b: { type: 'case', id: '2016-000002PRJ' },
          label: 'unrelated',
          confidence: 'high'
        }
      ],
      unmatched: []
    };
    const dataDir = writeRepo(root, claims(), { refiles });
    const { index, s } = world(claims());
    const known = [...statedHidden(index, s, 2000), ...refilePairs(root)];
    const wanted = knownWanted(index, s, known, Q);
    expect(wanted).toHaveLength(3);
    // Only the stated pair has a judgment: a clear same.
    const stated0 = wanted.find(
      (w) => w.request.state && JSON.stringify(w.request.state).includes('[permit]')
    );
    const statedHash = stateHash(pairState(index, s, known[0].a, known[0].b, known[0].hide), Q);
    expect(stated0?.hash).toBe(statedHash);
    writeJudgments(dataDir, [itemOf(statedHash, jev('same', 0.9, 0.9))]);

    const t = io();
    expect(knownCommand({ repoRoot: root, dataDir, args: [], ...t.o })).toBe(0);
    expect(t.out[1]).toMatch(/^stated-hidden\s+other\s+1(\s+-){4}\s+1\s+0\s+0$/);
    expect(t.out[2]).toMatch(/^stated-hidden\s+stated\s+1\s+100\.0%(\s+0\.0%){3}\s+0\s+1\s+0$/);
    expect(t.out[3]).toMatch(/^refiles\s+unrelated\s+1(\s+-){4}\s+1\s+0\s+0$/);
    expect(t.out.slice(4)).toEqual(['worked cases 0 relations 0 records not held 0']);

    writeRepeats(dataDir, [
      { ...itemOf(statedHash, jev('same', 0.6, 0.9)), id: `repeat#${statedHash.slice(0, 16)}` }
    ]);
    const u = io();
    knownCommand({ repoRoot: root, dataDir, args: [], ...u.o });
    expect(u.out.at(-1)).toBe('repeats 1 differ 1 (100.0%)');

    expect(knownCommand({ repoRoot: root, dataDir, args: ['what'], ...u.o })).toBe(2);
  });
});
