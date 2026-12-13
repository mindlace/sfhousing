import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { Answers } from './judgments';
import type { Relation } from './questions';

export const POLICY_PATH = 'reference/rules/policy.json';

export interface Policy {
  version: number;
  yes: number;
  no: number;
  recordsSay: number;
  relation: number;
  refiling: number;
  sameBuilding: { resumed: number; replaced: number };
  supports: number;
  ownerNeedsSupport: boolean;
}

const unit = z.number().min(0).max(1);
const policySchema = z
  .strictObject({
    version: z.number().int().positive(),
    yes: unit,
    no: unit,
    recordsSay: unit,
    relation: unit,
    refiling: unit,
    sameBuilding: z.strictObject({ resumed: unit, replaced: unit }),
    supports: unit,
    ownerNeedsSupport: z.boolean()
  })
  .superRefine((p, ctx) => {
    if (!(p.no < p.yes))
      ctx.addIssue({ code: 'custom', path: ['no'], message: `must be below yes (${p.yes})` });
    if (!(p.sameBuilding.replaced < p.sameBuilding.resumed))
      ctx.addIssue({
        code: 'custom',
        path: ['sameBuilding', 'replaced'],
        message: `must be below sameBuilding.resumed (${p.sameBuilding.resumed})`
      });
  });

/** Read the committed policy; any problem throws `CannotRun` naming the file and the field. */
export function readPolicy(repoRoot: string): Policy {
  let text: string;
  try {
    text = readFileSync(join(repoRoot, POLICY_PATH), 'utf8');
  } catch (e) {
    throw new CannotRun(`${POLICY_PATH}: cannot read (${(e as Error).message})`);
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    throw new CannotRun(`${POLICY_PATH}: not JSON (${(e as Error).message})`);
  }
  const parsed = policySchema.safeParse(json);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((i) => `${i.path.join('.') || '(file)'}: ${i.message}`)
      .join('; ');
    throw new CannotRun(`${POLICY_PATH}: ${problems}`);
  }
  return parsed.data;
}

export type Verdict = 'joined' | 'tied' | 'turned-down' | 'unsettled';
export interface Outcome {
  verdict: Verdict;
  relation: Relation | null;
  mark: 'not-told-apart' | null;
  reason: string;
}

const unsettled = (reason: string): Outcome => ({
  verdict: 'unsettled',
  relation: null,
  mark: null,
  reason
});
const outcome = (
  verdict: Verdict,
  relation: Relation,
  reason: string,
  mark: Outcome['mark'] = null
): Outcome => ({ verdict, relation, mark, reason });

/**
 * The outcome of one pair's judgment under the policy: the first row of the table that holds.
 * Nothing is joined unless its relation is chosen at or above `relation` and the nouls agree.
 * null: the pair was not asked.
 */
export function decide(a: Answers | null, p: Policy): Outcome {
  if (a === null) return unsettled('not asked');
  if (a.records_say < p.recordsSay) return unsettled('the records shown do not say');
  const r = a.relation;
  const clear = a.p[r] >= p.relation;
  if (r === 'same' && clear && a.same_work >= p.yes && a.takes_place <= p.no)
    return outcome('joined', 'same', 'same work');
  if (r === 'part' && clear && a.same_work <= p.no && a.takes_place <= p.no)
    return outcome('joined', 'part', 'parts of one undertaking');
  if (r === 'unrelated' && clear && a.same_work <= p.no && a.takes_place <= p.no)
    return outcome('turned-down', 'unrelated', 'different work on the lot');
  const refiling =
    a.p.resumed + a.p.replaced >= p.refiling && a.takes_place >= p.yes && a.earlier_built <= p.no;
  if (refiling) {
    if (
      r === 'resumed' &&
      clear &&
      a.earlier_stopped >= p.yes &&
      a.same_building >= p.sameBuilding.resumed
    )
      return outcome('joined', 'resumed', 'the same building taken up again');
    if (
      r === 'replaced' &&
      clear &&
      a.earlier_stopped >= p.yes &&
      a.same_building <= p.sameBuilding.replaced
    )
      return outcome('tied', 'replaced', 'a different building in its place');
    // The owner's default: separate, marked and listed.
    return outcome(
      'tied',
      'replaced',
      'a re-filing; resumed and replaced not told apart',
      'not-told-apart'
    );
  }
  if (!clear) return unsettled('the relation is not clear');
  return unsettled('the answers disagree');
}
