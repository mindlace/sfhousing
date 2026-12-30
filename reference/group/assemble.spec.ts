import { describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import { evidenceSchema, type Claim, type DerivedItem } from '../lib/claim';
import { assemble, projectHomes, type GroupInput, type GroupOutput } from './assemble';
import { candidates, type CandidateRules } from './candidates';
import type { Finding, Refused, Ruling, Search, Standing } from './findings';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import {
  fakeHash,
  NEW,
  judgmentOf,
  newPermit,
  parentOf,
  POLICY,
  PRJ,
  project,
  RULES,
  type Said
} from './grouping-fixture';
import { NO_SPACE_MEMBERS } from './space-members';
import { stated } from './stated';
import { buildIndex } from './things';

const NO_LOTS = new Map<string, string>();

interface Over {
  claims: Claim[];
  judged?: [string, string, Said][];
  rulings?: Ruling[];
  standings?: Standing[];
  refused?: Refused[];
  searches?: Search[];
  findings?: Finding[];
  rules?: Partial<CandidateRules>;
  pairLimit?: number;
  /** The permits, by key, that change floor area or use; of them, those no source held before. */
  admitted?: string[];
  added?: string[];
}

/** A GroupInput from hand-built claims through buildIndex, stated and candidates. */
function input(over: Over): GroupInput {
  const index = buildIndex(over.claims, NO_LOTS);
  const s = stated(index);
  const rules = { ...RULES, ...over.rules };
  const added = new Set(over.added);
  const space = over.added
    ? { admitted: new Set([...(over.admitted ?? []), ...added]), added }
    : NO_SPACE_MEMBERS;
  const { pairs, overLimit } = candidates(index, s, rules, { pairLimit: over.pairLimit, space });
  const judgments = new Map<string, DerivedItem>();
  for (const [x, y, said] of over.judged ?? []) {
    const [a, b] = x < y ? [x, y] : [y, x];
    if (!pairs.some((p) => p.a === a && p.b === b)) throw new Error(`not a candidate: ${a} ${b}`);
    const j = judgmentOf(a, b, said);
    judgments.set(j.values.state, j);
  }
  return {
    index,
    stated: s,
    pairs,
    overLimit,
    hashOf: (p) => fakeHash(p.a, p.b),
    judgments,
    rulings: over.rulings ?? [],
    standings: over.standings ?? [],
    refused: over.refused ?? [],
    searches: over.searches ?? [],
    findings: over.findings ?? [],
    policy: POLICY,
    rules,
    space
  };
}

const P1 = '201901010001';
const P2 = '201902020002';
const P3 = '201903030003';
const P4 = '201904040004';
const K1 = '2015-000001PRJ';
const K2 = '2015-000002PRJ';
const p = (id: string): string => `permit:${id}`;
const k = (id: string): string => `case:${id}`;

const linkId = (a: string, b: string, rule: string): string => `link#${a}|${b}#${rule}`;
function linkOf(out: GroupOutput, id: string): DerivedItem {
  const l = out.links.find((x) => x.id === id);
  if (!l) throw new Error(`no link ${id}: ${out.links.map((x) => x.id).join(' ')}`);
  return l;
}
/** Project id -> its member keys, sorted. */
function projectsOf(out: GroupOutput): Record<string, string[]> {
  const by: Record<string, string[]> = {};
  for (const m of out.members) (by[m.link!.id] ??= []).push(m.id.slice('member#'.length));
  for (const list of Object.values(by)) list.sort();
  return by;
}
function markOf(out: GroupOutput, project: string): string {
  const item = out.projects.find((x) => x.id === `project#${project}`);
  if (!item) throw new Error(`no project ${project}`);
  return item.values.mark;
}
const items = (out: GroupOutput): DerivedItem[] => [...out.links, ...out.members, ...out.projects];

const finding = (id: string, records: string[]): Finding => ({
  id,
  kind: 'finding',
  records: records.map(permit),
  relation: 'unrelated',
  document: {
    title: 'A document',
    publisher: 'A publisher',
    url: 'https://example.org/doc',
    retrieved: '2026-12-01',
    sha256: null,
    text: null
  },
  quote: 'a line',
  by: 'agent',
  case: null
});
const search = (id: string, records: string[]): Search => ({
  id,
  kind: 'search',
  records: records.map(permit),
  looked: ['sfplanning.org case page'],
  asked: ['is it one building'],
  day: '2026-12-02',
  by: 'agent',
  case: null
});

describe('assemble', () => {
  it('makes a project of each connected set under same, part and resumed', () => {
    const out = assemble(
      input({
        claims: [
          ...newPermit(P1, 'L1'),
          ...newPermit(P2, 'L1'),
          ...newPermit(P3, 'L1'),
          ...newPermit(P4, 'L1')
        ],
        judged: [
          [p(P1), p(P2), 'same'],
          [p(P2), p(P3), 'part'],
          [p(P3), p(P4), 'resumed']
        ]
      })
    );
    expect(projectsOf(out)).toEqual({ [p(P1)]: [p(P1), p(P2), p(P3), p(P4)] });
    expect(out.projects).toHaveLength(1);
    expect(out.projects[0].figures).toMatchObject({ members: 4, permits: 4, cases: 0 });
  });

  it('does not join across a tie as replaced', () => {
    const out = assemble(
      input({
        claims: [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1')],
        judged: [[p(P1), p(P2), 'replaced']]
      })
    );
    expect(projectsOf(out)).toEqual({ [p(P1)]: [p(P1)], [p(P2)]: [p(P2)] });
    const link = linkOf(out, linkId(p(P1), p(P2), 'policy'));
    expect(link.values).toMatchObject({ verdict: 'tied', relation: 'replaced' });
    expect(link.values.mark).toBeUndefined();
    expect(markOf(out, p(P1))).toBe('settled');
    expect(out.list.entries).toEqual([]);
  });

  it('ties a re-filing not told apart as replaced, marks both projects unsettled and lists the pair', () => {
    const out = assemble(
      input({
        claims: [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1')],
        judged: [[p(P1), p(P2), 'apart']]
      })
    );
    const link = linkOf(out, linkId(p(P1), p(P2), 'policy'));
    expect(link.values).toMatchObject({
      verdict: 'tied',
      relation: 'replaced',
      mark: 'not-told-apart'
    });
    expect(markOf(out, p(P1))).toBe('unsettled');
    expect(markOf(out, p(P2))).toBe('unsettled');
    expect(out.list.entries).toHaveLength(1);
    expect(out.list.entries[0].reasons).toEqual(['not-told-apart']);
    expect(out.list.entries[0]).toMatchObject({
      id: p(P1),
      projects: [p(P1), p(P2)],
      things: [p(P1), p(P2)]
    });
    expect(out.list.entries[0].pairs).toEqual([
      {
        a: p(P1),
        b: p(P2),
        rule: 'policy',
        verdict: 'tied',
        relation: 'replaced',
        reason: 'a re-filing; resumed and replaced not told apart',
        judgment: `judgment#${fakeHash(p(P1), p(P2)).slice(0, 16)}`
      }
    ]);
  });

  it('joins nothing unsettled: an unsettled permit is a project of one, marked, its candidates on the list', () => {
    const out = assemble(
      input({
        claims: [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1')],
        judged: [[p(P1), p(P2), 'unclear']]
      })
    );
    expect(projectsOf(out)).toEqual({ [p(P1)]: [p(P1)], [p(P2)]: [p(P2)] });
    expect(markOf(out, p(P1))).toBe('unsettled');
    expect(markOf(out, p(P2))).toBe('unsettled');
    const link = linkOf(out, linkId(p(P1), p(P2), 'policy'));
    expect(link.values).toMatchObject({
      verdict: 'unsettled',
      reason: 'the relation is not clear',
      candidates: 'site/groups'
    });
    expect(link.values.relation).toBeUndefined();
    expect(out.list.entries.map((e) => [e.id, e.reasons, e.pairs.length])).toEqual([
      [p(P1), ['unsettled'], 1]
    ]);
    expect(out.counts.list.unsettled).toBe(1);
    expect(out.counts.projects).toEqual({ settled: 0, unsettled: 2, contradicted: 0 });
  });

  it('marks a project contradicted when it holds a pair judged unrelated or replaced', () => {
    for (const said of ['unrelated', 'replaced'] as const) {
      const out = assemble(
        input({
          claims: [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1'), ...newPermit(P3, 'L1')],
          judged: [
            [p(P1), p(P2), 'same'],
            [p(P2), p(P3), 'same'],
            [p(P1), p(P3), said]
          ]
        })
      );
      expect(projectsOf(out)).toEqual({ [p(P1)]: [p(P1), p(P2), p(P3)] });
      expect(markOf(out, p(P1))).toBe('contradicted');
      expect(out.list.entries.map((e) => [e.id, e.reasons])).toEqual([[p(P1), ['contradiction']]]);
      expect(out.counts.projects.contradicted).toBe(1);
    }
  });

  it('does not let a judgment part a stated join: the project is contradicted and listed', () => {
    const statement = parentOf(K1, K2);
    const out = assemble(
      input({
        claims: [...project(K1), ...project(K2), statement],
        judged: [[k(K1), k(K2), 'unrelated']]
      })
    );
    expect(projectsOf(out)).toEqual({ [k(K1)]: [k(K1), k(K2)] });
    const statedLink = linkOf(out, linkId(k(K1), k(K2), 'stated/parent'));
    expect(statedLink.values).toEqual({
      verdict: 'joined',
      relation: 'same',
      reason: `stated by ${PRJ}`
    });
    expect(statedLink.from).toEqual([statement.id]);
    expect(statedLink.rule).toEqual({ id: 'stated/parent', version: 1 });
    const judged = linkOf(out, linkId(k(K1), k(K2), 'policy'));
    expect(judged.values).toMatchObject({ verdict: 'turned-down', relation: 'unrelated' });
    expect(judged.rule).toEqual({ id: 'policy', version: POLICY.version });
    expect(markOf(out, k(K1))).toBe('contradicted');
    expect(out.list.entries.map((e) => [e.id, e.reasons])).toEqual([[k(K1), ['contradiction']]]);
    // The stated link still joined is not among the entry's pairs; the judgment's link is.
    expect(out.list.entries[0].pairs.map((x) => x.rule)).toEqual(['policy']);
  });

  it("lets a ruling overrule a judgment; the link names the finding and the judgment's link says so", () => {
    const out = assemble(
      input({
        claims: [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1')],
        judged: [[p(P1), p(P2), 'unrelated']],
        rulings: [{ a: p(P1), b: p(P2), relation: 'resumed', finding: 'f1' }]
      })
    );
    const ruling = linkOf(out, linkId(p(P1), p(P2), 'ruling'));
    expect(ruling.from).toEqual(['finding#f1']);
    expect(ruling.values).toEqual({ verdict: 'joined', relation: 'resumed', reason: 'finding f1' });
    expect(ruling.rule).toEqual({ id: 'ruling', version: 1 });
    const policyLink = linkOf(out, linkId(p(P1), p(P2), 'policy'));
    expect(policyLink.values.overruledBy).toBe('finding#f1');
    expect(policyLink.values.verdict).toBe('turned-down');
    expect(projectsOf(out)).toEqual({ [p(P1)]: [p(P1), p(P2)] });
    expect(markOf(out, p(P1))).toBe('settled');
    expect(out.list.entries).toEqual([]);
  });

  it('lets a ruling part a stated join, the link naming the statement and the finding', () => {
    for (const relation of ['unrelated', 'replaced'] as const) {
      const statement = parentOf(K1, K2);
      const out = assemble(
        input({
          claims: [...project(K1), ...project(K2), statement],
          rulings: [{ a: k(K1), b: k(K2), relation, finding: 'f1' }]
        })
      );
      expect(projectsOf(out)).toEqual({ [k(K1)]: [k(K1)], [k(K2)]: [k(K2)] });
      expect(markOf(out, k(K1))).toBe('settled');
      expect(markOf(out, k(K2))).toBe('settled');
      expect(out.list.entries).toEqual([]);
      const statedLink = linkOf(out, linkId(k(K1), k(K2), 'stated/parent'));
      expect(statedLink.values).toMatchObject({
        verdict: 'turned-down',
        relation,
        overruledBy: 'finding#f1'
      });
      expect(statedLink.values.reason).toBe(`stated by ${PRJ}; finding f1`);
      expect(statedLink.from).toEqual([statement.id, 'finding#f1']);
      const ruling = linkOf(out, linkId(k(K1), k(K2), 'ruling'));
      expect(ruling.values.verdict).toBe(relation === 'replaced' ? 'tied' : 'turned-down');
      // The pair's candidate link is overruled too and takes no effect.
      expect(linkOf(out, linkId(k(K1), k(K2), 'policy')).values.overruledBy).toBe('finding#f1');
      expect(out.counts.links[`stated/parent ${relation} turned-down`]).toBe(1);
    }
  });

  it('marks a project contradicted only when another path still joins what a ruling parted', () => {
    const C = '201905050005';
    const base = (withC: boolean): Over => ({
      claims: [
        ...project(K1, 'L1'),
        ...project(K2, 'L1'),
        parentOf(K1, K2),
        ...(withC ? newPermit(C, 'L1') : [])
      ],
      judged: withC
        ? [
            [p(C), k(K1), 'same'],
            [p(C), k(K2), 'same']
          ]
        : [],
      rulings: [{ a: k(K1), b: k(K2), relation: 'unrelated', finding: 'f1' }]
    });
    const out = assemble(input(base(true)));
    expect(projectsOf(out)).toEqual({ [k(K1)]: [k(K1), k(K2), p(C)] });
    expect(markOf(out, k(K1))).toBe('contradicted');
    expect(out.list.entries.map((e) => [e.id, e.reasons])).toEqual([[k(K1), ['contradiction']]]);

    const without = assemble(input(base(false)));
    expect(projectsOf(without)).toEqual({ [k(K1)]: [k(K1)], [k(K2)]: [k(K2)] });
    expect(without.projects.map((x) => x.values.mark)).toEqual(['settled', 'settled']);
    expect(without.list.entries).toEqual([]);
  });

  it("changes a stated link's relation when a ruling says part or resumed, and leaves it joined", () => {
    for (const relation of ['part', 'resumed'] as const) {
      const parentClaim = parentOf(K1, K2);
      const out = assemble(
        input({
          claims: [...project(K1), ...project(K2), parentClaim],
          rulings: [{ a: k(K1), b: k(K2), relation, finding: 'f1' }]
        })
      );
      const statedLink = linkOf(out, linkId(k(K1), k(K2), 'stated/parent'));
      expect(statedLink.values).toMatchObject({ verdict: 'joined', relation });
      expect(statedLink.values.overruledBy).toBeUndefined();
      expect(statedLink.values.reason).toBe(`stated by ${PRJ}; finding f1`);
      expect(statedLink.from).toEqual([parentClaim.id, 'finding#f1']);
      expect(projectsOf(out)).toEqual({ [k(K1)]: [k(K1), k(K2)] });
      expect(markOf(out, k(K1))).toBe('settled');
    }
  });

  it('counts a pair with no judgment as not asked and lists nothing for it', () => {
    const out = assemble(input({ claims: [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1')] }));
    expect(out.counts.notAsked).toBe(1);
    const link = linkOf(out, linkId(p(P1), p(P2), 'policy'));
    expect(link.values).toMatchObject({ verdict: 'unsettled', reason: 'not asked' });
    const things = out.members.map((m) => m.id.slice('member#'.length));
    expect(things).toEqual([p(P1), p(P2)]);
    expect(markOf(out, p(P1))).toBe('unsettled');
    expect(markOf(out, p(P2))).toBe('unsettled');
    expect(out.list.entries).toEqual([]);
    expect(out.counts.links).toEqual({ 'policy - unsettled': 1 });
  });

  it('lists a site over the pair limit and a permit of ten homes with no Planning project on its site', () => {
    const P5 = '201905050005';
    const out = assemble(
      input({
        claims: [
          ...newPermit(P1, 'L1'),
          ...newPermit(P2, 'L1'),
          ...newPermit(P3, 'L1'),
          ...newPermit(P5, 'L5', 10)
        ],
        pairLimit: 2
      })
    );
    expect(out.counts.notAsked).toBe(0);
    expect(markOf(out, p(P1))).toBe('unsettled');
    // The over-limit site is one case: one entry holding all three projects.
    expect(out.list.entries.map((e) => [e.id, e.reasons, e.homes, e.projects])).toEqual([
      [p(P5), ['no-planning-project'], 10, [p(P5)]],
      [p(P1), ['pair-limit'], 0, [p(P1), p(P2), p(P3)]]
    ]);
    // The projects themselves are not joined by the limit.
    expect(projectsOf(out)).toEqual({
      [p(P1)]: [p(P1)],
      [p(P2)]: [p(P2)],
      [p(P3)]: [p(P3)],
      [p(P5)]: [p(P5)]
    });
    expect(out.counts.list).toEqual({
      unsettled: 0,
      contradiction: 0,
      'not-told-apart': 0,
      'pair-limit': 1,
      'no-planning-project': 1
    });
  });

  it('makes one entry of over-limit sites that share a thing, with what an open link ties to them', () => {
    const [P6, P9] = ['201906060006', '201909090009'];
    const out = assemble(
      input({
        claims: [
          ...newPermit(P1, 'L1'),
          linkClaim(NEW, permit(P1), lot('L4'), 'blklot'),
          ...newPermit(P2, 'L1'),
          ...newPermit(P3, 'L1'),
          linkClaim(NEW, permit(P3), lot('L2'), 'blklot'),
          ...newPermit(P4, 'L2'),
          ...newPermit(P6, 'L2'),
          ...newPermit(P9, 'L4')
        ],
        judged: [[p(P1), p(P9), 'unclear']],
        pairLimit: 2
      })
    );
    expect(out.list.entries.map((e) => [e.id, e.reasons, e.projects])).toEqual([
      [p(P1), ['unsettled', 'pair-limit'], [p(P1), p(P2), p(P3), p(P4), p(P6), p(P9)]]
    ]);
    expect(out.projects).toHaveLength(6);
    expect(out.counts.list['pair-limit']).toBe(1);
  });

  it('does not list a permit of nine homes with no Planning project', () => {
    const out = assemble(input({ claims: newPermit(P1, 'L1', 9) }));
    expect(out.list.entries).toEqual([]);
    expect(markOf(out, p(P1))).toBe('settled');
    // A Planning project on its site, or among its members, keeps a ten-home permit off the list.
    const near = assemble(input({ claims: [...newPermit(P1, 'L1', 10), ...project(K1, 'L1')] }));
    expect(near.list.entries.filter((e) => e.reasons.includes('no-planning-project'))).toEqual([]);
  });

  it('keeps a link turned down, with its reason', () => {
    const out = assemble(
      input({
        claims: [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1')],
        judged: [[p(P1), p(P2), 'unrelated']]
      })
    );
    const link = linkOf(out, linkId(p(P1), p(P2), 'policy'));
    expect(link.values).toEqual({
      verdict: 'turned-down',
      relation: 'unrelated',
      reason: 'different work on the lot',
      candidates: 'site/groups'
    });
    expect(link.from).toEqual([`judgment#${fakeHash(p(P1), p(P2)).slice(0, 16)}`]);
    expect(out.counts.links).toEqual({ 'policy unrelated turned-down': 1 });
  });

  it('cannot run on a ruling of a record not held', () => {
    const ruling: Ruling = { a: k(K1), b: k('2015-000009PRJ'), relation: 'same', finding: 'f-1' };
    expect(() => assemble(input({ claims: project(K1), rulings: [ruling] }))).toThrow(CannotRun);
  });

  it('keeps a statement of a record not held as a dangling link', () => {
    const statement = parentOf(K1, '2015-000009PRJ');
    const out = assemble(input({ claims: [...project(K1), statement] }));
    const link = linkOf(out, linkId(k(K1), k('2015-000009PRJ'), 'stated/dangling'));
    expect(link.values).toEqual({ verdict: 'dangling', reason: 'the record named is not held' });
    expect(link.from).toEqual([statement.id]);
    expect(link.about).toEqual(kase(K1));
    expect(link.link).toEqual(kase('2015-000009PRJ'));
    expect(out.counts.dangling).toBe(1);
    expect(projectsOf(out)).toEqual({ [k(K1)]: [k(K1)] });
  });

  it('walks any membership back to claims, judgments or findings', () => {
    const P5 = '201905050005';
    const over: Over = {
      claims: [
        ...project(K1, 'L1'),
        ...project(K2, 'L1'),
        parentOf(K1, K2),
        ...newPermit(P1, 'L1'),
        ...newPermit(P2, 'L2'),
        ...newPermit(P3, 'L2'),
        ...newPermit(P5, 'L5')
      ],
      judged: [[p(P1), k(K1), 'same']],
      rulings: [{ a: p(P2), b: p(P3), relation: 'part', finding: 'f1' }]
    };
    const inp = input(over);
    const out = assemble(inp);
    const claimIds = new Set(over.claims.map((c) => c.id));
    const judgmentIds = new Set([...inp.judgments.values()].map((j) => j.id));
    const links = new Map(out.links.map((l) => [l.id, l]));
    for (const m of out.members) {
      for (const id of m.from) {
        const l = links.get(id);
        if (!l) {
          expect(m.from, m.id).toEqual([inp.index.things.get(m.id.slice(7))!.firstClaim]);
          continue;
        }
        for (const f of l.from)
          expect(
            claimIds.has(f) || judgmentIds.has(f) || f.startsWith('finding#'),
            `${l.id} ${f}`
          ).toBe(true);
      }
    }
    expect(out.members.find((m) => m.id === `member#${p(P5)}`)!.from).toEqual([
      inp.index.things.get(p(P5))!.firstClaim
    ]);
    expect(out.members.find((m) => m.id === `member#${p(P1)}`)!.from).toEqual([
      linkId(k(K1), p(P1), 'policy')
    ]);
    expect(out.members.find((m) => m.id === `member#${p(P2)}`)!.from).toEqual([
      linkId(p(P2), p(P3), 'ruling')
    ]);
    const project1 = out.projects.find((x) => x.id === `project#${k(K1)}`)!;
    expect(project1.from).toEqual([`member#${k(K1)}`]);
    expect(project1.figures).toEqual({ members: 3, permits: 1, cases: 2, buildings: 0, homes: 0 });
  });

  it("does not change a project's id or its items when an unrelated project changes", () => {
    const first = [...newPermit(P1, 'L1'), ...newPermit(P2, 'L1')];
    const judged: [string, string, Said][] = [[p(P1), p(P2), 'same']];
    const before = assemble(input({ claims: first, judged }));
    const after = assemble(
      input({
        claims: [...first, ...newPermit(P3, 'L9', 40), ...newPermit(P4, 'L9')],
        judged: [...judged, [p(P3), p(P4), 'unrelated']]
      })
    );
    const mine = (out: GroupOutput) =>
      items(out).filter(
        (i) =>
          i.id === `project#${p(P1)}` ||
          i.id === `member#${p(P1)}` ||
          i.id === `member#${p(P2)}` ||
          i.id === linkId(p(P1), p(P2), 'policy')
      );
    expect(mine(before)).toHaveLength(4);
    expect(mine(after)).toEqual(mine(before));
    expect(after.projects.length).toBeGreaterThan(before.projects.length);
  });

  it("orders the list by homes, then id, and names each entry's searches and findings", () => {
    const [A1, A2, B1, B2, C1, C2, D1, D2] = [
      '201801010001',
      '201801010002',
      '201802020001',
      '201802020002',
      '201803030001',
      '201803030002',
      '201804040001',
      '201804040002'
    ];
    const out = assemble(
      input({
        claims: [
          ...newPermit(A1, 'LA', 5),
          ...newPermit(A2, 'LA'),
          ...newPermit(B1, 'LB', 9),
          ...newPermit(B2, 'LB'),
          ...newPermit(C1, 'LC'),
          ...newPermit(C2, 'LC'),
          ...newPermit(D1, 'LD'),
          ...newPermit(D2, 'LD')
        ],
        judged: [
          [p(A1), p(A2), 'unclear'],
          [p(B1), p(B2), 'unclear'],
          [p(C1), p(C2), 'unclear'],
          [p(D1), p(D2), 'unclear']
        ],
        searches: [search('s2', [D2]), search('s1', [A1])],
        findings: [finding('f1', [B2, D1]), finding('f2', ['209901010001', '209901010002'])]
      })
    );
    expect(out.list.entries.map((e) => [e.id, e.homes, e.searches, e.findings])).toEqual([
      [p(B1), 9, [], ['f1']],
      [p(A1), 5, ['s1'], []],
      [p(C1), 0, [], []],
      [p(D1), 0, ['s2'], ['f1']]
    ]);
  });

  it('carries every finding that does not count, and every refused entry, on the list', () => {
    const standings: Standing[] = [
      { finding: 'f2', status: 'not-supported', note: 'supports 0.2 below 0.7' },
      { finding: 'f1', status: 'counts', note: 'same, 1 pair' },
      { finding: 'f3', status: 'unchecked', note: 'no check of the finding as it stands' }
    ];
    const refused: Refused[] = [
      { file: 'reference/findings/x.json', id: 'bad', why: 'the id is used twice' }
    ];
    const out = assemble(input({ claims: newPermit(P1, 'L1'), standings, refused }));
    expect(out.list.findings).toEqual([standings[0], standings[2]]);
    expect(out.list.refused).toEqual(refused);
  });

  it('gives the same output for the same input in another order', () => {
    const C = '201905050005';
    const claims = [
      ...project(K1, 'L1'),
      ...project(K2, 'L1'),
      parentOf(K1, K2),
      ...newPermit(C, 'L1', 12),
      ...newPermit(P1, 'L2'),
      ...newPermit(P2, 'L2'),
      ...newPermit(P3, 'L2'),
      parentOf(K1, '2015-000009PRJ')
    ];
    const over: Over = {
      claims,
      judged: [
        [p(C), k(K1), 'same'],
        [p(P1), p(P2), 'apart'],
        [p(P2), p(P3), 'unclear']
      ],
      rulings: [
        { a: k(K1), b: k(K2), relation: 'unrelated', finding: 'f1' },
        { a: p(P1), b: p(P3), relation: 'same', finding: 'f2' }
      ],
      searches: [search('s1', [P1]), search('s2', [C])],
      findings: [finding('f3', [P1, P2]), finding('f4', [P3, C])],
      standings: [
        { finding: 'f3', status: 'unchecked', note: 'x' },
        { finding: 'f4', status: 'conflict', note: 'y' }
      ]
    };
    const one = assemble(input(over));
    const other = input({ ...over, claims: [...claims].reverse() });
    other.pairs = [...other.pairs].reverse();
    other.rulings = [...over.rulings!].reverse();
    other.searches = [...over.searches!].reverse();
    other.findings = [...over.findings!].reverse();
    other.standings = [...over.standings!].reverse();
    expect(assemble(other)).toEqual(one);
  });

  it('writes every item in the form', () => {
    const out = assemble(
      input({
        claims: [
          ...project(K1, 'L1'),
          ...project(K2, 'L1'),
          parentOf(K1, K2),
          parentOf(K1, '2015-000009PRJ'),
          ...newPermit(P1, 'L1', 20),
          ...newPermit(P2, 'L1'),
          claim('datasf-permits-named', { type: 'building', id: 'Academe 198' }, 'filed'),
          linkClaim(PRJ, kase(K1), permit(P2), 'building_permits')
        ],
        judged: [[p(P1), k(K1), 'apart']],
        rulings: [{ a: k(K2), b: p(P1), relation: 'part', finding: 'f1' }]
      })
    );
    expect(out.links.length).toBeGreaterThan(3);
    for (const i of items(out)) {
      const parsed = evidenceSchema.safeParse(i);
      expect(parsed.success, `${i.id}: ${parsed.error?.message}`).toBe(true);
    }
    for (const m of out.members) expect(m.rule).toEqual({ id: 'group/member', version: 1 });
    for (const x of out.projects) {
      expect(x.rule).toEqual({ id: 'group/project', version: 1 });
      expect(x.event).toBe('project');
      expect(x.about.type).toBe('project');
    }
    const ids = items(out).map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    const sum = out.projects.reduce((n, x) => n + x.figures.members, 0);
    expect(sum).toBe(out.counts.things);
  });
});

describe('projectHomes', () => {
  it('sums the new-building permits, else takes the largest of the members', () => {
    const index = buildIndex(
      [
        ...newPermit(P1, 'L1', 30),
        ...newPermit(P2, 'L1', 20),
        claim(PRJ, kase(K1), 'filed', { figures: { proposedHomes: 40 } }),
        claim('datasf-permits', permit(P3), 'filed', {
          values: { permitType: '3' },
          figures: { proposedHomes: 5 }
        })
      ],
      NO_LOTS
    );
    const t = (key: string) => index.things.get(key)!;
    expect(projectHomes([t(p(P1)), t(p(P2)), t(k(K1))])).toBe(50);
    expect(projectHomes([t(k(K1)), t(p(P3))])).toBe(40);
    expect(projectHomes([])).toBe(0);
  });
});

describe('assemble, with permits that change floor area or use', () => {
  // The new permits' numbers come before the held ones'.
  const [N1, N2, N3] = ['200011044925', '200101010001', '200201010001'];
  const [H1, H2] = ['201406239136', '201501010001'];
  const alteration = (source: string, id: string, homes?: number): Claim[] => [
    claim(source, permit(id), 'filed', {
      values: { permitType: '3' },
      figures: homes === undefined ? {} : { proposedHomes: homes }
    }),
    linkClaim(source, permit(id), lot('L1'), 'blklot')
  ];
  const held = (id: string, homes?: number): Claim[] =>
    alteration('datasf-permits-named', id, homes);
  const added = (id: string, homes?: number): Claim[] =>
    alteration('datasf-permits-use', id, homes);

  it("keeps the project's id when the new permit's number is smaller", () => {
    const out = assemble(
      input({
        claims: [...held(H1), ...added(N1), ...added(N2), ...added(N3)],
        admitted: [p(H1)],
        added: [p(N1), p(N2), p(N3)],
        judged: [
          [p(N1), p(H1), 'same'],
          [p(N2), p(N3), 'part']
        ]
      })
    );
    expect(projectsOf(out)).toEqual({ [p(H1)]: [p(N1), p(H1)], [p(N2)]: [p(N2), p(N3)] });
    expect(out.projects.map((x) => x.id)).toEqual([`project#${p(N2)}`, `project#${p(H1)}`]);
    expect(out.projects.at(-1)!.from).toEqual([`member#${p(H1)}`]);
  });

  it('does not unite two projects through a new permit', () => {
    const out = assemble(
      input({
        claims: [...held(H1), ...held(H2), ...added(N1), ...added(N2)],
        admitted: [p(H1), p(H2)],
        added: [p(N1), p(N2)],
        judged: [
          [p(N1), p(H1), 'same'],
          [p(N1), p(H2), 'same'],
          // N2 reaches H2 through N1, which H1's project has.
          [p(N1), p(N2), 'same'],
          [p(N2), p(H2), 'same']
        ]
      })
    );
    expect(projectsOf(out)).toEqual({ [p(H1)]: [p(N1), p(N2), p(H1)], [p(H2)]: [p(H2)] });
    const [kept, left] = [H1, H2].map((h) => linkOf(out, linkId(p(N1), p(h), 'policy')));
    expect(kept.values).toMatchObject({ verdict: 'joined', reason: 'same work' });
    expect(left.values).toMatchObject({
      verdict: 'joined',
      relation: 'same',
      reason: 'would unite two projects',
      candidates: 'site/space'
    });
    expect(out.counts.wouldUnite).toBe(2);
    const member = (id: string) => out.members.find((m) => m.id === `member#${p(id)}`)!;
    expect(member(N1).from).not.toContain(left.id);
    expect(member(H2).from).not.toContain(left.id);
  });

  it('leaves two held projects apart when new permits join each other first', () => {
    const out = assemble(
      input({
        claims: [...held(H1), ...held(H2), ...added(N1), ...added('201801010001')],
        admitted: [p(H1), p(H2)],
        added: [p(N1), p('201801010001')],
        judged: [
          [p(N1), p('201801010001'), 'same'],
          [p(N1), p(H1), 'same'],
          [p(H2), p('201801010001'), 'same']
        ]
      })
    );
    expect(projectsOf(out)).toEqual({
      [p(H1)]: [p(N1), p(H1), p('201801010001')],
      [p(H2)]: [p(H2)]
    });
    expect(out.counts.wouldUnite).toBe(1);
  });

  it('does not mark a held project unsettled', () => {
    for (const said of ['unclear', 'apart', undefined] as const) {
      const out = assemble(
        input({
          claims: [...held(H1), ...added(N1)],
          admitted: [p(H1)],
          added: [p(N1)],
          judged: said ? [[p(N1), p(H1), said]] : []
        })
      );
      expect(markOf(out, p(H1)), said).toBe('settled');
      expect(markOf(out, p(N1)), said).toBe('unsettled');
      // Only the new permit is on the list, with the pair that puts it there; not one not asked.
      expect(out.list.entries.map((e) => [e.id, e.things, e.pairs.map((x) => x.b)])).toEqual(
        said ? [[p(N1), [p(N1)], [p(H1)]]] : []
      );
    }
  });

  it('does not call a held project contradicted, and does so one of new permits alone', () => {
    const judged: [string, string, Said][] = [
      [p(N1), p(N2), 'same'],
      [p(N2), p(N3), 'same'],
      [p(N1), p(N3), 'unrelated']
    ];
    const news = {
      claims: [...added(N1), ...added(N2), ...added(N3)],
      added: [p(N1), p(N2), p(N3)]
    };
    expect(markOf(assemble(input({ ...news, judged })), p(N1))).toBe('contradicted');
    const out = assemble(
      input({
        ...news,
        claims: [...news.claims, ...held(H1)],
        admitted: [p(H1)],
        judged: [...judged, [p(N1), p(H1), 'same']]
      })
    );
    expect(projectsOf(out)).toEqual({ [p(H1)]: [p(N1), p(N2), p(N3), p(H1)] });
    expect(markOf(out, p(H1))).toBe('settled');
    expect(out.list.entries).toEqual([]);
  });

  it('keeps the homes of a held project, and counts none and lists none for a new permit', () => {
    const of = (over: Partial<Over>) =>
      assemble(input({ claims: [...held(H1, 12), ...project(K1, 'L1')], ...over }));
    const before = of({});
    const out = of({
      claims: [...held(H1, 12), ...project(K1, 'L1'), ...added(N1, 300), ...added(N2, 200)],
      admitted: [p(H1)],
      added: [p(N1), p(N2)],
      judged: [[p(N1), p(H1), 'same']]
    });
    const homes = (o: GroupOutput, id: string) =>
      o.projects.find((x) => x.id === `project#${p(id)}`)!.figures.homes;
    expect(homes(before, H1)).toBe(12);
    expect(homes(out, H1)).toBe(12);
    expect(homes(out, N2)).toBe(0);
    expect(out.counts.list).toEqual(before.counts.list);
  });

  describe('and a finding about one', () => {
    const ruling = (a: string, b: string, relation: Ruling['relation'], finding = 'f'): Ruling => ({
      a: p(a),
      b: p(b),
      relation,
      finding
    });

    it('leaves a held project settled when it parts a new permit that stays through another', () => {
      const out = assemble(
        input({
          claims: [...held(H1), ...added(N1), ...added(N2)],
          admitted: [p(H1)],
          added: [p(N1), p(N2)],
          judged: [
            [p(N1), p(H1), 'same'],
            [p(N1), p(N2), 'same'],
            [p(N2), p(H1), 'same']
          ],
          rulings: [ruling(N1, H1, 'unrelated')]
        })
      );
      expect(projectsOf(out)).toEqual({ [p(H1)]: [p(N1), p(N2), p(H1)] });
      expect(markOf(out, p(H1))).toBe('settled');
      expect(out.list.entries).toEqual([]);
    });

    it('does not unite two held projects through it, and joins before any judged link', () => {
      const out = assemble(
        input({
          claims: [...held(H1), ...held(H2), ...added(N1), ...added(N2)],
          admitted: [p(H1), p(H2)],
          added: [p(N1), p(N2)],
          judged: [[p(N2), p(H1), 'same']],
          rulings: [
            ruling(N1, H1, 'same', 'f1'),
            ruling(N1, H2, 'same', 'f2'),
            ruling(N2, H2, 'same', 'f3')
          ]
        })
      );
      expect(projectsOf(out)).toEqual({ [p(H1)]: [p(N1), p(H1)], [p(H2)]: [p(N2), p(H2)] });
      const left = linkOf(out, linkId(p(N1), p(H2), 'ruling'));
      expect(left.values).toMatchObject({
        verdict: 'joined',
        relation: 'same',
        reason: 'finding f2; would unite two projects'
      });
      expect(out.counts.wouldUnite).toBe(2);
    });

    it('unites two held projects when it names two held permits', () => {
      const out = assemble(
        input({
          claims: [...held(H1), ...held(H2)],
          admitted: [p(H1), p(H2)],
          added: [],
          rulings: [ruling(H1, H2, 'same')]
        })
      );
      expect(projectsOf(out)).toEqual({ [p(H1)]: [p(H1), p(H2)] });
      expect(out.counts.wouldUnite).toBe(0);
    });
  });

  it('changes no project for what is judged of two permits held before', () => {
    const claims = [...held(H1, 12), ...held(H2, 20), ...project(K1, 'L1')];
    const today = assemble(input({ claims }));
    for (const said of ['same', 'part', 'replaced', 'unclear', 'unrelated', undefined] as const) {
      const out = assemble(
        input({
          claims,
          admitted: [p(H1), p(H2)],
          added: [],
          judged: said ? [[p(H1), p(H2), said]] : []
        })
      );
      expect(out.projects, said).toEqual(today.projects);
      expect(out.members, said).toEqual(today.members);
      expect(out.list, said).toEqual(today.list);
      const link = linkOf(out, linkId(p(H1), p(H2), 'policy'));
      expect(link.values.candidates).toBe('site/space-held');
      const reasons: Partial<Record<Said, string>> = {
        same: 'same work; joins no projects',
        part: 'parts of one undertaking; joins no projects'
      };
      if (said && reasons[said])
        expect(link.values).toMatchObject({
          verdict: 'joined',
          relation: said,
          reason: reasons[said]
        });
    }
  });

  it('keeps the id and the pairs of a case on the list that a new permit joins', () => {
    const NEWER = '201501010002';
    const claims = [
      ...held(H1),
      ...newPermit('201601010001', 'L1', 40),
      ...newPermit('201601010002', 'L1', 40)
    ];
    const judged: [string, string, Said][] = [[p('201601010001'), p('201601010002'), 'unclear']];
    // H1 is of the case by a finding, so that a new permit can join it.
    const rulings: Ruling[] = [{ a: p(H1), b: p('201601010001'), relation: 'part', finding: 'f' }];
    const before = assemble(input({ claims, judged, rulings }));
    const out = assemble(
      input({
        claims: [...claims, ...added(N1), ...added(NEWER)],
        admitted: [p(H1)],
        added: [p(N1), p(NEWER)],
        judged: [...judged, [p(N1), p(H1), 'same'], [p(NEWER), p(H1), 'unclear']],
        rulings
      })
    );
    const [was] = before.list.entries;
    const entry = out.list.entries.find((e) => e.things.includes(p(H1)))!;
    expect(was.id).toBe(p(H1));
    expect(entry).toEqual({ ...was, things: [p(N1), ...was.things] });
    // The case of the new permit alone has the pair that lists it.
    const other = out.list.entries.find((e) => e.id === p(NEWER))!;
    expect(other.pairs.map((x) => [x.a, x.b])).toEqual([[p(H1), p(NEWER)]]);
  });

  it('shows in a case of new permits alone the pairs that put it there', () => {
    const out = assemble(
      input({
        claims: [...added(N1), ...added(N2), ...added(N3)],
        added: [p(N1), p(N2), p(N3)],
        judged: [
          [p(N1), p(N2), 'same'],
          [p(N2), p(N3), 'same'],
          [p(N1), p(N3), 'unrelated']
        ]
      })
    );
    expect(out.list.entries.map((e) => [e.id, e.pairs.map((x) => [x.a, x.b])])).toEqual([
      [p(N1), [[p(N1), p(N3)]]]
    ]);
  });

  it('counts the projects of new permits alone apart from the others', () => {
    const claims = [...held(H1), ...held(H2), ...project(K1, 'L1')];
    const today = assemble(input({ claims })).counts;
    expect(today.newAlone.projects).toEqual({ settled: 0, unsettled: 0, contradicted: 0 });
    const N4 = '200301010001';
    const { counts, projects } = assemble(
      input({
        claims: [...claims, ...added(N1), ...added(N2), ...added(N3), ...added(N4)],
        admitted: [p(H1), p(H2)],
        added: [p(N1), p(N2), p(N3), p(N4)],
        judged: [
          [p(N1), p(N2), 'same'],
          [p(N2), p(N3), 'same'],
          [p(N1), p(N3), 'unrelated'],
          [p(N4), p(H1), 'same']
        ]
      })
    );
    expect(counts.projects).toEqual(today.projects);
    expect(counts.homes).toEqual(today.homes);
    expect(counts.list).toEqual(today.list);
    expect(counts.newAlone.projects).toEqual({ settled: 0, unsettled: 0, contradicted: 1 });
    expect(counts.newAlone.list).toMatchObject({ contradiction: 1, unsettled: 0 });
    expect(projects).toHaveLength(4);
  });
});
