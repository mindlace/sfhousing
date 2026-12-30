import { z } from 'zod';
import { measureOf } from '../lib/catalogue';
import type { RowRef, SourceClaim } from '../lib/claim';
import { permitNumberOf, sourceClaim } from '../lib/claim';
import type { DayRead } from '../lib/days';
import type { ReaderEntry, ReadInput, ReadResult } from '../lib/reader';
import { areaFigure } from '../lib/uses';
import { load } from './hand';

/**
 * Three City documents, each read from its pages into a file (reference/briefs/office-lists.md):
 * the list of the yearly office limit, the inventory of offices lost, and the Downtown Plan
 * report's tables of finished buildings. The first two make claims; the third is a check only.
 */

export const OFFICE_ALLOCATIONS_PATH = 'reference/hand/office-allocations.json';
export const OFFICES_LOST_PATH = 'reference/hand/offices-lost.json';
export const DOWNTOWN_PLAN_PATH = 'reference/known/downtown-plan-2009.json';

export interface PrintedTotal {
  name: string;
  page: number;
  printed: number;
  /** Present only when the document's own rows do not give the printed number. */
  disagrees?: { rows: number; why: string };
}

const CAPS = ['small', 'large', 'central-soma-reserve', 'housing-balance-reserve'] as const;
const ENTRIES = [
  'approved',
  'revoked',
  'moved-to-large',
  'deduction',
  'counted-elsewhere'
] as const;

export interface AllocationRow {
  /** 'large-2012-2013-3': the cap, the period and the row's place in it. */
  id: string;
  page: number;
  cap: (typeof CAPS)[number];
  /** '2012-2013', from 17 October to 16 October. */
  period: string;
  address: string;
  /** The case as the evidence holds it; null when it holds none for the project. */
  caseId: string | null;
  printedCase: string;
  /** As printed; below zero for space given back. */
  squareFeet: number;
  /**
   * 'moved-to-large': a small approval given back because the project took a large one, with no
   * change of use. 'deduction': a
   * tenth of a reserve approval, taken from the large cap later. 'counted-elsewhere': a row
   * printed at 0, whose space another row holds or the limit does not count.
   */
  entry: (typeof ENTRIES)[number];
  comment: string | null;
  /** The day, and the claim or the printed words it comes from. */
  day: { day: string; from: string } | null;
}

export interface AllocationYear {
  cap: 'small' | 'large';
  period: string;
  page: number;
  carried: number;
  limit: number;
  modification: number;
  adjusted: number;
  allocated: number;
}

export interface AllocationStatus {
  page: number;
  /** The period the row is printed under, which is not always the one its cap's table gives. */
  period: string;
  caseId: string | null;
  printedCase: string;
  address: string;
  apn: string;
  squareFeet: number | null;
  motion: string | null;
  status: 'complete' | 'approved' | 'under-construction' | 'does-not-count';
  completed: number[];
  /** Every building permit the comment names. */
  permits: string[];
  comment: string | null;
}

export interface OfficeAllocations {
  /** `updated`: the day the document says it was last updated. */
  document: { source: string; sha256: string; updated: string };
  rows: AllocationRow[];
  years: AllocationYear[];
  statuses: AllocationStatus[];
  totals: PrintedTotal[];
  /** What the document says each cap has left. */
  closing: { small: number; large: number };
}

export interface OfficeLostRow {
  page: number;
  address: string;
  /** Block and lots as printed: '0814/251-671'. */
  lots: string;
  how: 'conversion' | 'demolition' | 'conversion-and-demolition';
  permits: string[];
  /** One of the two; the last day when the row prints several. */
  day?: string;
  year?: number;
  /** Permit -> its own day, for the permits the evidence completes on a day printed, or, of several
   *  days, those with one beside them. The others have none. Absent when the row's one day is the
   *  completion of none of its permits, or it has one permit: the day is then the row's. */
  permitDays?: Record<string, string>;
  /** The document the size comes from, as printed. */
  basis: string;
  squareFeet: number;
}

export interface OfficesLost {
  document: { source: string; sha256: string; dated: string };
  rows: OfficeLostRow[];
  totals: PrintedTotal[];
}

