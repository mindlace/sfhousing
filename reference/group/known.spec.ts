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
import { answersOf, judgmentItem, writeJudgments, writeRepeats, type Answers } from './judgments';
import {
  barSweep,
  formatBars,
  formatKnown,
  formatMarks,
  CHECK_MARKS_PATH,
  HAND_READ_PATH,
  handReadPairs,
  importRefiles,
  knownCommand,
  knownHash,
  knownWanted,
  labelStatedTies,
  outsideDocument,
  readCheckMarks,
  readHandRead,
  refilePairs,
  REFILES_PATH,
  repeatShare,
  scoreKnown,
  scoreMarks,
  statedHidden,
  type CheckMark,
  type HandReadPair,
  type KnownPair,
  type Reading
} from './known';
import type { Outcome, Policy } from './policy';
import { readQuestions, type Relation } from './questions';
import {
  checkItem,
  readFindings,
  type CurrentCheck,
  type Finding,
  type Standing
} from './findings';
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
    expect(permitSide.descriptions.map((d) => d.text)).toEqual([
      'Erect a building under permit [permit]'
    ]);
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

describe('labelStatedTies', () => {
  it("splits the worked rows by whether a source states the pair's tie, and no other set", () => {
    const { index, s } = world(site());
    const worked = (a: string, b: string, relation: Relation): KnownPair => ({
      set: 'worked',
      label: relation,
      a,
      b,
      expect: [relation]
    });
    const known: KnownPair[] = [
      // C1 names P1: a source states their tie.
      worked('case:2015-000001PRJ', 'permit:201910070001', 'same'),
      // No source ties C2 to P1.
      worked('case:2016-000002PRJ', 'permit:201910070001', 'same'),
      worked('case:2015-000005PRJ', 'permit:201910070002', 'part'),
      worked('case:2017-000003PRJ', 'permit:201910070001', 'part'),
      // Another set, with a stated tie, is left as it is; so is a pair a side of which is not held.
      { ...worked('case:2015-000001PRJ', 'permit:201910070001', 'same'), set: 'hand-read' },
      worked('case:2015-000001PRJ', 'permit:209901010001', 'same')
    ];
    const out = labelStatedTies(known, index, s);
    expect(out.map((k) => `${k.set} ${k.label}`)).toEqual([
      'worked same, stated',
      'worked same',
      'worked part, stated',
      'worked part',
      'hand-read same',
      'worked same'
    ]);
    expect(out.map((k) => [k.a, k.b, k.expect])).toEqual(known.map((k) => [k.a, k.b, k.expect]));
    expect(
      pairState(index, s, 'case:2015-000001PRJ', 'permit:201910070001').stated_tie.stated
    ).toBe(true);

    // A relation's two rows sit together.
    const rows = scoreKnown(out.slice(0, 4), () => outcome('unsettled', null, 'not asked'));
    expect(rows.map((r) => r.label)).toEqual(['part', 'part, stated', 'same', 'same, stated']);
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

/** A hand-read file by hand; a pair's fields not given are a RIGHT in band A1 expecting same. */
const handFile = (pairs: Partial<HandReadPair>[]) => ({
  source: 'notes',
  sha256: { 'read-candidates.md': 'a'.repeat(64) },
  bands: { A1: 'a band', 'K-C': 'another band' },
  pairs: pairs.map((p) => ({
    a: 'case:A',
    b: 'case:B',
    band: 'A1',
    bands: [p.band ?? 'A1'],
    read: 'RIGHT',
    reason: 'a reason',
    expect: ['same'],
    hide: null,
    ...p
  }))
});
const writeHand = (root: string, body: unknown): void => {
  mkdirSync(join(root, 'reference/known'), { recursive: true });
  writeFileSync(join(root, HAND_READ_PATH), JSON.stringify(body));
};

describe('readHandRead and handReadPairs', () => {
  it('reads the committed hand-read pairs: 362, 308 with a relation to expect, in 19 bands', () => {
    const f = readHandRead(repoRoot);
    expect(f.pairs).toHaveLength(362);
    expect(f.sha256).toEqual({
      'read-candidates.md': '435d1de529f1c9243f1520038be9b74497ed8df5edc6110c102c01d0e38ab947',
      'read-known.md': '7bfeacf1b3784c0d02214cfbd2ef09ab6a02fa8a15b7bb87b7bd2ec089ed2e2b'
    });
    const by = (r: Reading) => f.pairs.filter((p) => p.read === r).length;
    expect([by('RIGHT'), by('WRONG'), by('THIN'), by('UNSURE')]).toEqual([221, 92, 17, 32]);
    expect(handReadPairs(repoRoot)).toHaveLength(308);
    expect(Object.keys(f.bands).sort()).toEqual(
      ['A1', 'A2', 'B1', 'B2', 'C', 'D', 'E1', 'E2', 'F', 'G', 'H']
        .concat(['K-A1', 'K-A2', 'K-A3', 'K-B', 'K-C', 'K-D', 'K-E1', 'K-E2'])
        .sort()
    );
    expect(f.pairs.every((p) => p.a < p.b)).toBe(true);
    expect(f.pairs.every((p) => p.bands.includes(p.band) && p.band in f.bands)).toBe(true);
    const key = (p: HandReadPair) => `${p.band}\u0000${p.a}\u0000${p.b}`;
    expect(f.pairs.map(key)).toEqual(f.pairs.map(key).sort());
  });

  it('refuses a hand-read file with an unknown reading, an empty expect or a relation not of the five', () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ read: 'MAYBE' }, 'pairs.0.read'],
      [{ expect: [] }, 'pairs.0.expect'],
      [{ expect: ['other'] }, 'pairs.0.expect'],
      [{ read: 'THIN', expect: ['same'] }, 'pairs.0.expect'],
      [{ a: 'case:Z', b: 'case:A' }, 'pairs.0'],
      [{ extra: 1 }, 'pairs.0']
    ];
    for (const [pair, field] of cases) {
      const root = temp();
      writeHand(root, handFile([pair as Partial<HandReadPair>]));
      let message = '';
      try {
        readHandRead(root);
      } catch (e) {
        expect(e).toBeInstanceOf(CannotRun);
        message = (e as Error).message;
      }
      expect(message).toContain(HAND_READ_PATH);
      expect(message).toContain(field);
    }
    expect(() => readHandRead(temp())).toThrow(CannotRun);
  });

  it('reads the pairs with a relation to expect as known pairs of the set hand-read, labelled by band', () => {
    const root = temp();
    writeHand(
      root,
      handFile([
        { band: 'K-C', a: 'case:C', b: 'case:D', read: 'WRONG', expect: ['same', 'part'] },
        { a: 'case:A', b: 'case:B' },
        { a: 'case:E', b: 'case:F', read: 'THIN', expect: null },
        { a: 'case:G', b: 'case:H', read: 'WRONG', expect: null },
        { a: 'case:I', b: 'case:J', read: 'UNSURE', expect: null }
      ])
    );
    expect(handReadPairs(root)).toEqual([
      { set: 'hand-read', label: 'A1', a: 'case:A', b: 'case:B', expect: ['same'] },
      { set: 'hand-read', label: 'K-C', a: 'case:C', b: 'case:D', expect: ['same', 'part'] }
    ]);
  });

  it('scores the hand-read pairs by band with the other sets, its hide kept', () => {
    const { index, s } = world(site());
    const stated0 = statedHidden(index, s, 100)[0];
    const root = temp();
    const [a, b] = [stated0.a, stated0.b].sort();
    writeHand(
      root,
      handFile([{ band: 'K-C', a, b, read: 'WRONG', expect: ['same', 'part'], hide: stated0.hide }])
    );
    const [k] = handReadPairs(root);
    expect(k.hide).toEqual(stated0.hide);
    // The same hash as the stated-hidden pair, and not the one with the statement shown.
    expect(knownHash(index, s, k, Q)).toBe(knownHash(index, s, stated0, Q));
    expect(knownHash(index, s, k, Q)).not.toBe(knownHash(index, s, { ...k, hide: undefined }, Q));
    const rows = scoreKnown(
      [k, kp('refile', ['same'], 1), { ...kp('x', ['same'], 2), set: 'worked' }],
      (p) => outcome('joined', p.set === 'hand-read' ? 'same' : 'resumed')
    );
    expect(rows.map((r) => `${r.set}/${r.label}`)).toEqual([
      'refiles/refile',
      'worked/x',
      'hand-read/K-C'
    ]);
    expect(rows[2]).toMatchObject({ pairs: 1, joined: 1, agree: 1, disagree: 0 });
  });
});

