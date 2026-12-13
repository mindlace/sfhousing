import { createHash } from 'node:crypto';
import type { Claim, DerivedItem, Subject } from '../lib/claim';
import type { CandidateRules } from './candidates';
import { claim, kase, linkClaim, lot, permit } from './fixture';
import type { JevAnswer } from './jev';
import { judgmentItem } from './judgments';
import type { Policy } from './policy';
import type { Questions } from './questions';

/** For tests of the grouping: hand-built claims, answers and the rules at their committed values. */

export const NEW = 'datasf-permits-newcon';
export const PRJ = 'datasf-planning-projects';

export const RULES: CandidateRules = {
  version: 1,
  pairLimit: 1000,
  homesFloor: 10,
  preliminaryTypes: ['PPA'],
  statedHiddenSample: 2000,
  repeatSample: 500
};

/** The committed policy, version 3, as a literal. */
export const POLICY: Policy = {
  version: 3,
  recordsSay: 0.9,
  same: { relation: 0.9, sameWork: 0.5 },
  part: { relation: 0.9, sameWork: 0.5 },
  resumed: { relation: 0.9, sameBuilding: 0.75 },
  replaced: { relation: 0.7, sameBuilding: 0.25 },
  unrelated: { relation: 0.7 },
  refiling: 0.7,
  supports: 0.7,
  ownerNeedsSupport: false
};

export const Q: Questions = { version: 2, model: 'jev-1.14.0', supportsVersion: 3, questions: {} };
export const DAY = '2026-12-12';

/** What a judgment comes to under POLICY: `apart` is a re-filing not told apart, `unclear` unsettled. */
export type Said = 'same' | 'part' | 'resumed' | 'replaced' | 'apart' | 'unrelated' | 'unclear';

interface Shape {
  relation: string;
  p: Record<string, number>;
  records_say: number;
  same_work: number;
  same_building: number;
}
const SHAPES: Record<Said, Shape> = {
  same: {
    relation: 'same',
    p: { same: 0.95 },
    records_say: 0.95,
    same_work: 0.9,
    same_building: 0.5
  },
  part: {
    relation: 'part',
    p: { part: 0.95 },
    records_say: 0.95,
    same_work: 0.1,
    same_building: 0.5
  },
  resumed: {
    relation: 'resumed',
    p: { resumed: 0.95 },
    records_say: 0.95,
    same_work: 0.5,
    same_building: 0.9
  },
  replaced: {
    relation: 'replaced',
    p: { replaced: 0.9 },
    records_say: 0.5,
    same_work: 0.5,
    same_building: 0.1
  },
  apart: {
    relation: 'resumed',
    p: { resumed: 0.5, replaced: 0.4 },
    records_say: 0.5,
    same_work: 0.5,
    same_building: 0.5
  },
  unrelated: {
    relation: 'unrelated',
    p: { unrelated: 0.9 },
    records_say: 0.5,
    same_work: 0.1,
    same_building: 0.1
  },
  unclear: {
    relation: 'same',
    p: { same: 0.5, part: 0.4 },
    records_say: 0.95,
    same_work: 0.9,
    same_building: 0.5
  }
};

const noul = (n: number): JevAnswer => ({ type: 'noul', noul: n });

/** Jev's answers that `decide` under POLICY turns into `said`. */
export function answersFor(said: Said): Record<string, JevAnswer> {
  const s = SHAPES[said];
  const probabilities: Record<string, number> = {
    same: 0,
    part: 0,
    resumed: 0,
    replaced: 0,
    unrelated: 0,
    ...s.p
  };
  return {
    relation: { type: 'choice', choice: s.relation, confidence: 0.8, probabilities },
    records_say: noul(s.records_say),
    same_work: noul(s.same_work),
    takes_place: noul(0.5),
    same_building: {
      type: 'score',
      score: 1,
      confidence: 0.8,
      probabilities: { '0': 1 - s.same_building, '1': 0, '2': s.same_building }
    },
    earlier_built: noul(0.5),
    earlier_stopped: noul(0.5)
  };
}

/** A stand-in for the state hash: sha256 of the two keys. */
export const fakeHash = (a: string, b: string): string =>
  createHash('sha256').update(`${a}|${b}`).digest('hex');

const subjectOf = (key: string): Subject => {
  const at = key.indexOf(':');
  return { type: key.slice(0, at) as Subject['type'], id: key.slice(at + 1) };
};

/** A judgment of the pair of thing keys `a`, `b` saying `said`, filed under `hash`. */
export function judgmentOf(a: string, b: string, said: Said, hash = fakeHash(a, b)): DerivedItem {
  return judgmentItem({
    a: subjectOf(a),
    b: subjectOf(b),
    rules: ['site/groups'],
    hash,
    answers: answersFor(said),
    q: Q,
    day: DAY,
    from: [`${a}#first`, `${b}#first`]
  });
}

/** A new-building permit on a lot, with `homes` proposed when given. */
export const newPermit = (id: string, on: string, homes?: number): Claim[] => [
  claim(NEW, permit(id), 'filed', homes === undefined ? {} : { figures: { proposedHomes: homes } }),
  linkClaim(NEW, permit(id), lot(on), 'blklot')
];

/** A Planning project, on a lot when given. */
export const project = (id: string, on?: string): Claim[] => [
  claim(PRJ, kase(id), 'filed'),
  ...(on === undefined ? [] : [linkClaim(PRJ, kase(id), lot(on), 'blklot')])
];

/** The statement that `child` has the parent `parent`. */
export const parentOf = (child: string, parent: string): Claim =>
  linkClaim(PRJ, kase(child), kase(parent), 'parent_id');