interface PlanRow {
  /** The page of the PDF, six after the number printed on it. */
  page: number;
  address: string;
  zoning: string;
  year: number;
}
export interface DowntownPlan {
  document: { source: string; sha256: string };
  /** Table 1. */
  offices: (PlanRow & { project: string; squareFeet: number })[];
  /** Table 2; `redevelopment`: in a project area of the Redevelopment Agency. */
  shops: (PlanRow & { squareFeet: number; redevelopment: boolean })[];
  /** Table 3; two hotels are printed with no size. */
  hotels: (PlanRow & {
    rooms: number;
    squareFeet: number | null;
    type: string;
    redevelopment: boolean;
  })[];
  /** Table 4. */
  conversions: (PlanRow & { homes: number; formerUse: string })[];
  totals: PrintedTotal[];
}

const text = z.string().min(1);
const page = z.number().int().positive();
const whole = z.number().int();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const totals = z.array(
  z.strictObject({
    name: text,
    page,
    printed: whole,
    disagrees: z.strictObject({ rows: whole, why: text }).optional()
  })
);
/** Two years, one after the other. */
const period = z.string().superRefine((p, ctx) => {
  const m = /^(\d{4})-(\d{4})$/.exec(p);
  if (!m || Number(m[2]) !== Number(m[1]) + 1) {
    ctx.addIssue({ code: 'custom', message: `${p} is not a period` });
  }
});

const allocationRow: z.ZodType<AllocationRow> = z
  .strictObject({
    id: text,
    page,
    cap: z.enum(CAPS),
    period,
    address: text,
    caseId: text.nullable(),
    printedCase: text,
    squareFeet: whole,
    entry: z.enum(ENTRIES),
    comment: text.nullable(),
    day: z.strictObject({ day, from: text }).nullable()
  })
  .superRefine((r, ctx) => {
    if (r.day === null) return;
    const [from, to] = r.period.split('-');
    if (r.day.day < `${from}-10-17` || r.day.day > `${to}-10-16`) {
      ctx.addIssue({ code: 'custom', message: `${r.id}: ${r.day.day} is outside ${r.period}` });
    }
  });

export const officeAllocationsSchema: z.ZodType<OfficeAllocations> = z
  .strictObject({
    document: z.strictObject({ source: text, sha256, updated: day }),
    rows: z.array(allocationRow),
    years: z.array(
      z.strictObject({
        cap: z.enum(['small', 'large']),
        period,
        page,
        carried: whole,
        limit: whole,
        modification: whole,
        adjusted: whole,
        allocated: whole
      })
    ),
    statuses: z.array(
      z.strictObject({
        page,
        period,
        caseId: text.nullable(),
        printedCase: text,
        address: text,
        apn: z.string(),
        squareFeet: whole.nullable(),
        motion: text.nullable(),
        status: z.enum(['complete', 'approved', 'under-construction', 'does-not-count']),
        completed: z.array(whole),
        permits: z.array(z.string().regex(/^\d{12}$/)),
        comment: text.nullable()
      })
    ),
    totals,
    closing: z.strictObject({ small: whole, large: whole })
  })
  .superRefine((a, ctx) => {
    const seen = new Set<string>();
    for (const { id } of a.rows) {
      if (seen.has(id)) ctx.addIssue({ code: 'custom', message: `${id}: twice` });
      seen.add(id);
    }
  });

/** The day a permit of 12 digits was filed, which its number starts with. */
function filingDay(permit: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})\d{4}$/.exec(permit);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** The day or year a row gives a permit: its own, the row's when no permit has its own, or none. */
function lostWhen(r: OfficeLostRow, permit: string): string | null {
  if (r.permitDays) return r.permitDays[permit] ?? null;
  return r.day ?? (r.year === undefined ? null : String(r.year));
}