describe('barSweep and formatBars', () => {
  it('counts joins, false joins and right joins at each bar', () => {
    const known: KnownPair[] = [
      { set: 'hand-read', label: 'A1', a: 'case:A1', b: 'case:B1', expect: ['same'] },
      { set: 'hand-read', label: 'A1', a: 'case:A2', b: 'case:B2', expect: ['unrelated'] },
      { set: 'hand-read', label: 'A1', a: 'case:A3', b: 'case:B3', expect: ['part'] }
    ];
    const answer = (relation: Relation, p: number, sameWork: number): Answers =>
      answersOf(itemOf('f'.repeat(64), jev(relation, p, sameWork)));
    const by: Record<string, Answers> = {
      'case:A1': answer('same', 0.87, 0.9),
      'case:A2': answer('same', 0.92, 0.9),
      'case:A3': answer('part', 0.97, 0.2)
    };
    const rows = barSweep(known, (k) => by[k.a], POLICY, [0.85, 0.9]);
    expect(rows).toEqual([
      { bar: 0.85, joined: 3, falseJoins: 1, rightJoins: 2 },
      { bar: 0.9, joined: 2, falseJoins: 1, rightJoins: 1 }
    ]);
    // A pair with no judgment is not a join at any bar.
    expect(barSweep(known, () => null, POLICY, [0.85])).toEqual([
      { bar: 0.85, joined: 0, falseJoins: 0, rightJoins: 0 }
    ]);
    const lines = formatBars(rows).split('\n');
    expect(lines[0]).toMatch(/^bar\s+joined\s+false joins\s+right joins$/);
    expect(lines[1]).toMatch(/^0\.85\s+3\s+1\s+2$/);
    expect(lines[2]).toMatch(/^0\.90\s+2\s+1\s+1$/);
  });
});

