/**
 * Schema 2 of the hand-transcribed baseline funding `pipeline/enrichment/funding.json`
 * (finance-data spec 4.5; finite-funding spec, the funding file): the Budget and Legislative
 * Analyst's per-home and City-source figures, the state group (dated streams whose money is
 * recomputed from the State's award rows and the law amounts each states, money-limited
 * §sec-design-state), the federal pool's text and yearly level (the mean of the award rows'
 * homes a year; it lapses), a bound on every
 * source (when its money ends, what is left, or why nothing bounds it), and the CDLAC/CTCAC
 * award rows, and the City's roster: its pre-construction 100% affordable developments by type
 * (ruling conductor-17), whose sums the schema computes from the rows. Fixture builds read `pipeline/test/fixtures/mini/enrichment/funding.json`.
 * Pipeline only (zod).
 */
import { z } from 'zod';
import { BuildError } from '../lib/build-error';
import { AFFORDABLE } from '../../src/lib/sim/finance/prototypes';
import type { IsoDate } from './schema';
import { dayExistsEveryYear } from './funding-dates-schema';

export interface Cite {
  label: string;
  url: string;
  page: string;
  retrieved: IsoDate;
  quote?: string;
}

/** One award a state stream's or ended programme's figures rest on (tier 0, the State's list). */
export interface StateAwardRow {
  /** the round as the State names it; for the credit, '2020 state credit awards' */
  round: string;
  year: number;
  /** San Francisco projects; [] exactly when dollars is 0 */
  projects: string[];
  /** dollars counted for San Francisco */
  dollars: number;
  /** the round's statewide dollars; null on a row no share is computed from */
  statewideDollars: number | null;
  /** the projects' assisted homes; null when any project's count is unread */
  homes: number | null;
  /** null exactly when homes is null */
  homesFrom: 'list' | 'ctcac' | null;
  /** given exactly when homesFrom is 'ctcac' */
  ctcacApplications?: string[];
  cite: Cite;
}

/** What ends a source's money: a last day, the dollars left, or why nothing does. */
export type Bound =
  | { kind: 'ends'; on: IsoDate; method: string; tier: 1 | 2 | 3; cite: Cite }
  | { kind: 'remaining'; dollars: number; method: string; tier: 1 | 2 | 3; cite: Cite }
  | { kind: 'none'; reason: string; tier: 1 | 2 | 3; cite: Cite };

/** One run of a dated schedule: the yearly amount paid on each anniversary of from to to. */
export interface ScheduleRun {
  from: IsoDate;
  to: IsoDate;
  dollarsPerYear: number;
}

export interface CitySource {
  id: string;
  label: string;
  kind: 'goBond' | 'cop' | 'generalRevenue' | 'dedicatedTax';
  dollarsPerYear: number;
  debt: { rate: number; termYears: number; cite: Cite } | null;
  note: string;
  cite: Cite;
  bound: Bound;
  /** Dated runs that pay in place of dollarsPerYear, which then weighs the City split only. */
  schedule?: ScheduleRun[];
}

/** A measure's amount priced at San Francisco's share of named award rounds. */
export interface LawPart {
  label: string;
  lawDollars: number;
  /** rounds of the stream's awards whose SF dollars make the share */
  rounds: string[];
  /** the denominator; null: the same rows' statewideDollars summed */
  over: number | null;
  cite: Cite;
}

/** One state programme or measure that pays for building after the dataset date. */
export interface StateStream {
  id: string;
  label: string;
  /** a yearly stream: exactly one of dollarsPerYear and schedule */
  dollarsPerYear?: number;
  /** a scheduled stream; its last run is 0 dollars, a year after its last paying run */
  schedule?: ScheduleRun[];
  /** required on a scheduled stream; allowed on a yearly one; a yearly stream without parts is
   *  its rows' mean over distinct rounds */
  parts?: LawPart[];
  /** at least one row */
  awards: StateAwardRow[];
  tier: number;
  method: string;
  cite: Cite;
  bound: Bound;
}

