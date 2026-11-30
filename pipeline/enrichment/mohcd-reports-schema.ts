/**
 * Schema of `pipeline/enrichment/mohcd-reports.json`: MOHCD's reports transcribed, each row
 * naming its report and page. Pipeline only (zod).
 */
import { z } from 'zod';
import { BuildError } from '../lib/build-error';
import { awardedBondWithoutDay, isProgrammeId } from '../lib/affordable-records/programmes';
import { REPORT_STATUSES } from '../lib/affordable-records/report-statuses';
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
/**
 * How a loan is known to contain another: a statement on the page, an exact sum on the page, the
 * loan's evaluation, or one of R1's two rules. `rolledInRule`: a final gap contains the record's
 * predevelopment loan, rolled into it when it closes, unless its own report prints that loan as a
 * line beside it (an inference, tier 2). `tableTotalRule`: an additional gap in the table of
 * approvals is the new total and contains the final gap before it.
 */
export type IncludesKnown =
  'statement' | 'exactSum' | 'evaluation' | 'rolledInRule' | 'tableTotalRule';
/** A loan of the record that a loan's amount contains directly, with how that is known. */
export interface IncludedLoan {
  kind: LoanKind;
  known: IncludesKnown;
  /**
   * The line it means, by its amount as printed, where the record's reports print two lines of the
   * kind; absent where the mark means every kept line of the kind.
   */
  dollars?: number;
  /**
   * The pages an exact sum rests on, to the dollar, where its parts are on more than one page or
   * in different reports.
   */
  pages?: { report: string; page: number }[];
}
export interface TranscribedLoan {
  kind: LoanKind;
  /**
   * Where reports print one approval under two kinds, the kind this page prints, beside `kind`, the
   * kind another page bears out; absent where the page prints `kind`.
   */
  printedKind?: LoanKind;
  /**
   * The approval date the page prints for this line; null where it prints none. A committed line of
   * the five kinds is entered dated or not; the build gives an undated one its day (R1).
   */
  approved: IsoDate | null;
  /** The amount as printed: in the table of approvals, the City's total at that approval. */
  dollars: number;
  printed: string;
  /** The loans this loan's amount contains directly (never what those contain); [] for none. */
  includes: IncludedLoan[];
}
/**
 * An amount the table of approvals prints with no kind. The build types it by another report's
 * typing of the same approval, else by the table's order, else leaves it out (R1).
 */
export interface UntypedAmount {
  approved: IsoDate;
  /** The amount as printed: the City's total at that approval. */
  dollars: number;
  /** Dollars per home as printed; null where the table prints none. */
  perHome: number | null;
  /** Its column counted back from the table's latest amount: 1 just before it, 2 before that. */
  column: 1 | 2;
  /** The kind the table prints for its latest amount. */
  latest: LoanKind;
  printed: string;
  /** The loans this amount contains directly, as for a loan; [] for none. */
  includes: IncludedLoan[];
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
  /**
   * The State's own list for the round, where the report prints no round or the notice's year in
   * place of the award's: the round and year entered are the list's, and `outcome` the list's
   * where it gives one. The year entered is this day's.
   */
  roundSource?: {
    file: string;
    page: number;
    day: IsoDate;
    outcome?: 'awarded' | 'notAwarded';
  };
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
  /** The City's total for the project as the report prints it; absent where it prints none. */
  cityTotal?: number | null;
  /** Amounts the table of approvals prints with no kind; absent where it prints none. */
  untyped?: UntypedAmount[];
  spent: number | null;
  applications: TranscribedApplication[];
  bondStatus: string | null;
  constructionStart: IsoDate | null;
  /**
   * Applications the report prints that no round's list bears out (a project's plans), each by its
   * printed text: no application, named in the build report; absent where none.
   */
  planned?: string[];
}
export interface NotFound {
  name: string;
  searched: { where: string; url: string; retrieved: IsoDate }[];
}
/**
 * A project the transcription leaves out: no new affordable project (R1). It joins nothing and
 * makes no record, in every report that prints its name. `project` is its name as a report prints
 * it; each printed name of a project is listed on its own.
 */
export type LeftOutProject =
  | {
      project: string;
      /** A rehabilitation or preservation of a standing building. */
      kind: 'rehabilitation';
      /** The project id of the City list row that gives it as one; the build checks it. */
      cityProject: string;
      /** The list that row is on: the pipeline list (absent) or the portfolio list. */
      cityList?: 'pipeline' | 'portfolio';
    }
  | {
      project: string;
      /** A site's infrastructure, with no building. */
      kind: 'infrastructure';
      /** The report and page read. */
      report: string;
      page: number;
    }
  | {
      project: string;
      /** A project neither City list carries, with no award in the State's workbook. */
      kind: 'neitherList';
      /** The report and page read. */
      report: string;
      page: number;
      /** The address searched in both City lists and the workbook; any hit is listed in nearMatch. */
      addressSearched: string;
      /** Each hit of that search, with why it is not this project. */
      nearMatch?: NearMatch[];
    };
/**
 * A row the address search found that is not the project: a City list row (its project id) or a
 * workbook application (its number), its homes, and what shows it is another.
 */