describe('knownCommand and the hand-read pairs', () => {
  it('prints the hand-read rows, the pairs it cannot score and the joins at each bar', () => {
    const cs = [
      ...project('2015-000001PRJ', 'L1'),
      ...project('2016-000002PRJ', 'L1', '2016-01-01'),
      ...building('201910070001', 'L1'),
      names('2015-000001PRJ', '201910070001')
    ];
    const root = temp();
    const hand = handFile([
      { a: 'case:2015-000001PRJ', b: 'permit:201910070001' },
      { a: 'case:2015-000001PRJ', b: 'case:2016-000002PRJ', read: 'THIN', expect: null }
    ]);
    const dataDir = writeRepo(root, cs, { handRead: hand });
    const { index, s } = world(cs);
    const [k] = handReadPairs(root);
    writeJudgments(dataDir, [itemOf(knownHash(index, s, k, Q)!, jev('same', 0.97, 0.9))]);
    const out: string[] = [];
    const err: string[] = [];
    const code = knownCommand({
      repoRoot: root,
      dataDir,
      args: [],
      out: (l) => void out.push(l),
      err: (l) => void err.push(l)
    });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(out.some((l) => /^hand-read\s+A1\s+1\s+100\.0%/.test(l))).toBe(true);
    const at = out.indexOf('hand-read not scored 1 (THIN 1, UNSURE 0, WRONG with no relation 0)');
    expect(at).toBeGreaterThan(0);
    expect(out[at + 1]).toMatch(/^bar\s+joined\s+false joins\s+right joins$/);
    expect(out.slice(at + 2, at + 6).map((l) => l.split(/\s+/))).toEqual([
      ['0.80', '1', '0', '1'],
      ['0.85', '1', '0', '1'],
      ['0.90', '1', '0', '1'],
      ['0.95', '1', '0', '1']
    ]);
  });

  it('says nothing of the hand-read pairs when the file holds none', () => {
    const cs = [...project('2015-000001PRJ', 'L1')];
    const root = temp();
    const dataDir = writeRepo(root, cs);
    const out: string[] = [];
    expect(
      knownCommand({
        repoRoot: root,
        dataDir,
        args: [],
        out: (l) => void out.push(l),
        err: () => {}
      })
    ).toBe(0);
    expect(out.filter((l) => /hand-read|^bar/.test(l))).toEqual([]);
  });
});