const officeLostRow: z.ZodType<OfficeLostRow> = z
  .strictObject({
    page,
    address: text,
    lots: text,
    how: z.enum(['conversion', 'demolition', 'conversion-and-demolition']),
    permits: z
      .array(
        z.string().refine((p) => permitNumberOf(p) === p, {
          error: (issue) => `${String(issue.input)} is not a permit number`
        })
      )
      .min(1),
    day: day.optional(),
    year: whole.optional(),
    permitDays: z.record(z.string(), day).optional(),
    basis: text,
    squareFeet: whole.positive()
  })
  .superRefine((r, ctx) => {
    if ((r.day === undefined) === (r.year === undefined)) {
      ctx.addIssue({ code: 'custom', message: `${r.address}: needs one of day and year` });
    }
    // Its size would be neither the space converted nor the space demolished.
    if (r.how === 'conversion-and-demolition' && r.permits.length === 1) {
      ctx.addIssue({ code: 'custom', message: `${r.address}: one permit for both` });
    }
    for (const permit of Object.keys(r.permitDays ?? {})) {
      if (!r.permits.includes(permit)) {
        ctx.addIssue({ code: 'custom', message: `${r.address}: a day for ${permit}, not its own` });
      }
    }
    for (const permit of r.permits) {
      const at = lostWhen(r, permit);
      const filed = filingDay(permit);
      if (at !== null && filed !== null && at < filed.slice(0, at.length)) {
        const message = `${r.address}: ${permit} completed ${at}, before it was filed`;
        ctx.addIssue({ code: 'custom', message });
      }
    }
  });

export const officesLostSchema: z.ZodType<OfficesLost> = z.strictObject({
  document: z.strictObject({ source: text, sha256, dated: day }),
  rows: z.array(officeLostRow),
  totals
});

const planRow = { page, address: text, zoning: text, year: whole };
export const downtownPlanSchema: z.ZodType<DowntownPlan> = z.strictObject({
  document: z.strictObject({ source: text, sha256 }),
  offices: z.array(z.strictObject({ ...planRow, project: text, squareFeet: whole })),
  shops: z.array(z.strictObject({ ...planRow, squareFeet: whole, redevelopment: z.boolean() })),
  hotels: z.array(
    z.strictObject({
      ...planRow,
      rooms: whole,
      squareFeet: whole.nullable(),
      type: text,
      redevelopment: z.boolean()
    })
  ),
  conversions: z.array(z.strictObject({ ...planRow, homes: whole, formerUse: text })),
  totals
});

function readFile<T>(repoRoot: string, path: string, schema: z.ZodType<T>): T {
  return load({ repoRoot, spec: { id: path, path } }, schema).data;
}

/** The list of the yearly office limit; CannotRun when the file cannot be read. */
export function readOfficeAllocations(repoRoot: string): OfficeAllocations {
  return readFile(repoRoot, OFFICE_ALLOCATIONS_PATH, officeAllocationsSchema);
}

/** The offices converted or demolished from 1986 to March 2024. */
export function readOfficesLost(repoRoot: string): OfficesLost {
  return readFile(repoRoot, OFFICES_LOST_PATH, officesLostSchema);
}

/** Tables 1 to 4 of Appendix B of the 25-year Downtown Plan report. */
export function readDowntownPlan(repoRoot: string): DowntownPlan {
  return readFile(repoRoot, DOWNTOWN_PLAN_PATH, downtownPlanSchema);
}

const sum = (rows: readonly { squareFeet: number | null }[]): number =>
  rows.reduce((n, r) => n + (r.squareFeet ?? 0), 0);

/** Holds each printed total to what the rows give; `given` is null for a name it does not know. */
function totalFaults(
  printed: readonly PrintedTotal[],
  given: (name: string) => number | null
): string[] {
  return printed.flatMap((t) => {
    const rows = given(t.name);
    if (rows === null) return [`${t.name}: nothing to hold it to`];
    if (!t.disagrees) {
      return rows === t.printed ? [] : [`${t.name}: rows ${rows}, printed ${t.printed}`];
    }
    if (rows === t.printed) {
      return [`${t.name}: rows meet the printed ${t.printed}, but a difference is stated`];
    }
    return rows === t.disagrees.rows
      ? []
      : [`${t.name}: rows ${rows}, stated as ${t.disagrees.rows}`];
  });
}

/** What the Central SoMa reserve held before its first approval (page 12 of the list). */
const CENTRAL_SOMA_RESERVE = 1_700_000;

/** Every arithmetic fault of a file; [] when each printed total is met or its difference is stated
 *  exactly. */