/** A programme that awarded San Francisco money for building since 2018 and has none left. */
export interface EndedProgramme {
  id: string;
  label: string;
  awards: StateAwardRow[];
  lastAward: IsoDate;
  cite: Cite;
}

export interface StateGroup {
  id: 'state';
  label: string;
  lapse: 'yearly';
  /** the order (tier 4), the lapse (tier 2), the cross-check, the figures left out */
  method: string;
  cites: Cite[];
  streams: StateStream[];
  ended: EndedProgramme[];
  /** Homekey awards that bought existing buildings: the report's cross-check only, no pool,
   *  nothing priced. Absent when no Homekey list can be read. */
  acquisitions?: StateAwardRow[];
}

/** A stream's money recomputed from its rows and law amounts. */
export interface StreamMoney {
  /** unrounded: the sum of parts (lawDollars × SF dollars of its rounds ÷ (over ?? their
   *  statewide dollars)) when the stream has parts; else its rows' dollars ÷ distinct rounds */
  total: number;
  /** yearly: halfUp(total) */
  dollarsPerYear: number | null;
  /** scheduled: halfUp(total ÷ paying runs) */
  runDollars: number | null;
  /** scheduled: the payments of its runs above 0 dollars; 0 for a yearly stream */
  payingRuns: number;
}

export interface FederalSource {
  id: string;
  label: string;
  /** The yearly level: the mean new-construction homes awarded a year times perHome.federal. */
  dollarsPerYear: number;
  /** Money unspent at the next yearly arrival lapses. */
  lapse?: 'yearly';
  tier: number;
  method: string;
  cite: Cite;
  bound: Bound;
}

/** One row of the City's pre-construction affordable pipeline, as the source's table gives it. */
export interface RosterRow {
  /** the table's label, verbatim */
  type: string;
  developments: number;
  homes: number;
  /** true for rehabilitation and preservation of existing housing: left out of the sums */
  rehabilitation: boolean;
}

/** The City's roster: its 100% affordable developments not yet in construction, by type. */
export interface RosterTable {
  /** the day of the count */
  asOf: IsoDate;
  tier: 1;
  method: string;
  cite: Cite;
  /** no total is stored: rosterSums computes it */
  rows: RosterRow[];
}

export interface FundingFile {
  schema: 2;
  /** Exhibit F: average funding per home, tax-credit projects, 2024 */
  perHome: {
    total: number;
    city: number;
    federal: number;
    state: number;
    permanentLoans: number;
    other: number;
    tier: 1;
    cite: Cite;
  };
  /** Exhibit E: local MOHCD multifamily spending by source, FY2024-25 */
  city: {
    /** 'FYyyyy-yy', two consecutive years (July to June) */
    fiscalYear: string;
    total: number;
    tier: 1;
    cite: Cite;
    sources: CitySource[];
  };
  state: StateGroup;
  federal: FederalSource;
  /** awards whose homes give check.observedHomesPerYear */
  awards: {
    years: number[];
    rows: {
      year: number;
      application: string;
      project: string;
      credit: '4%' | '9%';
      newConstruction: boolean;
      homes: number;
      cite: Cite;
    }[];
  };
  /** pool ids of sources that have ended; never reused (empty today) */
  retiredIds: string[];
  /** the City's roster; absent, the line has no cap */
  roster?: RosterTable;
}

/** 31 = F12's 40 less the 9 characters of 'baseline-'. */
export const FUNDING_ID_RE = /^[a-z0-9][a-z0-9-]{0,30}$/;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(s: string): boolean {
  const ms = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === s;
}

function isHttps(s: string): boolean {
  try {
    return new URL(s).protocol === 'https:';
  } catch {
    return false;
  }
}

const FISCAL_YEAR_RE = /^FY(\d{4})-(\d{2})$/;

/** 'FY2024-25' (a July-to-June year) is consecutive: the second year is the first plus one. */
function isFiscalYear(s: string): boolean {
  const m = FISCAL_YEAR_RE.exec(s);
  return m !== null && (Number(m[1]) + 1) % 100 === Number(m[2]);
}