export interface NearMatch {
  source: 'pipeline' | 'portfolio' | 'workbook';
  id: string;
  homes: number;
  why: string;
}
export type LeftOutKind = LeftOutProject['kind'];
export interface MohcdReportsFile {
  schema: 1;
  reports: MohcdReport[];
  entries: MohcdReportEntry[];
  notFound: NotFound[];
  /** The projects left out by name; absent where none is. */
  leftOut?: LeftOutProject[];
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
const included = z.strictObject({
  kind: loanKind,
  known: z.enum(['statement', 'exactSum', 'evaluation', 'rolledInRule', 'tableTotalRule']),
  dollars: z.number().int('dollars are not whole').nonnegative().optional(),
  pages: z
    .array(z.strictObject({ report: text, page: z.number().int().min(1) }))
    .min(1)
    .optional()
});
const loan = z.strictObject({
  kind: loanKind,
  printedKind: loanKind.optional(),
  approved: isoDate.nullable(),
  dollars: z.number().nonnegative(),
  printed: text,
  includes: z.array(included).default([])
});
const untypedAmount = z.strictObject({
  approved: isoDate,
  dollars: z.number().int('dollars are not whole').nonnegative(),
  perHome: z.number().nonnegative().nullable(),
  column: z.union([z.literal(1), z.literal(2)]),
  latest: loanKind,
  printed: text,
  includes: z.array(included).default([])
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
  printed: text,
  roundSource: z
    .strictObject({
      file: text,
      page: z.number().int().min(1),
      day: isoDate,
      outcome: z.enum(['awarded', 'notAwarded']).optional()
    })
    .optional()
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
  cityTotal: z.number().int('cityTotal is not whole').nonnegative().nullable().optional(),
  untyped: z.array(untypedAmount).optional(),
  spent: z.number().nonnegative().nullable(),
  applications: z.array(application),
  bondStatus: z.string().nullable(),
  constructionStart: isoDate.nullable(),
  planned: z.array(text).optional()
});
const leftOutProject = z.discriminatedUnion('kind', [
  z.strictObject({
    project: text,
    kind: z.literal('rehabilitation'),
    cityProject: text,
    cityList: z.enum(['pipeline', 'portfolio']).optional()
  }),
  z.strictObject({
    project: text,
    kind: z.literal('infrastructure'),
    report: text,
    page: z.number().int().min(1)
  }),
  z.strictObject({
    project: text,
    kind: z.literal('neitherList'),
    report: text,
    page: z.number().int().min(1),
    addressSearched: text,
    nearMatch: z
      .array(
        z.strictObject({
          source: z.enum(['pipeline', 'portfolio', 'workbook']),
          id: text,
          homes: z.number().int().nonnegative(),
          why: text
        })
      )
      .optional()
  })
]);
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
    notFound: z.array(notFoundSchema),
    leftOut: z.array(leftOutProject).optional()
  })
  .superRefine((f, ctx) => {
    const ids = new Set(f.reports.map((r) => r.id));
    // A rehabilitation entry: under a Rehabilitation or Preservation heading, or listed in leftOut
    // as one. It needs no award day (R1).
    const listedRehab = new Set(
      (f.leftOut ?? []).filter((l) => l.kind === 'rehabilitation').map((l) => l.project.trim())
    );
    const rehabilitation = (e: { status: string; project: string }): boolean =>
      REPORT_STATUSES[e.status]?.heading === true || listedRehab.has(e.project.trim());
    const listed = new Set<string>();
    (f.leftOut ?? []).forEach((l, i) => {
      const name = l.project.trim();
      if (listed.has(name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['leftOut', i, 'project'],
          message: `'${l.project}' is listed twice`
        });
      }
      listed.add(name);
      if (l.kind !== 'rehabilitation' && !ids.has(l.report)) {
        ctx.addIssue({
          code: 'custom',
          path: ['leftOut', i, 'report'],
          message: `report ${l.report} is not listed in reports`
        });
      }
    });
    f.entries.forEach((e, i) => {
      if (!ids.has(e.report)) {
        ctx.addIssue({
          code: 'custom',
          path: ['entries', i, 'report'],
          message: `report ${e.report} is not listed in reports`
        });
      }
      const checkPages = (marks: IncludedLoan[], at: (string | number)[]) =>
        marks.forEach((m, k) =>
          (m.pages ?? []).forEach((pg, n) => {
            if (!ids.has(pg.report)) {
              ctx.addIssue({
                code: 'custom',
                path: [...at, 'includes', k, 'pages', n, 'report'],
                message: `report ${pg.report} is not listed in reports`
              });
            }
          })
        );
      e.loans.forEach((l, j) => checkPages(l.includes, ['entries', i, 'loans', j]));
      (e.untyped ?? []).forEach((u, j) => checkPages(u.includes, ['entries', i, 'untyped', j]));
      e.loans.forEach((l, j) => {
        if (l.printedKind === l.kind) {
          ctx.addIssue({
            code: 'custom',
            path: ['entries', i, 'loans', j, 'printedKind'],
            message: `printedKind is the kind entered (report ${e.report}, page ${e.page})`
          });
        }
        if (!Number.isInteger(l.dollars)) {
          ctx.addIssue({
            code: 'custom',
            path: ['entries', i, 'loans', j, 'dollars'],
            message: `dollars are not whole (report ${e.report}, page ${e.page})`
          });
        }
      });
      e.applications.forEach((a, j) => {
        if (a.roundSource && Number(a.roundSource.day.slice(0, 4)) !== a.year) {
          ctx.addIssue({
            code: 'custom',
            path: ['entries', i, 'applications', j, 'year'],
            message: `year ${a.year} is not the year of its list's day ${a.roundSource.day} (report ${e.report}, page ${e.page})`
          });
        }
        if (a.dollars !== null && !Number.isInteger(a.dollars)) {
          ctx.addIssue({
            code: 'custom',
            path: ['entries', i, 'applications', j, 'dollars'],
            message: `dollars are not whole (report ${e.report}, page ${e.page})`
          });
        }
        if (awardedBondWithoutDay(a, e.stage, rehabilitation(e))) {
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