export function allocationFaults(a: OfficeAllocations): string[] {
  const rowsOf = (cap: string, p?: string) =>
    a.rows.filter((r) => r.cap === cap && (p === undefined || r.period === p));
  const faults: string[] = [];

  for (const cap of ['small', 'large'] as const) {
    let before: AllocationYear | null = null;
    for (const y of a.years.filter((x) => x.cap === cap)) {
      const at = `${cap} ${y.period}`;
      const rows = sum(rowsOf(cap, y.period));
      if (rows !== y.allocated) faults.push(`${at}: rows ${rows}, printed ${y.allocated}`);
      if (before) {
        const left = before.adjusted - before.allocated;
        if (y.period.slice(0, 4) !== before.period.slice(5)) {
          faults.push(`${cap}: ${y.period} follows ${before.period}`);
        } else if (y.carried !== left) {
          faults.push(`${at}: carried ${y.carried}, the year before leaves ${left}`);
        }
      }
      const parts = y.carried + y.limit + y.modification;
      if (parts !== y.adjusted) {
        faults.push(`${at}: carried, limit and modification ${parts}, printed ${y.adjusted}`);
      }
      before = y;
    }
  }

  const held = new Set(a.years.map((y) => `${y.cap} ${y.period}`));
  for (const r of a.rows) {
    const at = `${r.cap} ${r.period}`;
    if ((r.cap === 'small' || r.cap === 'large') && !held.has(at)) {
      faults.push(`${r.id}: no year for ${at}`);
    }
  }

  const available = (cap: string): number | null => {
    if (cap === 'central-soma-reserve') return CENTRAL_SOMA_RESERVE - sum(rowsOf(cap));
    const last = a.years.filter((y) => y.cap === cap).at(-1);
    return last ? last.adjusted - sum(rowsOf(cap, last.period)) : null;
  };
  faults.push(
    ...totalFaults(a.totals, (name) => {
      const [cap, what] = name.split(' ');
      if (!(CAPS as readonly string[]).includes(cap)) return null;
      if (what === 'allocated') return sum(rowsOf(cap));
      if (what === 'available') return available(cap);
      return /^\d{4}-\d{4}$/.test(what) ? sum(rowsOf(cap, what)) : null;
    })
  );
  for (const cap of ['small', 'large'] as const) {
    const total = a.totals.find((t) => t.name === `${cap} available`);
    if (total && total.printed !== a.closing[cap]) {
      faults.push(`${total.name}: closing ${a.closing[cap]}, printed ${total.printed}`);
    }
  }
  return faults;
}

/** The inventory's total against its rows; [] when it is met. */
export function officesLostFaults(o: OfficesLost): string[] {
  return totalFaults(o.totals, (name) => (name === 'square feet' ? sum(o.rows) : null));
}

const PLAN_TOTAL =
  /^(offices|shops|hotels|conversions)( in C-3)?(?: (\d{4})-(\d{4}))? (square feet|buildings|rooms|homes)$/;

/** The report's totals against its tables; [] when each is met or its difference is stated. A
 *  total's name says what it counts: 'offices in C-3 1985-2009 square feet'. */
export function downtownPlanFaults(p: DowntownPlan): string[] {
  return totalFaults(p.totals, (name) => {
    const m = PLAN_TOTAL.exec(name);
    if (!m) return null;
    const [, table, downtown, from, to, what] = m;
    const rows = p[table as 'offices' | 'shops' | 'hotels' | 'conversions'].filter(
      (r) =>
        (!downtown || r.zoning.startsWith('C-3')) &&
        (!from || (r.year >= Number(from) && r.year <= Number(to)))
    );
    if (what === 'buildings') return rows.length;
    const field = what === 'square feet' ? 'squareFeet' : what;
    if (rows.length > 0 && !(field in rows[0])) return null;
    return rows.reduce(
      (n, r) => n + ((r as unknown as Record<string, number | null>)[field] ?? 0),
      0
    );
  });
}

const dayRead = (d: string): DayRead => ({ when: { day: d }, rawWhen: d, implausible: null });

/** The motion a comment names, else, for an approval, that of the one status row that is it: of the
 *  case, by its size and period together, whether or not it still counts, else, of those that
 *  count, by its size, else by its period. */
function motionOf(r: AllocationRow, statuses: readonly AllocationStatus[]): string | null {
  const named = /Motions? (?:No\. )?(\d+(?: & \d+)*)/.exec(r.comment ?? '');
  if (named) return named[1];
  if (r.entry !== 'approved') return null;
  const own = statuses.filter((s) => s.caseId === r.caseId);
  const counted = own.filter((s) => s.status !== 'does-not-count');
  const chosen =
    [
      own.filter((s) => s.squareFeet === r.squareFeet && s.period === r.period),
      counted.filter((s) => s.squareFeet === r.squareFeet),
      counted.filter((s) => s.period === r.period)
    ].find((found) => found.length > 0) ?? [];
  const motions = new Set(chosen.map((s) => s.motion));
  return motions.size === 1 ? [...motions][0] : null;
}