/** The first and last day of a schema-checked fiscal year: 'FY2024-25' → 2024-07-01..2025-06-30. */
export function fiscalYearWindow(fiscalYear: string): [string, string] {
  if (!isFiscalYear(fiscalYear)) throw new BuildError(`not a fiscal year: ${fiscalYear}`);
  const first = Number(fiscalYear.slice(2, 6));
  return [`${first}-07-01`, `${first + 1}-06-30`];
}

const isoDate = z
  .string()
  .regex(ISO_DATE_RE, 'must be YYYY-MM-DD')
  .refine(isRealDate, 'must be a real calendar date');
const text = z.string().min(1);
const dollars = z.number().int().nonnegative();
const year = z.number().int();

const cite = z.strictObject({
  label: text,
  url: z.string().refine(isHttps, 'must be an https URL'),
  page: text,
  retrieved: isoDate,
  quote: text.optional()
});

const BOUND_TIER_MESSAGE =
  "a bound's tier is 1, 2 or 3: an end nobody has read in a source is not written";
const boundTier = z.literal([1, 2, 3], BOUND_TIER_MESSAGE);

const bound = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ends'), on: isoDate, method: text, tier: boundTier, cite }),
  z.strictObject({
    kind: z.literal('remaining'),
    dollars,
    method: text,
    tier: boundTier,
    cite
  }),
  z.strictObject({ kind: z.literal('none'), reason: text, tier: boundTier, cite })
]);

/** The tier of the state and federal texts: 1, 2 or 3. */
const sourceTier = z
  .number()
  .refine((t) => t === 1 || t === 2 || t === 3, 'tier must be 1, 2 or 3');

const source = z.strictObject({
  id: text,
  label: text,
  kind: z.enum(['goBond', 'cop', 'generalRevenue', 'dedicatedTax']),
  dollarsPerYear: dollars,
  debt: z
    .strictObject({ rate: z.number().positive(), termYears: z.number().int().positive(), cite })
    .nullable(),
  note: text,
  cite,
  bound,
  schedule: z
    .array(
      z.strictObject({
        from: isoDate,
        to: isoDate,
        dollarsPerYear: z.number().int().positive()
      })
    )
    .min(1, 'a schedule must have at least one run')
    .optional()
});

/** The same month and day one year after an ISO date. */
function yearAfter(d: string): string {
  return `${Number(d.slice(0, 4)) + 1}${d.slice(4)}`;
}

const CLOSE_MESSAGE =
  'a scheduled stream closes with one run of 0 a year after its last paying run';

/**
 * A schedule's rules beyond each run's own shape; issues at `path` or below. A City source's
 * runs all pay, its bound ends on the last run's to and its dollarsPerYear is the largest run's.
 * With `closingZero` (a state stream, ruling state-streams-10) the last run is the one run of 0,
 * from and to one year after the last paying run's to, and the bound ends on that paying run.
 */
function scheduleIssues(
  s: { schedule?: ScheduleRun[]; bound: Bound; dollarsPerYear?: number },
  path: (string | number)[],
  ctx: z.RefinementCtx,
  opts: { closingZero?: boolean } = {}
): void {
  const runs = s.schedule ?? [];
  runs.forEach((r, j) => {
    if (r.from > r.to) {
      ctx.addIssue({ code: 'custom', path: [...path, j], message: "a run's from is after its to" });
    }
    if (j > 0 && r.from <= runs[j - 1].to) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, j, 'from'],
        message: "runs must be ascending and not overlap: each from after the previous run's to"
      });
    }
    if (!dayExistsEveryYear(Number(r.from.slice(5, 7)), Number(r.from.slice(8, 10)))) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, j, 'from'],
        message: "a run's from must be a day that exists in every year (February at most 28)"
      });
    }
  });
  if (opts.closingZero) {
    const paying = runs.filter((r) => r.dollarsPerYear > 0);
    const lastPaying = paying[paying.length - 1];
    const close = runs[runs.length - 1];
    const closes =
      lastPaying !== undefined &&
      runs.length === paying.length + 1 &&
      close.dollarsPerYear === 0 &&
      close.from === yearAfter(lastPaying.to) &&
      close.to === close.from;
    if (!closes) ctx.addIssue({ code: 'custom', path, message: CLOSE_MESSAGE });
    if (lastPaying !== undefined && (s.bound.kind !== 'ends' || s.bound.on !== lastPaying.to)) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: "a scheduled stream's bound is ends, on its last paying run's to"
      });
    }
    return;
  }
  const last = runs[runs.length - 1];
  if (last !== undefined && (s.bound.kind !== 'ends' || s.bound.on !== last.to)) {
    ctx.addIssue({
      code: 'custom',
      path,
      message: "a scheduled source's bound is ends, on the last run's to"
    });
  }
  if (runs.length > 0 && s.dollarsPerYear !== Math.max(...runs.map((r) => r.dollarsPerYear))) {
    ctx.addIssue({
      code: 'custom',
      path,
      message: "a scheduled source's dollarsPerYear is the largest of its runs'"
    });
  }
}