const markFinding = (id: string, by: Finding['by'], url: string): Finding => ({
  id,
  kind: 'finding',
  records: [
    { type: 'case', id: '2015-000453PRJ' },
    { type: 'permit', id: '201910073782' }
  ],
  relation: 'same',
  document: {
    title: 'A document',
    publisher: 'A publisher',
    url,
    retrieved: '2026-12-01',
    sha256: 'a'.repeat(64),
    text: null
  },
  quote: 'the same building',
  by,
  case: 'case:2015-000453PRJ'
});

const writeFindingsAt = (root: string, entries: Finding[]): void => {
  mkdirSync(join(root, 'reference/findings/pass-1'), { recursive: true });
  writeFileSync(join(root, 'reference/findings/pass-1/x.json'), JSON.stringify({ entries }));
};
const writeMarks = (root: string, marks: unknown, extra: object = {}): void => {
  mkdirSync(join(root, 'reference/known'), { recursive: true });
  writeFileSync(
    join(root, CHECK_MARKS_PATH),
    JSON.stringify({ reader: 'r', read: '2026-12-13', brief: 'b', marks, ...extra })
  );
};
const mk = (finding: string, mark: string, by = 'reader') => ({
  finding,
  mark,
  reason: 'a reason',
  by
});

describe('outsideDocument', () => {
  it("takes a finding outside the City's rows as an outside document, and no other", () => {
    expect(outsideDocument(markFinding('a', 'agent', 'https://sfyimby.com/post'))).toBe(true);
    expect(outsideDocument(markFinding('a', 'agent', 'https://sf.gov/x'))).toBe(true);
    expect(outsideDocument(markFinding('a', 'agent', 'https://data.sfgov.org/d/abcd'))).toBe(false);
    expect(outsideDocument(markFinding('a', 'multiphase', 'https://sfyimby.com/post'))).toBe(false);
    expect(outsideDocument(markFinding('a', 'worked', 'https://sfyimby.com/post'))).toBe(false);
    expect(outsideDocument(markFinding('a', 'owner', 'https://sfyimby.com/post'))).toBe(false);
  });

  it('finds the 25 outside-document findings among the committed ones', () => {
    expect(readFindings(repoRoot).findings.filter(outsideDocument)).toHaveLength(25);
  });
});

