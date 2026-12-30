// The form of a review in a shape file: who judged the hand-made shape, how, and on what. shape.ts
// calls it for a file's `review`; review.ts says what follows from one.
import type { ReviewHashes } from './review-hashes.js';

/** `draw` and `fix` are drawn, `unsure` too until someone knows more; `worse` keeps today's shape. */
export const VERDICTS = ['draw', 'fix', 'unsure', 'worse'] as const;
export type Verdict = (typeof VERDICTS)[number];

export const REVIEWERS = ['owner', 'agent'] as const;
export type Reviewer = (typeof REVIEWERS)[number];

/** How the points and the model differ at a place that `review` numbers (rust/measure). */
export const PATCH_KINDS = ['missing', 'extra', 'no-points', 'on-neighbour', 'whose'] as const;
export type PatchKind = (typeof PATCH_KINDS)[number];

/** A place where the points and the model differed when the verdict was given. */
export interface ReviewedPatch {
  kind: PatchKind;
  areaM2: number;
  /** x0, y0, x1, y1 in the file's frame. */
  bounds: [number, number, number, number];
  /** What stands there by Jev's answer, and its share, 0 to 1. */
  named?: { what: string; share: number };
}

export interface ShapeReview {
  verdict: Verdict;
  by: Reviewer;
  /** 2026-12-26. */
  date: string;
  why: string;
  evidence: 'lidar';
  /** Neither is there when the verdict is from before the tools listed them. */
  excused?: ReviewedPatch[];
  unexplained?: ReviewedPatch[];
  hashes: ReviewHashes;
}

/** Collects problems, each led by where it is. */
interface Problems {
  at(where: string): Problems;
  add(what: string): void;
  keys(v: Record<string, unknown>, known: readonly string[]): void;
}

const isFields = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';
const isOneOf = (known: readonly string[], v: unknown): boolean => known.includes(v as string);
const isShare = (v: unknown): boolean => Number.isFinite(v) && (v as number) >= 0 && Number(v) <= 1;

function isDay(v: unknown): boolean {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(v);
}

function patchesProblems(name: string, patches: unknown, problems: Problems): void {
  if (!Array.isArray(patches)) {
    problems.add(`${name} is not a list`);
    return;
  }
  patches.forEach((patch: unknown, i) => {
    const here = problems.at(`${name} ${i + 1}`);
    if (!isFields(patch)) {
      here.add('not an object');
      return;
    }
    here.keys(patch, ['kind', 'areaM2', 'bounds', 'named']);
    const { kind, areaM2, bounds, named } = patch;
    if (!isOneOf(PATCH_KINDS, kind)) here.add(`the kind is none of ${PATCH_KINDS.join(', ')}`);
    if (!Number.isFinite(areaM2) || (areaM2 as number) < 0) here.add('areaM2 is not an area');
    if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite))
      here.add('the bounds are not four numbers');
    if (named === undefined) return;
    if (!isFields(named) || !isText(named.what) || !isShare(named.share))
      here.add('named needs what, and a share from 0 to 1');
    else here.at('named').keys(named, ['what', 'share']);
  });
}

/** Adds everything wrong with a file's `review`. */
export function reviewProblems(review: unknown, problems: Problems): void {
  if (!isFields(review)) {
    problems.add('not an object');
    return;
  }
  const { verdict, by, date, why, evidence, excused, unexplained, hashes } = review;
  problems.keys(review, [
    'verdict',
    'by',
    'date',
    'why',
    'evidence',
    'excused',
    'unexplained',
    'hashes'
  ]);
  if (!isOneOf(VERDICTS, verdict)) problems.add(`the verdict is none of ${VERDICTS.join(', ')}`);
  if (!isOneOf(REVIEWERS, by)) problems.add(`by is none of ${REVIEWERS.join(', ')}`);
  if (!isDay(date)) problems.add('the date is no day, as 2026-12-26');
  if (!isText(why)) problems.add('no why');
  if (evidence !== 'lidar') problems.add('the evidence is not lidar');
  if ((excused === undefined) !== (unexplained === undefined))
    problems.add('excused and unexplained: one is there without the other');
  if (excused !== undefined) patchesProblems('excused', excused, problems);
  if (unexplained !== undefined) patchesProblems('unexplained', unexplained, problems);
  const names = ['shape', 'outside', 'points'];
  if (isFields(hashes)) problems.at('hashes').keys(hashes, names);
  for (const name of names)
    if (!isFields(hashes) || !/^[0-9a-f]{64}$/.test(String(hashes[name])))
      problems.add(`no hash of ${name}`);
}