const award = z.strictObject({
  year,
  application: text,
  project: text,
  credit: z.enum(['4%', '9%']),
  newConstruction: z.boolean(),
  homes: dollars,
  cite
});

const stateAwardRow = z.strictObject({
  round: text,
  year,
  projects: z.array(text),
  dollars,
  statewideDollars: dollars.nullable(),
  homes: dollars.nullable(),
  homesFrom: z.enum(['list', 'ctcac']).nullable(),
  ctcacApplications: z.array(text).min(1).optional(),
  cite
});

const lawPart = z.strictObject({
  label: text,
  lawDollars: z.number().int().positive(),
  rounds: z.array(text).min(1, 'a part names at least one round'),
  over: z.number().int().positive().nullable(),
  cite
});

const stateStream = z.strictObject({
  id: text,
  label: text,
  dollarsPerYear: dollars.optional(),
  schedule: z
    .array(z.strictObject({ from: isoDate, to: isoDate, dollarsPerYear: dollars }))
    .min(2, 'a scheduled stream has a paying run and its closing run of 0')
    .optional(),
  parts: z.array(lawPart).min(1).optional(),
  awards: z.array(stateAwardRow).min(1, 'a stream rests on at least one award row'),
  tier: sourceTier,
  method: text,
  cite,
  bound
});

const endedProgramme = z.strictObject({
  id: text,
  label: text,
  awards: z.array(stateAwardRow).min(1, 'an ended programme lists at least one award row'),
  lastAward: isoDate,
  cite
});

const stateGroup = z.strictObject({
  id: z.literal('state'),
  label: text,
  lapse: z.literal('yearly'),
  method: text,
  cites: z.array(cite),
  streams: z.array(stateStream).min(1, 'the state group lists at least one stream'),
  ended: z.array(endedProgramme),
  acquisitions: z.array(stateAwardRow).optional()
});

const rosterRow = z.strictObject({
  type: text,
  developments: z.number().int().positive(),
  homes: z.number().int().positive(),
  rehabilitation: z.boolean()
});

const rosterTable = z.strictObject({
  asOf: isoDate,
  tier: z.literal(1),
  method: text,
  cite,
  rows: z.array(rosterRow).min(1, 'the roster lists at least one row')
});

/** The roster's homes and developments: the rows that are not rehabilitation, and their count. */
export function rosterSums(t: RosterTable): { homes: number; developments: number; rows: number } {
  const kept = t.rows.filter((r) => !r.rehabilitation);
  return {
    homes: kept.reduce((a, r) => a + r.homes, 0),
    developments: kept.reduce((a, r) => a + r.developments, 0),
    rows: kept.length
  };
}

/** The roster's rules beyond each row's own shape. */
function rosterIssues(t: RosterTable, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  t.rows.forEach((r, i) => {
    if (seen.has(r.type)) {
      ctx.addIssue({
        code: 'custom',
        path: ['roster', 'rows', i, 'type'],
        message: "a roster row's type is unique"
      });
    }
    seen.add(r.type);
  });
  if (t.rows.length > 0 && rosterSums(t).rows === 0) {
    ctx.addIssue({
      code: 'custom',
      path: ['roster', 'rows'],
      message: 'the roster has at least one row that is not rehabilitation'
    });
  }
}

