/**
 * C1, the fitted affordable model: every value taken from the affordable records (R1) and the
 * rounds file (R2) alone, with the cross-check of the records' applications against the rounds
 * file. The stage tables come from the spells (Task 2); the site draw is fitted apart (Task 8).
 */
import type { ParcelId } from '../../../src/lib/data/parcel';
import { binIndex } from '../../../src/lib/timelapse/model';
import {
  pathwayStages,
  type AffordableModel,
  type Day,
  type FeatureId,
  type InitiationModel,
  type Pathway,
  type Provenance,
  type RoundsModel,
  type Stage
} from '../../../src/lib/timelapse/types';
import { MONTH_DAYS } from '../../../src/lib/timelapse/time';
import type { ProgrammeRecord, RoundsFile } from '../../enrichment/rounds-schema';
import { isoOf } from '../../project-records/parse';
import { CTCAC_PROJECTS_LABEL, CTCAC_PROJECTS_URL } from '../../sources/ctcac';
import { gapCommitment } from '../affordable-records/gap-commitment';
import type {
  AffordableRecord,
  AffordableRecordsReport,
  LoanKind,
  RecordedApplication
} from '../affordable-records/types';
import { ajCurve } from './aalen-johansen';
import { medianMonths } from './affordable';
import { LIVE_CAL, FIXTURE_CAL } from './config';
import { FIXTURE_LABEL } from './ctcac';
import type { FundingRecordFields } from './funding-record';
import type { AdvanceWeighting } from './no-fcd';
import { num } from './num';
import { fitLogit } from './irls';
import type { FitCell } from './panel';
import { datasf } from './provenance';
import { CLOSING_POOL, type CtcacCheck } from './rounds';
import { rejects } from './tail';
import { ajCell, buildTransition, keptReasons, tailProv } from './transitions';
import { CalibrationError, type Spell } from './types';
import { PLANNING_START } from './window';

export const AWARDS_FROM_YEAR = 2018;
export const GAP_WINDOW_YEARS = 5;
export const YEARS_MIN_RECORDS = 10;
export const YEARS_FALLBACK = 6;

/** The design's figures each value is printed beside (spec sec-design-crosscheck). */
export const DESIGN_FIGURES = {
  yearsToConstruction: [5, 7],
  firstTry: { first: 43, awarded: 47 },
  callHomes: { records: 22, low: 35, high: 248, median: 133.5 },
  largestCityBacked: 258,
  medianAward: { homes: 130, awards: 47 }
} as const;

const LOAN_COMMITTEE = {
  label: 'MOHCD Citywide Affordable Housing Loan Committee: meetings and loan evaluations',
  url: 'https://sfmohcd.org/meetings/364'
};

/**
 * The three loan evaluations read for what a gap loan's amount includes (t1-s1). Each was read
 * at the document (the run's records folder, city/loaneval-*). `includesEarlier` is null where
 * the three disagree: R1's builder then decides by each loan's own `includes` marks.
 */
export const GAP_LOAN_READING: {
  /** whether a gap loan's printed amount includes the record's earlier predevelopment and acquisition loans; null when the evaluations disagree */
  includesEarlier: boolean | null;
  evaluations: {
    project: string;
    file: string;
    page: string;
    quote: string;
    includesEarlier: boolean;
    /** whether its final gap loan restates the preliminary one (R1's gap commitment) */
    finalRestatesPreliminary: boolean;
  }[];
} = {
  includesEarlier: null,
  evaluations: [
    {
      project: '1939 Market',
      file: 'loaneval-1939-market/prelim-gap-eval-2023.pdf',
      page: 'pp. 1, 6, 26',
      quote:
        'p. 1: "$52,360,000 Funding Amount"; "Sources and Amounts of New Funds Recommended: ' +
        '$6,360,000 Housing Trust, $3,000,000 LMIHAF Funds, $39,000,000 2019 GO Bonds" ' +
        '"Sources and Amounts of Previous City Funds Committed: $2,000,000 - Housing Trust ' +
        'Fund, $2,000,000 - CPMC, Total: $4,000,000". p. 6: Predevelopment "MOHCD $4,000,000 ' +
        'Committed"; Permanent "MOHCD $52,360,000". p. 26: the Sponsor "will be required to ' +
        "continuously seek additional funding sources to mitigate MOHCD's final gap " +
        'financing". Derived, not stated: by p. 1\'s sums, 6.36 + 3 + 39 = 48.36 million new ' +
        'and 48.36 + 4 = 52.36, so the preliminary gap amount includes the predevelopment ' +
        'loan; no sentence of the document says so.',
      includesEarlier: true,
      finalRestatesPreliminary: true
    },
    {
      project: 'Golden Gate Avenue Phase I (750 Golden Gate)',
      file: 'loaneval-750-golden-gate/final-gap-2024.pdf',
      page: 'pp. 1, 2, 4',
      quote:
        'p. 1: "Up to $20,000,000 Gap Financing And $2,747,350 in IIG Funding for a total of ' +
        '$22,747,350 in Total Gap Financing"; "Sources and Amounts of New Funds Recommended: ' +
        '$17,000,000 - 2019 GO Bonds, $2,747,350 - IIG Funds"; "Sources and Amounts of Previous ' +
        'City Funds Committed: $2,600,000 - Housing Trust Funds, $400,000 - Affordable Housing ' +
        'Inclusionary Funds". p. 2: "Loan Committee approved the preliminary gap commitment on ' +
        'August 4, 2023" (for $20 million) and "On February 2, 2024, Loan Committee approved $3 ' +
        'million in predevelopment funds." p. 4: "the MOHCD gap has not increased". Derived, ' +
        "not stated: by p. 1's sums, the IIG money set apart, 17 million new + 3 million " +
        'previous = 20 million, so the final gap amount includes the predevelopment loan; no ' +
        'sentence of the document says so.',
      includesEarlier: true,
      finalRestatesPreliminary: true
    },
    {
      project: '1234 Great Highway Senior',
      file: 'loaneval-1234-great-highway/prelim-gap-2025-04-04.pdf',
      page: 'pp. 1, 2, 3',
      quote:
        'p. 1: "Existing MOHCD Funds Committed: Acquisition: $23,348,500; Predevelopment: ' +
        '$651,500"; "Total Preliminary Gap Request $11,725,715"; "MOHCD Preliminary Gap Funds ' +
        'by Source: $8,102,600 2019 GO Bonds Senior, $1,623,115 2023 COPS, $1,000,000 LMIHAF, ' +
        '$1,000,000 Housing Trust Funds" (summing to the request). p. 2: ' +
        '"The acquisition loan of $23,348,500 will be forgiven when MOHCD acquires the land ... ' +
        'The MOHCD predevelopment loan of $651,500 will be included in the final MOHCD gap loan ' +
        'amount." p. 3: "MOHCD Acquisition Cost: $23,348,500 (not included in Project budget)". ' +
        'Stated for the final (p. 2): it will include the predevelopment loan. Derived for the ' +
        "preliminary: by p. 1's sums, the request is all new money, so it includes neither " +
        'earlier loan.',
      includesEarlier: false,
      finalRestatesPreliminary: true
    }
  ]
};

