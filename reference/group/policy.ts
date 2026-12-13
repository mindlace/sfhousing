import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { CannotRun } from '../lib/cannot-run';
import type { Answers } from './judgments';
import type { Relation } from './questions';

export const POLICY_PATH = 'reference/rules/policy.json';

export interface Policy {
  version: number;
  /** A floor on joins only. */
  recordsSay: number;
  /** same_work at or above. */
  same: { relation: number; sameWork: number };
  /** same_work at or below. */
  part: { relation: number; sameWork: number };
  /** same_building at or above. */
  resumed: { relation: number; sameBuilding: number };
  /** same_building at or below. */
  replaced: { relation: number; sameBuilding: number };
  unrelated: { relation: number };
  refiling: number;
  supports: number;
  ownerNeedsSupport: boolean;
}

const unit = z.number().min(0).max(1);
const policySchema = z
  .strictObject({
    version: z.number().int().positive(),
    recordsSay: unit,
    same: z.strictObject({ relation: unit, sameWork: unit }),
    part: z.strictObject({ relation: unit, sameWork: unit }),
    resumed: z.strictObject({ relation: unit, sameBuilding: unit }),
    replaced: z.strictObject({ relation: unit, sameBuilding: unit }),
    unrelated: z.strictObject({ relation: unit }),
    refiling: unit,
    supports: unit,
    ownerNeedsSupport: z.boolean()
  })
  .superRefine((p, ctx) => {
    if (!(p.replaced.sameBuilding < p.resumed.sameBuilding))
      ctx.addIssue({
        code: 'custom',
        path: ['replaced', 'sameBuilding'],
        message: `must be below resumed.sameBuilding (${p.resumed.sameBuilding})`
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
 * Every join has P(r) at or above its relation's threshold and records_say at or above the
 * floor. null: the pair was not asked.
 */
export function decide(a: Answers | null, p: Policy): Outcome {
  if (a === null) return unsettled('not asked');
  const r = a.relation;
  const clear = a.p[r] >= p[r].relation;
  const says = a.records_say >= p.recordsSay;
  if (r === 'same' && clear && a.same_work >= p.same.sameWork && says)
    return outcome('joined', 'same', 'same work');
  if (r === 'part' && clear && a.same_work <= p.part.sameWork && says)
    return outcome('joined', 'part', 'parts of one undertaking');
  if (r === 'unrelated' && clear)
    return outcome('turned-down', 'unrelated', 'different work on the lot');
  if (a.p.resumed + a.p.replaced >= p.refiling) {
    if (r === 'resumed' && clear && a.same_building >= p.resumed.sameBuilding && says)
      return outcome('joined', 'resumed', 'the same building taken up again');
    if (r === 'replaced' && clear && a.same_building <= p.replaced.sameBuilding)
      return outcome('tied', 'replaced', 'a different building in its place');
    // The owner's default: separate, marked and listed.
    return outcome(
      'tied',
      'replaced',
      'a re-filing; resumed and replaced not told apart',
      'not-told-apart'
    );
  }
  if ((r === 'same' || r === 'part') && clear && !says)
    return unsettled('the records shown do not say');
  if (!clear) return unsettled('the relation is not clear');
  return unsettled('the answers disagree');
}