/** Half up, as the federal level rounds. */
const halfUp = (x: number): number => Math.floor(x + 0.5);

/** The payments a run makes: one on each anniversary of from up to to. */
const paymentsOf = (r: ScheduleRun): number =>
  Number(r.to.slice(0, 4)) -
  Number(r.from.slice(0, 4)) +
  (r.to.slice(5) >= r.from.slice(5) ? 1 : 0);

/** A stream's money recomputed from its rows and law amounts (the plan's money rules). */
export function streamMoney(stream: StateStream): StreamMoney {
  let total: number;
  if (stream.parts !== undefined) {
    total = 0;
    for (const p of stream.parts) {
      const rows = stream.awards.filter((r) => p.rounds.includes(r.round));
      const sf = rows.reduce((a, r) => a + r.dollars, 0);
      const over = p.over ?? rows.reduce((a, r) => a + (r.statewideDollars ?? 0), 0);
      total += over > 0 ? p.lawDollars * (sf / over) : 0;
    }
  } else {
    const rounds = new Set(stream.awards.map((r) => r.round)).size;
    total = rounds > 0 ? stream.awards.reduce((a, r) => a + r.dollars, 0) / rounds : 0;
  }
  if (stream.schedule === undefined) {
    return { total, dollarsPerYear: halfUp(total), runDollars: null, payingRuns: 0 };
  }
  const payingRuns = stream.schedule
    .filter((r) => r.dollarsPerYear > 0)
    .reduce((a, r) => a + paymentsOf(r), 0);
  return {
    total,
    dollarsPerYear: null,
    runDollars: payingRuns > 0 ? halfUp(total / payingRuns) : null,
    payingRuns
  };
}

/** Every funding id the file defines: City sources, streams, ended programmes, federal, 'state'. */
export function fundingIdsOf(file: FundingFile): { id: string; path: (string | number)[] }[] {
  return [
    ...file.city.sources.map((s, i) => ({ id: s.id, path: ['city', 'sources', i, 'id'] })),
    ...file.state.streams.map((s, i) => ({ id: s.id, path: ['state', 'streams', i, 'id'] })),
    ...file.state.ended.map((e, i) => ({ id: e.id, path: ['state', 'ended', i, 'id'] })),
    { id: file.federal.id, path: ['federal', 'id'] },
    { id: file.state.id, path: ['state', 'id'] }
  ];
}

/** One award row's own rules; issues at `path`. */
function awardRowIssues(r: StateAwardRow, path: (string | number)[], ctx: z.RefinementCtx): void {
  const issue = (message: string) => ctx.addIssue({ code: 'custom', path, message });
  if (r.projects.length > 0 !== r.dollars > 0) {
    issue('a row names projects exactly when its dollars are above 0');
  }
  if ((r.homes === null) !== (r.homesFrom === null)) {
    issue('homesFrom is null exactly when homes is null');
  }
  if ((r.homesFrom === 'ctcac') !== (r.ctcacApplications !== undefined)) {
    issue('ctcacApplications are given exactly when homesFrom is ctcac');
  }
}

