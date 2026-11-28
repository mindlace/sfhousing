import {
  parseFundingDatesFile,
  type SourceCite,
  type SourceDates
} from '../../enrichment/funding-dates-schema';
import type { Bound, FundingFile } from '../../enrichment/funding-schema';
import { inflowArrivals } from '../../../src/lib/sim/world/rules/funding';
import type { Day } from '../../../src/lib/timelapse/time';
import type { Pool } from '../../../src/lib/timelapse/types';
import type { CalOutput } from './calibrate';
import { anniversary, fundingBoundsOf } from './funding';

export const FUNDING_DATES_PATH = 'pipeline/enrichment/funding-dates.json';

/**
 * F2: each source's arrival date and opening amount. A source with no entry arrives on the
 * dataset date's month and day and has no opening amount. `undefined` gives no entry; anything
 * else is validated.
 */
export function fundingDatesOf(raw: unknown): Record<string, SourceDates> {
  if (raw === undefined) return {};
  return parseFundingDatesFile(raw, FUNDING_DATES_PATH).sources;
}

export interface FundingDatesFindings {
  /** source ids with no entry, in funding order */
  missing: string[];
  disagree: { id: string; basis: SourceDates['ends']['basis']; kind: Bound['kind'] }[];
}

/** A bound the funding data has since been corrected on: the old bound's summary. */
export interface CorrectedBound {
  id: string;
  /** boundSummary of the old bound */
  before: string;
}
/**
 * The corrections this unit made to funding.json. The Housing Trust Fund ends on 30 June 2058,
 * by Charter section 16.110(h) as Proposition C (November 2026) amends it.
 */
export const CORRECTED_BOUNDS: readonly CorrectedBound[] = [
  { id: 'city-housing-trust-fund', before: 'ends 2043-06-30' }
];
/** Whether a disagreement is a problem (true) or only a warning line of the report (false). */
export const DISAGREEMENT_FAILS = true;

export interface PropCRecord {
  approved: boolean;
  certified: boolean;
  cite: SourceCite;
}
/**
 * The Department of Elections' record of Proposition C (2026): Measure C, "Contributions to the
 * Housing Trust Fund", YES 267,742 (81.80%) to NO 59,558 with all 514 precincts in; a majority
 * measure. Summary Report 13 of 23 November 2026 is the Department's latest published result on
 * the dataset date, every precinct reported; the Department certifies by 3 December 2026.
 */
export const PROP_C_RECORD: PropCRecord | null = {
  approved: true,
  certified: false,
  cite: {
    label:
      'Department of Elections, November 3, 2026 Consolidated General Election, Summary Report 13 ' +
      '(23 November 2026), Measure C',
    url: 'https://sfelections.org/results/20261103/data/20261123/summary.pdf',
    page: 'p. 16',
    retrieved: '2026-11-27'
  }
};

export interface StateMeasureRecord {
  /** null: the statewide result could not be read */
  passed: boolean | null;
  certified: boolean;
  /** null only when passed is null */
  cite: SourceCite | null;
}
/**
 * The Secretary of State's statewide result for Proposition 1 (3 November 2026), read in a browser
 * on 28 November 2026: "Unofficial Election Results", YES 7,912,420 (61.2%) to NO 5,013,260 with
 * all 23,860 precincts reporting as of 27 November 2026; a majority measure. The Secretary's
 * unprocessed-ballots report of the same day estimates 5,203 ballots left (and 42,318 left to
 * cure), far fewer than the 2,899,160 margin. Not yet certified: the Secretary certifies by
 * 11 December 2026. Revisit at certification (2026-12-11): set certified then, or, if the
 * certified result shows the measure failed, set passed to false.
 */
export const STATE_PROP_1_RECORD: StateMeasureRecord = {
  passed: true,
  certified: false,
  cite: {
    label:
      'California Secretary of State, State Ballot Measures, Statewide Results, 2026 General ' +
      'Election (unofficial results, 27 November 2026)',
    url: 'https://electionresults.sos.ca.gov/returns/ballot-measures',
    page: 'Proposition 1',
    retrieved: '2026-11-28'
  }
};

/** City sources in file order, then state, then federal. */
export function boundsOf(file: FundingFile): Record<string, Bound> {
  return fundingBoundsOf(file);
}

export function basisOf(kind: Bound['kind']): SourceDates['ends']['basis'] {
  return kind === 'ends' ? 'date' : kind === 'remaining' ? 'total' : 'none';
}

/** Whole dollars with thousands separators, without Intl (deterministic across runtimes). */
const money = (n: number): string => `$${String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',')}`;
const two = (n: number): string => String(n).padStart(2, '0');
const cited = (c: SourceCite): string => `${c.label}, ${c.page}`;
const DAY_MS = 86_400_000;

export function boundSummary(bound: Bound): string {
  if (bound.kind === 'ends') return `ends ${bound.on}`;
  if (bound.kind === 'remaining') return `remaining ${money(bound.dollars)}`;
  return 'no end';
}

export function fundingDatesFindings(
  entries: Record<string, SourceDates>,
  bounds: Record<string, Bound>
): FundingDatesFindings {
  const missing: string[] = [];
  const disagree: FundingDatesFindings['disagree'] = [];
  for (const [id, bound] of Object.entries(bounds)) {
    const entry = entries[id];
    if (!entry) missing.push(id);
    else if (entry.ends.basis !== basisOf(bound.kind)) {
      disagree.push({ id, basis: entry.ends.basis, kind: bound.kind });
    }
  }
  return { missing, disagree };
}