/** Tier 4 and the Fixture label: every provenance of a fixture build passes through it. */
export function fixtureProvenance(p: Provenance): Provenance {
  return { ...p, tier: 4, label: FIXTURE_LABEL + p.label };
}

const GAP_KINDS: readonly LoanKind[] = ['preliminaryGap', 'finalGap', 'additionalGap'];

function loanSum(record: AffordableRecord, kind: LoanKind): number {
  return record.loans.filter((l) => l.kind === kind).reduce((n, l) => n + l.dollars, 0);
}

const ROUND_RE = /^(.+)-(\d{4})-r(\d+)$/;

/** The year of a round id '<programme>-<year>-r<n>' (r0 allowed); null when malformed. */
export function roundYear(round: string): number | null {
  const m = ROUND_RE.exec(round);
  return m ? Number(m[2]) : null;
}

const yearOf = (d: Day): number => new Date(d * 86_400_000).getUTCFullYear();

/** An application's year: of its day, else of its round id. */
function applicationYear(a: RecordedApplication): number | null {
  return a.day !== null ? yearOf(a.day) : roundYear(a.round);
}

/** The record's latest awarded bond application, by year then day; null when none. */
function latestBondAward(record: AffordableRecord): RecordedApplication | null {
  let best: RecordedApplication | null = null;
  for (const a of record.applications) {
    if (a.programme !== CLOSING_POOL || a.outcome !== 'awarded') continue;
    if (best === null || laterThan(a, best)) best = a;
  }
  return best;
}

function laterThan(a: RecordedApplication, b: RecordedApplication): boolean {
  const ya = applicationYear(a) ?? -Infinity;
  const yb = applicationYear(b) ?? -Infinity;
  if (ya !== yb) return ya > yb;
  return (a.day ?? -Infinity) > (b.day ?? -Infinity);
}

/** Whether the record's earliest decided bond application, by round year then day, was awarded. */
function wonFirstTry(record: AffordableRecord): boolean {
  const decided = record.applications
    .filter((a) => a.programme === CLOSING_POOL && a.outcome !== 'unknown')
    .sort(
      (a, b) =>
        (roundYear(a.round) ?? applicationYear(a) ?? 0) -
          (roundYear(b.round) ?? applicationYear(b) ?? 0) ||
        (a.day ?? -Infinity) - (b.day ?? -Infinity)
    );
  return decided.length > 0 && decided[0].outcome === 'awarded';
}

/** City-backed: a record whose origin is not own, a null origin included. */
export function cityBacked(record: AffordableRecord): boolean {
  return record.origin !== 'own';
}

export interface BondAward {
  record: AffordableRecord;
  year: number;
  day: Day | null;
  firstTry: boolean;
}

/** New buildings' latest awarded CLOSING_POOL application, its year in [2018, asOf's year]. */
export function bondAwards(records: AffordableRecord[], asOf: Day): BondAward[] {
  const last = yearOf(asOf);
  const out: BondAward[] = [];
  for (const record of records) {
    if (!record.newConstruction) continue;
    const a = latestBondAward(record);
    if (a === null) continue;
    const year = applicationYear(a);
    if (year === null || year < AWARDS_FROM_YEAR || year > last) continue;
    out.push({ record, year, day: a.day, firstTry: wonFirstTry(record) });
  }
  return out;
}

/** The programme whose rounds an application of `p` is checked against. */
function roundsHolder(p: ProgrammeRecord, byId: Map<string, ProgrammeRecord>): ProgrammeRecord {
  if (p.rides === null) return p;
  const on = byId.get(p.rides.on);
  if (on === undefined) {
    throw new CalibrationError(
      `affordable: programme ${p.id} rides on ${p.rides.on}, which the rounds file lacks`
    );
  }
  return on;
}

/** Throws naming the record (sec-design-crosscheck); returns, by programme, the applications before the file's first round. */
export function checkApplications(
  records: AffordableRecord[],
  rounds: RoundsFile
): Record<string, number> {
  const byId = new Map(rounds.programmes.map((p) => [p.id, p]));
  const early: Record<string, number> = {};
  for (const record of records) {
    for (const a of record.applications) {
      if (a.programme.startsWith('other:')) continue;
      const p = byId.get(a.programme);
      if (p === undefined) {
        throw new CalibrationError(
          `affordable: ${record.id}: programme ${a.programme} is neither other: nor in the rounds file`
        );
      }
      const holder = roundsHolder(p, byId);
      const m = ROUND_RE.exec(a.round);
      if (m === null || m[1] !== holder.id) {
        throw new CalibrationError(
          `affordable: ${record.id}: round ${a.round} of ${a.programme} is not a round id of ${holder.id}`
        );
      }
      if (holder.rounds.some((r) => r.id === a.round)) continue;
      const firstDay = Math.min(...holder.rounds.map((r) => r.awarded));
      if (holder.rounds.length > 0 && Number(m[2]) >= yearOf(firstDay)) {
        throw new CalibrationError(
          `affordable: ${record.id}: round ${a.round} of ${a.programme} is not in the rounds file, which holds ${holder.id} from ${yearOf(firstDay)}`
        );
      }
      early[a.programme] = (early[a.programme] ?? 0) + 1;
    }
  }
  return early;
}

/** The record's latest awarded bond application that has a day; null when none. */
function latestDatedBondAward(record: AffordableRecord): RecordedApplication | null {
  let best: RecordedApplication | null = null;
  for (const a of record.applications) {
    if (a.programme !== CLOSING_POOL || a.outcome !== 'awarded' || a.day === null) continue;
    if (best === null || laterThan(a, best)) best = a;
  }
  return best;
}

