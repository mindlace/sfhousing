import { z } from 'zod';
import { readHandFile } from './hand-file';

/**
 * The largest jobs of floor area and use, read one by one against the records and public
 * documents (`reference/known/large-jobs.json`): the largest by stated change and the costliest
 * that state no size, as `history area jobs` listed them when they were read. It measures the
 * history; no step of the record reads it.
 */
export const LARGE_JOBS_PATH = 'reference/known/large-jobs.json';

const answer = z.enum(['yes', 'no', 'unsure']);
const permit = z.string().min(1);

const jobReading = z
  .strictObject({
    list: z.enum(['largest', 'costliest']),
    /** Its place in that list. */
    rank: z.number().int().positive(),
    /** Its projects, apart by a space. */
    project: z.string().min(1),
    permits: z.array(permit).min(1),
    counted: permit,
    /** Whether its permits are one work and no other held permit is the same. */
    oneWork: answer,
    countedRight: answer,
    /** The permit that is right, where the counted one is not. */
    right: permit.nullable(),
    /** Whether the work adds or removes floor, or changes a use, as the history says. */
    isChange: answer,
    uses: answer,
    usesRight: z.string().min(1).nullable(),
    squareFeet: answer,
    squareFeetRight: z.number().positive().nullable(),
    /** Whether its state, delivered or not, is right. */
    done: answer,
    why: z.string().min(1),
    /** The public pages read. */
    documents: z.array(z.string().min(1))
  })
  .refine((j) => j.permits.includes(j.counted), {
    path: ['counted'],
    message: 'not a permit of the job'
  });

export type LargeJobReading = z.infer<typeof jobReading>;

/** The jobs read; none while the file is absent. */
export function readLargeJobs(repoRoot: string): LargeJobReading[] {
  return readHandFile(repoRoot, LARGE_JOBS_PATH, 'jobs', jobReading, (j) => `${j.list} ${j.rank}`);
}