/** The state group's rules beyond each part's own shape. */
function stateGroupIssues(g: StateGroup, ctx: z.RefinementCtx): void {
  const at = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: 'custom', path: ['state', ...path], message });
  g.streams.forEach((s, i) => {
    s.awards.forEach((r, j) => awardRowIssues(r, ['state', 'streams', i, 'awards', j], ctx));
    if ((s.dollarsPerYear === undefined) === (s.schedule === undefined)) {
      at(['streams', i], 'a stream has exactly one of dollarsPerYear and schedule');
      return;
    }
    if (s.schedule !== undefined && s.parts === undefined) {
      at(['streams', i, 'parts'], 'a scheduled stream is priced from its parts');
      return;
    }
    const rounds = new Set(s.awards.map((r) => r.round));
    let partsOk = true;
    (s.parts ?? []).forEach((p, k) => {
      p.rounds.forEach((name, n) => {
        if (!rounds.has(name)) {
          partsOk = false;
          at(['streams', i, 'parts', k, 'rounds', n], 'a part names only rounds of its own stream');
        }
      });
      if (p.over !== null) return;
      s.awards.forEach((r, j) => {
        if (p.rounds.includes(r.round) && r.statewideDollars === null) {
          partsOk = false;
          at(
            ['streams', i, 'awards', j, 'statewideDollars'],
            "a row a part reads with over null needs its round's statewideDollars"
          );
        }
      });
    });
    if (!partsOk) return;
    const m = streamMoney(s);
    if (s.schedule === undefined) {
      if (s.dollarsPerYear !== m.dollarsPerYear) {
        at(
          ['streams', i, 'dollarsPerYear'],
          `a yearly stream's dollarsPerYear is its money recomputed from its rows: ` +
            `${m.dollarsPerYear}`
        );
      }
      return;
    }
    scheduleIssues(s, ['state', 'streams', i, 'schedule'], ctx, { closingZero: true });
    s.schedule.forEach((r, k) => {
      if (r.dollarsPerYear > 0 && r.dollarsPerYear !== m.runDollars) {
        at(
          ['streams', i, 'schedule', k],
          `a paying run is the stream's money recomputed from its rows over its paying runs: ` +
            `${m.runDollars}`
        );
      }
    });
  });
  g.ended.forEach((e, i) =>
    e.awards.forEach((r, j) => awardRowIssues(r, ['state', 'ended', i, 'awards', j], ctx))
  );
  (g.acquisitions ?? []).forEach((r, j) => awardRowIssues(r, ['state', 'acquisitions', j], ctx));
  const byRound = new Map<string, StateAwardRow>();
  const listed: [StateAwardRow, (string | number)[]][] = [
    ...g.streams.flatMap((s, i) =>
      s.awards.map((r, j): [StateAwardRow, (string | number)[]] => [r, ['streams', i, 'awards', j]])
    ),
    ...g.ended.flatMap((e, i) =>
      e.awards.map((r, j): [StateAwardRow, (string | number)[]] => [r, ['ended', i, 'awards', j]])
    )
  ];
  for (const [r, path] of listed) {
    const first = byRound.get(r.round);
    if (first === undefined) byRound.set(r.round, r);
    else if (first.dollars !== r.dollars || first.statewideDollars !== r.statewideDollars) {
      at(
        path,
        'rows of one round carry the same dollars and statewideDollars wherever they are listed'
      );
    }
  }
}

const ID_MESSAGE =
  'funding ids must be unique, at most 31 characters of a-z, 0-9 and -, and not start u-';