/** Each record's latest dated bond award paired with its construction start; negative lags left out and counted. */
function closingPairs(records: AffordableRecord[]): {
  kept: { award: Day; start: Day }[];
  negative: number;
} {
  const kept: { award: Day; start: Day }[] = [];
  let negative = 0;
  for (const record of records) {
    const a = latestDatedBondAward(record);
    const start = record.days.constructionStart;
    if (a === null || a.day === null || start === null) continue;
    if (start < a.day) negative++;
    else kept.push({ award: a.day, start });
  }
  return { kept, negative };
}

/** Days from each record's latest dated bond award to its construction start; negative lags left out and counted. */
export function closingDaysOf(records: AffordableRecord[]): { days: number[]; negative: number } {
  const { kept, negative } = closingPairs(records);
  return { days: kept.map((p) => p.start - p.award), negative };
}

/** The phase gaps with the dated days they measured. */
function phaseGapRuns(records: AffordableRecord[]): {
  days: number[];
  byPermit: number;
  byStart: number;
  measured: Day[];
} {
  const bySite = new Map<string, AffordableRecord[]>();
  for (const r of records) {
    if (r.site === null) continue;
    bySite.set(r.site, [...(bySite.get(r.site) ?? []), r]);
  }
  const days: number[] = [];
  const measured: Day[] = [];
  let byPermit = 0;
  let byStart = 0;
  for (const rs of bySite.values()) {
    const permits = rs.map((r) => r.days.permitIssued);
    const usePermits = permits.every((d) => d !== null);
    const dated = (
      usePermits ? permits : rs.map((r) => r.days.constructionStart).filter((d) => d !== null)
    ) as Day[];
    dated.sort((a, b) => a - b);
    if (dated.length > 1) measured.push(...dated);
    for (let i = 1; i < dated.length; i++) {
      days.push(dated[i] - dated[i - 1]);
      if (usePermits) byPermit++;
      else byStart++;
    }
  }
  return { days, byPermit, byStart, measured };
}

