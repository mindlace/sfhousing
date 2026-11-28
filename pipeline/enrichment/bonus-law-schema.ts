/**
 * Schema of `pipeline/enrichment/bonus-law.json` (bonus-fit spec, the room and the Local Program):
 * the Controller's base and State Density Bonus prototypes (2026 review, page 11), the state
 * statute's density bonus for an all-affordable project (with, optionally, its near-transit rule:
 * no density cap and added stories within half a mile of a major transit stop, the statute's
 * definition of that stop and the bus service interval in minutes), and the Local Program's rule on the State
 * Density Bonus. The statute and the ordinance blocks are absent when they were not read at the
 * source. Pipeline only (zod).
 */
import { z } from 'zod';
import type { PrototypeId } from '../../src/lib/sim/finance/prototypes';
import { CalibrationError } from '../lib/fzp-cal/types';
import type { IsoDate } from './schema';

export interface StoriesHomes {
  stories: number;
  homes: number;
}

export interface BonusLawFile {
  schema: 1;
  controller: {
    label: string;
    url: string;
    page: number;
    retrieved: IsoDate;
    prototypes: Record<PrototypeId, { base: StoriesHomes; bonus: StoriesHomes }>;
  };
  /** absent: the statute was not read at the source */
  statute?: {
    section: string;
    effective: IsoDate;
    url: string;
    retrieved: IsoDate;
    quote: string;
    allAffordableShare: number;
    /** the four near-transit fields: all present or none */
    nearTransitRules?: { section: string; quote: string }[];
    nearTransitStories?: number;
    majorTransitStop?: { section: string; url: string; retrieved: IsoDate; quote: string }[];
    majorStopBusIntervalMinutes?: number;
  };
  /** absent: the ordinance was not read at the source */
  localProgram?: {
    section: string;
    url: string;
    retrieved: IsoDate;
    quote: string;
    finding: 'bars' | 'alternatives' | 'both';
  };
}

const PROTOTYPE_IDS = ['A', 'B', 'C', 'D', 'E'] as const satisfies readonly PrototypeId[];
/** A bonus adds at most four times the base homes. */
const MOST_ROOM = 4;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'a YYYY-MM-DD date');
const text = z.string().trim().min(1);

const storiesHomes = z.strictObject({
  stories: z.number().int().positive(),
  homes: z.number().int().positive()
});

const prototypeRow = z.strictObject({ base: storiesHomes, bonus: storiesHomes });

const prototypes = z
  .strictObject(Object.fromEntries(PROTOTYPE_IDS.map((id) => [id, prototypeRow])))
  .superRefine((rows, ctx) => {
    for (const id of PROTOTYPE_IDS) {
      const { base, bonus } = rows[id];
      if (bonus.homes < base.homes)
        ctx.addIssue({
          code: 'custom',
          path: [id, 'bonus', 'homes'],
          message: `${id}: bonus homes ${bonus.homes} below base homes ${base.homes}`
        });
      if (bonus.homes > (1 + MOST_ROOM) * base.homes)
        ctx.addIssue({
          code: 'custom',
          path: [id, 'bonus', 'homes'],
          message: `${id}: bonus homes ${bonus.homes} above ${1 + MOST_ROOM} times base homes`
        });
      if (bonus.stories < base.stories)
        ctx.addIssue({
          code: 'custom',
          path: [id, 'bonus', 'stories'],
          message: `${id}: bonus stories ${bonus.stories} below base stories ${base.stories}`
        });
    }
  });

const rule = z.strictObject({ section: text, quote: text });

const definition = z.strictObject({ section: text, url: z.url(), retrieved: isoDate, quote: text });

const bonusLawFile = z.strictObject({
  schema: z.literal(1),
  controller: z.strictObject({
    label: text,
    url: z.url(),
    page: z.number().int().positive(),
    retrieved: isoDate,
    prototypes
  }),
  statute: z
    .strictObject({
      section: text,
      effective: isoDate,
      url: z.url(),
      retrieved: isoDate,
      quote: text,
      allAffordableShare: z.number().gt(0).lte(MOST_ROOM),
      nearTransitRules: z.array(rule).length(2).optional(),
      nearTransitStories: z.number().int().positive().optional(),
      majorTransitStop: z.array(definition).length(4).optional(),
      majorStopBusIntervalMinutes: z.number().gt(0).optional()
    })
    .superRefine((block, ctx) => {
      const keys = [
        'nearTransitRules',
        'nearTransitStories',
        'majorTransitStop',
        'majorStopBusIntervalMinutes'
      ] as const;
      if (keys.every((k) => block[k] === undefined) || keys.every((k) => block[k] !== undefined))
        return;
      for (const k of keys)
        if (block[k] === undefined)
          ctx.addIssue({
            code: 'custom',
            path: [k],
            message: `${k} missing: the near-transit fields are all present or none`
          });
    })
    .optional(),
  localProgram: z
    .strictObject({
      section: text,
      url: z.url(),
      retrieved: isoDate,
      quote: text,
      finding: z.enum(['bars', 'alternatives', 'both'])
    })
    .optional()
});

/** Strict objects (no extra keys). Throws CalibrationError(`bonus-law: ${zod message}`). */
export function parseBonusLaw(json: unknown): BonusLawFile {
  const r = bonusLawFile.safeParse(json);
  if (!r.success) throw new CalibrationError(`bonus-law: ${r.error.message}`);
  return r.data as BonusLawFile;
}
