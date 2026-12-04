/**
 * Schema of `pipeline/enrichment/staff-reports.json`: the State's staff reports transcribed,
 * sources tables as printed. Pipeline only (zod).
 */
import { z } from 'zod';
import { BuildError } from '../lib/build-error';
import {
  isoDate,
  issueList,
  notFoundSchema,
  type IsoDate,
  type NotFound
} from './mohcd-reports-schema';

export interface StaffSource {
  name: string;
  dollars: number;
  note: string | null;
}
export interface StaffReportEntry {
  application: string;
  meeting: IsoDate;
  project: string;
  address: string | null;
  homes: number | null;
  credit: '4%' | '9%';
  round: number | null;
  roundPrinted: string;
  file: string;
  url: string;
  retrieved: IsoDate;
  page: number;
  construction: StaffSource[];
  permanent: StaffSource[];
  /**
   * Where a 4% entry's bond round is printed: CDLAC's final list of awards for the round, the page
   * that lists the application, and the round's award day. The round id's year is this day's.
   */
  roundSource: { file: string; page: number; day: IsoDate } | null;
  /**
   * A document showing the City paying the project's debt (a lease or other payment that covers
   * its loan): the staff report, or a City document held where the staff report is silent.
   */
  cityLease: { file: string; page: number; printed: string } | null;
}
export interface StaffReportsFile {
  schema: 1;
  entries: StaffReportEntry[];
  notFound: NotFound[];
}

/** Names counted as City capital, each with the report it was first seen in. */
export const CITY_CAPITAL_NAMES: readonly { name: string; firstSeen: string }[] = [
  { name: 'MOHCD', firstSeen: 'CA-18-602' },
  { name: 'OCII', firstSeen: 'CA-18-662' },
  { name: 'City of SF', firstSeen: 'CA-19-555' },
  { name: 'City & County of San Francisco', firstSeen: 'CA-24-535' },
  { name: "SF Mayor's Office", firstSeen: 'CA-20-709' },
  { name: 'SFOCII', firstSeen: 'CA-22-540' },
  { name: 'San Francisco-NPLH', firstSeen: 'CA-22-574' }
];

/** Case, '&' as 'and', 'SF' as 'San Francisco', punctuation and whitespace collapsed. */
function normalise(text: string): string {
  return (
    ' ' +
    text
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/\bs\.?\s?f\.?(?![a-z0-9])/g, ' san francisco ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim() +
    ' '
  );
}

const normalisedNames = CITY_CAPITAL_NAMES.map(({ name }) => normalise(name));

/**
 * True when a listed City-capital name, normalised, is a whole run of words of the source's name
 * or note, normalised. Only the listed names count; a new spelling of one matches through
 * normalisation, a new name is added to the list with its report.
 */
export function isCityCapital(source: StaffSource): boolean {
  const text = `${normalise(source.name)}${normalise(source.note ?? '')}`;
  return normalisedNames.some((n) => text.includes(n));
}

const source = z.strictObject({
  name: z.string().min(1),
  dollars: z.number().nonnegative(),
  note: z.string().nullable()
});
const entry = z.strictObject({
  application: z.string().min(1),
  meeting: isoDate,
  project: z.string().min(1),
  address: z.string().nullable(),
  homes: z.number().int().nullable(),
  credit: z.enum(['4%', '9%']),
  round: z.number().int().nullable(),
  roundPrinted: z.string(),
  file: z.string().min(1),
  url: z.string().min(1),
  retrieved: isoDate,
  page: z.number().int().min(1),
  construction: z.array(source),
  permanent: z.array(source),
  roundSource: z
    .strictObject({ file: z.string().min(1), page: z.number().int().min(1), day: isoDate })
    .nullable(),
  cityLease: z
    .strictObject({
      file: z.string().min(1),
      page: z.number().int().min(1),
      printed: z.string().min(1)
    })
    .nullable()
});

export const StaffReportsFileSchema = z
  .strictObject({
    schema: z.literal(1),
    entries: z.array(entry),
    notFound: z.array(notFoundSchema)
  })
  .superRefine((f, ctx) => {
    f.entries.forEach((e, i) => {
      const where = `${e.application}, page ${e.page}`;
      (['construction', 'permanent'] as const).forEach((table) => {
        e[table].forEach((s, j) => {
          if (!Number.isInteger(s.dollars)) {
            ctx.addIssue({
              code: 'custom',
              path: ['entries', i, table, j, 'dollars'],
              message: `dollars are not whole (${where})`
            });
          }
        });
      });
      if (e.credit === '4%' && e.round !== null && e.roundSource === null) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', i, 'roundSource'],
          message: `a 4% entry with a round needs the list that prints it (${where})`
        });
      }
      if (e.credit === '4%' && e.round === null && Number(e.meeting.slice(0, 4)) >= 2021) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', i, 'round'],
          message: `a 4% entry from 2021 on needs a round number (${where})`
        });
      }
    });
  });

export function parseStaffReports(json: unknown, path: string): StaffReportsFile {
  const r = StaffReportsFileSchema.safeParse(json);
  if (r.success) return r.data as StaffReportsFile;
  throw new BuildError(issueList(r.error, path));
}