/** Gaps between successive phases of each site: by permit where every record has one, else by start. */
export function phaseGapsOf(records: AffordableRecord[]): {
  days: number[];
  byPermit: number;
  byStart: number;
} {
  const { days, byPermit, byStart } = phaseGapRuns(records);
  return { days, byPermit, byStart };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function windowOf(days: Day[]): [string, string] | undefined {
  if (days.length === 0) return undefined;
  return [isoOf(Math.min(...days)), isoOf(Math.max(...days))];
}

function nothingToCount(field: string, why: string): never {
  throw new CalibrationError(`affordable: ${field}: ${why}`);
}

export const MOHCD_SOURCES = [datasf('mohcdPipeline'), LOAN_COMMITTEE];
export const CTCAC_SOURCE = { label: CTCAC_PROJECTS_LABEL, url: CTCAC_PROJECTS_URL };
const SITES_REPORT = {
  label: 'SF Planning, Affordable Housing Sites Analysis and Strategies, December 2025',
  url: 'https://sfplanning.org/sites/default/files/documents/citywide/AHSAS-final-report-2025.pdf'
};
/** The report's month, December 2025. */
const SITES_REPORT_WINDOW: [string, string] = ['2025-12-01', '2025-12-31'];
const homesOf = (rs: AffordableRecord[]) => rs.reduce((n, r) => n + r.homes, 0);
const ids = (rs: AffordableRecord[]) => rs.map((r) => r.id).join(', ');

function perHome(field: string, rs: AffordableRecord[], dollars: number): number {
  const homes = homesOf(rs);
  if (homes <= 0) nothingToCount(field, `the ${rs.length} records counted hold no homes`);
  return dollars / homes;
}

/** The fewest streamlined spells of a stage that fit a table of its own. */
export const AFFORDABLE_MIN_SPELLS = 30;

export interface AffordableStageRow {
  stage: Exclude<Stage, 'complete' | 'permitIssued'>;
  /** the cohort's spells of the stage by pathway */
  pathways: Record<Pathway | 'null', number>;
  fitted: boolean;
}

/**
 * The affordable stage tables: per stage the cohort's streamlined spells as given (unweighted: no
 * weighting for completions with no recorded construction start), fitted with the market's own
 * cell, table and tail. A stage under `AFFORDABLE_MIN_SPELLS` spells, or whose cell fails the
 * events floor or the rejection checks, has no table and reads the market's.
 */
export function affordableTransitions(
  spells: Spell[],
  asOf: Day,
  fixture: boolean
): { transitions: AffordableModel['transitions']; stages: AffordableStageRow[] } {
  const cal = fixture ? FIXTURE_CAL : LIVE_CAL;
  const prov = (p: Provenance): Provenance => (fixture ? fixtureProvenance(p) : p);
  const window: [string, string] = [PLANNING_START, isoOf(asOf)];
  const sources = [datasf('planningProjects'), datasf('permits')];
  const transitions: AffordableModel['transitions'] = {};
  const stages: AffordableStageRow[] = [];
  for (const stage of pathwayStages('streamlined')) {
    if (stage === 'permitIssued' || stage === 'complete') continue;
    const inStage = spells.filter((s) => s.stage === stage);
    const pathways: Record<Pathway | 'null', number> = {
      discretionary: 0,
      streamlined: 0,
      permitOnly: 0,
      null: 0
    };
    for (const s of inStage) pathways[s.pathway ?? 'null']++;
    const own = inStage.filter((s) => s.pathway === 'streamlined');
    let fitted = false;
    if (own.length >= AFFORDABLE_MIN_SPELLS) {
      const cell = ajCell(own, cal);
      const { table, tail, events } = cell;
      if (events >= cal.nEventsMin && !rejects(table.advance, table.exit, tail.tail)) {
        const parts = [
          'Aalen–Johansen cumulative incidence, right-censored at last observation, left-truncated at window start',
          `streamlined spells of 100% affordable projects: n = ${own.length}, events = ${events}`
        ];
        if (stage === 'construction') {
          parts.push(
            'unweighted: no weighting for completions with no recorded construction start'
          );
        }
        const provenance = prov({
          tier: 0,
          label: `SF Planning & permit records ${window[0].slice(0, 4)}–${window[1].slice(0, 4)}, 100% affordable projects, streamlined (tier 0)`,
          sources,
          method: parts.join('; '),
          n: own.length,
          window
        });
        transitions[stage] = buildTransition(
          { ...table, tail: tail.tail },
          keptReasons(own),
          provenance,
          prov(tailProv(provenance, table.months, tail.k0, tail.observedEvents, false))
        );
        fitted = true;
      }
    }
    stages.push({ stage, pathways, fitted });
  }
  return { transitions, stages };
}

/** C1. */
export function fitAffordable(
  records: AffordableRecord[],
  spells: Spell[],
  rounds: RoundsFile,
  ctx: { asOf: Day; fixture: boolean }
): AffordableModel {
  return fitAffordableAndStages(records, spells, rounds, ctx).model;
}

/** C1 with the stage tables' rows for the report, the tables fitted once. */
export function fitAffordableAndStages(
  records: AffordableRecord[],
  spells: Spell[],
  rounds: RoundsFile,
  ctx: { asOf: Day; fixture: boolean }
): { model: AffordableModel; stages: AffordableStageRow[] } {
  const early = checkApplications(records, rounds);
  const prov = (p: Provenance): Provenance => (ctx.fixture ? fixtureProvenance(p) : p);
  const asOfYear = yearOf(ctx.asOf);

  // closingDays
  const closing = closingPairs(records);
  const earlyText = Object.entries(early)
    .map(([p, n]) => `${n} ${p}`)
    .join(', ');
  const closingDays = {
    days: closing.kept.map((p) => p.start - p.award),
    provenance: prov({
      tier: 0,
      label: 'Affordable records: days from a bond award to construction start',
      sources: [...MOHCD_SOURCES, CTCAC_SOURCE],
      method: `each record's latest awarded ${CLOSING_POOL} application that has a day, paired with its construction start; ${closing.negative} negative lags left out; applications before the rounds file's first round counted: ${earlyText || 'none'}`,
      n: closing.kept.length,
      window: windowOf(closing.kept.map((p) => p.start))
    })
  };

  // predevelopmentPerHome
  const predev = records.filter((r) => r.loans.some((l) => l.kind === 'predevelopment'));
  if (predev.length === 0)
    nothingToCount('predevelopmentPerHome', 'no record has a predevelopment loan');
  const predevDollars = predev.reduce((n, r) => n + loanSum(r, 'predevelopment'), 0);
  const predevelopmentPerHome = {
    dollars: perHome('predevelopmentPerHome', predev, predevDollars),
    provenance: prov({
      tier: 0,
      label: 'Affordable records: MOHCD predevelopment loans per home',
      sources: MOHCD_SOURCES,
      method: `total predevelopment loan dollars over total homes of the records with one, in the dollars of the year approved: ${ids(predev)}`,
      n: predev.length,
      window: windowOf(
        predev.flatMap((r) => r.loans.filter((l) => l.kind === 'predevelopment').map((l) => l.day))
      )
    })
  };

  // acquisitionPerHome: the acquisition loans, and a call site's recorded dollars where its record has none.
  const byId = new Map(records.map((r) => [r.id, r]));
  const acqLoans = records.filter((r) => r.loans.some((l) => l.kind === 'acquisition'));
  const acqRecords = [...acqLoans];
  let acqDollars = acqLoans.reduce((n, r) => n + loanSum(r, 'acquisition'), 0);
  const acqDays = acqLoans.flatMap((r) =>
    r.loans.filter((l) => l.kind === 'acquisition').map((l) => l.day)
  );
  const callSources: { label: string; url: string }[] = [];
  let sitesNoRecord = 0;
  let sitesFromCalls = 0;
  for (const call of rounds.cityCalls) {
    for (const site of call.sites) {
      const r = site.record === null ? undefined : byId.get(site.record);
      if (r === undefined) {
        sitesNoRecord++;
        continue;
      }
      if (site.acquisitionDollars === null || acqRecords.includes(r)) continue;
      acqRecords.push(r);
      acqDollars += site.acquisitionDollars;
      acqDays.push(call.issued);
      sitesFromCalls++;
      if (!callSources.some((s) => s.url === call.source.url)) {
        callSources.push({ label: call.source.label, url: call.source.url });
      }
    }
  }
  if (acqRecords.length === 0) {
    nothingToCount(
      'acquisitionPerHome',
      'no acquisition loan and no City call site with its dollars'
    );
  }
  const acquisitionPerHome = {
    dollars: perHome('acquisitionPerHome', acqRecords, acqDollars),
    provenance: prov({
      tier: 0,
      label: 'Affordable records and City calls: acquisition per home',
      sources: [...MOHCD_SOURCES, ...callSources],
      method: `acquisition loan dollars (${acqLoans.length} records), and a City call's recorded acquisition dollars for a site whose record has no such loan (${sitesFromCalls} sites), over the homes of those records: ${ids(acqRecords)}; ${sitesNoRecord} call sites with no record left out`,
      n: acqRecords.length,
      window: windowOf(acqDays)
    })
  };

  // gapPerHome: R1's loans are net of what each includes (build.ts), so every City loan is added once.
  const from = new Date(ctx.asOf * 86_400_000);
  from.setUTCFullYear(from.getUTCFullYear() - GAP_WINDOW_YEARS);
  const fromDay = Math.round(from.getTime() / 86_400_000);
  const gapDays: Day[] = [];
  const gapRecords = records.filter((r) => {
    const days = r.loans.filter((l) => GAP_KINDS.includes(l.kind)).map((l) => l.day);
    if (days.length === 0) return false;
    const latest = Math.max(...days);
    if (latest <= fromDay || latest > ctx.asOf) return false;
    gapDays.push(...days);
    return true;
  });
  if (gapRecords.length === 0) {
    nothingToCount(
      'gapPerHome',
      `no record's latest gap loan was approved from ${isoOf(fromDay + 1)} to ${isoOf(ctx.asOf)}`
    );
  }
  const gapDollars = gapRecords.reduce(
    (n, r) => n + gapCommitment(r) + loanSum(r, 'predevelopment') + loanSum(r, 'acquisition'),
    0
  );
  const reading = GAP_LOAN_READING.evaluations
    .map(
      (e) =>
        `${e.project} (${e.page}): the gap loan ${e.includesEarlier ? 'includes' : 'does not include'} the earlier loans`
    )
    .join('; ');
  const gapPerHome = {
    dollars: perHome('gapPerHome', gapRecords, gapDollars),
    provenance: prov({
      tier: 0,
      label: 'Affordable records: the City part per home in recent commitments',
      sources: MOHCD_SOURCES,
      method: `records whose latest gap loan was approved in the ${GAP_WINDOW_YEARS} years to the dataset date; each record's gap commitment (the final gap loan, else the preliminary, plus any additional) with its predevelopment and acquisition loans, each loan net of an earlier loan it includes, so each City dollar counts once; total dollars over total homes: ${ids(gapRecords)}. Loan evaluations read: ${reading}`,
      n: gapRecords.length,
      window: windowOf(gapDays)
    })
  };

  // yearsToConstruction
  const both = records.filter((r) => r.days.acquired !== null && r.days.constructionStart !== null);
  const pairs = both.filter((r) => (r.days.constructionStart as Day) >= (r.days.acquired as Day));
  const startBeforeAcquired = both.length - pairs.length;
  const pairRule = `records with both days, less ${startBeforeAcquired} whose construction start precedes acquisition (left out)`;
  const yearsToConstruction =
    pairs.length >= YEARS_MIN_RECORDS
      ? {
          years:
            median(pairs.map((r) => (r.days.constructionStart as Day) - (r.days.acquired as Day))) /
            (12 * MONTH_DAYS),
          provenance: prov({
            tier: 0,
            label: 'Affordable records: years from site acquisition to construction start',
            sources: MOHCD_SOURCES,
            method: `median of acquired to constructionStart over the ${pairRule}`,
            n: pairs.length,
            window: windowOf(pairs.map((r) => r.days.constructionStart as Day))
          })
        }
      : {
          years: YEARS_FALLBACK,
          provenance: prov({
            tier: 1,
            label:
              'SF Planning, Affordable Housing Sites Analysis and Strategies, December 2025, pp. 17, 18, 36',
            sources: [SITES_REPORT],
            method: `"five to seven years from site acquisition to construction start": ${YEARS_FALLBACK}, the middle; ${pairs.length} ${pairRule}, under ${YEARS_MIN_RECORDS}; the window is the report's month`,
            n: pairs.length,
            window: SITES_REPORT_WINDOW
          })
        };

  // call: the records the City calls selected, each once; minHomes and homes both read them.
  const named = [
    ...new Map(
      rounds.cityCalls.flatMap((c) =>
        c.sites.flatMap((s) =>
          s.record !== null && byId.has(s.record) ? [[s.record, byId.get(s.record)!] as const] : []
        )
      )
    ).values()
  ];
  if (named.length === 0) nothingToCount('call.minHomes', 'no City call site names a record');
  const callHomes = named.map((r) => r.homes).sort((a, b) => a - b);
  const backedNew = records.filter(
    (r) => r.newConstruction && cityBacked(r) && latestBondAward(r) !== null
  );
  if (backedNew.length === 0) {
    nothingToCount('call.maxHomes', 'no City-backed new building holds a bond and credit award');
  }
  const call = {
    minHomes: callHomes[0],
    maxHomes: Math.max(...backedNew.map((r) => r.homes)),
    homes: callHomes,
    provenance: prov({
      tier: 0,
      label: 'City calls and affordable records: the homes a call site may hold',
      sources: [...MOHCD_SOURCES, ...rounds.cityCalls.map((c) => ({ ...c.source }))].map(
        ({ label, url }) => ({ label, url })
      ),
      method: `minHomes the fewest homes of the ${named.length} records the City calls selected, and homes the homes of each of them, ascending; maxHomes the most homes of the ${backedNew.length} City-backed new buildings (origin not own) that hold a bond and credit award; n the distinct records of the two; the window spans the calls' issue days`,
      n: new Set([...named, ...backedNew].map((r) => r.id)).size,
      window: windowOf(rounds.cityCalls.map((c) => c.issued))
    })
  };

  // own
  const ownAwards = bondAwards(records, ctx.asOf).filter((a) => a.record.origin === 'own');
  const years = asOfYear - AWARDS_FROM_YEAR + 1;
  const own = {
    perYear: ownAwards.length / years,
    homes: ownAwards.map((a) => a.record.homes),
    provenance: prov({
      tier: 0,
      label: "Affordable records: sponsors' own new buildings with a bond award",
      sources: [...MOHCD_SOURCES, CTCAC_SOURCE],
      method: `new buildings of origin own whose latest bond award is from ${AWARDS_FROM_YEAR} to ${asOfYear}, over ${years} years`,
      n: ownAwards.length,
      window: [`${AWARDS_FROM_YEAR}-01-01`, isoOf(ctx.asOf)]
    })
  };

  // phaseGap
  const gaps = phaseGapRuns(records);
  const phaseGap = {
    days: gaps.days,
    provenance: prov({
      tier: 0,
      label: 'Affordable records: days between successive phases of one site',
      sources: MOHCD_SOURCES,
      method: `${gaps.byPermit} gaps between permits where every record of the site has one, ${gaps.byStart} between construction starts otherwise; the window spans the days measured`,
      n: gaps.days.length,
      window: windowOf(gaps.measured)
    })
  };

  const tables = affordableTransitions(spells, ctx.asOf, ctx.fixture);
  const model: AffordableModel = {
    transitions: tables.transitions,
    closingDays,
    predevelopmentPerHome,
    acquisitionPerHome,
    gapPerHome,
    yearsToConstruction,
    call,
    siteDraw: null,
    own,
    phaseGap
  };
  return { model, stages: tables.stages };
}

/** The fewest bought lots that fit the site draw; under it the draw is even. */
export const SITE_DRAW_MIN_LOTS = 30;

export interface SiteDrawLot {
  id: ParcelId;
  /** homes of the lot's affordable building under current law: its largest option within its limit */
  homes: number;
  features: Record<FeatureId, number>;
  /** a lot of a record whose origin is 'call' and that is not complete */
  bought: boolean;
}

/** What the site draw read: the call records, their lots, the lots in the fit and the left out. */
export interface SiteDrawCounts {
  /** records whose origin is 'call' */
  callRecords: number;
  /** the distinct lots of those records */
  callLots: number;
  /** the lots in the fit, bought or not */
  inFit: number;
  /** the bought lots in the fit */
  bought: number;
  /** the call records' lots left out, by reason (each lot counted once, under its first reason) */
  leftOut: { complete: number; notHostable: number; outsideSizes: number };
}

/**
 * The site draw's lots, each held to the call's sizes: the free lots no call record names (not
 * bought), and the lots of the call records not complete, whatever project stands on them
 * (bought), each a lot the dataset marks as able to host a project. A complete record's lot is
 * left out, as is a lot the dataset does not hold. Ordered by lot index.
 */
export function admittedLots(o: {
  ids: readonly ParcelId[];
  /** the lot's index by id, undefined when the dataset does not hold it */
  index: (id: ParcelId) => number | undefined;
  /** the dataset's mark of a lot that can host a project */
  hostable: (i: number) => boolean;
  /** the lots no project stands on today: the lots the start model is applied to */
  free: readonly number[];
  features: (i: number) => Record<FeatureId, number>;
  largestHomes: (i: number) => number;
  records: AffordableRecord[];
  call: AffordableModel['call'];
}): { lots: SiteDrawLot[]; counts: SiteDrawCounts } {
  const callRecords = o.records.filter((r) => r.origin === 'call');
  const open = new Set(callRecords.filter((r) => r.status !== 'complete').flatMap((r) => r.lots));
  const named = new Set(callRecords.flatMap((r) => r.lots));
  const fits = (i: number) => {
    const homes = o.largestHomes(i);
    return homes >= o.call.minHomes && homes <= o.call.maxHomes ? homes : null;
  };
  const leftOut = { complete: 0, notHostable: 0, outsideSizes: 0 };
  const picked: { i: number; homes: number; bought: boolean }[] = [];
  for (const id of named) {
    if (!open.has(id)) {
      leftOut.complete++;
      continue;
    }
    const i = o.index(id);
    if (i === undefined || !o.hostable(i)) {
      leftOut.notHostable++;
      continue;
    }
    const homes = fits(i);
    if (homes === null) leftOut.outsideSizes++;
    else picked.push({ i, homes, bought: true });
  }
  for (const i of o.free) {
    if (named.has(o.ids[i]) || !o.hostable(i)) continue;
    const homes = fits(i);
    if (homes !== null) picked.push({ i, homes, bought: false });
  }
  picked.sort((x, y) => x.i - y.i);
  const lots = picked.map(({ i, homes, bought }) => ({
    id: o.ids[i],
    homes,
    features: o.features(i),
    bought
  }));
  return {
    lots,
    counts: {
      callRecords: callRecords.length,
      callLots: named.size,
      inFit: lots.length,
      bought: picked.filter((p) => p.bought).length,
      leftOut
    }
  };
}

/** Null under 30 bought lots; else the logit's terms over the start model's bins, the constant not kept. */
export function fitSiteDraw(
  lots: SiteDrawLot[],
  startTerms: InitiationModel['terms'],
  ctx: { asOf: Day; fixture: boolean; records: AffordableRecord[] }
): AffordableModel['siteDraw'] {
  const bought = lots.filter((l) => l.bought).length;
  if (bought < SITE_DRAW_MIN_LOTS) return null;
  // The window opens on the earliest acquired day among the call records with a lot in the fit.
  const inFit = new Set(lots.map((l) => l.id));
  const acquired = ctx.records
    .filter((r) => r.origin === 'call' && r.lots.some((id) => inFit.has(id)))
    .flatMap((r) => (r.days.acquired === null ? [] : [r.days.acquired]));
  const from = acquired.length === 0 ? ctx.asOf : Math.min(...acquired);
  // One cell per combination of the start model's bins: exposure the lots, events the bought ones.
  const cells = new Map<string, FitCell>();
  for (const lot of lots) {
    const bins = startTerms.map((t) => binIndex(t.bins, lot.features[t.feature]));
    const key = bins.join(',');
    let cell = cells.get(key);
    if (cell === undefined) cells.set(key, (cell = { bins, basis: 0, exposure: 0, events: 0 }));
    cell.exposure += 1;
    if (lot.bought) cell.events += 1;
  }
  const lambda = LIVE_CAL.ridgeLambda;
  const fit = fitLogit(
    [...cells.values()],
    startTerms.map((t) => t.bins.length),
    lambda
  );
  const provenance: Provenance = {
    tier: 0,
    label:
      "City calls: the lots they bought beside the free lots a call admits, on the start model's terms",
    sources: MOHCD_SOURCES,
    method:
      `ridge logit (lambda ${lambda}) of a bought lot over the ${lots.length} lots in the fit: ` +
      `the lots of the call records not complete, whatever project stands on them (bought), and ` +
      `the free lots no project stands on (not bought), each hostable and with its largest option ` +
      `within the limit, after the FZP cap, holding the call's homes; on the start model's ` +
      `${startTerms.length} terms and bins, with today's features of each lot (the features of ` +
      `the day a site was bought are not in the dataset); the constant not kept; n the bought lots; ` +
      `the window runs from the earliest acquired day of the call records with a lot in the fit ` +
      `to the dataset date, the features being today's`,
    n: bought,
    window: [isoOf(from), isoOf(ctx.asOf)]
  };
  return {
    terms: startTerms.map((t, k) => ({ feature: t.feature, bins: [...t.bins], coef: fit.coef[k] })),
    provenance: ctx.fixture ? fixtureProvenance(provenance) : provenance
  };
}

/**
 * Report-only check: the affordable cohort's streamlined construction spells fitted as they are
 * given (the table that ships) and weighted for the cohort's no-FCD completions (`weightAdvances`,
 * as the market's tables are). A table is fitted only at `AFFORDABLE_MIN_SPELLS` spells or more.
 */
export interface ConstructionWeightCheck {
  spells: number;
  /** the cohort's streamlined no-FCD construction completions (X), and the weighting */
  weighting: AdvanceWeighting;
  unweighted: ReturnType<typeof ajCell> | null;
  weighted: ReturnType<typeof ajCell> | null;
}

/** What section 23 of the calibration report prints, and section 22 reads (the rounds). */
export interface AffordableFitReportInput {
  /** the new-construction records, the only ones the fit, the site draw and K1's fields read */
  records: AffordableRecord[];
  /** the records set aside before the fit as not new construction, and their homes */
  setAside: { records: number; homes: number };
  recordsReport: AffordableRecordsReport;
  /** the cohort's spells, the ones the model's tables are fitted on */
  spells: Spell[];
  file: RoundsFile;
  rounds: RoundsModel;
  /** the rounds' cross-check against the CTCAC transcription, as computed once by calibrate */
  ctcac: CtcacCheck;
  model: AffordableModel;
  /** the stage tables' rows, from the same fit as `model.transitions` */
  stages: AffordableStageRow[];
  /** the weighted construction table beside the shipped unweighted one; absent, not printed */
  construction: ConstructionWeightCheck | undefined;
  record: FundingRecordFields | undefined;
  ctx: { asOf: Day; fixture: boolean };
  /** what the site draw read (`admittedLots`' counts); absent, not printed */
  siteDrawLots?: SiteDrawCounts;
}

/** The recorded days of MOHCD's reports that match a stage, where a pair does. */
const RECORDED_SPANS: Partial<
  Record<
    AffordableStageRow['stage'],
    [keyof AffordableRecord['days'], keyof AffordableRecord['days']]
  >
> = {
  construction: ['constructionStart', 'placedInService']
};

function recordedMonths(records: AffordableRecord[], stage: AffordableStageRow['stage']): string {
  const span = RECORDED_SPANS[stage];
  if (span === undefined) return 'no matching recorded days';
  const [from, to] = span;
  const months = records.flatMap((r) => {
    const a = r.days[from];
    const b = r.days[to];
    return a !== null && b !== null && b >= a ? [(b - a) / MONTH_DAYS] : [];
  });
  const what = `${from} to ${to}`;
  return months.length === 0
    ? `${what}: no record has both`
    : `${what}: ${months.length} records, median ${medianOf(months, 'months')}`;
}

/** A median with its unit, or "none" when there is nothing to take it of. */
const medianOf = (xs: number[], unit: string): string =>
  xs.length === 0 ? 'none' : `${num(median(xs))} ${unit}`;

const monthsText = (m: number | null): string => (m === null ? 'none' : `${num(m)} months`);

const row = (cells: (string | number)[]): string =>
  `| ${cells.map((c) => (typeof c === 'number' ? num(c) : c)).join(' | ')} |`;

/** A value beside its design figure on a live build; " (differs)" where the two differ. */
function beside(text: string, design: string, differs: boolean, fixture: boolean): string {
  if (fixture) return text;
  return `${text}; design: ${design}${differs ? ' (differs)' : ''}`;
}

/** A provenance's tier, with "(Fixture)" on a fixture build, where every tier is 4. */
function tierText(p: Pick<Provenance, 'tier'>, fixture: boolean): string {
  return `tier ${p.tier}${fixture ? ' (Fixture)' : ''}`;
}

function windowText(p: Provenance): string {
  return p.window === undefined ? 'no window' : `window ${p.window[0]} to ${p.window[1]}`;
}

function stageLines(x: AffordableFitReportInput): string[] {
  const lines = [
    'Stage tables: the cohort spells by stage and pathway; a stage without a table reads the ' +
      "market's streamlined table in its place.",
    '',
    row(['stage', 'discretionary', 'streamlined', 'permitOnly', 'none', 'table', 'MOHCD recorded']),
    `|${Array(7).fill('---').join('|')}|`
  ];
  for (const s of x.stages) {
    const t = x.model.transitions[s.stage];
    const n = s.pathways.streamlined;
    const table =
      t !== undefined
        ? `n = ${num(t.provenance.n)}, ${tierText(t.provenance, x.ctx.fixture)}`
        : n < AFFORDABLE_MIN_SPELLS
          ? `absent: ${n} streamlined spells, under ${AFFORDABLE_MIN_SPELLS}; the market's table`
          : `absent: ${n} streamlined spells, the events floor or the checks fail; the market's table`;
    const p = s.pathways;
    lines.push(
      row([
        s.stage,
        p.discretionary,
        p.streamlined,
        p.permitOnly,
        p.null,
        table,
        recordedMonths(x.records, s.stage)
      ])
    );
  }
  return lines;
}

function constructionLines(c: ConstructionWeightCheck | undefined): string[] {
  if (c === undefined) return [];
  const w = c.weighting;
  const head =
    `- construction check (report only): ${c.spells} streamlined construction spells, ` +
    `${w.X} no-FCD completions, ${w.A} observed advances, weight ${num(w.w)}`;
  if (c.unweighted === null || c.weighted === null) {
    return [head, `  - no table: under ${AFFORDABLE_MIN_SPELLS} spells`];
  }
  const cell = (name: string, k: ReturnType<typeof ajCell>, spells: Spell[]) => {
    const adv = k.table.advance;
    const curve = ajCurve(spells);
    return (
      `  - ${name}: ${k.events} events, ${k.table.months} months, advance at the table's end ` +
      `${num(adv[adv.length - 1] ?? 0)}, median ${monthsText(curve === null ? null : medianMonths(curve))}`
    );
  };
  return [
    head,
    cell(
      'unweighted (shipped)',
      c.unweighted,
      c.weighting.spells.map((s) => ({ ...s, w: 1 }))
    ),
    cell('weighted (check)', c.weighted, c.weighting.spells)
  ];
}

function perHomeLine(
  name: string,
  v: { dollars: number; provenance: Provenance },
  fixture: boolean
): string {
  return `- ${name}: $${num(Math.round(v.dollars))} per home, ${tierText(v.provenance, fixture)}, ${num(v.provenance.n)} records, ${windowText(v.provenance)}`;
}

/** The site draw's lines: with a draw, its tier, counts and terms; with none, an even draw at tier 4. */
function siteDrawLines(x: AffordableFitReportInput): string[] {
  const c = x.siteDrawLots;
  if (c === undefined) return [];
  const f = x.ctx.fixture;
  const d = x.model.siteDraw;
  const counts =
    `  - ${c.callRecords} call records on ${c.callLots} lots; ${c.inFit} lots in the fit; bought ` +
    `lots left out: ${c.leftOut.complete} complete, ${c.leftOut.notHostable} not hostable, ` +
    `${c.leftOut.outsideSizes} outside the call's sizes`;
  if (d === null) {
    return [
      `- site draw: an even draw, ${tierText({ tier: 4 }, f)}, ${c.bought} bought lots in the fit, ` +
        `under ${SITE_DRAW_MIN_LOTS}`,
      counts
    ];
  }
  const terms = d.terms.map((t) => `${t.feature} ${t.coef.map((k) => num(k)).join(', ')}`);
  return [
    `- site draw: ${tierText(d.provenance, f)}, ${c.bought} bought lots in the fit; terms by bin: ` +
      terms.join('; '),
    counts
  ];
}

function gapReadingLines(): string[] {
  const all = GAP_LOAN_READING.includesEarlier;
  const yes = (b: boolean) => (b ? 'yes' : 'no');
  return [
    `- gap loan reading: includes the earlier loans: ${all === null ? 'not stated / varies' : yes(all)}`,
    ...GAP_LOAN_READING.evaluations.map(
      (e) =>
        `  - ${e.project} (${e.file}, ${e.page}): includes the earlier loans: ${yes(e.includesEarlier)}; ` +
        `the final gap loan restates the preliminary: ${yes(e.finalRestatesPreliminary)}`
    )
  ];
}

function recordLines(x: AffordableFitReportInput): string[] {
  const r = x.record;
  const f = x.ctx.fixture;
  if (r === undefined) return ["- K1's fields: no funding record"];
  const d = DESIGN_FIGURES;
  const awards = bondAwards(x.records, x.ctx.asOf).map((a) => a.record.homes);
  const med = awards.length === 0 ? null : median(awards);
  const [lo, hi] = r.awardedHomesThreeYearRange;
  const pipeline = r.pipelineHomes.map((p) => `${num(p.homes)} on ${p.asOf}`).join(', ');
  // fundingRecordFields' order: awarded a year, its range, first try, own, State money, the
  // roster's when there is one, months from site to construction last.
  const pr = r.provenance;
  const tier = (i: number) => tierText(pr[i], f);
  const roster = r.pipelineHomes.length > 0 ? `, ${tier(5)}` : '';
  return [
    `- awardedHomesPerYear: ${num(r.awardedHomesPerYear)}, ${tier(0)}; three-year range ${num(lo)} to ${num(hi)}, ${tier(1)}`,
    '- ' +
      beside(
        `firstTryShare: ${r.firstTryShare.first} of ${r.firstTryShare.awarded}, ${tier(2)}`,
        `${d.firstTry.first} of ${d.firstTry.awarded}`,
        r.firstTryShare.first !== d.firstTry.first ||
          r.firstTryShare.awarded !== d.firstTry.awarded,
        f
      ),
    `- ownShare: ${r.ownShare.own} of ${r.ownShare.homes} homes, ${tier(3)}`,
    `- stateMoneyShare: ${r.stateMoneyShare.withState} of ${r.stateMoneyShare.awards} City-backed awards, ${tier(4)}`,
    '- ' +
      beside(
        `median award: ${num(med)} homes over ${awards.length} awards, ${tier(0)}`,
        `${d.medianAward.homes} homes over ${d.medianAward.awards} awards`,
        med !== d.medianAward.homes || awards.length !== d.medianAward.awards,
        f
      ),
    `- pipelineHomes: ${pipeline || 'none'}${roster}`,
    `- monthsSiteToConstruction: ${num(r.monthsSiteToConstruction.low)} to ${num(r.monthsSiteToConstruction.high)}, ${tierText(pr[pr.length - 1], f)}`
  ];
}

/** call.homes' count and median, beside the design's 22 sites on record on a live build. */
function callHomesText(homes: number[], fixture: boolean): string {
  const d = DESIGN_FIGURES.callHomes;
  return beside(
    `call.homes: ${homes.length} records, median ${medianOf(homes, 'homes')}`,
    `${d.records} on record, of ${d.low} to ${d.high} homes, with a median of ${d.median}`,
    homes.length !== d.records ||
      homes[0] !== d.low ||
      homes[homes.length - 1] !== d.high ||
      median(homes) !== d.median,
    fixture
  );
}

/** Section 23's lines: the affordable model's values, each beside its design figure on a live build. */
export function affordableFitReport(x: AffordableFitReportInput): string[] {
  const m = x.model;
  const f = x.ctx.fixture;
  const d = DESIGN_FIGURES;
  const closing = closingDaysOf(x.records);
  const permit = x.spells.filter((s) => s.stage === 'permitIssued');
  const permitCurve = permit.length === 0 ? null : ajCurve(permit);
  const permitMedian = permitCurve === null ? null : medianMonths(permitCurve);
  const gaps = phaseGapsOf(x.records);
  const early = Object.entries(checkApplications(x.records, x.file))
    .map(([p, n]) => `${p}: ${n}`)
    .join(', ');
  const years = m.yearsToConstruction;
  const own = m.own;
  return [
    `- records set aside, not new construction: ${x.setAside.records}, ${num(x.setAside.homes)} homes`,
    '',
    ...stageLines(x),
    '',
    ...constructionLines(x.construction),
    `- closingDays: ${m.closingDays.days.length} lags, ${closing.negative} negative left out, ` +
      `median ${medianOf(m.closingDays.days, 'days')}, ${tierText(m.closingDays.provenance, f)}; permit to construction start: ` +
      `${permit.length} cohort permitIssued spells, median ${monthsText(permitMedian)}`,
    perHomeLine('predevelopmentPerHome', m.predevelopmentPerHome, f),
    perHomeLine('acquisitionPerHome', m.acquisitionPerHome, f),
    perHomeLine('gapPerHome', m.gapPerHome, f),
    ...gapReadingLines(),
    '- ' +
      beside(
        `yearsToConstruction: ${num(years.years)} years, ${tierText(years.provenance, f)}, ${num(years.provenance.n)} records`,
        'five to seven',
        years.years < d.yearsToConstruction[0] || years.years > d.yearsToConstruction[1],
        f
      ),
    `- call: ${tierText(m.call.provenance, f)}, minHomes ${m.call.minHomes}, ` +
      beside(
        `maxHomes ${m.call.maxHomes}`,
        `1064 Mission, ${d.largestCityBacked} homes`,
        m.call.maxHomes !== d.largestCityBacked,
        f
      ) +
      '; ' +
      callHomesText(m.call.homes ?? [], f),
    ...siteDrawLines(x),
    `- own: ${num(own.perYear)} a year, ${tierText(own.provenance, f)}, ${own.homes.length} buildings, homes ${own.homes.join(', ') || 'none'}`,
    `- phaseGap: ${gaps.byPermit} by permit, ${gaps.byStart} by construction start, median ` +
      `${medianOf(gaps.days, 'days')}, ${tierText(m.phaseGap.provenance, f)}`,
    `- applications before the rounds file's first round, by programme: ${early || 'none'}`,
    ...recordLines(x)
  ];
}
