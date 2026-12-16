import { z } from 'zod';
import type { When } from '../lib/claim';

/** What the ground shows; 'overgrown' is overgrown or untouched. */
export const GROUND = [
  'old-building',
  'overgrown',
  'bare',
  'structure-unfinished',
  'finished-building',
  'cannot-tell'
] as const;
export const WORK = ['seen', 'not-seen', 'cannot-tell'] as const;
/** The image sources; same-day readings are ordered by the imagery table's sourceOrder. */
export const IMAGE_SOURCES = ['naip', 'sentinel-2', 'google-earth', 'street-view'] as const;
export const READER_ROLES = ['first', 'second', 'earth', 'person'] as const;
export const LIST_GROUPS = ['stall-rule', 'named', 'partner', 'finished-sample'] as const;

export type Ground = (typeof GROUND)[number];
export type Work = (typeof WORK)[number];
export type ImageSource = (typeof IMAGE_SOURCES)[number];
export type ReaderRole = (typeof READER_ROLES)[number];
export type ListGroup = (typeof LIST_GROUPS)[number];

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** A day the calendar has: 2020-02-30 is refused. */
const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (d) => {
      const [year, month, date] = d.split('-').map(Number);
      const made = new Date(Date.UTC(year, month - 1, date));
      return made.getUTCMonth() === month - 1 && made.getUTCDate() === date;
    },
    { message: 'not a day of the calendar' }
  );
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const https = z.string().regex(/^https:\/\//);
const names = z.array(z.string().min(1));

/** The fields that say when; exactly one is given. */
const whenFields = {
  day: day.optional(),
  month: month.optional(),
  year: z.number().int().optional()
};
const exactlyOneWhen = (v: { day?: string; month?: string; year?: number }): boolean =>
  [v.day, v.month, v.year].filter((x) => x !== undefined).length === 1;
const ONE_WHEN = 'give exactly one of day, month and year';

export const imageReadingSchema = z
  .strictObject({
    source: z.enum(IMAGE_SOURCES),
    image: z.string().min(1),
    ...whenFields,
    link: https,
    ground: z.enum(GROUND),
    work: z.enum(WORK),
    /** Permit numbers the reading is about, at least one; null is the whole site. */
    buildings: names.min(1).nullable(),
    readBy: z.enum(['model', 'person']),
    role: z.enum(READER_ROLES),
    read: day,
    note: z.string().max(200)
  })
  .superRefine((r, ctx) => {
    if (!exactlyOneWhen(r)) ctx.addIssue({ code: 'custom', message: ONE_WHEN });
    if (r.source === 'sentinel-2' && r.work === 'seen') {
      ctx.addIssue({ code: 'custom', message: 'a satellite pass never says work is seen' });
    }
  });

export const imagerySiteSchema = z
  .strictObject({
    site: z.string().min(1),
    name: z.string().min(1),
    lots: z.array(z.string().min(1)).min(1),
    /** Permit numbers of the site's buildings. */
    buildings: names,
    groups: z.array(z.enum(LIST_GROUPS)),
    control: z.array(z.strictObject({ lat: z.number(), lon: z.number() })).optional(),
    /**
     * Buildings of the site that stand on another parcel of the lot their permit was filed on:
     * the site's images are not held to them (ruling R52).
     */
    elsewhere: z
      .array(
        z.strictObject({
          building: z.string().min(1),
          why: z.string().regex(/\S/, { message: 'say why the building stands elsewhere' })
        })
      )
      .optional(),
    readings: z.array(imageReadingSchema)
  })
  .superRefine((s, ctx) => {
    const smallest = [...s.lots].sort(cmp)[0];
    if (s.site !== smallest) {
      ctx.addIssue({
        code: 'custom',
        message: `site ${s.site} is not its smallest lot ${smallest}`
      });
    }
    const held = new Set(s.buildings);
    for (const r of s.readings)
      for (const b of r.buildings ?? [])
        if (!held.has(b)) {
          ctx.addIssue({ code: 'custom', message: `the site holds no building ${b}` });
        }
    for (const e of s.elsewhere ?? [])
      if (!held.has(e.building)) {
        ctx.addIssue({
          code: 'custom',
          message: `the site holds no building ${e.building} it says stands elsewhere`
        });
      }
  });

const verdictSchema = z
  .strictObject({
    /** As the partner's page wrote it. */
    project: z.string().min(1),
    verdict: z.enum(['dead', 'complete', 'unknown']),
    checked: day,
    note: z.string(),
    restsOn: z.enum(['listing', 'images', 'not-stated']),
    /** The history's thing: 'permit:<number>' or 'case:<case>'. */
    thing: z.string().regex(/^(permit|case):.+/),
    /** The thing's today's lots, and its lot ids that match none, as the history holds them. */
    lots: names,
    unmatchedLots: names
  })
  .refine((c) => c.lots.length + c.unmatchedLots.length > 0, { message: 'a verdict needs a lot' });

export const partnerChecksSchema = z.strictObject({
  exported: day,
  page: z.string().min(1),
  checks: z.array(verdictSchema)
});

const documentEntry = z
  .strictObject({
    site: z.string().min(1),
    lots: z.array(z.string().min(1)).min(1),
    buildings: names.nullable(),
    stated: z.enum(['ground-broken', 'paused', 'resumed']),
    ...whenFields,
    address: z.string().min(1),
    document: z.strictObject({
      title: z.string().min(1),
      url: https,
      dated: day,
      page: z.number().int().positive().optional()
    }),
    quote: z.string().min(1),
    checked: z.strictObject({ by: z.enum(['person', 'second-reader']), day }).nullable()
  })
  .refine(exactlyOneWhen, { message: ONE_WHEN });

export const siteDocumentsSchema = z.strictObject({
  keyed: day,
  entries: z.array(documentEntry),
  searches: z.array(
    z.strictObject({
      site: z.string().min(1),
      searched: day,
      for: z.string().min(1),
      found: z.literal('nothing'),
      note: z.string().optional()
    })
  )
});

export type ImageReading = z.infer<typeof imageReadingSchema>;
export type ImagerySite = z.infer<typeof imagerySiteSchema>;
export type PartnerCheck = z.infer<typeof verdictSchema>;
export type SiteDocument = z.infer<typeof documentEntry>;
export type DocumentSearch = z.infer<typeof siteDocumentsSchema>['searches'][number];

/** The site's buildings but those it says stand elsewhere. */
export function buildingsHere(site: Pick<ImagerySite, 'buildings' | 'elsewhere'>): string[] {
  const away = new Set((site.elsewhere ?? []).map((e) => e.building));
  return site.buildings.filter((b) => !away.has(b));
}

/**
 * A day is a day; a month is kept as its year with the month in rawWhen; a year is a year. No
 * day is made from a month.
 */
export function readingWhen(r: { day?: string; month?: string; year?: number }): {
  when: When;
  rawWhen: string;
} {
  if (r.day !== undefined) return { when: { day: r.day }, rawWhen: r.day };
  if (r.month !== undefined)
    return { when: { year: Number(r.month.slice(0, 4)) }, rawWhen: r.month };
  if (r.year !== undefined) return { when: { year: r.year }, rawWhen: String(r.year) };
  throw new Error('a reading has no day, month or year');
}