export const FundingSchema: z.ZodType<FundingFile> = z
  .strictObject({
    schema: z.literal(2),
    perHome: z
      .strictObject({
        total: dollars,
        city: dollars,
        federal: dollars,
        state: dollars,
        permanentLoans: dollars,
        other: dollars,
        tier: z.literal(1),
        cite
      })
      .refine(
        (p) => p.city + p.federal + p.state + p.permanentLoans + p.other === p.total,
        'perHome parts must sum to total'
      ),
    city: z
      .strictObject({
        fiscalYear: z
          .string()
          .refine(isFiscalYear, 'fiscalYear must be FYyyyy-yy, two consecutive years'),
        total: dollars,
        tier: z.literal(1),
        cite,
        sources: z.array(source).min(1, 'city.sources must list at least one source')
      })
      .refine(
        (c) =>
          c.sources
            .filter((s) => s.schedule === undefined)
            .reduce((a, s) => a + s.dollarsPerYear, 0) === c.total,
        'city sources must sum to total, over the sources without a schedule'
      ),
    state: stateGroup,
    federal: z.strictObject({
      id: text,
      label: text,
      dollarsPerYear: dollars,
      lapse: z.literal('yearly').optional(),
      tier: sourceTier,
      method: text,
      cite,
      bound
    }),
    awards: z.strictObject({ years: z.array(year), rows: z.array(award) }),
    retiredIds: z.array(text),
    roster: rosterTable.optional()
  })
  .superRefine((f, ctx) => {
    const ids = fundingIdsOf(f);
    const seen = new Set<string>();
    for (const { id, path } of ids) {
      if (!FUNDING_ID_RE.test(id) || id.startsWith('u-') || seen.has(id)) {
        ctx.addIssue({ code: 'custom', path, message: ID_MESSAGE });
      }
      seen.add(id);
      if (f.retiredIds.includes(id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['retiredIds'],
          message: `funding id ${id} is retired and cannot be reused`
        });
      }
    }
    f.city.sources.forEach((s, i) => {
      const wants = s.kind === 'goBond' || s.kind === 'cop';
      if (wants !== (s.debt !== null)) {
        ctx.addIssue({
          code: 'custom',
          path: ['city', 'sources', i, 'debt'],
          message: 'debt must be set exactly for goBond and cop'
        });
      }
      if (s.schedule !== undefined) scheduleIssues(s, ['city', 'sources', i, 'schedule'], ctx);
    });
    stateGroupIssues(f.state, ctx);
    if (f.roster !== undefined) rosterIssues(f.roster, ctx);
    const bounded: { dollarsPerYear: number; bound: Bound; path: (string | number)[] }[] = [
      ...f.city.sources.map((s, i) => ({ ...s, path: ['city', 'sources', i, 'bound'] })),
      ...f.state.streams.map((s, i) => ({
        dollarsPerYear:
          s.dollarsPerYear ?? Math.max(0, ...(s.schedule ?? []).map((r) => r.dollarsPerYear)),
        bound: s.bound,
        path: ['state', 'streams', i, 'bound']
      })),
      { ...f.federal, path: ['federal', 'bound'] }
    ];
    for (const { dollarsPerYear, bound: b, path } of bounded) {
      if (b.kind === 'remaining' && b.dollars > 0 && dollarsPerYear <= 0) {
        ctx.addIssue({
          code: 'custom',
          path,
          message: 'a source with money remaining needs a yearly amount'
        });
      }
    }
    const newConstructionHomes = f.awards.rows
      .filter((r) => r.newConstruction)
      .reduce((a, r) => a + r.homes, 0);
    const meanHomes = Math.floor(newConstructionHomes / Math.max(1, f.awards.years.length) + 0.5);
    if (f.federal.dollarsPerYear !== meanHomes * f.perHome.federal) {
      ctx.addIssue({
        code: 'custom',
        path: ['federal', 'dollarsPerYear'],
        message:
          'federal.dollarsPerYear must be the mean new-construction homes awarded a year, ' +
          'rounded half up, times perHome.federal'
      });
    }
    const ys = f.awards.years;
    if (ys.length === 0 || ys.some((y, i) => i > 0 && y <= ys[i - 1])) {
      ctx.addIssue({
        code: 'custom',
        path: ['awards', 'years'],
        message: 'awards.years must be non-empty, ascending and unique'
      });
    }
    f.awards.rows.forEach((r, i) => {
      if (!ys.includes(r.year)) {
        ctx.addIssue({
          code: 'custom',
          path: ['awards', 'rows', i, 'year'],
          message: "every award row's year must be in awards.years"
        });
      }
    });
  });

/** Zod parse, then the cross-check with F4's AFFORDABLE. Throws BuildError. */
export function parseFundingFile(json: unknown, path: string): FundingFile {
  if (json !== null && typeof json === 'object' && (json as Record<string, unknown>).schema === 1) {
    throw new BuildError(
      `${path}: $.schema: funding.json is schema 1: every source needs a bound (schema 2)`
    );
  }
  const r = FundingSchema.safeParse(json);
  if (!r.success) {
    const issues = r.error.issues.map((i) => {
      const zodPath = i.path
        .map((p) => (typeof p === 'number' ? `[${p}]` : `.${String(p)}`))
        .join('');
      return `${path}: $${zodPath}: ${i.message}`;
    });
    throw new BuildError(issues.join('; '));
  }
  const f = r.data;
  if (
    f.perHome.total !== AFFORDABLE.value.costPerHome ||
    f.perHome.permanentLoans + f.perHome.other !== AFFORDABLE.value.ownPerHome
  ) {
    throw new BuildError('funding.json perHome disagrees with AFFORDABLE (src/lib/sim/finance)');
  }
  return f;
}
