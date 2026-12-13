import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CannotRun } from '../lib/cannot-run';
import type { Subject } from '../lib/claim';
import { repoRoot } from '../test/fixture';
import { answersOf, judgmentItem, type Answers } from './judgments';
import type { JevAnswer } from './jev';
import { decide, POLICY_PATH, readPolicy, type Policy } from './policy';
import { RELATIONS, type Questions, type Relation } from './questions';

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const policy: Policy = {
  version: 1,
  yes: 0.7,
  no: 0.3,
  recordsSay: 0.5,
  relation: 0.7,
  refiling: 0.7,
  sameBuilding: { resumed: 0.75, replaced: 0.25 },
  supports: 0.7,
  ownerNeedsSupport: false
};

type Over = Partial<Omit<Answers, 'p'>> & { p?: Partial<Record<Relation, number>> };
/** Every number at 0.5 and the given fields. */
function answers(over: Over): Answers {
  const p = Object.fromEntries(RELATIONS.map((r) => [r, 0.5])) as Record<Relation, number>;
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

describe('decide', () => {
  it('gives each outcome from a hand-built judgment', () => {
    expect(decide(null, policy)).toEqual({
      verdict: 'unsettled',
      relation: null,
      mark: null,
      reason: 'not asked'
    });
    expect(
      decide(answers({ relation: 'same', p: { same: 0.9 }, records_say: 0.4 }), policy)
    ).toEqual({
      verdict: 'unsettled',
      relation: null,
      mark: null,
      reason: 'the records shown do not say'
    });
    expect(
      decide(
        answers({
          relation: 'same',
          p: { same: 0.9 },
          records_say: 0.9,
          same_work: 0.9,
          takes_place: 0.1
        }),
        policy
      )
    ).toEqual({ verdict: 'joined', relation: 'same', mark: null, reason: 'same work' });
    expect(
      decide(
        answers({
          relation: 'part',
          p: { part: 0.8 },
          records_say: 0.9,
          same_work: 0.2,
          takes_place: 0.1
        }),
        policy
      )
    ).toEqual({
      verdict: 'joined',
      relation: 'part',
      mark: null,
      reason: 'parts of one undertaking'
    });
    expect(
      decide(
        answers({
          relation: 'unrelated',
          p: { unrelated: 0.7 },
          records_say: 0.5,
          same_work: 0.3,
          takes_place: 0.3
        }),
        policy
      )
    ).toEqual({
      verdict: 'turned-down',
      relation: 'unrelated',
      mark: null,
      reason: 'different work on the lot'
    });
    const refiling = {
      records_say: 0.9,
      takes_place: 0.9,
      earlier_built: 0.1,
      earlier_stopped: 0.9
    };
    expect(
      decide(
        answers({
          ...refiling,
          relation: 'resumed',
          p: { resumed: 0.8, replaced: 0.1 },
          same_building: 0.8
        }),
        policy
      )
    ).toEqual({
      verdict: 'joined',
      relation: 'resumed',
      mark: null,
      reason: 'the same building taken up again'
    });
    expect(
      decide(
        answers({
          ...refiling,
          relation: 'replaced',
          p: { resumed: 0.1, replaced: 0.8 },
          same_building: 0.2
        }),
        policy
      )
    ).toEqual({
      verdict: 'tied',
      relation: 'replaced',
      mark: null,
      reason: 'a different building in its place'
    });
    // A confident resumed whose building is not the same enough is not told apart.
    expect(
      decide(
        answers({
          ...refiling,
          relation: 'resumed',
          p: { resumed: 0.8, replaced: 0.1 },
          same_building: 0.6
        }),
        policy
      )
    ).toEqual({
      verdict: 'tied',
      relation: 'replaced',
      mark: 'not-told-apart',
      reason: 'a re-filing; resumed and replaced not told apart'
    });
    // Not a re-filing (the earlier was built), relation unclear.
    expect(
      decide(
        answers({
          relation: 'resumed',
          p: { resumed: 0.6, replaced: 0.2 },
          records_say: 0.9,
          takes_place: 0.9,
          earlier_built: 0.9
        }),
        policy
      )
    ).toEqual({
      verdict: 'unsettled',
      relation: null,
      mark: null,
      reason: 'the relation is not clear'
    });
    // A clear same whose nouls disagree with it.
    expect(
      decide(
        answers({
          relation: 'same',
          p: { same: 0.9 },
          records_say: 0.9,
          same_work: 0.4,
          takes_place: 0.1
        }),
        policy
      )
    ).toEqual({
      verdict: 'unsettled',
      relation: null,
      mark: null,
      reason: 'the answers disagree'
    });
  });

  it('joins nothing unsettled: every joined outcome has a relation at or above the threshold', () => {
    const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
    let joined = 0;
    let seen = 0;
    for (const r of ['same', 'part', 'resumed'] as const)
      for (let i = 0; i <= 10; i++) {
        const pr = i / 10;
        const rest = (1 - pr) / 4;
        const p = Object.fromEntries(RELATIONS.map((x) => [x, x === r ? pr : rest])) as Record<
          Relation,
          number
        >;
        for (const records_say of [0.4, 0.6])
          for (const same_work of steps)
            for (const takes_place of steps)
              for (const earlier_built of steps)
                for (const earlier_stopped of steps)
                  for (const same_building of steps) {
                    const a: Answers = {
                      relation: r,
                      p,
                      records_say,
                      same_work,
                      takes_place,
                      earlier_built,
                      earlier_stopped,
                      same_building
                    };
                    const o = decide(a, policy);
                    seen++;
                    if (o.verdict !== 'joined') continue;
                    joined++;
                    expect(o.relation).toBe(r);
                    expect(records_say).toBeGreaterThanOrEqual(policy.recordsSay);
                    expect(p[r]).toBeGreaterThanOrEqual(policy.relation);
                    if (r === 'same')
                      expect(same_work >= policy.yes && takes_place <= policy.no).toBe(true);
                    if (r === 'part')
                      expect(same_work <= policy.no && takes_place <= policy.no).toBe(true);
                    if (r === 'resumed')
                      expect(
                        p.resumed + p.replaced >= policy.refiling &&
                          takes_place >= policy.yes &&
                          earlier_built <= policy.no &&
                          earlier_stopped >= policy.yes &&
                          same_building >= policy.sameBuilding.resumed
                      ).toBe(true);
                  }
      }
    expect(seen).toBe(3 * 11 * 2 * 5 ** 5);
    expect(joined).toBeGreaterThan(0);
  });

  it('ties a re-filing as replaced, marked, when resumed and replaced are not told apart', () => {
    expect(
      decide(
        answers({
          relation: 'resumed',
          p: { resumed: 0.45, replaced: 0.4 },
          records_say: 0.9,
          takes_place: 0.9,
          earlier_built: 0.1,
          earlier_stopped: 0.9,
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
    const q1: Questions = { version: 1, model: 'jev-1.14.0', questions: {} };
    const q2: Questions = { version: 1, model: 'jev-1.15.0', questions: {} };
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

  it('reads the committed draft', () => {
    const p = readPolicy(repoRoot);
    expect(p.no).toBeLessThan(p.yes);
    expect(Object.keys(p).sort()).toEqual(Object.keys(policy).sort());
  });

  it('refuses a policy it cannot apply, naming the field', () => {
    const cases: [unknown, string][] = [
      [{ ...policy, yes: 0.3, no: 0.7 }, 'no'],
      [{ ...policy, relation: 1.2 }, 'relation'],
      [{ ...policy, sameBuilding: { resumed: 0.3, replaced: 0.6 } }, 'sameBuilding.replaced'],
      [{ ...policy, version: 1.5 }, 'version'],
      [{ ...policy, extra: 1 }, 'extra']
    ];
    const missing: Record<string, unknown> = { ...policy };
    delete missing.supports;
    cases.push([missing, 'supports']);
    for (const [body, field] of cases) {
      const m = refused(body);
      expect(m).toContain('reference/rules/policy.json');
      expect(m).toContain(field);
    }
    expect(refused({ ...policy, yes: 0.3, no: 0.7 })).toMatch(/\bno: /);
    const root = mkdtempSync(join(tmpdir(), 'policy-'));
    dirs.push(root);
    expect(() => readPolicy(root)).toThrow(CannotRun);
  });
});
