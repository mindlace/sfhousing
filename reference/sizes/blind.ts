/**
 * Buildings and jobs that agents sized from the records and public documents without a look at the
 * sizes made here (`reference/briefs/sizes-blind.md`), and how the made ones compare. They measure
 * the sizes; no step reads them, so they are in no key.
 *
 * They were a blind test once: of the first sizes, 27 of 33 buildings and 16 of 20 jobs were inside
 * the low and high, with 5 and 13 more of no size. The rules were then mended with the misses in hand, so what
 * `sizes known` prints since is no blind test.
 */
import { z } from 'zod';
import { readHandFile } from '../history/hand-file';
import { FLOOR_USES } from '../lib/uses';
import { documentSchema } from './hand-document';
import { keyOf } from './job-work';
import { asOne } from './range';
import type { Sizes } from './read';

export const BLIND_PATH = 'reference/known/sizes-blind.json';

const number = z.number().nonnegative();
const range = { squareFeet: number, low: number, high: number };
const floorUse = z.enum(FLOOR_USES);
const placeOfFloor = z.enum([...FLOOR_USES, 'parking']);
const ofUse = z.array(z.strictObject({ use: floorUse, ...range }));
const reading = z
  .strictObject({
    id: z.string().startsWith('permit:'),
    /** Whether anything says how large the floor is. */
    sized: z.boolean(),
    /** Of a building alone; its uses are under `added`. */
    total: z.strictObject(range).nullable(),
    added: ofUse,
    removed: ofUse,
    moved: z.array(z.strictObject({ from: placeOfFloor, to: placeOfFloor, ...range })),
    documents: z.array(documentSchema),
    why: z.string().min(1),
    /** Drawn by a seed, ten from each quarter of the cost. */
    drawn: z.strictObject({
      of: z.enum(['building', 'job']),
      quarter: z.number().int().min(1).max(4)
    })
  })
  .refine(
    ({ sized, total, drawn }) => (total !== null) === (sized && drawn.of === 'building'),
    'a building that is sized has a total, and nothing else has one'
  );
export type BlindReading = z.infer<typeof reading>;

export const readBlind = (repoRoot: string): BlindReading[] =>
  readHandFile(repoRoot, BLIND_PATH, 'readings', reading, (r) => r.id);

type Range = z.infer<z.ZodObject<typeof range>>;
/** From the worst to the best. */
export const BLIND_RESULTS = ['outside', 'no-size', 'none-read', 'inside', 'not-read'] as const;
export type BlindResult = (typeof BLIND_RESULTS)[number];
export interface BlindKnown {
  id: string;
  of: 'building' | 'job';
  /**
   * `no-size`: read with floor, and made with none. `none-read`: read with no floor, and made as
   * some that no source sizes. `not-read`: nothing told the reader how much.
   */
  result: BlindResult;
  /** What is held to what: the whole of a building, or each part of a job that either side has. */
  parts: { name: string; read: number; made: Range | null }[];
}

const NOTHING: Range = { squareFeet: 0, low: 0, high: 0 };
const isIn = ({ squareFeet }: Pick<Range, 'squareFeet'>, { low, high }: Range): boolean =>
  low <= squareFeet && squareFeet <= high;

/**
 * A made size against its reading: whether the square feet read lie in the made low and high. Of a
 * job that has to hold for each of the sums added, taken away and moved that either side has. This
 * comparison was fixed before any reading was opened; the sizes were not.
 */
export function blindKnown(read: BlindReading, sizes: Sizes): BlindKnown {
  const { id, sized, drawn } = read;
  const row = { id, of: drawn.of };
  if (!sized) return { ...row, result: 'not-read', parts: [] };
  if (drawn.of === 'building') {
    const made = sizes.things.get(id)?.total ?? null;
    const result = made === null ? 'no-size' : isIn(read.total!, made) ? 'inside' : 'outside';
    return { ...row, result, parts: [{ name: 'whole', read: read.total!.squareFeet, made }] };
  }
  const job = sizes.jobs.find((j) => j.permits.some((permit) => keyOf(permit) === id));
  const own = {
    added: Object.values(job?.added ?? {}),
    removed: Object.values(job?.removed ?? {}),
    moved: (job?.moved ?? []).flatMap((m) => m.amount ?? [])
  };
  const parts = (['added', 'removed', 'moved'] as const).flatMap((name) => {
    const squareFeet = read[name].reduce((n, a) => n + a.squareFeet, 0);
    const made = own[name].length > 0 ? asOne(own[name]) : squareFeet > 0 ? null : NOTHING;
    return squareFeet === 0 && made?.squareFeet === 0 ? [] : [{ name, read: squareFeet, made }];
  });
  const results = parts.map((p): BlindResult =>
    p.made === null ? 'no-size' : isIn({ squareFeet: p.read }, p.made) ? 'inside' : 'outside'
  );
  if (parts.length === 0) return { ...row, result: job?.none ? 'none-read' : 'inside', parts };
  return { ...row, result: BLIND_RESULTS.find((r) => results.includes(r))!, parts };
}
