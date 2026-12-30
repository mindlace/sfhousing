/**
 * Sizes read by hand in public documents, laid over the ones the step makes. Only the step and the
 * hand-read sets may import this: a spread or a middle that read it would test itself.
 */
import { z } from 'zod';
import { readHandFile } from '../history/hand-file';
import { FLOOR_USES, type FloorUse } from '../lib/uses';
import type { Amount, ByUse, JobSize, ThingSize } from './form';
import { documentSchema, type HandDocument } from './same-floor-by-hand';

export interface HandSize {
  /** A building or a demolition for `total`, any permit of a job for the rest. */
  thing: string;
  part: 'total' | 'added' | 'removed' | 'moved';
  /** The use after the work of a move; `unknown` is the whole of its side, with no split known. */
  use: FloorUse;
  /** Of a move alone; one with none came from `unknown`. */
  usedBefore?: FloorUse | 'parking';
  squareFeet: number;
  low: number;
  high: number;
  measure: 'gross' | 'Planning Code gross' | 'net new' | 'not said';
  /** As built, not as approved. */
  built: boolean;
  documents: HandDocument[];
  page: string | null;
  why: string;
}

const number = z.number().nonnegative();
const handSizeSchema: z.ZodType<HandSize> = z
  .strictObject({
    thing: z.string().min(1),
    part: z.enum(['total', 'added', 'removed', 'moved']),
    use: z.enum(FLOOR_USES),
    usedBefore: z.enum([...FLOOR_USES, 'parking']).optional(),
    squareFeet: number,
    low: number,
    high: number,
    measure: z.enum(['gross', 'Planning Code gross', 'net new', 'not said']),
    built: z.boolean(),
    documents: z.array(documentSchema).min(1),
    page: z.string().min(1).nullable(),
    why: z.string().min(1)
  })
  .refine(
    (h) => (h.squareFeet === 0 ? h.low === 0 : h.low < h.squareFeet && h.squareFeet < h.high),
    'low and high must lie on both sides of squareFeet'
  )
  .refine(
    (h) => h.usedBefore === undefined || (h.part === 'moved' && h.usedBefore !== h.use),
    'usedBefore is the other use of a move'
  );

const nameOf = (h: HandSize): string =>
  `${h.thing}#${h.part}:${h.use}${h.usedBefore ? `:from-${h.usedBefore}` : ''}`;

/** The id an amount read by hand is `from`. */
export const handId = (h: HandSize): string => `hand:${nameOf(h)}`;

export function readHandSizes(repoRoot: string): HandSize[] {
  return readHandFile(repoRoot, 'reference/hand/sizes.json', 'sizes', handSizeSchema, nameOf);
}

const amountOf = (h: HandSize): Amount => ({
  squareFeet: h.squareFeet,
  low: h.low,
  high: h.high,
  mark: 'stated',
  source: 'by-hand',
  from: [handId(h)]
});

/** The made uses with the hand ones in their place; one of no known use leaves no made one. */
function overUses(made: ByUse, hand: HandSize[]): ByUse {
  const whole = hand.some((h) => h.use === 'unknown');
  const out: ByUse = whole ? {} : { ...made };
  for (const h of hand) out[h.use] = amountOf(h);
  return out;
}

const sumOf = (amounts: Amount[], side: 'squareFeet' | 'low' | 'high'): number =>
  amounts.reduce((sum, a) => sum + a[side], 0);

function layOverThing(thing: ThingSize, hand: HandSize[]): void {
  if (thing.sameAs !== undefined)
    throw new Error(`${handId(hand[0])}: its floor is counted as ${thing.sameAs}`);
  thing.byUse = overUses(thing.byUse, hand);
  const uses = Object.values(thing.byUse);
  const others = uses.filter((a) => a.source !== 'by-hand').flatMap((a) => a.from);
  thing.total = {
    squareFeet: sumOf(uses, 'squareFeet'),
    low: sumOf(uses, 'low'),
    high: sumOf(uses, 'high'),
    mark: uses.every((a) => a.mark === 'stated') ? 'stated' : 'estimated',
    source: 'by-hand',
    from: [...new Set([...hand.map(handId), ...others])]
  };
  delete thing.none;
}

function layOverJob(job: JobSize, hand: HandSize[]): void {
  if (job.notCounted !== undefined)
    throw new Error(`${handId(hand[0])}: its job is in no total (${job.notCounted})`);
  const of = (part: HandSize['part']): HandSize[] => hand.filter((h) => h.part === part);
  job.added = overUses(job.added, of('added'));
  job.removed = overUses(job.removed, of('removed'));
  const moved = of('moved');
  if (moved.length > 0) {
    const whole = moved.some((h) => h.use === 'unknown');
    const kept = job.moved.filter((m) => !whole && !moved.some((h) => h.use === m.to));
    job.moved = [
      ...kept,
      ...moved.map((h) => ({ from: h.usedBefore ?? 'unknown', to: h.use, amount: amountOf(h) }))
    ];
  }
  delete job.none;
}

/** Lays the hand sizes over the made ones, source `by-hand`; throws on one that names no size. */
export function layOver(things: ThingSize[], jobs: JobSize[], hand: HandSize[]): void {
  const thingOf = new Map(things.map((t) => [t.thing, t]));
  const jobOf = new Map<string, JobSize>();
  for (const job of jobs) for (const id of job.permits) jobOf.set(`permit:${id}`, job);
  const ofThing = new Map<ThingSize, HandSize[]>();
  const ofJob = new Map<JobSize, HandSize[]>();
  const put = <T>(lists: Map<T, HandSize[]>, one: T, h: HandSize): void => {
    const list = lists.get(one) ?? [];
    const { part, use, usedBefore } = h;
    if (list.some((x) => x.part === part && x.use === use && x.usedBefore === usedBefore))
      throw new Error(`${handId(h)}: its job is given this size twice`);
    lists.set(one, [...list, h]);
  };
  for (const h of hand) {
    if (h.part === 'total') {
      const thing = thingOf.get(h.thing);
      if (!thing) throw new Error(`${handId(h)} names no building or demolition with a size`);
      put(ofThing, thing, h);
    } else {
      const job = jobOf.get(h.thing);
      if (!job) throw new Error(`${handId(h)} names no job with a size`);
      put(ofJob, job, h);
    }
  }
  for (const [thing, list] of ofThing) layOverThing(thing, list);
  for (const [job, list] of ofJob) layOverJob(job, list);
}
