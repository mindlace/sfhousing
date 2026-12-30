// A reviewer's verdict, written into the shape file that was judged by a packet of `review`.
import { join } from 'node:path';
import { writeFileAtomic } from '../lib/atomic.js';
import type { Duck } from '../lib/duck.js';
import { canonicalJson } from '../lib/lock.js';
import type { Reviewer } from '../lib/towers/review-form.js';
import { reviewHashes, type ReviewHashes } from '../lib/towers/review-hashes.js';
import { isReviewed } from '../lib/towers/review.js';
import {
  formatShapeFile,
  parseShapeFile,
  shapeFileName,
  type ReviewedPatch,
  type ShapeFile,
  type ShapeReview,
  type Verdict
} from '../lib/towers/shape.js';
import { replacedBy, siteOf, type RawFiles } from '../lib/towers/site.js';
import { readShape, Refused } from './buildings.js';

/** What a verdict takes of a packet's `review.json`, which rust/assay/src/review.rs writes. */
export interface Packet {
  bid: string;
  evidence: ShapeReview['evidence'];
  hashes: ReviewHashes;
  /** `asked`: whether it was to be asked what stands there; without an answer it has no `named`. */
  patches: (ReviewedPatch & { asked: boolean; excused: boolean })[];
  /** Whether something other than Jev told what stands at its places. */
  standIn?: boolean;
}

export interface GivenVerdict {
  towersDir: string;
  name: string;
  text: string;
  packet: Packet;
  verdict: Verdict;
  by: Reviewer;
  why: string;
  /** 2026-12-26. */
  date: string;
}

/** Writes a file in place of the one it was made from; refuses when that has changed meanwhile. */
export function replaceShape(dir: string, file: ShapeFile, made: ShapeFile, work: string): void {
  const name = shapeFileName(file);
  if (canonicalJson(readShape(dir, name)) !== canonicalJson(file))
    throw new Refused(`${name}: changed while it was ${work}, so nothing is written`, 1);
  writeFileAtomic(join(dir, name), formatShapeFile(made));
}

/** What each hash of a review stands for, as a refusal names it. */
const HELD_TO: Readonly<Record<keyof ReviewHashes, string>> = {
  shape: 'the shape or what the file says of it',
  outside: 'its parts outside the boundary',
  points: 'the points, the ground about it or the rules of a review'
};

/**
 * Puts the verdict into the file, bound to what the packet showed, and gives a line that says so.
 * Refuses when that is not what is there now.
 */
export async function writeVerdict(
  o: RawFiles,
  db: Duck,
  { towersDir, name, text, packet, verdict, by, why, date }: GivenVerdict
): Promise<string> {
  const file = parseShapeFile(text, name);
  const { bid } = file;
  if (packet.bid !== bid) throw new Refused(`the packet is of ${packet.bid}, not of ${bid}`, 2);
  if (packet.standIn)
    throw new Refused(
      `the packet of ${bid} has a stand-in's answers, not Jev's: make it again without ` +
        'SFH_ASSAY_JEV_PORT',
      2
    );
  const now = reviewHashes(o, file, await siteOf(db, bid, replacedBy(file)));
  const held = Object.keys(HELD_TO) as (keyof ReviewHashes)[];
  const moved = held.filter((of) => packet.hashes[of] !== now[of]).map((of) => HELD_TO[of]);
  if (moved.length)
    throw new Refused(
      `${name}: changed since the review: ${moved.join('; ')}. Nothing is written: run ` +
        `scripts/assay review ${bid} and judge it again`,
      1
    );
  if (by !== 'owner' && file.review?.by === 'owner' && isReviewed(file, now))
    throw new Refused(
      `${name}: the owner said ${file.review.verdict} on ${file.review.date}, of what is there ` +
        "now: an agent's verdict does not take its place",
      1
    );

  const places = (excused: boolean): ReviewedPatch[] =>
    packet.patches
      .filter((patch) => patch.excused === excused)
      .map(({ kind, areaM2, bounds, named }) => ({ kind, areaM2, bounds, named }));
  const [excused, unexplained] = [places(true), places(false)];
  const { evidence, hashes } = packet;
  const review = { verdict, by, date, why, evidence, excused, unexplained, hashes };
  const made: ShapeFile = { ...file, review };
  try {
    parseShapeFile(formatShapeFile(made), name);
  } catch (error) {
    throw new Refused(`nothing is written: ${(error as Error).message}`, 1);
  }
  replaceShape(towersDir, file, made, 'judged');
  const count = `${excused.length} ${excused.length === 1 ? 'place' : 'places'} excused`;
  const left = packet.patches.filter(({ asked, named }) => asked && !named).length;
  const unasked = left
    ? `; ${left} of them not asked about: with the key, scripts/assay review ${bid} asks`
    : '';
  return `${name}: ${verdict} by ${by}, ${date}: ${count}, ${unexplained.length} unexplained${unasked}`;
}
