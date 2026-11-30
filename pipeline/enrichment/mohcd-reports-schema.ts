/**
 * Schema of `pipeline/enrichment/mohcd-reports.json`: MOHCD's reports transcribed, each row
 * naming its report and page. Pipeline only (zod).
 */
import { z } from 'zod';
import { BuildError } from '../lib/build-error';
import { awardedBondWithoutDay, isProgrammeId } from '../lib/affordable-records/programmes';
import type { LoanKind } from '../lib/affordable-records/types';

/** 'YYYY-MM-DD'. */
export type IsoDate = string;

export interface MohcdReport {
  id: string;
  title: string;
  period: { from: IsoDate; to: IsoDate };
  /** under the records folder */
  file: string;
  url: string;
  retrieved: IsoDate;
}
export interface TranscribedLoan {
  kind: LoanKind;
  approved: IsoDate;
  dollars: number;
  printed: string;
  /** Earlier loans of the record this loan's amount includes, as a report or loan evaluation says; [] otherwise. */
  includes: LoanKind[];
}
export interface TranscribedApplication {
  programme: string;
  year: number;
  stateRound: number | null;
  roundPrinted: string;
  outcome: 'awarded' | 'notAwarded' | 'unknown';
  dollars: number | null;
  day: IsoDate | null;
  printed: string;
}
export interface MohcdReportEntry {
  report: string;
  page: number;
  project: string;
  address: string | null;
  homes: number | null;
  status: string;
  stage: 'preConstruction' | 'construction' | 'complete';
  procurement: string | null;
  loans: TranscribedLoan[];
  spent: number | null;
  applications: TranscribedApplication[];
  bondStatus: string | null;
  constructionStart: IsoDate | null;
}
export interface NotFound {
  name: string;
  searched: { where: string; url: string; retrieved: IsoDate }[];
}
export interface MohcdReportsFile {
  schema: 1;
  reports: MohcdReport[];
  entries: MohcdReportEntry[];
  notFound: NotFound[];
}

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'not a YYYY-MM-DD date')
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, 'not a real date');
const text = z.string().min(1);

export const notFoundSchema = z.strictObject({
  name: text,
  searched: z
    .array(z.strictObject({ where: text, url: text, retrieved: isoDate }))
    .min(1, 'searched must name where it was looked for')
});

const loanKind = z.enum([
  'acquisition',
  'predevelopment',
  'preliminaryGap',
  'finalGap',
  'additionalGap'
]);
const loan = z.strictObject({
  kind: loanKind,
  approved: isoDate,
  dollars: z.number().nonnegative(),
  printed: text,
  includes: z.array(loanKind).default([])
});
const application = z.strictObject({
  programme: z
    .string()
    .refine(isProgrammeId, 'programme is neither an R2 pool id nor other:<name>'),
  year: z.number().int().nonnegative(),
  stateRound: z.number().int().nullable(),
  roundPrinted: z.string(),
  outcome: z.enum(['awarded', 'notAwarded', 'unknown']),
  dollars: z.number().nonnegative().nullable(),
  day: isoDate.nullable(),
  printed: text
});
const entry = z.strictObject({
  report: text,
  page: z.number().int().min(1),
  project: text,
  address: z.string().nullable(),
  homes: z.number().int().nullable(),
  status: z.string(),
  stage: z.enum(['preConstruction', 'construction', 'complete']),
  procurement: z.string().nullable(),
  loans: z.array(loan),
  spent: z.number().nonnegative().nullable(),
  applications: z.array(application),
  bondStatus: z.string().nullable(),
  constructionStart: isoDate.nullable()
});
const report = z.strictObject({
  id: text,
  title: text,
  period: z.strictObject({ from: isoDate, to: isoDate }),
  file: text,
  url: text,
  retrieved: isoDate
});

export const MohcdReportsFileSchema = z
  .strictObject({
    schema: z.literal(1),
    reports: z.array(report),
    entries: z.array(entry),
    notFound: z.array(notFoundSchema)
  })
  .superRefine((f, ctx) => {
    const ids = new Set(f.reports.map((r) => r.id));
    f.entries.forEach((e, i) => {
      if (!ids.has(e.report)) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', i, 'report'],
          message: `report ${e.report} is not listed in reports`
        });
      }
      e.loans.forEach((l, j) => {
        if (!Number.isInteger(l.dollars)) {
          ctx.addIssue({
            code: 'custom',
            path: ['entries', i, 'loans', j, 'dollars'],
            message: `dollars are not whole (report ${e.report}, page ${e.page})`
          });
        }
      });
      e.applications.forEach((a, j) => {
        if (a.dollars !== null && !Number.isInteger(a.dollars)) {
          ctx.addIssue({
            code: 'custom',
            path: ['entries', i, 'applications', j, 'dollars'],
            message: `dollars are not whole (report ${e.report}, page ${e.page})`
          });
        }
        if (awardedBondWithoutDay(a, e.stage)) {
          ctx.addIssue({
            code: 'custom',
            path: ['entries', i, 'applications', j, 'day'],
            message: `awarded federal-tax-credits application has no day (report ${e.report}, page ${e.page})`
          });
        }
      });
    });
  });

/** Every issue as `<path>: $<zod path>: <message>`, joined; the one format of the three parses. */
export function issueList(error: z.ZodError, path: string): string {
  const issues = error.issues.map((i) => {
    const p = i.path.map((x) => (typeof x === 'number' ? `[${x}]` : `.${String(x)}`)).join('');
    return `$${p}: ${i.message}`;
  });
  return issues.map((m) => `${path}: ${m}`).join('; ');
}

export function parseMohcdReports(json: unknown, path: string): MohcdReportsFile {
  const r = MohcdReportsFileSchema.safeParse(json);
  if (r.success) return r.data as MohcdReportsFile;
  throw new BuildError(issueList(r.error, path));
}
