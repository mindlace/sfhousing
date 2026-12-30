// `npx tsx scripts/convert-reviews.ts [<dir>]`: takes the scores out of the shape files of a folder
// (default pipeline/towers) and puts a review in the place of what they decided. The keys `scores`,
// `accepted` and `pastFootprintM` go. The owner's acceptance becomes `draw` by the owner; a file
// whose scores kept it off the map becomes `unsure`, and is named; any other gets no review. The
// rest of a file is not read as a shape and stays as it is written, so a format this tree does not
// know keeps its text. A file with none of the old keys is left alone. Prints the counts; exit 1
// when a file cannot be converted or would still be refused, which it names and leaves as it was, 2
// when it cannot run.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { writeFileAtomic } from '../pipeline/lib/atomic.js';
import { VERDICTS } from '../pipeline/lib/towers/review-form.js';
import { outsideHash } from '../pipeline/lib/towers/review.js';
import {
  OLD_KEYS,
  parseShapeFile,
  SHAPE_FORMAT,
  SHAPE_FORMAT_2,
  shapeHash,
  TOWERS_DIR,
  type ShapeFile,
  type ShapeReview
} from '../pipeline/lib/towers/shape.js';

type Judged = Pick<ShapeReview, 'verdict' | 'by' | 'why'> & { date?: string };

/** What was said of a building before there was a review. An accepted one has its own date. */
const SAID: Readonly<Record<string, Judged>> = {
  '427bb0ab-ebb1-47ef-a757-fbf107ca7415': {
    verdict: 'fix',
    by: 'owner',
    date: '2026-12-26',
    why: 'the raised edge at the north end is missing; the owner finds the roof otherwise right'
  },
  '5ee5ef5d-8f72-4605-ba04-b81bc0738d4a': {
    verdict: 'draw',
    by: 'owner',
    why: "accepted; its two rooftop structures, 24 m over the shed's roof, are left out on the owner's word"
  },
  '23df32ff-b609-4c07-b9c0-56a0d833fbcc': {
    verdict: 'unsure',
    by: 'agent',
    date: '2026-12-25',
    why: 'its form is not certain: a zoo building with an earth roof under trees'
  },
  'b94732d6-99bd-4aaa-b411-d4a12119ac76': {
    verdict: 'unsure',
    by: 'agent',
    date: '2026-12-25',
    why: 'its form is not certain: a zoo building with open yards'
  },
  '4ca026ef-c6cd-464f-be73-2d34c68b1b10': {
    verdict: 'unsure',
    by: 'agent',
    date: '2026-12-25',
    why: 'its form is not certain: the site is half cleared in the points'
  },
  'dfff7cbc-f72b-4186-9ef3-94aecd450b1b': {
    verdict: 'unsure',
    by: 'agent',
    date: '2026-12-25',
    why: 'its form is not certain: a house hidden by trees'
  }
};

/** Metres from a point past which the walls past the footprint kept a shape off the map. */
const MOST_FROM_POINTS_M = 1;
/** The hash of nothing: a review that has it is old. */
const NO_HASH = '0'.repeat(64);

interface OldErrors {
  wallM: number | null;
  roofM: number;
}

/** What is read of a file in the old format. */
interface OldFile {
  bid: string;
  outside?: ShapeFile['outside'];
  accepted?: string;
  scores?: {
    hashes: { shape: string; points: string };
    today: OldErrors;
    model: OldErrors;
    pastSupportM: number | null;
  };
  review?: ShapeReview;
}

/**
 * Why the scores kept the shape off the map, or null: it had to be closer to the points than
 * today's on the walls and on the roofs, a tie being no closer and the roofs alone deciding where
 * no point measured a wall, and points had to stand by its walls past the footprint.
 */
function lostBy({ scores }: OldFile): string | null {
  if (!scores) return null;
  const { today, model, pastSupportM } = scores;
  const wallWins = model.wallM === null || today.wallM === null || model.wallM < today.wallM;
  const lost = [wallWins ? '' : 'wall', model.roofM < today.roofM ? '' : 'roof'].filter(Boolean);
  if (lost.length)
    return `it was no closer to the points than today's shape on its ${lost.join(' and ')} error`;
  return pastSupportM !== null && pastSupportM > MOST_FROM_POINTS_M
    ? `its walls past the footprint were ${pastSupportM} m from a point`
    : null;
}

/** The verdict that the file's old keys come to; null for a shape that was drawn by its scores. */
function judged(file: OldFile, day: string): (Judged & { date: string }) | null {
  const said = Object.hasOwn(SAID, file.bid) ? SAID[file.bid] : undefined;
  if (file.accepted !== undefined) {
    const [, date] = /^(?:the )?owner, (\d{4}-\d{2}-\d{2})$/.exec(file.accepted) ?? [];
    if (!date) throw new Error(`accepted by no owner with a date: ${file.accepted}`);
    const why = said?.verdict === 'draw' ? said.why : 'accepted before there was a review';
    return { verdict: 'draw', by: 'owner', date, why };
  }
  const lost = lostBy(file);
  if (said?.by === 'owner' && said.verdict === 'fix') return { date: day, ...said };
  if (lost === null) return null;
  if (said?.verdict === 'unsure') return { date: day, ...said };
  const why = `${lost}, and nobody has looked at it since`;
  return { verdict: 'unsure', by: 'agent', date: day, why };
}

