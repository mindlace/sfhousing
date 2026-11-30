/**
 * D1: an affordable record as the dataset's `AffordableInFlight` and as a new `AFF:` project
 * (spec §sec-if-d1, §sec-design-dataset).
 */
import type { ParcelId } from '../../../src/lib/data/parcel';
import type { AffordableInFlight, InFlightProject } from '../../../src/lib/timelapse/projects';
import type { Day, Stage } from '../../../src/lib/timelapse/types';
import { R2_POOLS } from './programmes';
import type { AffordableRecord, LoanKind } from './types';

/** Thrown on a record the dataset cannot carry; the message names the record. */
export class AffordableDatasetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AffordableDatasetError';
  }
}

/** Only new construction not yet complete reaches the dataset; a complete record serves the fit. */
export function loadsIntoDataset(r: AffordableRecord): boolean {
  return r.newConstruction && r.status !== 'complete';
}

function whole(r: AffordableRecord, what: string, n: number): number {
  if (!Number.isInteger(n)) {
    throw new AffordableDatasetError(`${r.id}: ${what} ${n} is not whole dollars`);
  }
  return n;
}

function sumOf(r: AffordableRecord, kinds: readonly LoanKind[], upTo: Day | null): number {
  return r.loans
    .filter((l) => kinds.includes(l.kind) && (upTo === null || l.day <= upTo))
    .reduce((s, l) => s + l.dollars, 0);
}

/**
 * R1's gap commitment: the final gap loan where the record has one, else the preliminary, plus
 * any additional gap loan. The builder has already taken out what a later loan includes.
 */
function gapCommitment(r: AffordableRecord): number {
  const final = r.loans.some((l) => l.kind === 'finalGap');
  return sumOf(r, [final ? 'finalGap' : 'preliminaryGap', 'additionalGap'], null);
}

/** A record in construction must have its construction start on record: D1 enters it on it. */
function checkStart(r: AffordableRecord): void {
  if (r.status === 'construction' && r.days.constructionStart === null) {
    throw new AffordableDatasetError(
      `${r.id}: in construction with no construction start on record`
    );
  }
}

/**
 * spent: the drawn or disbursed dollars of the record's latest MOHCD entry; null where none is
 * printed. stage: the stage the project carrying it is written at; cityCommitted is 0 exactly
 * when that is construction.
 */
export function affordableInFlight(
  r: AffordableRecord,
  asOf: Day,
  spent: number | null,
  stage: Stage
): AffordableInFlight {
  checkStart(r);
  r.loans.forEach((l) => whole(r, `the ${l.kind} loan`, l.dollars));
  if (spent !== null) whole(r, 'the spent amount', spent);
  if (r.origin === 'own' && (r.loans.length > 0 || r.cityCapital === true)) {
    throw new AffordableDatasetError(
      `${r.id}: origin own with ${r.loans.length > 0 ? 'a City loan' : 'City capital'} on record`
    );
  }
  const origin = r.origin ?? (r.site !== null ? 'site' : 'call');
  const cityBacked = origin !== 'own';
  const cityCommitted =
    cityBacked && stage !== 'construction' ? Math.max(0, gapCommitment(r) - (spent ?? 0)) : 0;
  const cityPaid = cityBacked ? sumOf(r, ['acquisition', 'predevelopment'], asOf) : 0;

  const awardedIds = new Set(
    r.applications.filter((a) => a.outcome === 'awarded').map((a) => a.programme)
  );
  const bondDays = r.applications
    .filter((a) => a.programme === 'federal-tax-credits' && a.outcome === 'awarded')
    .map((a) => a.day)
    .filter((d): d is Day => d !== null);
  return {
    origin,
    cityBacked,
    cityCommitted: whole(r, 'cityCommitted', cityCommitted),
    cityPaid: whole(r, 'cityPaid', cityPaid),
    awarded: R2_POOLS.filter((id) => awardedIds.has(id)),
    // The latest award day where several are recorded: the award the project builds on.
    bondAward: bondDays.length > 0 ? Math.max(...bondDays) : null,
    lost: r.applications.filter(
      (a) => a.programme === 'federal-tax-credits' && a.outcome === 'notAwarded'
    ).length,
    site: r.site
  };
}

/** The stage of a new `AFF:` project and the day it entered it. */
function stageOf(r: AffordableRecord, asOf: Day): { stage: Stage; day: Day } {
  checkStart(r);
  const d = r.days;
  if (d.constructionStart !== null) return { stage: 'construction', day: d.constructionStart };
  if (d.permitIssued !== null) return { stage: 'permitIssued', day: d.permitIssued };
  if (d.entitled !== null) return { stage: 'entitled', day: d.entitled };
  return { stage: 'preApplication', day: d.acquired ?? asOf };
}

/**
 * Stage the latest of construction, permitIssued, entitled, else preApplication on acquired or
 * asOf. A record in construction with no construction start fails. `spent` goes to
 * `affordableInFlight` with the stage written.
 */
export function affordableProject(
  r: AffordableRecord,
  o: { asOf: Day; parcelIds: ParcelId[]; existingUnits: number; spent: number | null }
): InFlightProject {
  const { stage, day } = stageOf(r, o.asOf);
  return {
    id: r.id,
    label: r.name,
    parcelIds: [...new Set(o.parcelIds)].sort(),
    pathway: 'streamlined',
    stage,
    history: { [stage]: day },
    units: r.homes,
    existingUnits: o.existingUnits,
    stories: null,
    storiesTier: null,
    multiPhase: false,
    phases: null,
    sources: r.sources.map((s) => ({ dataset: s.dataset, id: s.id })),
    quality: [],
    affordable: affordableInFlight(r, o.asOf, o.spent, stage)
  };
}