async function readAllocations(input: ReadInput): Promise<ReadResult> {
  const { data, sha256: file } = load(input, officeAllocationsSchema);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const skipped: Record<string, number> = {};
  const skip = (reason: string) => (skipped[reason] = (skipped[reason] ?? 0) + 1);

  data.rows.forEach((r, index) => {
    if (r.entry === 'deduction' || r.entry === 'counted-elsewhere') {
      skip(r.entry);
      return;
    }
    if (r.caseId === null) {
      skip('no-case');
      return;
    }
    const event = r.entry === 'approved' ? 'entitled' : 'decided';
    const motion = motionOf(r, data.statuses);
    claims.push(
      sourceClaim({
        row: { source: ctx.source, file, row: index, key: r.id },
        tag: 'allocation',
        about: { type: 'case', id: r.caseId },
        event,
        day: r.day ? dayRead(r.day.day) : null,
        field: 'entry',
        measure: measureOf(ctx.measure, event),
        figures: { officeAllocated: r.squareFeet },
        values: {
          entry: r.entry,
          period: r.period,
          cap: r.cap,
          ...(motion ? { motion } : {}),
          page: String(r.page),
          ...(r.day ? { dayFrom: r.day.from } : {})
        }
      })
    );
  });

  data.statuses.forEach((s, index) => {
    if (s.permits.length === 0) {
      skip('status-without-permits');
      return;
    }
    if (s.caseId === null) {
      skip('no-case');
      return;
    }
    if (s.status === 'does-not-count') {
      skip('status-does-not-count');
      return;
    }
    const row: RowRef = {
      source: ctx.source,
      file,
      row: data.rows.length + index,
      key: `status-${s.caseId}`
    };
    for (const [i, permit] of s.permits.entries()) {
      claims.push(
        sourceClaim({
          row,
          tag: `link:permit:${i}`,
          about: { type: 'case', id: s.caseId },
          event: 'link',
          day: null,
          field: 'comment',
          measure: measureOf(ctx.measure, 'link'),
          values: { page: String(s.page), status: s.status },
          link: { type: 'permit', id: permit }
        })
      );
    }
  });
  return { claims, rows: data.rows.length + data.statuses.length, skipped };
}

function lostDay(r: OfficeLostRow, permit: string): DayRead | null {
  const at = lostWhen(r, permit);
  if (at === null) return null;
  return at.length > 4
    ? dayRead(at)
    : { when: { year: Number(at) }, rawWhen: at, implausible: null };
}

async function readLost(input: ReadInput): Promise<ReadResult> {
  const { data, sha256: file } = load(input, officesLostSchema);
  const { ctx } = input;
  const claims: SourceClaim[] = [];
  const notes: Record<string, number> = {};
  data.rows.forEach((r, index) => {
    const one = r.permits.length === 1;
    if (!one) {
      notes['figure-of-several-permits'] = (notes['figure-of-several-permits'] ?? 0) + 1;
    }
    // The floor was offices before the work: what it became, the list does not say.
    const figure = areaFigure(r.how === 'demolition' ? 'removed' : 'converted-from', 'office');
    const row: RowRef = { source: ctx.source, file, row: index, key: r.address };
    for (const [i, permit] of r.permits.entries()) {
      claims.push(
        sourceClaim({
          row,
          tag: `lost:${i}`,
          about: { type: 'permit', id: permit },
          event: 'completed',
          day: lostDay(r, permit),
          field: 'date',
          measure: measureOf(ctx.measure, 'completed'),
          figures: one ? { [figure]: r.squareFeet } : {},
          values: { how: r.how }
        })
      );
    }
  });
  return { claims, rows: data.rows.length, skipped: {}, notes };
}

export const officeAllocationsReader: ReaderEntry = {
  id: 'hand-office-allocations',
  scopes: false,
  split: 'none',
  read: readAllocations
};
export const officesLostReader: ReaderEntry = {
  id: 'hand-offices-lost',
  scopes: false,
  split: 'none',
  read: readLost
};