/** A top-level entry of a file: its key, and `"key": value` as it is written. */
interface Entry {
  key: string;
  text: string;
}

/** The entries of the JSON object, which has been parsed: the text of each stays as it is. */
function entriesOf(text: string): Entry[] {
  const entries: Entry[] = [];
  const add = (from: number, to: number) => {
    const entry = text.slice(from, to).trim();
    const key = /^"(?:[^"\\]|\\.)*"/.exec(entry)?.[0];
    if (key) entries.push({ key: JSON.parse(key) as string, text: entry });
  };
  let [depth, from] = [0, 0];
  // strings whole, so that no bracket or comma in one counts
  for (const { 0: token, index } of text.matchAll(/"(?:[^"\\]|\\.)*"|[{}[\],]/g)) {
    if (token === '{' || token === '[') {
      if (++depth === 1) from = index + 1;
    } else if (token === '}' || token === ']') {
      if (--depth === 0) add(from, index);
    } else if (token === ',' && depth === 1) {
      add(from, index);
      from = index + 1;
    }
  }
  return entries;
}

const textWith = (entries: readonly Entry[], review: ShapeReview | null): string => {
  const lines = entries.map((entry) => entry.text);
  if (review) lines.push(`"review": ${JSON.stringify(review, null, 2).replaceAll('\n', '\n  ')}`);
  return `{\n${lines.map((line) => `  ${line}`).join(',\n')}\n}\n`;
};

/**
 * The file as this tree's code reads it, or its bare JSON where the format is none it knows. Throws
 * when a file of a format it knows is refused.
 */
function asRead(text: string, name: string): ShapeFile {
  try {
    return parseShapeFile(text, name);
  } catch (error) {
    const file = JSON.parse(text) as ShapeFile;
    if (file.format === SHAPE_FORMAT || file.format === SHAPE_FORMAT_2) throw error;
    return file;
  }
}

/** The text of the file in the format of today, with the review it came to, if any. */
function converted(
  text: string,
  name: string,
  old: OldFile,
  day: string
): { text: string; review: ShapeReview | null } {
  const isOld = (key: string) => (OLD_KEYS as readonly string[]).includes(key);
  const kept = entriesOf(text).filter(({ key }) => !isOld(key));
  const verdict = old.review ? null : judged(old, day);
  if (!verdict) {
    const plain = textWith(kept, null);
    asRead(plain, name);
    return { text: plain, review: null };
  }
  const { shape = NO_HASH, points = NO_HASH } = old.scores?.hashes ?? {};
  const outside = outsideHash(old);
  const { by, date, why } = verdict;
  const review: ShapeReview = {
    ...{ verdict: verdict.verdict, by, date, why, evidence: 'lidar' },
    hashes: { shape, outside, points }
  };
  // the old keys were in the hash: a verdict on the shape as it is gets the hash of today's format,
  // and one on a shape that has changed since keeps the hash it had, which is no file's now
  const file = asRead(textWith(kept, review), name);
  const before = Object.fromEntries(
    Object.entries(old).filter(([key]) => isOld(key) && key !== 'scores')
  );
  if (shapeHash({ ...file, ...before }) === shape) review.hashes.shape = shapeHash(file);
  return { text: textWith(kept, review), review };
}

/** How many files have each verdict, as `112 draw by owner`, and how many have none. */
function describeCounts(reviews: readonly (ShapeReview | undefined)[], failed: number): string {
  const count = new Map<string, number>();
  const kinds = VERDICTS.flatMap((verdict) => [`${verdict} by owner`, verdict]);
  for (const review of reviews) {
    const kind = review
      ? `${review.verdict}${review.by === 'owner' ? ' by owner' : ''}`
      : 'not reviewed';
    count.set(kind, (count.get(kind) ?? 0) + 1);
  }
  const parts = kinds.filter((kind) => count.has(kind)).map((kind) => `${count.get(kind)} ${kind}`);
  parts.push(`${count.get('not reviewed') ?? 0} not reviewed`);
  if (failed) parts.push(`${failed} not converted`);
  return `${reviews.length + failed} files: ${parts.join(', ')}`;
}

/** `day` is the date of a verdict that has none of its own. */
export function main(argv: readonly string[], day = localDay()): number {
  const [dir = TOWERS_DIR, ...more] = argv;
  if (more.length || dir.startsWith('-')) {
    console.error('usage: convert-reviews.ts [<dir>]');
    return 2;
  }
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith('.json'));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }
  const reviews: (ShapeReview | undefined)[] = [];
  let failed = 0;
  for (const name of names.sort())
    try {
      const path = join(dir, name);
      const text = readFileSync(path, 'utf8');
      const old = JSON.parse(text) as OldFile;
      if (typeof old !== 'object' || old === null || Array.isArray(old))
        throw new Error('not an object');
      let review = old.review;
      if (OLD_KEYS.some((key) => key in old)) {
        const made = converted(text, name, old, day);
        writeFileAtomic(path, made.text);
        if (made.review?.verdict === 'unsure') console.log(`${name}: unsure: ${made.review.why}`);
        review ??= made.review ?? undefined;
      } else asRead(text, name);
      reviews.push(review);
    } catch (error) {
      failed++;
      const { message } = error as Error;
      console.error(message.startsWith(`${name}:`) ? message : `${name}: ${message}`);
    }
  console.log(describeCounts(reviews, failed));
  return failed ? 1 : 0;
}

function localDay(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.exitCode = main(process.argv.slice(2));
