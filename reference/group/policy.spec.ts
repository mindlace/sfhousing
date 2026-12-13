import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Subject } from '../lib/claim';
import { repoRoot } from '../test/fixture';
import { answersOf, judgmentItem, type Answers } from './judgments';
import type { JevAnswer } from './jev';
import { decide, POLICY_PATH, readPolicy, type Outcome, type Policy } from './policy';
import { RELATIONS, type Questions, type Relation } from './questions';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** The draft of rulings-2. */
const policy: Policy = {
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

type Over = Partial<Omit<Answers, 'p'>> & { p?: Partial<Record<Relation, number>> };
/** Every noul at 0.5, every relation's probability at 0 unless given. */
function answers(over: Over): Answers {
  const p = Object.fromEntries(RELATIONS.map((r) => [r, 0])) as Record<Relation, number>;
  return {
    relation: 'same',
    records_say: 0.5,
    same_work: 0.5,
    takes_place: 0.5,
    same_building: 0.5,
    earlier_built: 0.5,
    earlier_stopped: 0.5,
    ...over,
    p: { ...p, ...over.p }
  };
}
const out = (
  verdict: Outcome['verdict'],
  relation: Relation | null,
  reason: string,
  mark: Outcome['mark'] = null
): Outcome => ({ verdict, relation, mark, reason });

describe('decide', () => {
  it('gives each outcome from a hand-built judgment, one per row', () => {
    // 1
    expect(decide(null, policy)).toEqual(out('unsettled', null, 'not asked'));
    // 2
    expect(decide(answers({ relation: 'same', p: { same: 0.9 }, same_work: 0.6 }), policy)).toEqual(
      out('joined', 'same', 'same work')
    );
    // 3
    expect(
      decide(answers({ relation: 'part', p: { part: 0.95 }, same_work: 0.1 }), policy)
    ).toEqual(out('joined', 'part', 'parts of one undertaking'));
    // 4: no floor on records_say, no noul gate
    expect(
      decide(
        answers({
          relation: 'unrelated',
          p: { unrelated: 0.8 },
          records_say: 0.05,
          same_work: 0.9
        }),
        policy
      )
    ).toEqual(out('turned-down', 'unrelated', 'different work on the lot'));
    // 5
    expect(
      decide(
        answers({ relation: 'resumed', p: { resumed: 0.95, replaced: 0.05 }, same_building: 0.8 }),
        policy
      )
    ).toEqual(out('joined', 'resumed', 'the same building taken up again'));
    // 6: no floor on records_say
    expect(
      decide(
        answers({
          relation: 'replaced',
          p: { resumed: 0.1, replaced: 0.8 },
          same_building: 0.2,
          records_say: 0.1
        }),
        policy
      )
    ).toEqual(out('tied', 'replaced', 'a different building in its place'));
    // 7: a confident resumed whose building is not the same enough
    expect(
      decide(answers({ relation: 'resumed', p: { resumed: 0.95 }, same_building: 0.6 }), policy)
    ).toEqual(
      out('tied', 'replaced', 'a re-filing; resumed and replaced not told apart', 'not-told-apart')
    );
    // 7 also takes a resumed below the floor on records_say
    expect(
      decide(
        answers({
          relation: 'resumed',
          p: { resumed: 0.95 },
          same_building: 0.9,
          records_say: 0.1
        }),
        policy
      )
    ).toMatchObject({ verdict: 'tied', mark: 'not-told-apart' });
    // 8
    expect(
      decide(
        answers({ relation: 'same', p: { same: 0.9 }, same_work: 0.9, records_say: 0.2 }),
        policy
      )
    ).toEqual(out('unsettled', null, 'the records shown do not say'));
    expect(
      decide(
        answers({ relation: 'part', p: { part: 0.95 }, same_work: 0.1, records_say: 0.2 }),
        policy
      )
    ).toEqual(out('unsettled', null, 'the records shown do not say'));
    // 9
    expect(
      decide(answers({ relation: 'same', p: { same: 0.79, part: 0.21 }, same_work: 0.9 }), policy)
    ).toEqual(out('unsettled', null, 'the relation is not clear'));
    expect(
      decide(answers({ relation: 'unrelated', p: { unrelated: 0.6, same: 0.4 } }), policy)
    ).toEqual(out('unsettled', null, 'the relation is not clear'));
    // 10: a clear same whose same_work says otherwise
    expect(decide(answers({ relation: 'same', p: { same: 0.9 }, same_work: 0.4 }), policy)).toEqual(
      out('unsettled', null, 'the answers disagree')
    );
  });

  it('passes a value exactly at its threshold', () => {
    expect(
      decide(
        answers({ relation: 'same', p: { same: 0.8 }, same_work: 0.5, records_say: 0.3 }),
        policy
      ).verdict
    ).toBe('joined');
    expect(
      decide(
        answers({ relation: 'part', p: { part: 0.9 }, same_work: 0.5, records_say: 0.3 }),
        policy
      ).verdict
    ).toBe('joined');
    expect(decide(answers({ relation: 'unrelated', p: { unrelated: 0.7 } }), policy).verdict).toBe(
      'turned-down'
    );
    expect(
      decide(
        answers({
          relation: 'resumed',
          p: { resumed: 0.9 },
          same_building: 0.75,
          records_say: 0.3
        }),
        policy
      ).relation
    ).toBe('resumed');
    expect(
      decide(answers({ relation: 'replaced', p: { replaced: 0.7 }, same_building: 0.25 }), policy)
        .mark
    ).toBeNull();
    // A re-filing at exactly `refiling`: tied, not unclear.
    expect(
      decide(answers({ relation: 'same', p: { same: 0.3, resumed: 0.35, replaced: 0.35 } }), policy)
    ).toMatchObject({ verdict: 'tied', mark: 'not-told-apart' });
  });

  it('joins only where rows 2, 3 or 5 hold and turns down only where row 4 holds', () => {
    const tenths = Array.from({ length: 11 }, (_, i) => i / 10);
    const buildings = [...tenths, 0.25, 0.75];
    const partner: Record<Relation, Relation> = {
      same: 'resumed',
      part: 'resumed',
      resumed: 'replaced',
      replaced: 'resumed',
      unrelated: 'resumed'
    };
    let seen = 0;
    const count = { joined: 0, turnedDown: 0 };
    for (const r of RELATIONS)
      for (const pr of tenths)
        for (const spread of ['even', 'partner'] as const) {
          const rest = 1 - pr;
          const p = Object.fromEntries(RELATIONS.map((x) => [x, 0])) as Record<Relation, number>;
          if (spread === 'even') for (const x of RELATIONS) p[x] = x === r ? pr : rest / 4;
          else {
            p[r] = pr;
            p[partner[r]] = rest;
          }
          for (const same_work of tenths)
            for (const same_building of buildings)
              for (const records_say of tenths) {
                const a: Answers = {
                  relation: r,
                  p,
                  records_say,
                  same_work,
                  takes_place: 0.5,
                  earlier_built: 0.5,
                  earlier_stopped: 0.5,
                  same_building
                };
                const o = decide(a, policy);
                seen++;
                const floor = records_say >= policy.recordsSay;
                const row2 =
                  r === 'same' &&
                  p.same >= policy.same.relation &&
                  same_work >= policy.same.sameWork &&
                  floor;
                const row3 =
                  r === 'part' &&
                  p.part >= policy.part.relation &&
                  same_work <= policy.part.sameWork &&
                  floor;
                const row4 = r === 'unrelated' && p.unrelated >= policy.unrelated.relation;
                const row5 =
                  r === 'resumed' &&
                  p.resumed + p.replaced >= policy.refiling &&
                  p.resumed >= policy.resumed.relation &&
                  same_building >= policy.resumed.sameBuilding &&
                  floor;
                expect(o.verdict === 'joined').toBe(row2 || row3 || row5);
                expect(o.verdict === 'turned-down').toBe(row4);
                if (o.verdict === 'joined') {
                  count.joined++;
                  expect(o.relation).toBe(r);
                }
                if (o.verdict === 'turned-down') count.turnedDown++;
              }
        }
    expect(seen).toBe(5 * 11 * 2 * 11 * 13 * 11);
    expect(count.joined).toBeGreaterThan(0);
    expect(count.turnedDown).toBeGreaterThan(0);
  });

  it('ties a re-filing as replaced, marked, when resumed and replaced are not told apart', () => {
    expect(
      decide(
        answers({
          relation: 'resumed',
          p: { resumed: 0.45, replaced: 0.4 },
          records_say: 0.9,
          same_building: 0.5
        }),
        policy
      )
    ).toMatchObject({ verdict: 'tied', relation: 'replaced', mark: 'not-told-apart' });
  });

  it('does not move an outcome when only the day or the model of a judgment differs', () => {
    const a: Subject = { type: 'case', id: '2015-000453PRJ' };
    const b: Subject = { type: 'permit', id: '201910073782' };
    const jev: Record<string, JevAnswer> = {
      relation: {
        type: 'choice',
        choice: 'same',
        confidence: 0.9,
        probabilities: { same: 0.9, part: 0.04, resumed: 0.02, replaced: 0.02, unrelated: 0.02 }
      },
      records_say: { type: 'noul', noul: 0.8 },
      same_work: { type: 'noul', noul: 0.9 },
      takes_place: { type: 'noul', noul: 0.1 },
      same_building: {
        type: 'score',
        score: 2,
        confidence: 1,
        probabilities: { '0': 0, '1': 0, '2': 1 }
      },
      earlier_built: { type: 'noul', noul: 0.7 },
      earlier_stopped: { type: 'noul', noul: 0.2 }
    };
    const q1: Questions = { version: 2, model: 'jev-1.14.0', supportsVersion: 3, questions: {} };
    const q2: Questions = { version: 2, model: 'jev-1.15.0', supportsVersion: 3, questions: {} };
    const item = (q: Questions, day: string) =>
      judgmentItem({
        a,
        b,
        rules: ['r'],
        hash: 'f'.repeat(64),
        answers: jev,
        q,
        day,
        from: ['x', 'y']
      });
    const first = decide(answersOf(item(q1, '2026-12-12')), policy);
    expect(first.verdict).toBe('joined');
    expect(decide(answersOf(item(q2, '2027-01-30')), policy)).toEqual(first);
    expect(decide(answersOf(item(q1, '2027-01-30')), policy)).toEqual(first);
  });
});

describe('readPolicy', () => {
  const write = (body: unknown): string => {
    const root = mkdtempSync(join(tmpdir(), 'policy-'));
    dirs.push(root);
    mkdirSync(join(root, 'reference/rules'), { recursive: true });
    writeFileSync(join(root, POLICY_PATH), JSON.stringify(body));
    return root;
  };
  const refused = (body: unknown): string => {
    try {
      readPolicy(write(body));
    } catch (e) {
      expect(e).toBeInstanceOf(CannotRun);
      return (e as Error).message;
    }
    throw new Error('readPolicy took a policy it cannot apply');
  };

  it('reads the committed policy: the thresholds set from pairs read by hand', () => {
    expect(readPolicy(repoRoot)).toEqual({
      ...policy,
      version: 3,
      recordsSay: 0.9,
      same: { ...policy.same, relation: 0.9 },
      part: { ...policy.part, relation: 0.9 },
      resumed: { ...policy.resumed, relation: 0.9 }
    });
  });

  it('refuses a policy it cannot apply, naming the field', () => {
    const cases: [unknown, string][] = [
      [{ ...policy, same: { relation: 1.2, sameWork: 0.5 } }, 'same.relation'],
      [{ ...policy, recordsSay: -0.1 }, 'recordsSay'],
      [
        {
          ...policy,
          resumed: { relation: 0.9, sameBuilding: 0.3 },
          replaced: { relation: 0.7, sameBuilding: 0.6 }
        },
        'replaced.sameBuilding'
      ],
      [{ ...policy, version: 1.5 }, 'version'],
      [{ ...policy, version: 0 }, 'version'],
      [{ ...policy, extra: 1 }, 'extra'],
      [{ ...policy, part: { relation: 0.9, sameWork: 0.5, more: 1 } }, 'more'],
      [{ ...policy, yes: 0.7 }, 'yes']
    ];
    const missing: Record<string, unknown> = { ...policy };
    delete missing.unrelated;
    cases.push([missing, 'unrelated']);
    for (const [body, field] of cases) {
      const m = refused(body);
      expect(m).toContain('reference/rules/policy.json');
      expect(m).toContain(field);
    }
    const root = mkdtempSync(join(tmpdir(), 'policy-'));
    dirs.push(root);
    expect(() => readPolicy(root)).toThrow(CannotRun);
  });
});