describe('readCheckMarks', () => {
  const held = [
    markFinding('pass-1-a-1', 'agent', 'https://sfyimby.com/a'),
    markFinding('pass-1-b-1', 'agent', 'https://sfyimby.com/b')
  ];

  it('reads no marks when the file is absent', () => {
    const root = temp();
    writeFindingsAt(root, held);
    expect(readCheckMarks(root)).toEqual([]);
  });

  it('reads the marks sorted by finding', () => {
    const root = temp();
    writeFindingsAt(root, held);
    writeMarks(root, [mk('pass-1-b-1', 'not stated'), mk('pass-1-a-1', 'stated', 'owner')]);
    expect(readCheckMarks(root).map((m) => [m.finding, m.mark, m.by])).toEqual([
      ['pass-1-a-1', 'stated', 'owner'],
      ['pass-1-b-1', 'not stated', 'reader']
    ]);
  });

  it('refuses marks that name a finding not held, mark one twice or use another mark', () => {
    const root = temp();
    writeFindingsAt(root, held);
    writeMarks(root, [mk('pass-1-zz-1', 'stated')]);
    expect(() => readCheckMarks(root)).toThrow(CannotRun);
    expect(() => readCheckMarks(root)).toThrow(/check-marks\.json: marks\.0\.finding.*not held/);
    writeMarks(root, [mk('pass-1-a-1', 'stated'), mk('pass-1-a-1', 'not stated')]);
    expect(() => readCheckMarks(root)).toThrow(/marks\.1\.finding.*twice/);
    writeMarks(root, [mk('pass-1-a-1', 'maybe')]);
    expect(() => readCheckMarks(root)).toThrow(/marks\.0\.mark/);
    writeMarks(root, [mk('pass-1-a-1', 'stated', 'jev')]);
    expect(() => readCheckMarks(root)).toThrow(/marks\.0\.by/);
    writeMarks(root, [mk('pass-1-a-1', 'stated')], { extra: 1 });
    expect(() => readCheckMarks(root)).toThrow(CannotRun);
  });
});

describe('scoreMarks and formatMarks', () => {
  const marks: CheckMark[] = [
    { finding: 'f-1', mark: 'stated', reason: 'r', by: 'reader' },
    { finding: 'f-2', mark: 'stated', reason: 'r', by: 'reader' },
    { finding: 'f-3', mark: 'not stated', reason: 'r', by: 'rule' },
    { finding: 'f-4', mark: 'stated', reason: 'r', by: 'reader' },
    { finding: 'f-5', mark: 'not stated', reason: 'r', by: 'reader' },
    { finding: 'f-6', mark: 'stated', reason: 'r', by: 'reader' }
  ];
  const standings: Standing[] = [
    { finding: 'f-1', status: 'counts', note: '' },
    { finding: 'f-2', status: 'not-supported', note: '' },
    { finding: 'f-3', status: 'conflict', note: '' },
    { finding: 'f-4', status: 'unchecked', note: '' },
    { finding: 'f-5', status: 'text-not-found', note: '' },
    { finding: 'f-6', status: 'unchecked', note: '' }
  ];
  const findings = marks.map((m) => markFinding(m.finding, 'agent', 'https://sfyimby.com/a'));
  const now: CurrentCheck = {
    supportsVersion: Q.supportsVersion,
    requestOf: (f) => `request of ${f.id}`
  };
  const check = (
    id: string,
    supports: number | null,
    o: { request?: string; text?: 'found' | 'not-found' } = {}
  ): [string, DerivedItem] => [
    id,
    checkItem({
      finding: findings.find((f) => f.id === id)!,
      text: o.text ?? 'found',
      supports,
      q: Q,
      day: '2026-12-01',
      request: o.request ?? `request of ${id}`,
      passage: 'none'
    })
  ];
  // f-4's check was made for another request; f-5's line was not found; f-6 has none.
  const checks = new Map([
    check('f-1', 0.9),
    check('f-2', 0.31),
    check('f-3', 0.85),
    check('f-4', 0.95, { request: 'an older request' }),
    check('f-5', null, { text: 'not-found' })
  ]);
  const score = (o: { m?: CheckMark[]; st?: Standing[]; held?: (k: string) => boolean } = {}) =>
    scoreMarks({
      marks: o.m ?? marks,
      findings,
      standings: o.st ?? standings,
      checks,
      policy: POLICY,
      now,
      held: o.held ?? (() => true)
    });

  it("scores the marks by Jev's current answer against the bar, the standing beside it", () => {
    const s = score();
    expect({
      stated: s.stated,
      statedTurnedDown: s.statedTurnedDown,
      notStated: s.notStated,
      notStatedThrough: s.notStatedThrough,
      noCurrent: s.noCurrent
    }).toEqual({ stated: 2, statedTurnedDown: 1, notStated: 2, notStatedThrough: 1, noCurrent: 2 });
    expect(s.rows).toEqual([
      { finding: 'f-1', mark: 'stated', supports: 0.9, status: 'counts' },
      { finding: 'f-2', mark: 'stated', supports: 0.31, status: 'not-supported' },
      // A conflict does not hide that Jev let the finding through.
      { finding: 'f-3', mark: 'not stated', supports: 0.85, status: 'conflict' },
      // A stale check's answer is not printed.
      { finding: 'f-4', mark: 'stated', supports: null, status: 'unchecked' },
      { finding: 'f-5', mark: 'not stated', supports: null, status: 'text-not-found' },
      { finding: 'f-6', mark: 'stated', supports: null, status: 'unchecked' }
    ]);
  });

  it('holds a row with no current check, or a record not held, apart: neither turned down nor let through', () => {
    const s = score({ m: [marks[0]], st: [], held: () => false });
    expect(s.rows).toEqual([
      { finding: 'f-1', mark: 'stated', supports: null, status: 'unchecked' }
    ]);
    expect([s.stated, s.statedTurnedDown, s.noCurrent]).toEqual([0, 0, 1]);
    const v2 = scoreMarks({
      marks: [marks[0]],
      findings,
      standings,
      checks,
      policy: POLICY,
      now: { ...now, supportsVersion: Q.supportsVersion + 1 },
      held: () => true
    });
    expect([v2.rows[0].supports, v2.noCurrent]).toEqual([null, 1]);
  });

  it("prints each mark beside Jev's answer, then the counts", () => {
    const lines = formatMarks(score()).split('\n');
    expect(lines).toHaveLength(8);
    expect(lines[2]).toMatch(/^f-2\s+stated\s+0\.31\s+not-supported$/);
    expect(lines[3]).toMatch(/^f-3\s+not stated\s+0\.85\s+conflict$/);
    expect(lines[4]).toMatch(/^f-4\s+stated\s+-\s+unchecked$/);
    expect(lines[7]).toBe(
      'stated turned down 1 of 2; not stated let through 1 of 2; no current check 2'
    );
  });
});

