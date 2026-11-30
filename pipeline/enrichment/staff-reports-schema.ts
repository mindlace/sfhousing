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
  cityLease: { page: number; printed: string } | null;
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
  { name: 'City of SF', firstSeen: 'CA-23-567' },
  { name: 'City & County of San Francisco', firstSeen: 'CA-24-535' },
  // Spellings of the same City and County; firstSeen is the report of the spelling first seen.
  { name: 'City and County of San Francisco', firstSeen: 'CA-24-535' },
  { name: 'City & County of SF', firstSeen: 'CA-24-535' },
  { name: 'City and County of SF', firstSeen: 'CA-24-535' },
  { name: 'CCSF', firstSeen: 'CA-24-535' }
];

const patterns = CITY_CAPITAL_NAMES.map(({ name }) => {
  const body = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`, 'i');
});

/** True when a City-capital name is a whole token of the source's name or note. */
export function isCityCapital(source: StaffSource): boolean {
  const text = `${source.name}\n${source.note ?? ''}`;
  return patterns.some((p) => p.test(text));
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
  cityLease: z
    .strictObject({ page: z.number().int().min(1), printed: z.string().min(1) })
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
