import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { refuseDuringRun } from '../lib/during-run';

/**
 * What an agent read of the large lots that the first roll calls vacant with no year, or does not
 * hold: whether what stands there now stood on 1 January 2005. Without it their shapes are not
 * taken (floor.ts). It also names lots whose shape is of a later building that no record dates.
 */

export const STANDING_PATH = 'replay/hand/standing-2005.json';

export interface Standing {
  lot: string;
  name: string;
  /** The lot's floor by its shape. */
  squareFeet: number;
  /** Null: not known, or only some of it stood. */
  stood: boolean | null;
  why: string;
  /** An address, or a file of the repository; null when nothing was found. */
  source: string | null;
}

const schema: z.ZodType<Standing[]> = z.array(
  z
    .strictObject({
      lot: z.string().regex(/^\d{4}[A-Z]?\d{3}[A-Z]?$/),
      name: z.string().min(1),
      squareFeet: z.number().int().positive(),
      stood: z.boolean().nullable(),
      why: z.string().min(1),
      source: z.string().min(1).nullable()
    })
    .refine((row) => row.stood === null || row.source !== null, 'an answer needs a source')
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
