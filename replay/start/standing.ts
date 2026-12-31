import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { refuseDuringRun } from '../lib/during-run';

/**
 * What an agent read of the large lots that the first roll calls vacant with no year, or does not
 * hold: whether what stands there now stood on 1 January 2005. Without it their shapes are not
 * taken (floor.ts). It also gives the floor of some that a shape reads wrong, and names lots whose
 * shape is of a later building that no record dates.
 */

export const STANDING_PATH = 'replay/hand/standing-2005.json';

export interface Standing {
  lot: string;
  name: string;
  /** The lot's floor by its shape. */
  byShape: number;
  /**
   * The floor that a source states, which is taken in place of the shape's. Null where the shape
   * reads a tall shed or a hall as many storeys and no source states the floor: none is known.
   */
  squareFeet?: number | null;
  squareFeetSource?: string;
  /** Null: not known, or only some of it stood. */
  stood: boolean | null;
  /** What the sources say, and no more. */
  why: string;
  /**
   * Each was read: an address, a file of the repository, or a source of the raw cache with the id of
   * its row. None when nothing was found.
   */
  sources: string[];
}

const schema: z.ZodType<Standing[]> = z.array(
  z
    .strictObject({
      lot: z.string().regex(/^\d{4}[A-Z]?\d{3}[A-Z]?$/),
      name: z.string().min(1),
      byShape: z.number().int().positive(),
      squareFeet: z.number().int().positive().nullable().optional(),
      squareFeetSource: z.string().min(1).optional(),
      stood: z.boolean().nullable(),
      why: z.string().min(1),
      sources: z.array(z.string().min(1))
    })
    .refine((row) => row.stood === null || row.sources.length > 0, 'an answer needs a source')
    .refine(
      (row) => (typeof row.squareFeet === 'number') === (row.squareFeetSource !== undefined),
      'a stated floor needs its source'
    )
    .refine(
      (row) => row.squareFeet === undefined || row.stood === true,
      'a floor is stated only of what stood'
    )
);

/** The file's rows, each lot once. */
export function readStanding(repoRoot: string): Standing[] {
  refuseDuringRun(STANDING_PATH);
  return standingRows(JSON.parse(readFileSync(join(repoRoot, STANDING_PATH), 'utf8')));
}

export function standingRows(json: unknown): Standing[] {
  const rows = schema.parse(json);
  const seen = new Set<string>();
  for (const { lot } of rows) {
    if (seen.has(lot)) throw new Error(`${STANDING_PATH}: ${lot} is there twice`);
    seen.add(lot);
  }
  return rows;
}