describe('knownCommand and the marks', () => {
  it('prints the marks after the bars when the file holds marks, and nothing otherwise', () => {
    const root = temp();
    const dataDir = writeRepo(root, []);
    writeFindingsAt(root, [markFinding('pass-1-a-1', 'agent', 'https://sfyimby.com/a')]);
    const run = (): string[] => {
      const out: string[] = [];
      expect(
        knownCommand({
          repoRoot: root,
          dataDir,
          args: [],
          out: (l) => void out.push(l),
          err: () => {}
        })
      ).toBe(0);
      return out;
    };
    expect(run().some((l) => l.startsWith('stated turned down'))).toBe(false);
    writeMarks(root, [mk('pass-1-a-1', 'stated')]);
    const out = run();
    expect(out).toContain(
      'stated turned down 0 of 0; not stated let through 0 of 0; no current check 1'
    );
    expect(out.some((l) => /^pass-1-a-1\s+stated\s+-\s+unknown-record$/.test(l))).toBe(true);
  });
});

describe('the committed marks', () => {
  it('reads the committed marks: the 25 outside-document findings and the twelve phased notes', () => {
    const marks = readCheckMarks(repoRoot);
    const { findings } = readFindings(repoRoot);
    const want = findings
      .filter((f) => outsideDocument(f) || f.by === 'multiphase')
      .map((f) => f.id);
    expect(marks.map((m) => m.finding)).toEqual([...want].sort());
    expect(marks).toHaveLength(37);
    const phased = new Set(findings.filter((f) => f.by === 'multiphase').map((f) => f.id));
    expect(marks.filter((m) => phased.has(m.finding)).every((m) => m.mark === 'not stated')).toBe(
      true
    );
  });
});
