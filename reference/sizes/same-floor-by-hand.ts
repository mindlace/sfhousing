/**
 * Permits read by hand to make one floor, beside the answers of `sameFloor`. Apart from by-hand.ts,
 * which holds sizes and which the jobs' step may not read.
 */
import { z } from 'zod';
import { readHandFile } from '../history/hand-file';

export const documentSchema = z.strictObject({ title: z.string().min(1), url: z.url() });
export type HandDocument = z.infer<typeof documentSchema>;

export interface HandSameFloor {
  /** Two thing keys. */
  permits: [string, string];
  why: string;
  documents: HandDocument[];
}

const sameFloorSchema: z.ZodType<HandSameFloor> = z.strictObject({
  permits: z
    .tuple([z.string().min(1), z.string().min(1)])
    .refine(([a, b]) => a !== b, 'one floor is of two permits'),
  why: z.string().min(1),
  documents: z.array(documentSchema).min(1)
});

export function readHandSameFloor(repoRoot: string): HandSameFloor[] {
  return readHandFile(repoRoot, 'reference/hand/same-floor.json', 'pairs', sameFloorSchema, (p) =>
    [...p.permits].sort().join('+')
  );
}