export function missingSentence(id: string): string {
  return `funding-dates.json has no entry for source ${id}`;
}

export function disagreementSentence(d: FundingDatesFindings['disagree'][number]): string {
  return `funding-dates.json says ${d.id} ends by ${d.basis}, but funding.json gives it a bound of kind ${d.kind}`;
}

export interface FundingDatesView {
  asOf: Day;
  entries: Record<string, SourceDates>;
  bounds: Record<string, Bound>;
  pools: readonly Pool[];
  /** Defaults to STATE_PROP_1_RECORD. */
  stateProp1?: StateMeasureRecord;
}

function stateProp1Line(r: StateMeasureRecord): string {
  if (r.passed === null || !r.cite) {
    return '- State Proposition 1 (2026): statewide result not read; not modelled';
  }
  const count = r.certified ? 'certified' : 'latest count, not yet certified';
  return r.passed
    ? `- State Proposition 1 (2026): in force, modelled as state-prop-1-2026 (${count}; ${cited(r.cite)})`
    : `- State Proposition 1 (2026): not in force; the statewide result shows it did not pass (${cited(r.cite)})`;
}

function sourceLine(id: string, e: SourceDates | undefined): string {
  if (!e) return `- ${id}: no entry (arrives on the dataset date, no opening)`;
  const opening = e.opening ? `${money(e.opening.dollars)} tier ${e.opening.tier}` : 'none';
  return (
    `- ${id}: arrives ${two(e.arrives.month)}-${two(e.arrives.day)} (${cited(e.arrives.cite)}); ` +
    `opening ${opening}; ends by ${e.ends.basis} (${cited(e.ends.cite)})`
  );
}

function inflowLine(pool: Pool, asOf: Day): string {
  const horizon = anniversary(asOf, 2) - 1;
  const byMonth = new Map<string, number>();
  for (const inflow of pool.inflows) {
    const dollars = inflow.kind === 'once' ? inflow.dollars : inflow.dollarsPerYear;
    for (const d of inflowArrivals(inflow, asOf, horizon)) {
      const key = new Date(d * DAY_MS).toISOString().slice(0, 7);
      byMonth.set(key, (byMonth.get(key) ?? 0) + dollars);
    }
  }
  if (byMonth.size === 0) return `- ${pool.id} inflows: none in two years`;
  const parts = [...byMonth.keys()].sort().map((k) => `${k} ${money(byMonth.get(k) ?? 0)}`);
  return `- ${pool.id} inflows: ${parts.join('; ')}`;
}

export function fundingDatesLines(view: FundingDatesView): string[] {
  const lines: string[] = [];
  for (const id of Object.keys(view.bounds)) lines.push(sourceLine(id, view.entries[id]));
  const debt = view.entries['city-debt'];
  if (debt && debt.opening === null) {
    lines.push(
      '- city-debt opening: the bond summary gives no issued and unspent amount; record not found'
    );
  }
  const prop = PROP_C_RECORD;
  if (prop) {
    lines.push(
      prop.approved
        ? `- Proposition C (2026): in current law (${
            prop.certified ? 'certified' : 'latest count, not yet certified'
          }; ${cited(prop.cite)})`
        : `- Proposition C (2026): not in current law; the record shows it did not pass (${cited(prop.cite)})`
    );
  }
  lines.push(stateProp1Line(view.stateProp1 ?? STATE_PROP_1_RECORD));
  for (const c of CORRECTED_BOUNDS) {
    const bound = view.bounds[c.id];
    if (bound) {
      lines.push(
        `- corrected ${c.id}: ${c.before} → ${boundSummary(bound)} (${cited(bound.cite)})`
      );
    }
  }
  for (const d of fundingDatesFindings(view.entries, view.bounds).disagree) {
    lines.push(`- warning: ${disagreementSentence(d)}`);
  }
  for (const pool of view.pools) lines.push(inflowLine(pool, view.asOf));
  return lines;
}

export function fundingDatesProblemsOf(view: FundingDatesView): string[] {
  if (Object.keys(view.entries).length === 0) return [];
  const f = fundingDatesFindings(view.entries, view.bounds);
  return [
    ...f.missing.map(missingSentence),
    ...(DISAGREEMENT_FAILS ? f.disagree.map(disagreementSentence) : [])
  ];
}

const viewOf = (out: CalOutput): FundingDatesView => ({
  asOf: out.calibration.asOf,
  entries: out.fundingDates,
  bounds: out.fundingBounds,
  pools: out.calibration.baselineFunding?.pools ?? []
});

/** No file read (no entries) reports nothing, as it raises no problem. */
const hasEntries = (out: CalOutput): boolean => Object.keys(out.fundingDates ?? {}).length > 0;

export function fundingDatesReport(out: CalOutput): string[] {
  return hasEntries(out) ? fundingDatesLines(viewOf(out)) : [];
}

/** On a live build every source needs an entry, so no entries names every source as missing. */
export function fundingDatesProblems(out: CalOutput): string[] {
  if (hasEntries(out)) return fundingDatesProblemsOf(viewOf(out));
  return out.profile === 'live' ? Object.keys(out.fundingBounds).map(missingSentence) : [];
}
