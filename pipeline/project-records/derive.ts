/**
 * deriveProjects (spec 2 internal types, 4.2-4.10): parse, link, per-project stages, ends, units
 * and population, the in-flight set, PRX master phasing, RHNA, then the ordered T3 file, the T4d
 * histories, the permits rows, report counts and the V21-V24 inputs. Pure and deterministic: raw
 * row order never matters (parseAll sorts canonically) and every iteration is over sorted keys.
 *
 * T14 (spec 4.11): each `pr.*` rule has one tally function below (`PR_TALLIES`), and each rule
 * that marks records adds its id to `Assessed.quality` where it acts; deriveProjects records every
 * tally once through `recordQuality` into the caller's counts.
 */
import type { ParcelId } from '../../src/lib/data/parcel';
import { parseRefiles, type RefileReview } from '../enrichment/refiles-schema';
import { DISTRICT_DEFAULT_MIN_UNITS } from '../../src/lib/generator/constants';
import { recordQuality } from '../lib/quality';
import { PR, PR_RULES, type PrRuleId } from '../lib/quality-rules/pr';
import type { InFlightProject, ProjectsFile, RecordedSize } from '../../src/lib/timelapse/projects';
import type { Day } from '../../src/lib/timelapse/time';
import { PATHWAYS, STAGE_ORDER } from '../../src/lib/timelapse/types';
import type {
  Pathway,
  ProjectHistoriesFile,
  ProjectHistory,
  Stage
} from '../../src/lib/timelapse/types';
import {
  cmp,
  descendantWarnings,
  historyQuality,
  inStageOrder,
  masterDa,
  orderHistoriesFile,
  orderProject,
  orderProjectsFile,
  permitRows,
  phaseMasters,
  projectQuality,
  qualityRulesOf,
  AffordableMergeError,
  checkUnscheduledNetted,
  homesBeyondMaster,
  mergeAffordableProjects,
  newAffordableProjects,
  shareExisting,
  type PermitOut
} from './assemble';
import { REFERRAL_TOLERANCE_DAYS, isNewConstructionPermit, pathwayOf } from './classify';
import { endOf } from './ends';
import {
  applyCapacity,
  baseStoriesAt,
  existingUnitsAt,
  grossUnits,
  inFlightStatus,
  isPopulation,
  labelOf,
  pipelineConflict,
  rollYearOf,
  sourcesOf,
  storiesDetail,
  carriedFiledUnits,
  countedRecords,
  firstFiledUnits,
  tiedSources,
  tiedUnitsAt,
  unitsAt,
  type Capacity,
  type InFlightStatus
} from './inflight';
import type { V2xInputs } from './invariants';
import { isSplitPart, linkProjects } from './link';
import {
  affordableBlockHomesOf,
  checkMultiphaseFile,
  netMasters,
  recordPhases,
  type Netting
} from './multiphase';
import { BuildError } from '../lib/build-error';
import type { AffordableRecord } from '../lib/affordable-records/types';
import { linkNoDateRows, rowKey } from './nodate';
import { resolveParcels } from './parcels';
import {
  currentReviews,
  lowConfidenceLine,
  firstRecordedDay,
  recordedSizes,
  refileCandidates,
  refileChains,
  refileLinks,
  reportedRecord,
  unreviewedLine
} from './refile';
import { supersessions } from './supersede';
import { fillPlaceholderValuations } from './valuation';
import {
  activityIndex,
  inferredLapse,
  lapseExit,
  lapseNoRule,
  lapseRule,
  parcelFamily,
  streamlinedLapse,
  type Activity
} from './lapse';
import { isoOf, parseAll } from './parse';
import { rhnaCompletedNet } from './rhna';
import {
  completeAt,
  evidenceApplies,
  evidenceDay,
  expiryApplies,
  expiryExit,
  expiryTest,
  indexHousing,
  verdictEnd,
  type AssessorCtx,
  type HousingIndex
} from './stale';
import {
  PPA_UMBRELLA_DAYS,
  clampStages,
  entitledDay,
  filedEvidenceDay,
  pipelineOnlyHistory,
  rawStages
} from './stages';
import type { ConstructionVerdict } from '../enrichment/construction-schema';
import type { LinkedProject, Parsed, PipelineRow, ProjectRecordsInput } from './types';

export type { PermitOut } from './assemble';

/**
 * D1: the affordable records deriveProjects merges into the projects file, with the spent amounts
 * by record id and the record ids that phases marked separate in multiphase.json cite.
 */
export interface AffordableInput {
  records: readonly AffordableRecord[];
  spent: ReadonlyMap<string, number | null>;
  separateRecords: ReadonlySet<string>;
  /** The record ids a `project:none` link sets apart from the projects on their lot (R1). */
  linkedToNone: ReadonlySet<string>;
  /** By record id, the larger filing a `part:` link says the record is one building of (R1). */
  partOf: ReadonlyMap<string, string>;
}

export interface DeriveResult {
  histories: ProjectHistory[];
  file: ProjectsFile;
  permits: PermitOut[];
  /** The caller's `opts.counts` (else a fresh object), with this run's counts written into it. */
  counts: Record<string, number>;
  warnings: string[];
  checks: V2xInputs;
}

/** Minified `projects.json`: T3 key order, `history` in `STAGE_ORDER`. */
export function serializeProjects(f: ProjectsFile): string {
  return JSON.stringify(orderProjectsFile(f));
}

/** Minified `project-histories.json`: T4d key order, stage maps in `STAGE_ORDER`, end `kind` first. */
export function serializeHistories(f: ProjectHistoriesFile): string {
  return JSON.stringify(orderHistoriesFile(f));
}

type Entered = Partial<Record<Stage, Day>>;
type Status = InFlightStatus | 'noDates';

const STATUSES: readonly Status[] = [
  'inFlight',
  'staleOpen',
  'netDropped',
  'ended',
  'noUnits',
  'noParcels',
  'notPopulation',
  'suspended',
  'superseded',
  'verifiedDead',
  'noDates'
];

/** Above this, `rhna.xdhtLagDays` warns (spec 4.9). */
const XDHT_LAG_WARN_DAYS = 120;

/** The nearest-rank percentile of `districtMaxStories` (large-site massing spec 4.3). */
const DISTRICT_MAX_STORIES_PERCENTILE = 0.9;

/**
 * `districtMaxStories` (large-site massing spec 4.3 step 3, 4.6): the nearest-rank 90th
 * percentile of tier-0 `stories` over the given records with `units >= DISTRICT_DEFAULT_MIN_UNITS`,
 * with its `n` and a tier-2 provenance. Undefined when no record qualifies. The caller passes the
 * in-flight and completed records, each once. Pure.
 */
export function districtMaxStories(
  records: readonly { units: number | null; stories: number | null; storiesTier: 0 | 3 | null }[]
): ProjectsFile['districtMaxStories'] {
  const xs = records
    .filter(
      (r) =>
        r.storiesTier === 0 &&
        r.stories !== null &&
        r.units !== null &&
        r.units >= DISTRICT_DEFAULT_MIN_UNITS
    )
    .map((r) => r.stories as number)
    .sort((a, b) => a - b);
  const n = xs.length;
  if (n === 0) return undefined;
  const stories = xs[Math.ceil(DISTRICT_MAX_STORIES_PERCENTILE * n) - 1];
  return {
    stories,
    n,
    provenance: {
      tier: 2,
      label: 'Default story limit for a large site without a height limit',
      sources: [
        {
          label: 'DataSF Building Permits (i98e-djp9), number_of_proposed_stories',
          url: 'https://data.sf.gov/d/i98e-djp9'
        }
      ],
      method:
        'Nearest-rank 90th percentile of the recorded proposed stories (tier 0) of in-flight and ' +
        `completed projects with at least ${DISTRICT_DEFAULT_MIN_UNITS} units.`,
      n
    }
  };
}

/** One linked project after stages, end, units and the population / in-flight decision. */
interface Assessed {
  /** The project after the capacity rules: a failing permit has null units, or its lot capacity. */
  proj: LinkedProject;
  /** Spec 4.8 capacity: the permits checked and the ones that failed (original units). */
  capacity: Pick<Capacity, 'checked' | 'failing' | 'skipped' | 'capped'>;
  pathway: Pathway | null;
  entered: Entered;
  /**
   * The spec 4.6 end; null for pipeline-only projects (they have no history). The in-flight
   * decision, DQ-2, V21 and the masters' exclusions read it.
   */
  end: ProjectHistory['end'] | null;
  /**
   * The T4d history's stage map and end: `entered` and `end`, then the stale-open rulings of spec
   * 4.6 (complete-from-evidence, statutory expiry, curated verdicts), which never touch an
   * in-flight project's history (T3 unchanged).
   */
  histEntered: Entered;
  histEnd: ProjectHistory['end'] | null;
  /** What the stale-open rulings saw and did (their T14 tallies). */
  stale: StaleState;
  /** Spec 4.7: an open end's `lastObserved` was raised to the latest entered day. */
  lastObservedRaised: boolean;
  clamped: Stage[];
  units: number | null;
  firstEntered: Day | null;
  rollYear: number;
  existingLatest: number;
  inPopulation: boolean;
  multiPhase: boolean;
  status: Status;
  /** Spec 4.8 stories, with the `pr.stories.parse-range` tally of the texts read. */
  stories: ReturnType<typeof storiesDetail>;
  /** T14 rule ids that changed or estimated one of this project's values (spec 4.11). */
  quality: Set<string>;
  /**
   * Refile-links spec, Tying: the filings this one replaced, oldest first; [] when none. Set on
   * the last project of an applied chain, whose history starts at the first filing.
   */
  tiedFrom: Assessed[];
  /**
   * Rule ids only the T4d history carries, merged into its `quality` by `history()`; the T3 project
   * never reads them (a tied history's merge clamp: the T3 stage map is the project's own).
   */
  historyOnly: Set<string>;
  /**
   * A tied chain's last project's own `filedUnits`, the Planning record it names and whether a
   * carry rule gave it, kept before it takes the first filing's carry rules (refile-links spec,
   * In flight: the present filing's size); null when untied.
   */
  ownFiled: { units: number | undefined; recordId: string | null; carried: boolean } | null;
}

/** Per history: which stale-open rule examined it (`*Of`) and which acted. */
interface StaleState {
  evidenceOf: boolean;
  evidence: 'xdht' | 'assessor' | null;
  /** The `bpa` ids of the xdht rows that dated an evidence completion (listed in `sources`). */
  evidenceBpas: string[];
  expiryOf: boolean;
  /** Excluded from the expiry test: a unit-bearing permit has a completion day (ruling 2). */
  expiryExcludedComplete: boolean;
  /** Unit-bearing permits whose deadline read a Table B bracket; those with no valuation. */
  expiryPermits: number;
  expiryNoValuation: number;
  expired: boolean;
  verdict: boolean;
  /** Ruling IL1: the history exited as an inferred lapse. */
  lapsed: boolean;
  /** Ruling SE1: the history exited at its streamlined expiry; or it was affordable-exempt. */
  streamlinedExpired: boolean;
  streamlinedExempt: boolean;
}

const NO_STALE: StaleState = {
  evidenceOf: false,
  evidence: null,
  evidenceBpas: [],
  expiryOf: false,
  expiryExcludedComplete: false,
  expiryPermits: 0,
  expiryNoValuation: 0,
  expired: false,
  verdict: false,
  lapsed: false,
  streamlinedExpired: false,
  streamlinedExempt: false
};

function firstDay(entered: Entered): Day | null {
  for (const s of STAGE_ORDER) if (entered[s] !== undefined) return entered[s] as Day;
  return null;
}

function lastStage(entered: Entered): Stage {
  let last: Stage | null = null;
  for (const s of STAGE_ORDER) if (entered[s] !== undefined) last = s;
  return last as Stage;
}

/** Every parsed record a project holds (spec 4.1: the records `pr.date.valid-range` marks). */
// Matched against `Parsed.clipped` by identity: linkProjects must pass the parsed objects through.
function heldRecords(proj: LinkedProject): object[] {
  return [
    ...proj.anchors,
    ...proj.satellites,
    ...proj.children,
    ...proj.sourceOnlyChildren,
    ...proj.reviews,
    ...proj.permits,
    ...proj.completions,
    ...proj.pipelineRows
  ];
}

/** Spec 4.7 in-flight decision; a population project with no entered stage is `noDates`. */
function statusOf(
  proj: LinkedProject,
  a: Pick<
    Assessed,
    'inPopulation' | 'end' | 'units' | 'existingLatest' | 'firstEntered' | 'multiPhase'
  >,
  pipelineCutoff: Day
): Status {
  if (a.inPopulation && a.firstEntered === null) return 'noDates';
  return inFlightStatus(proj, { ...a, pipelineCutoff });
}

/**
 * Street-type spellings (refile-links spec, In flight; ruling refile-links-13): DBI's form and the
 * Planning record's form of one type are one type, so each row's spellings map to its first.
 */
const STREET_TYPES: Readonly<Record<string, string>> = Object.fromEntries(
  (
    [
      ['AV', 'AVE', 'AVENUE'],
      ['BL', 'BLVD', 'BOULEVARD'],
      ['TR', 'TER', 'TERRACE'],
      ['WY', 'WAY'],
      ['ST', 'STREET'],
      ['DR', 'DRIVE'],
      ['CT', 'COURT'],
      ['PL', 'PLACE'],
      ['LN', 'LANE'],
      ['RD', 'ROAD'],
      ['CIR', 'CIRCLE', 'CR'],
      ['HWY', 'HIGHWAY', 'HY'],
      ['PLZ', 'PLAZA', 'PZ'],
      ['ALY', 'ALLEY', 'AL'],
      ['PKWY', 'PARKWAY', 'PK']
    ] as const
  ).flatMap((spellings) => spellings.map((s) => [s, spellings[0]]))
);

/**
 * A site key: the street name with its spaces removed, its street type (null for none) and the
 * street numbers it covers, inclusive.
 */
interface SiteKey {
  name: string;
  type: string | null;
  from: number;
  to: number;
}

/**
 * A "... TO BE ASSIGNED" placeholder street name (ruling refile-links-14): the words TO BE ASSIGNED
 * in a row, after at least one name word. Planning writes it "SITUS TO BE ASSIGNED", followed by a
 * type or unit text that the key cannot always tell apart ("NITB", "HW"), so the run of words is
 * matched, not the end of the text; a name that only contains ASSIGNED is not one.
 */
function isPlaceholder(words: readonly string[]): boolean {
  return words.some(
    (w, i) => i > 0 && w === 'TO' && words[i + 1] === 'BE' && words[i + 2] === 'ASSIGNED'
  );
}

/**
 * Refile-links spec, In flight: the site key of an address. Upper-cased, with a trailing ZIP and
 * ', SAN FRANCISCO[, CA]' stripped; the street number, or a recorded range such as '2146 - 2148';
 * the street name up to its first street type (never the name's first word), the type mapped to
 * one spelling and any text after it, such as a unit number, dropped; the name's spaces removed
 * (BAY SHORE is BAYSHORE). Null for no address: blank, no leading street number, street number
 * 0, or a '... TO BE ASSIGNED' placeholder name whatever its number (ruling refile-links-14).
 *
 * A type spelling counts only in the type position: after at least one word of the street's name,
 * and the first such word, so the name's own first word ("AL SCOMA WAY", "PLAZA ST", "DR MAYA
 * ANGELOU LN") is never read as a type and later words (a unit, "EAST", "OFF RAMP") are dropped.
 * In datasf-streets the only names with another type spelling after their first word are freeway
 * ramps and "TOLL PLAZA TUNNEL", which hold no homes.
 */
function siteKey(address: string | null): SiteKey | null {
  if (address === null) return null;
  const s = address
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .replace(/ \d{5}(-\d{4})?$/, '')
    .replace(/,? SAN FRANCISCO(,? CA)?$/, '')
    .replace(/,/g, ' ')
    .trim();
  const m = /^(\d+)[A-Z]?(?:\s*-\s*(\d+)[A-Z]?)?\s+(.+)$/.exec(s);
  if (m === null) return null;
  const a = Number(m[1]);
  const b = m[2] === undefined ? a : Number(m[2]);
  if (a === 0 && b === 0) return null;
  const words = m[3].split(' ').filter((w) => w !== '');
  if (words.length === 0 || isPlaceholder(words)) return null;
  const typeAt = words.findIndex((w, i) => i > 0 && STREET_TYPES[w] !== undefined);
  const name = typeAt === -1 ? words : words.slice(0, typeAt);
  const type = typeAt === -1 ? null : STREET_TYPES[words[typeAt]];
  return { name: name.join(''), type, from: Math.min(a, b), to: Math.max(a, b) };
}

/** One address: the same name, overlapping numbers, and the same type unless one has none. */
const sameSite = (x: SiteKey, y: SiteKey) =>
  x.name === y.name &&
  (x.type === null || y.type === null || x.type === y.type) &&
  x.from <= y.to &&
  y.from <= x.to;

/**
 * Refile-links spec, In flight (`pr.units.site-part`): where a project's new-construction permits,
 * whatever their status and whatever block they stand on, stand against its primary Planning
 * record. A permit stands on another site when every one of its address rows has an address
 * (`siteKey`) other than the record's, a row with no address never differing, and none of its
 * rows is on the record's block-lot (compared as recorded, no lineage). `other` when some permit
 * stands on another site; `same` when a permit was compared and none does; `none` when the record
 * has no address or no block-lot, or no permit has an address and a block-lot.
 */
function permitSite(proj: LinkedProject): 'none' | 'same' | 'other' {
  const planning = siteKey(proj.primary?.address ?? null);
  const lot = proj.primary?.blklot ?? null;
  if (planning === null || lot === null) return 'none';
  let compared = false;
  for (const permit of proj.permits) {
    if (!isNewConstructionPermit(permit)) continue;
    const keys = permit.rows.map((r) =>
      siteKey([r.streetNumber, r.streetName, r.streetSuffix].join(' '))
    );
    // A permit with no address on any row, or (ruling refile-links-14) no block-lot on any row,
    // gives no comparison.
    if (keys.every((k) => k === null) || permit.rows.every((r) => r.blklot === null)) continue;
    compared = true;
    // A row with no address never differs, so the permit differs only when every row does.
    const otherAddress = keys.every((k) => k !== null && !sameSite(k, planning));
    const onRecordLot = permit.rows.some((r) => r.blklot === lot);
    if (otherAddress && !onRecordLot) return 'other';
  }
  return compared ? 'same' : 'none';
}

/** A project's new-construction permits of its own. */
const newConstructionPermits = (proj: LinkedProject) =>
  proj.permits.filter(isNewConstructionPermit);

/**
 * Refile-links spec, In flight, the second site test of `pr.units.site-part` (owner's ruling 18):
 * a project with a primary Planning record (the count the test reads as a site's), a
 * new-construction permit of its own and fewer homes at permit filing than its present filing
 * proposed (ruling refile-links-15), on one of whose parcels (`parcelIds`)
 * another project holds a new-construction permit filed (`filedDay`) on or after the project's
 * first recorded day (`firstRecordedDay`), counts a site whose other buildings are permitted as
 * projects of their own; its permit count is one building's. A permit stands on the parcels its
 * address rows' block-lots resolve to, as linking reads them; its status is not read. A project in
 * the same reviewed refile chain (`chainOf`) is the same project, not another; any other project
 * is, in flight or not, a split part of the same Planning record included. A permit with no
 * filed day, or a project with no first recorded day, gives no comparison.
 */
function markSiteParts(
  assessed: readonly Assessed[],
  chainOf: ReadonlyMap<string, readonly string[]>,
  resolve: (blklots: string[]) => ParcelId[]
): void {
  // Each parcel's new-construction permits: the filed day and the holding project.
  const onParcel = new Map<ParcelId, { filed: Day; holder: string }[]>();
  for (const a of assessed) {
    for (const permit of newConstructionPermits(a.proj)) {
      if (permit.filedDay === null) continue;
      const lots = [...new Set(permit.rows.flatMap((r) => (r.blklot === null ? [] : [r.blklot])))];
      for (const parcel of new Set(resolve(lots.sort(cmp)))) {
        const list = onParcel.get(parcel) ?? [];
        list.push({ filed: permit.filedDay, holder: a.proj.id });
        onParcel.set(parcel, list);
      }
    }
  }
  for (const a of assessed) {
    if (a.quality.has(PR.unitsSitePart) || a.proj.primary === null) continue;
    if (newConstructionPermits(a.proj).length === 0) continue;
    // Ruling refile-links-15: only a project with fewer homes at permit filing than its present
    // filing proposed; one that grew keeps its entry, as one building cannot outgrow its site.
    const permitUnits = unitsAt(a.proj).permitFiled;
    const present = presentFiledUnits(a);
    if (permitUnits === undefined || present === undefined || permitUnits >= present) continue;
    const first = firstRecordedDay(a.proj);
    if (first === null) continue;
    const same = new Set(chainOf.get(a.proj.id) ?? [a.proj.id]);
    const other = a.proj.parcelIds.some((parcel) =>
      (onParcel.get(parcel) ?? []).some((x) => !same.has(x.holder) && x.filed >= first)
    );
    if (other) a.quality.add(PR.unitsSitePart);
  }
}

function assess(
  cap: Capacity,
  input: ProjectRecordsInput,
  parsed: Parsed,
  ppaLag: number,
  pipelineCutoff: Day
): Assessed {
  const { proj } = cap;
  const pathway = pathwayOf(proj);
  const pipelineOnly = proj.kind === 'pipelineOnly';
  let entered: Entered;
  let clamped: Stage[] = [];
  if (pipelineOnly) {
    entered = pipelineOnlyHistory(proj.pipelineRows[0]) ?? {};
  } else {
    ({ entered, clamped } = clampStages(rawStages(proj, pathway)));
  }
  let end = pipelineOnly ? null : endOf(proj, entered, { asOf: input.asOf, ppaLag });
  // Spec 4.7: a forward clamp or an undated source can enter a stage after the latest date
  // `lastObserved` reads; an open history's `lastObserved` is raised to its latest entered day.
  let lastObservedRaised = false;
  if (end !== null && end.kind === 'open') {
    const latest = Math.max(...Object.values(entered));
    const raised = Math.min(input.asOf, Math.max(end.lastObserved, latest));
    if (raised > end.lastObserved) {
      end = { kind: 'open', lastObserved: raised };
      lastObservedRaised = true;
    }
  }
  const units = grossUnits(proj);
  const firstEntered = firstDay(entered);
  const rollYear =
    firstEntered === null ? input.latestRollYear : rollYearOf(firstEntered, input.latestRollYear);
  const existingAtFiling = existingUnitsAt(proj.parcelIds, rollYear, input.assessorUnits);
  const existingLatest = existingUnitsAt(proj.parcelIds, input.latestRollYear, input.assessorUnits);
  const inPopulation = isPopulation(proj, units, existingAtFiling);
  // A PRX row joined to a fetched permit is an ordinary graph project (Ruling F1).
  const multiPhase = pipelineOnly && proj.pipelineRows[0].prx;
  const status = statusOf(
    proj,
    { inPopulation, end, units, existingLatest, firstEntered, multiPhase },
    pipelineCutoff
  );
  const stories = storiesDetail(proj);
  const quality = new Set<string>();
  // `parsed.clipped` holds the records as parsed, so read them off the project as linked.
  if (heldRecords(cap.original).some((r) => parsed.clipped.has(r))) quality.add(PR.dateValidRange);
  // Main's ruling 4: a project holding a permit whose placeholder valuation was replaced.
  if (cap.original.permits.some((q) => parsed.placeholderPermits.has(q.number))) {
    quality.add(PR.permitsPlaceholderValuation);
  }
  if (clamped.length > 0) quality.add(PR.stagesForwardClamp);
  if (lastObservedRaised) quality.add(PR.stagesLastObservedClamp);
  if (stories.discarded > 0) quality.add(PR.storiesParseRange);
  if (proj.crossBlock.dropped.length > 0) quality.add(PR.parcelsCrossBlock);
  if (cap.failing.length > 0) quality.add(cap.capped ? PR.unitsCapacityCap : PR.unitsCapacity);
  // Ruling S2: a split part holds only its own permits, so the whole PRJ's proposed units are not
  // its filing-stage size; its history's `unitsAt.filed` is its next recorded count, or omitted
  // when it has none (Ruling U1; T4d only, see T4D_ONLY_QUALITY).
  if (isSplitPart(proj.id) && filedUnitsSource(proj)) quality.add(PR.unitsSplitFiled);
  // Ruling F1a: a primary PRJ `number_of_units_prop` of 0 is not a recorded size (spec 4.8 units
  // rule 2 needs > 0); the history's `unitsAt.filed` is its next recorded count, or omitted when it
  // has none (Ruling U1; T4d only). A split part is counted under
  // pr.units.split-filed only, which is checked first.
  else if (proj.primary?.unitsProp === 0) quality.add(PR.unitsFiledZero);
  // Refile-links spec, Several Planning records: the history's `unitsAt.filed` is its earliest
  // opened Planning record's count above 0 (T4d only). Neither carry rule above fires with it.
  else if (firstFiledUnits(proj).earliest) quality.add(PR.unitsFiledEarliest);
  // Refile-links spec, In flight: a permit at another address is one building of a larger site,
  // so the project gets no `resized` entry and the resize fit leaves its first pair out (T4d only).
  if (permitSite(proj) === 'other') quality.add(PR.unitsSitePart);
  return {
    proj,
    capacity: {
      checked: cap.checked,
      failing: cap.failing,
      skipped: cap.skipped,
      capped: cap.capped
    },
    pathway,
    entered,
    end,
    histEntered: entered,
    histEnd: end,
    stale: { ...NO_STALE },
    lastObservedRaised,
    clamped,
    units,
    firstEntered,
    rollYear,
    existingLatest,
    inPopulation,
    multiPhase,
    status,
    stories,
    quality,
    tiedFrom: [],
    historyOnly: new Set(),
    ownFiled: null
  };
}

/** Spec 4.8 `unitsAt.filed` has a source: the primary PRJ's `number_of_units_prop` is recorded. */
function filedUnitsSource(proj: LinkedProject): boolean {
  return (proj.primary?.unitsProp ?? null) !== null;
}

/** The history's end (and stage map) replaced by a stale-open rule, which the history carries. */
function replaceEnd(a: Assessed, end: ProjectHistory['end'], entered: Entered, id: string): void {
  a.histEnd = end;
  a.histEntered = entered;
  a.quality.add(id);
  // The raised lastObserved value is gone with the open end.
  a.quality.delete(PR.stagesLastObservedClamp);
}

/**
 * Spec 4.6 statutory expiry (Ruling E2) on an open history, in flight or not (Ruling I4): true
 * when it exited `expired`.
 */
function applyExpiry(a: Assessed, asOf: Day): boolean {
  const st = a.stale;
  if (a.histEnd === null || !expiryApplies(a.histEntered, a.histEnd)) return false;
  st.expiryOf = true;
  const t = expiryTest(a.proj, asOf);
  st.expiryPermits = t.permits;
  st.expiryNoValuation = t.noValuation;
  st.expiryExcludedComplete = t.excludedComplete;
  const end = t.day === null ? null : expiryExit(a.histEntered, t.day);
  if (end === null) return false;
  st.expired = true;
  replaceEnd(a, end, a.histEntered, PR.stagesStatutoryExpiry);
  return true;
}

/** What Rulings IL1 and SE1 read about the other projects (spec 4.6). */
interface LapseInput {
  asOf: Day;
  family: (proj: LinkedProject) => ReadonlySet<ParcelId>;
  index: ReadonlyMap<ParcelId, readonly Activity[]>;
  daParcels: ReadonlySet<ParcelId>;
}

/**
 * Ruling SE1 on an open history, in flight or not: true when it exited at its streamlined expiry.
 * An affordable-exempt history is marked (`stale.streamlinedExempt`) and stays open.
 */
function applyStreamlined(a: Assessed, ctx: LapseInput): boolean {
  const t = streamlinedLapse(a.proj, a.pathway, a.histEntered, a.histEnd, {
    family: ctx.family(a.proj),
    daParcels: ctx.daParcels
  });
  if (t === null) return false;
  if (t.exempt) {
    a.stale.streamlinedExempt = true;
    return false;
  }
  if (t.day > ctx.asOf) return false;
  a.stale.streamlinedExpired = true;
  replaceEnd(a, lapseExit(t.day), a.histEntered, PR.stagesStreamlinedExpiry);
  return true;
}

/**
 * Ruling C3c: a curated `dead` verdict on an in-flight project's open history applies as on any
 * other, through the same `verdictEnd` (exit `withdrawn` at the last entered stage, dated
 * min(`checked`, max(`lastObserved`, its permits' statutory expiry)), Rulings C3d, C3e); true when
 * it did, and the caller takes the project out of flight. A `complete` or `unknown` verdict is left
 * for the not-applied warning.
 */
function applyDeadVerdict(
  a: Assessed,
  verdicts: Map<string, ConstructionVerdict>,
  asOf: Day,
  warnings: string[]
): boolean {
  const v = verdicts.get(a.proj.id);
  if (v === undefined || v.verdict !== 'dead' || a.histEnd?.kind !== 'open') return false;
  verdicts.delete(a.proj.id);
  const r = verdictEnd(a.proj, a.histEntered, v, asOf, a.histEnd.lastObserved);
  if (r === null) return false;
  if ('skip' in r) {
    warnings.push(`construction-verified.json: ${v.id}: ${r.skip}; not applied`);
    return false;
  }
  a.stale.verdict = true;
  if (r.clamped) {
    a.clamped = [...a.clamped, 'complete'];
    a.quality.add(PR.stagesForwardClamp);
  }
  replaceEnd(a, r.end, r.entered, PR.stagesVerifiedConstruction);
  return true;
}

/**
 * Spec 4.6 stale open histories, in order, on a history whose project is not in flight: (1)
 * completion from construction evidence (Ruling C2), (2) the statutory permit expiry exit (Ruling
 * E2; a building shown finished is not expired), (3) the curated verdict for its id (Ruling C3),
 * taken from `verdicts` when it meets an open history. A replaced open end drops
 * `pr.stages.last-observed-clamp` (its value is gone). A completion here sets `entered.complete`
 * but never `unitsAt.complete` (no units were certified; see `history`). An in-flight project's
 * history gets (2) only (`applyExpiry`, Ruling I4).
 */
function applyStale(
  a: Assessed,
  ctx: { asOf: Day; housing: HousingIndex; assessor: AssessorCtx },
  verdicts: Map<string, ConstructionVerdict>,
  warnings: string[]
): void {
  const st = a.stale;
  const replace = (end: ProjectHistory['end'], entered: Entered, id: string) =>
    replaceEnd(a, end, entered, id);
  const clampedComplete = () => {
    a.clamped = [...a.clamped, 'complete'];
    a.quality.add(PR.stagesForwardClamp);
  };
  const complete = (day: Day, id: string) => {
    const c = completeAt(a.histEntered, day);
    if (c.clamped) clampedComplete();
    replace({ kind: 'complete', day: c.entered.complete as Day }, c.entered, id);
  };
  if (a.histEnd === null) return;
  if (evidenceApplies(a.proj, a.histEntered, a.histEnd)) {
    st.evidenceOf = true;
    const ev = evidenceDay(a.proj, a.histEntered, a.units ?? 0, ctx);
    if (ev !== null) {
      st.evidence = ev.source;
      st.evidenceBpas = ev.bpas;
      complete(ev.day, PR.stagesCompleteFromEvidence);
    }
  }
  applyExpiry(a, ctx.asOf);
  const v = verdicts.get(a.proj.id);
  if (v === undefined || a.histEnd.kind !== 'open') return;
  verdicts.delete(a.proj.id);
  const r = verdictEnd(a.proj, a.histEntered, v, ctx.asOf, a.histEnd.lastObserved);
  if (r === null) return;
  if ('skip' in r) {
    warnings.push(`construction-verified.json: ${v.id}: ${r.skip}; not applied`);
    return;
  }
  st.verdict = true;
  if (r.clamped) clampedComplete();
  replace(r.end, r.entered, PR.stagesVerifiedConstruction);
}

/**
 * A history's `sources` plus the xdht-4php rows that dated its evidence completion (Ruling C2),
 * as `{ dataset: 'xdht-4php', id: <bpa>, key: 'bpa' }`; unique, and sorted as `sourcesOf` unless
 * `keepOrder` (a tied history's sources run oldest filing first; the rows append after them).
 */
function withEvidenceSources(
  sources: ProjectHistory['sources'],
  bpas: readonly string[],
  keepOrder = false
): ProjectHistory['sources'] {
  if (bpas.length === 0) return sources;
  const all = [...sources, ...bpas.map((id) => ({ dataset: 'xdht-4php', id, key: 'bpa' }))];
  const seen = new Map<string, ProjectHistory['sources'][number]>();
  for (const s of all) {
    const k = `${s.dataset}\0${s.id}\0${s.key ?? ''}`;
    if (!seen.has(k)) seen.set(k, s);
  }
  const unique = [...seen.values()];
  if (keepOrder) return unique;
  return unique.sort(
    (x, y) => cmp(x.dataset, y.dataset) || cmp(x.id, y.id) || cmp(x.key ?? '', y.key ?? '')
  );
}

/** The rules that replace a history's `unitsAt.filed` with a carried count (Ruling U1). */
const CARRY_RULES = [PR.unitsSplitFiled, PR.unitsFiledZero] as const;

/** The rules a tied history takes from its first filing, whose `filed` it carries. */
const FIRST_FILING_RULES = [...CARRY_RULES, PR.unitsFiledEarliest] as const;

/** A history's `unitsAt` before its `filed` rules: no `complete` that no certificate dated. */
function stageUnits(a: Assessed): Partial<Record<Stage, number>> {
  const at = unitsAt(a.proj);
  // A completion from evidence or a verdict certifies no units, so it sets no unitsAt.complete.
  const ruled = a.stale.evidence !== null || a.stale.verdict;
  if (a.histEntered.complete === undefined || ruled) delete at.complete;
  return at;
}

/** A filing's own `unitsAt.filed` after its carry rules; undefined when it has none. */
function filedUnits(a: Assessed): number | undefined {
  const at = stageUnits(a);
  if (CARRY_RULES.some((id) => a.quality.has(id))) {
    // Ruling U1: the Planning value is not this history's size at filing; carry the next
    // recorded count (its own permits, else its certified completion) backwards, if any.
    return carriedFiledUnits(at) ?? undefined;
  }
  return at.filed;
}

/**
 * The Planning record a filing's `filedUnits` names: the earliest one stating a count when
 * `pr.units.filed-earliest` holds (refile-links spec, Several Planning records), else the primary.
 */
function filedRecord(a: Assessed): string | null {
  if (a.quality.has(PR.unitsFiledEarliest)) return firstFiledUnits(a.proj).recordId;
  return a.proj.primary?.recordId ?? null;
}

/** The present filing's own units at filing: the last re-file's for a tied project. */
function presentFiledUnits(a: Assessed): number | undefined {
  return a.ownFiled === null ? filedUnits(a) : a.ownFiled.units;
}

/** Whether a carry rule gave a filing's `filedUnits` (Ruling U1). */
function carried(a: Assessed): boolean {
  return CARRY_RULES.some((id) => a.quality.has(id));
}

/** The Planning record of `presentFiledUnits`. */
function presentFiledRecord(a: Assessed): string | null {
  return a.ownFiled === null ? filedRecord(a) : a.ownFiled.recordId;
}

/**
 * A T3 project's earlier sizes (refile-links spec, In flight): a `refiled` entry per filing it
 * replaced, until the next filing's first recorded day (`firstRecordedDay`), and a `resized`
 * entry when its present filing's units at filing differ from its units at permit filing, until
 * the permit's filing day. A multi-phase project, or one whose units at filing a carry rule gave
 * (its history's or, for a tied project, its present filing's own), gets no `resized` entry: those
 * units are a whole site's or a later record's, not a change of this project's size.
 */
function sizesOf(a: Assessed): RecordedSize[] | undefined {
  const filings = [...a.tiedFrom, a];
  const replaced = a.tiedFrom.flatMap((t, i) => {
    const until = firstRecordedDay(filings[i + 1].proj);
    const recordId = filedRecord(t);
    if (recordId === null || until === null) return [];
    return [{ units: filedUnits(t) ?? null, stories: t.stories.stories, until, recordId }];
  });
  const present = presentFiledUnits(a);
  const presentRecord = presentFiledRecord(a);
  const permitUnits = unitsAt(a.proj).permitFiled;
  const permitDay = a.entered.permitFiled;
  const noResize =
    a.multiPhase ||
    carried(a) ||
    (a.ownFiled?.carried ?? false) ||
    a.quality.has(PR.unitsSitePart) ||
    a.quality.has(PR.unitsAddition);
  const resized =
    !noResize &&
    present !== undefined &&
    permitDay !== undefined &&
    permitUnits !== undefined &&
    present !== permitUnits &&
    presentRecord !== null
      ? { units: present, until: permitDay, recordId: presentRecord }
      : null;
  return recordedSizes({ replaced, resized });
}

function history(a: Assessed, input: ProjectRecordsInput): ProjectHistory {
  const own = stageUnits(a);
  const filed = filedUnits(a);
  delete own.filed;
  if (filed !== undefined) own.filed = filed;
  // A tied history's size at filing is its first filing's (refile-links spec, Tying).
  const tied = a.tiedFrom.length > 0;
  const at = tied ? tiedUnitsAt(own, filedUnits(a.tiedFrom[0])) : own;
  const sources = tied
    ? tiedSources([...a.tiedFrom.map((t) => t.proj), a.proj])
    : sourcesOf(a.proj);
  return {
    id: a.proj.id,
    pathway: a.pathway,
    parcelIds: [...a.proj.parcelIds],
    entered: inStageOrder(a.histEntered),
    end: a.histEnd as ProjectHistory['end'],
    unitsAt: inStageOrder(at),
    existingUnits: existingUnitsAt(a.proj.parcelIds, a.rollYear, input.assessorUnits),
    storiesProposed: a.stories.stories,
    baseStoriesAtFiling: baseStoriesAt(a.proj.parcelIds, a.rollYear, input.baseStories),
    sources: withEvidenceSources(sources, a.stale.evidenceBpas, tied),
    quality: historyQuality(new Set([...a.quality, ...a.historyOnly])),
    planningProposed: a.proj.primary
      ? { units: a.proj.primary.unitsProp, affordable: a.proj.primary.affordableProp }
      : null
  };
}

/** One rule's `recordQuality` input; `sample` is the affected ids (recordQuality sorts them). */
interface Tally {
  fired: number;
  of: number;
  units?: number;
  unitsOf?: number;
  sample: string[];
}

/** What the tallies read: the run's parse, assessed projects and outputs. */
interface TallyInput {
  parsed: Parsed;
  assessed: readonly Assessed[];
  /** Assessed projects that became a history. */
  withHistory: readonly Assessed[];
  /** Assessed projects that became a T3 project, with it. */
  inFlight: readonly { a: Assessed; p: InFlightProject }[];
  /**
   * DQ-2 (spec 4.2 step 10): the no-date rows joined to a project (by the joined project's id)
   * and the ones dropped (by their `CASE:` id).
   */
  noDate: {
    linked: readonly { id: string; row: PipelineRow }[];
    dropped: readonly { id: string; row: PipelineRow }[];
  };
  /** Spec 4.10.2 DA netting of every master in flight before netting, in id order. */
  netting: readonly Netting[];
  /** Ruling SP1: the in-flight PRJ-anchored projects tested and the superseded ids. */
  supersede: { tested: number; superseded: readonly string[] };
  /** Spec 4.3: rows of `rhnaCompletedNet.byTier` counted as tier not recorded. */
  rhna: { fired: number; of: number; sample: string[] };
  /** Refile-links spec: the re-file candidates found. */
  refiles: { candidates: number };
}

/**
 * Spec 4.2: min(affordableProp, units) from the primary Planning record; null for a split part, a
 * multiPhase master, no primary record, or a value that is not a non-negative integer.
 */
export function affordableHomesOf(
  proj: LinkedProject,
  multiPhase: boolean,
  units: number
): { value: number | null; clamped: boolean } {
  const raw = proj.primary?.affordableProp ?? null;
  if (isSplitPart(proj.id) || multiPhase || raw === null || !Number.isInteger(raw) || raw < 0) {
    return { value: null, clamped: false };
  }
  return raw > units ? { value: units, clamped: true } : { value: raw, clamped: false };
}

/** Σ of the positive values; null and negative count as 0. */
function positiveSum(xs: Iterable<number | null>): number {
  let s = 0;
  for (const x of xs) if (x !== null && x > 0) s += x;
  return s;
}

/** The capacity tallies: failing permits of the projects on one branch, of all checked permits. */
function capacityTally(assessed: readonly Assessed[], capped: boolean): Tally {
  const checked = assessed.flatMap((a) => a.capacity.checked);
  const on = assessed.filter((a) => a.capacity.capped === capped);
  const failing = on.flatMap((a) => a.capacity.failing);
  return {
    fired: failing.length,
    of: checked.length,
    units: positiveSum(failing.map((q) => q.proposedUnits)),
    unitsOf: positiveSum(checked.map((q) => q.proposedUnits)),
    sample: on.filter((a) => a.capacity.failing.length > 0).map((a) => a.proj.id)
  };
}

/**
 * One tally per `pr.*` rule (spec 4.11 `of` column and on-records text). A later task that gives a
 * rule its behaviour replaces that rule's entry; the record ids it marks go in `Assessed.quality`.
 */
const PR_TALLIES: Record<PrRuleId, (t: TallyInput) => Tally> = {
  // Spec 4.1: non-empty date values parsed; values treated as missing; source record ids.
  [PR.dateValidRange]: ({ parsed }) => ({ ...parsed.dates }),
  // Spec 4.1 valuation (main's ruling 4): permits with a revised_cost; the placeholders under
  // $1,000 replaced by estimated_cost; their permit numbers (the projects holding one carry it).
  [PR.permitsPlaceholderValuation]: ({ parsed }) => ({ ...parsed.placeholderValuation }),
  // Spec 4.8: story values parsed from text, over the projects that became a record; values
  // outside 1..80 discarded; their project ids.
  [PR.storiesParseRange]: ({ withHistory, inFlight }) => {
    const recorded = new Set<Assessed>([...withHistory, ...inFlight.map((x) => x.a)]);
    let fired = 0;
    let of = 0;
    const sample: string[] = [];
    for (const a of recorded) {
      of += a.stories.parsed;
      fired += a.stories.discarded;
      if (a.stories.discarded > 0) sample.push(a.proj.id);
    }
    return { fired, of, sample };
  },
  // Spec 4.5: histories with at least one clamped stage, of histories.total.
  [PR.stagesForwardClamp]: ({ withHistory }) => {
    const sample = withHistory.filter((a) => a.clamped.length > 0).map((a) => a.proj.id);
    return { fired: sample.length, of: withHistory.length, sample };
  },
  // Spec 4.7: open histories; the ones whose `lastObserved` was raised (they and their T3
  // project carry the id); their ids.
  [PR.stagesLastObservedClamp]: ({ withHistory }) => {
    const open = withHistory.filter((a) => a.histEnd?.kind === 'open');
    const sample = open.filter((a) => a.lastObservedRaised).map((a) => a.proj.id);
    return { fired: sample.length, of: open.length, sample };
  },
  // Spec 4.6 Ruling C2 (main's ruling 1): of the histories that entered construction; the ones
  // completed from evidence (they carry the id); their ids.
  [PR.stagesCompleteFromEvidence]: ({ withHistory }) => {
    const of = withHistory.filter((a) => a.entered.construction !== undefined);
    const sample = of.filter((a) => a.stale.evidence !== null).map((a) => a.proj.id);
    return { fired: sample.length, of: of.length, sample };
  },
  // Spec 4.6 Ruling E2 (main's ruling 1): of the histories that entered permitIssued (or
  // construction, which a site permit's FCD can enter without an issue day); the ones exited
  // expired, in flight or not (they carry the id); their ids.
  [PR.stagesStatutoryExpiry]: ({ withHistory }) => {
    const of = withHistory.filter(
      (a) => a.entered.permitIssued !== undefined || a.entered.construction !== undefined
    );
    const sample = of.filter((a) => a.stale.expired).map((a) => a.proj.id);
    return { fired: sample.length, of: of.length, sample };
  },
  // Ruling E2 (observe; no record carries it): the unit-bearing permits of those histories whose
  // deadline read a Table B bracket; the ones with no valuation (middle bracket); their history
  // ids.
  [PR.stagesExpiryNoValuation]: ({ withHistory }) => {
    const of = withHistory.filter((a) => a.stale.expiryOf);
    return {
      fired: of.reduce((n, a) => n + a.stale.expiryNoValuation, 0),
      of: of.reduce((n, a) => n + a.stale.expiryPermits, 0),
      sample: of.filter((a) => a.stale.expiryNoValuation > 0).map((a) => a.proj.id)
    };
  },
  // Spec 4.6 Ruling IL1: of the discretionary histories that entered entitled; the ones exited as
  // an inferred lapse (they carry the id); their ids.
  [PR.stagesInferredLapse]: ({ withHistory }) => {
    const of = withHistory.filter(
      (a) => lapseRule(a.proj, a.pathway) === 'inferred' && a.entered.entitled !== undefined
    );
    const sample = of.filter((a) => a.stale.lapsed).map((a) => a.proj.id);
    return { fired: sample.length, of: of.length, sample };
  },
  // Spec 4.6 Ruling SE1: of the streamlined histories that entered entitled; the ones exited at
  // their statutory term, in flight or not (they carry the id); their ids.
  [PR.stagesStreamlinedExpiry]: ({ withHistory }) => {
    const of = withHistory.filter(
      (a) => lapseRule(a.proj, a.pathway) === 'streamlined' && a.entered.entitled !== undefined
    );
    const sample = of.filter((a) => a.stale.streamlinedExpired).map((a) => a.proj.id);
    return { fired: sample.length, of: of.length, sample };
  },
  // Spec 4.6 Rulings C3, C3b: of the histories that entered construction (complete-from-
  // evidence's denominator); fired = every verdict applied to an open history, at whatever stage
  // (they carry the id); their ids.
  [PR.stagesVerifiedConstruction]: ({ withHistory }) => {
    const of = withHistory.filter((a) => a.entered.construction !== undefined);
    const sample = withHistory.filter((a) => a.stale.verdict).map((a) => a.proj.id);
    return { fired: sample.length, of: of.length, sample };
  },
  // Spec 4.7 Ruling SP1 (no record carries it): of the in-flight PRJ-anchored projects tested; the
  // ones superseded by a later refiling; their ids.
  [PR.projectsSuperseded]: ({ supersede }) => ({
    fired: supersede.superseded.length,
    of: supersede.tested,
    sample: [...supersede.superseded]
  }),
  // Refile-links spec, Tying: of the histories; the ones tied from an earlier filing (they carry
  // the id); their ids.
  // Ruling refile-links-16: of the histories; the ones whose record a review labels an addition to
  // an earlier project's building (they carry the id); their ids.
  [PR.unitsAddition]: ({ withHistory }) => {
    const sample = withHistory.filter((a) => a.quality.has(PR.unitsAddition)).map((a) => a.proj.id);
    return { fired: sample.length, of: withHistory.length, sample };
  },
  [PR.historyRefiled]: ({ withHistory }) => {
    const sample = withHistory
      .filter((a) => a.quality.has(PR.historyRefiled))
      .map((a) => a.proj.id);
    return { fired: sample.length, of: withHistory.length, sample };
  },
  // Spec 4.8 capacity: permits with recorded stories and units on a project with parcels; the
  // ones above their lot's physical limit on a project with a fallback unit source (voided); both
  // weighted by their proposed units. The sample is the affected project ids (a rule acting after
  // linking, spec 2), so it is never longer than `fired`.
  [PR.unitsCapacity]: ({ assessed }) => capacityTally(assessed, false),
  // Spec 4.8 capacity cap: the same denominator; the failing permits of projects with no fallback
  // unit source (replaced by their lot capacity), with their original units.
  [PR.unitsCapacityCap]: ({ assessed }) => capacityTally(assessed, true),
  // Spec 4.8 capacity, unmapped lots (observe; no record carries it): the same denominator
  // (skipped permits stay in it); the permits not checked because none of their own address lots is
  // among the project's parcels; their project ids.
  [PR.unitsCapacityUnmapped]: ({ assessed }) => {
    const skipped = assessed.filter((a) => a.capacity.skipped.length > 0);
    return {
      fired: skipped.reduce((n, a) => n + a.capacity.skipped.length, 0),
      of: assessed.reduce((n, a) => n + a.capacity.checked.length, 0),
      sample: skipped.map((a) => a.proj.id)
    };
  },
  // Spec 4.8 `unitsAt`, Ruling S2: of the histories whose primary PRJ records proposed units
  // (the histories `unitsAt.filed` would come from); the split parts among them, whose
  // `unitsAt.filed` is carried from their next recorded count, or omitted (Ruling U1; they carry
  // the id); their ids. The ruling's narrower `of` (split
  // parts only) would make the share 1 and fail V30 wherever one split exists.
  // Ruling F1a: of the same histories; the ones whose primary PRJ records 0 (not split parts,
  // which split-filed counts), whose `unitsAt.filed` is carried from their next recorded count, or
  // omitted (Ruling U1; they carry the id); their ids.
  [PR.unitsFiledZero]: ({ withHistory }) => {
    const sourced = withHistory.filter((a) => filedUnitsSource(a.proj));
    const sample = sourced.filter((a) => a.quality.has(PR.unitsFiledZero)).map((a) => a.proj.id);
    return { fired: sample.length, of: sourced.length, sample };
  },
  [PR.unitsSplitFiled]: ({ withHistory }) => {
    const sourced = withHistory.filter((a) => filedUnitsSource(a.proj));
    const sample = sourced.filter((a) => a.quality.has(PR.unitsSplitFiled)).map((a) => a.proj.id);
    return { fired: sample.length, of: sourced.length, sample };
  },
  // Refile-links spec, Several Planning records: of the histories of projects with a Planning
  // record that states a count above 0; the ones whose `unitsAt.filed` is an earlier Planning
  // record's count (they carry the id); their ids.
  [PR.unitsFiledEarliest]: ({ withHistory }) => {
    const sourced = withHistory.filter((a) => countedRecords(a.proj).length > 0);
    const sample = sourced
      .filter((a) => a.quality.has(PR.unitsFiledEarliest))
      .map((a) => a.proj.id);
    return { fired: sample.length, of: sourced.length, sample };
  },
  // Refile-links spec, Counts: of the histories whose Planning record gives an address and a
  // block-lot and one of whose new-construction permits gives an address and a block-lot,
  // together with the histories of projects with a new-construction permit of their own (the
  // projects the two site tests can compare); the ones either site test marks (they carry the
  // id); their ids.
  [PR.unitsSitePart]: ({ withHistory }) => {
    const compared = withHistory.filter(
      (a) => permitSite(a.proj) !== 'none' || newConstructionPermits(a.proj).length > 0
    );
    const sample = compared.filter((a) => a.quality.has(PR.unitsSitePart)).map((a) => a.proj.id);
    return { fired: sample.length, of: compared.length, sample };
  },
  // Spec 4.2 step 10: no-date rows linked to the Planning record on their lot, those whose
  // project has no units included. Of pipeline rows, weighted by new units; the sample is the
  // joined project ids (one linked row per project, so never longer than `fired`).
  [PR.pipelineStatusDateLinked]: ({ parsed, noDate }) => ({
    fired: noDate.linked.length,
    of: parsed.pipeline.length,
    units: positiveSum(noDate.linked.map((x) => x.row.newUnits)),
    unitsOf: positiveSum(parsed.pipeline.map((r) => r.newUnits)),
    sample: [...new Set(noDate.linked.map((x) => x.id))]
  }),
  // Spec 4.2 step 10: no-date rows dropped (no candidate, or the winner already holds a row). Of
  // pipeline rows, weighted by new units; the sample is their `CASE:` ids.
  [PR.pipelineNoStatusDate]: ({ parsed, noDate }) => ({
    fired: noDate.dropped.length,
    of: parsed.pipeline.length,
    units: positiveSum(noDate.dropped.map((x) => x.row.newUnits)),
    unitsOf: positiveSum(parsed.pipeline.map((r) => r.newUnits)),
    sample: noDate.dropped.map((x) => x.id)
  }),
  // Spec 4.7 (observe; no record carries it): population projects matching at least one pipeline
  // row (pipeline-only projects are rows, not matches); conflicts are matched projects whose
  // history ends complete or exit (`pipelineConflict`).
  [PR.pipelineRecordsWin]: ({ assessed }) => {
    const matched = assessed.filter(
      (a) => a.inPopulation && a.proj.kind !== 'pipelineOnly' && a.proj.pipelineRows.length > 0
    );
    const sample = matched.filter((a) => pipelineConflict(a.proj, a.end)).map((a) => a.proj.id);
    return { fired: sample.length, of: matched.length, sample };
  },
  // Spec 4.2 Parcels: of the linked projects that became a record (T3 or history) with at least
  // one resolved permit address parcel; the ones that lost a PRJ-only parcel on another block
  // (they carry the id); their ids.
  [PR.parcelsCrossBlock]: ({ withHistory, inFlight }) => {
    const recorded = new Set<Assessed>([...withHistory, ...inFlight.map((x) => x.a)]);
    const applies = [...recorded].filter((a) => a.proj.crossBlock.applies);
    const sample = applies
      .filter((a) => a.proj.crossBlock.dropped.length > 0)
      .map((a) => a.proj.id);
    return { fired: sample.length, of: applies.length, sample };
  },
  // Spec 4.8 shared parcels: of in-flight projects; the ones on a parcel with units > 0 that
  // another in-flight project is also on (they carry the id); their ids.
  [PR.parcelsSharedExisting]: ({ inFlight }) => {
    const sample = inFlight
      .filter((x) => x.p.quality.includes(PR.parcelsSharedExisting))
      .map((x) => x.p.id);
    return { fired: sample.length, of: inFlight.length, sample };
  },
  // Spec 4.10.2 DQ-3: in-flight PRX masters after netting; the score-only ones (they carry the
  // id); both weighted by R after netting (their T3 units); their ids.
  [PR.multiphaseScoreOnly]: ({ inFlight }) => {
    const masters = inFlight.filter((x) => x.p.multiPhase);
    const scoreOnly = masters.filter((x) => x.p.quality.includes(PR.multiphaseScoreOnly));
    return {
      fired: scoreOnly.length,
      of: masters.length,
      units: positiveSum(scoreOnly.map((x) => x.p.units)),
      unitsOf: positiveSum(masters.map((x) => x.p.units)),
      sample: scoreOnly.map((x) => x.p.id)
    };
  },
  // Spec 4.10.2 DA netting: in-flight PRX masters before netting; the ones with a reduction > 0
  // (they carry the id); units netted, of Σ R before netting; their ids.
  [PR.multiphaseDaNetting]: ({ netting }) => {
    const netted = netting.filter((n) => n.after < n.before);
    return {
      fired: netted.length,
      of: netting.length,
      units: positiveSum(netted.map((n) => n.before - n.after)),
      unitsOf: positiveSum(netting.map((n) => n.before)),
      sample: netted.map((n) => n.id)
    };
  },
  // Spec 4.3 rule 2: counted housing-production rows with affordable homes; the ones whose tier
  // columns are blank; their bpa.
  [PR.rhnaTierUnrecorded]: ({ rhna }) => rhna,
  // Spec 4.2: in-flight projects with a recorded affordable count; the ones capped at their homes.
  [PR.affordableOverUnits]: ({ inFlight }) => {
    const recorded = inFlight.filter((x) => x.p.affordableHomes != null);
    const capped = recorded.filter((x) => x.a.quality.has(PR.affordableOverUnits));
    return {
      fired: capped.length,
      of: recorded.length,
      sample: capped.map((x) => x.p.id)
    };
  }
};

function zeroCounts(): Record<string, number> {
  const c: Record<string, number> = {
    'projects.inFlight': 0,
    'projects.inFlightUnits': 0,
    'projects.excludedStatutory': 0,
    'projects.excludedStatutoryUnits': 0,
    'projects.excludedVerifiedDead': 0,
    'projects.excludedVerifiedDeadUnits': 0,
    'projects.excludedSuspended': 0,
    'projects.excludedSuspendedUnits': 0,
    'projects.excludedSuperseded': 0,
    'projects.excludedSupersededUnits': 0,
    'projects.excludedStreamlinedExpiry': 0,
    'projects.excludedStreamlinedExpiryUnits': 0,
    'projects.lapseFlagged': 0,
    'projects.lapseFlaggedUnits': 0,
    'histories.streamlinedExpiry.affordableExempt': 0,
    'projects.lapseNoRule': 0,
    'permits.placeholderFilled.ownEstimate': 0,
    'permits.placeholderFilled.ownRows': 0,
    'permits.placeholderFilled.projectPermit': 0,
    'permits.placeholderUnfilled': 0,
    'histories.statutoryExpiry.excludedCompletePermit': 0,
    'histories.unitsFiledCarried': 0,
    'histories.unitsFiledOmitted': 0,
    'refiles.candidates': 0,
    'refiles.tied': 0,
    'refiles.additions': 0,
    'refiles.unrelated': 0,
    'refiles.unreviewed': 0,
    'refiles.lowConfidence': 0,
    'sizes.resized': 0,
    'parse.named.kept': 0,
    'parse.named.unnamed': 0,
    'parse.named.inNewcon': 0
  };
  for (const p of PATHWAYS) c[`projects.byPathway.${p}`] = 0;
  for (const s of STAGE_ORDER) c[`projects.byStage.${s}`] = 0;
  for (const s of STATUSES) c[`projects.status.${s}`] = 0;
  for (const k of [
    'projects.staleOpen',
    'projects.staleOpenUnits',
    'projects.pathwayDefaulted',
    'projects.excludedAlterationUnits',
    'projects.excludedNoUnits',
    'projects.netDropped',
    'projects.stories.tier0',
    'projects.stories.tier3',
    'projects.stories.null',
    'projects.parcels.mapped',
    'projects.parcels.unmapped',
    'histories.total',
    'histories.droppedNoDates'
  ]) {
    c[k] = 0;
  }
  for (const k of [
    'multiphase.enriched',
    'multiphase.fallback',
    'multiphase.lastResort',
    'multiphase.merged',
    'multiphase.nettedOut',
    'multiphase.phases.enriched',
    'multiphase.phases.fallback',
    'multiphase.scoreOnly'
  ]) {
    c[k] = 0;
  }
  return c;
}

/** A project whose history the loop below writes: in the population with an entered stage. */
function writesHistory(a: Assessed): boolean {
  return a.proj.kind !== 'pipelineOnly' && a.inPopulation && a.firstEntered !== null;
}

/**
 * Refile-links spec, Tying: one chain's stage map, folded from the oldest filing. For each stage,
 * the earlier link's day when it entered that stage before the next link's first recorded day
 * (`firstRecordedDay`, the day `refileCandidates` orders by), else the next's; then `clampStages`, so the days rise in `STAGE_ORDER`.
 */
function tiedStages(chain: readonly Assessed[]): { entered: Entered; clamped: Stage[] } {
  let acc: Entered = { ...chain[0].histEntered };
  for (const next of chain.slice(1)) {
    const nextFirst = firstRecordedDay(next.proj);
    if (nextFirst === null) continue;
    const merged: Entered = {};
    for (const s of STAGE_ORDER) {
      const before = acc[s];
      const own = next.histEntered[s];
      if (before !== undefined && before < nextFirst) merged[s] = before;
      else if (own !== undefined) merged[s] = own;
    }
    acc = merged;
  }
  return clampStages(acc);
}

/**
 * Applies the reviews (refile-links spec): each tied chain whose last project writes a history gets the merged stages, `tiedFrom` and
 * `pr.history.refiled`, and its other members are returned in `tiedAway`, each mapped to the
 * filing that replaced it. Writes the `refiles.*` counts; returns the report's lines, sorted.
 */
function applyRefiles(
  assessed: readonly Assessed[],
  reviews: readonly RefileReview[],
  counts: Record<string, number>
): {
  tiedAway: Map<string, string>;
  chainOf: Map<string, readonly string[]>;
  additions: Map<string, string>;
  candidates: number;
  warnings: string[];
} {
  const byId = new Map(assessed.map((a) => [a.proj.id, a]));
  // Refile-links spec, Candidates: only projects that write a history can be a candidate.
  const candidates = refileCandidates(assessed.filter(writesHistory).map((a) => a.proj));
  const links = refileLinks(candidates, reviews);
  const current = currentReviews(candidates, reviews);
  const lines: string[] = [];

  const tiedAway = new Map<string, string>();
  let tied = 0;
  // Each reviewed chain's members, by id: a project tied to another by a refile review is not
  // "another project" to it (refile-links spec, In flight, the second site test).
  const chainOf = new Map<string, readonly string[]>();
  for (const ids of refileChains(links.tied)) {
    for (const id of ids) chainOf.set(id, ids);
    const chain = ids.map((id) => byId.get(id) as Assessed);
    const last = chain[chain.length - 1];
    if (!writesHistory(last)) {
      // Review Focus 4: the project must not vanish; the earlier stands.
      lines.push(
        `refiles: refile ${ids.join(' -> ')} not applied: ${last.proj.id} writes no history`
      );
      continue;
    }
    const earlier = chain.slice(0, -1);
    const { entered, clamped } = tiedStages(chain);
    last.tiedFrom = earlier;
    last.ownFiled = {
      units: filedUnits(last),
      recordId: filedRecord(last),
      carried: carried(last)
    };
    last.histEntered = entered;
    last.quality.add(PR.historyRefiled);
    if (clamped.length > 0) {
      last.clamped = [...new Set([...last.clamped, ...clamped])];
      // The T3 project keeps its own stage map, so only the history carries the merge's clamp.
      last.historyOnly.add(PR.stagesForwardClamp);
    }
    // Its `filed` is the first filing's, so it carries that filing's carry and earliest-record
    // rules, not its own.
    if (filedUnits(earlier[0]) !== undefined) {
      for (const id of FIRST_FILING_RULES) {
        if (earlier[0].quality.has(id)) last.quality.add(id);
        else last.quality.delete(id);
      }
    }
    earlier.forEach((a, i) => tiedAway.set(a.proj.id, chain[i + 1].proj.id));
    tied += earlier.length;
  }

  // Ruling refile-links-16: an addition stays a project as the records give it; its history and
  // in-flight project carry pr.units.addition, which takes its resized entry and its first pair.
  for (const later of links.additions.keys()) byId.get(later)?.quality.add(PR.unitsAddition);

  const primaryOf = (id: string) => byId.get(id)?.proj.primary ?? null;
  for (const c of links.unreviewed) {
    const e = primaryOf(c.earlier);
    const l = primaryOf(c.later);
    // refileCandidates keeps only projects with a primary record, so both are present here; a
    // miss would make the count and the lines diverge.
    if (e === null || l === null)
      throw new Error(`refiles: candidate ${c.earlier} -> ${c.later} has no primary record`);
    lines.push(
      unreviewedLine({
        earlier: reportedRecord(c.earlier, e),
        later: reportedRecord(c.later, l),
        inputHash: c.inputHash
      })
    );
  }
  const low = current.filter((r) => r.confidence === 'low');
  for (const r of low) {
    lines.push(
      lowConfidenceLine(
        r,
        primaryOf(r.earlier)?.address ?? null,
        primaryOf(r.later)?.address ?? null
      )
    );
  }

  counts['refiles.candidates'] = candidates.length;
  counts['refiles.tied'] = tied;
  counts['refiles.additions'] = links.additions.size;
  counts['refiles.unrelated'] = current.filter((r) => r.label === 'unrelated').length;
  counts['refiles.unreviewed'] = links.unreviewed.length;
  counts['refiles.lowConfidence'] = low.length;
  return {
    tiedAway,
    chainOf,
    additions: links.additions,
    candidates: candidates.length,
    warnings: lines.sort(cmp)
  };
}

/**
 * `opts.counts` is the build's single report counts (T14): every count of this run, the `pr.*`
 * rules' `recordQuality` rows included, is written into it. Each rule is recorded once per counts
 * object, so a rerun needs a fresh one. `opts.refileReviews` is the parsed `refiles.json`; it is
 * validated (`parseRefiles`, throwing `RefilesFormatError`) before anything reads it.
 */
export function deriveProjects(
  input: ProjectRecordsInput,
  opts: {
    counts?: Record<string, number>;
    refileReviews?: readonly RefileReview[];
    /** D1: merged before DA netting, phasing and shared parcels; absent, none. */
    affordable?: AffordableInput;
  } = {}
): DeriveResult {
  const { asOf } = input;
  const reviews = opts.refileReviews === undefined ? [] : parseRefiles(opts.refileReviews);
  const warnings: string[] = [];
  const parsed = parseAll(input.raw, asOf);
  const resolve = (blklots: string[]) => resolveParcels(blklots, input).ids;
  // Ruling L2: a BP-only project joins the PRJ on its lot; the PRJ's anchor day is its entitled
  // day, else its filing-evidence day, both known at link time.
  const link = linkProjects(parsed, {
    resolve,
    filedDay: filedEvidenceDay,
    anchorDay: (p) => entitledDay(p) ?? filedEvidenceDay(p),
    // Ruling L2b: a target whose history (spec 4.6 rules 1-6) exited before the BP was filed.
    exitDay: (p) => {
      const end = endOf(p, clampStages(rawStages(p, pathwayOf(p))).entered, {
        asOf,
        ppaLag: Infinity
      });
      return end.kind === 'exit' ? end.day : null;
    }
  });
  const counts = Object.assign(opts.counts ?? {}, zeroCounts());
  // Ruling PV1: fill placeholder valuations from the permit's own estimate, its other rows, else
  // the nearest permit of its project, before anything reads `valuation` (only the expiry rule).
  const fill = fillPlaceholderValuations(link.projects);
  for (const src of fill.filled.values()) counts[`permits.placeholderFilled.${src}`]++;
  counts['permits.placeholderUnfilled'] = fill.unfilled.size;

  // A curated entry for a PRX row that joined its permit's project is valid but unused.
  const curatedCases = new Set(input.multiphase.projects.map((e) => e.caseNo));
  const joinedPrx: string[] = [];
  for (const proj of link.projects) {
    if (proj.kind !== 'graph') continue;
    for (const r of proj.pipelineRows) {
      if (r.prx && r.caseNo !== null && curatedCases.has(r.caseNo)) {
        joinedPrx.push(`${r.caseNo}: PRX row joins permit ${r.bpaNo}; multiphase entry unused`);
      }
    }
  }
  warnings.push(...joinedPrx.sort(cmp));

  // Parcels: per distinct candidate block-lot across all projects.
  const candidates = new Set<string>();
  for (const proj of link.projects) for (const b of proj.blklots) candidates.add(b);
  const parcelStats = resolveParcels([...candidates].sort(cmp), input);
  counts['projects.parcels.mapped'] = parcelStats.mapped;
  counts['projects.parcels.unmapped'] = parcelStats.unmapped;

  // pipelineCutoff: max valid status day over all pipeline rows (asOf when there is none).
  let cutoff: Day | null = null;
  for (const r of parsed.pipeline) {
    if (r.statusDay !== null && (cutoff === null || r.statusDay > cutoff)) cutoff = r.statusDay;
  }
  if (cutoff === null) warnings.push('pipeline has no valid current_status_date; cutoff = asOf');
  const pipelineCutoff = cutoff ?? asOf;

  // Spec 4.8 capacity, once per permit before anything reads units: units rule 1, unitsAt, the
  // phase-size medians and the permits rows all see `capped`, never `link.projects`.
  const capped = link.projects.map((p) => applyCapacity(p, input.areaM2, resolve));
  const linked = capped.map((c) => c.proj);
  const all = capped.map((c) => assess(c, input, parsed, link.ppaLag.days, pipelineCutoff));

  // DQ-2 (spec 4.2 step 10), once every graph project's end is known: each pipeline-only row
  // with no valid status date joins the open PRJ on its lot, or is dropped. A linked row leaves
  // `assessed`; its project keeps its id, dates, units, label and parcels, and is re-decided with
  // the row as a pipeline match (4.7). Units and population stay those of 4.8 rules 1-2: a winner
  // holds no other row, so rule 3 had nothing to read.
  const noDateRows = all
    .filter((a) => a.proj.kind === 'pipelineOnly' && a.proj.pipelineRows[0].statusDay === null)
    .map((a) => ({ id: a.proj.id, row: a.proj.pipelineRows[0] }));
  const dq2 = linkNoDateRows(
    noDateRows,
    all.map((a) => ({ a, proj: a.proj, open: a.end?.kind === 'open' })),
    resolve
  );
  const linkedIds = new Set(dq2.linked.map((x) => x.from.id));
  const assessed = all.filter((a) => !linkedIds.has(a.proj.id));
  const dq2Warnings = dq2.dropped.map((x) => x.warning);
  for (const { from, target, recordId } of dq2.linked) {
    const { a } = target;
    const row: PipelineRow = { ...from.row, linkedNoDate: true };
    a.proj = { ...a.proj, pipelineRows: [...a.proj.pipelineRows, row] };
    a.status = statusOf(a.proj, a, pipelineCutoff);
    a.quality.add(PR.pipelineStatusDateLinked);
    // The row is held now, so a date the parse clipped from it marks the project (spec 4.1).
    if (parsed.clipped.has(from.row)) a.quality.add(PR.dateValidRange);
    const caseNo = rowKey(from.row);
    if (!a.inPopulation) {
      dq2Warnings.push(`${caseNo}: linked to ${recordId} with no units; excluded`);
    }
    if (from.row.prx && curatedCases.has(caseNo)) {
      dq2Warnings.push(`${caseNo}: linked to ${recordId}; multiphase entry unused`);
    }
  }
  warnings.push(...dq2Warnings.sort(cmp));
  const noDate = {
    linked: dq2.linked.map((x) => ({ id: x.target.a.proj.id, row: x.from.row })),
    dropped: dq2.dropped.map((x) => x.from)
  };

  // Re-file links (refile-links spec), once the projects and their stages are fixed: each reviewed
  // chain becomes one history under its last id. No label removes a record (owner's ruling 18).
  const refile = applyRefiles(assessed, reviews, counts);
  warnings.push(...refile.warnings);
  // The second site test of `pr.units.site-part`, once the ties are known.
  markSiteParts(assessed, refile.chainOf, resolve);

  // Histories: population projects that are not pipeline-only, with at least one entered stage.
  // The stale-open rulings (spec 4.6) rewrite histories here, after DQ-2 and before DA netting:
  // all three on a project not in flight (a `suspended` one included, so one past its deadline
  // still expires), and the statutory exit alone on an in-flight one, which then leaves flight
  // (Ruling I4). Netting changes masters only, which have no history.
  const histories: ProjectHistory[] = [];
  const withHistory: Assessed[] = [];
  const staleCtx = {
    asOf,
    housing: indexHousing(parsed.housing, resolve),
    assessor: {
      assessorUnits: input.assessorUnits,
      yearBuilt: input.yearBuilt,
      lienDay: input.lienDay,
      latestRollYear: input.latestRollYear,
      panelImputed: input.panelImputed
    }
  };
  const verdicts = new Map(input.constructionVerified.projects.map((v) => [v.id, v]));
  const verdictWarnings: string[] = [];
  const inFlightHistories = new Set<string>();
  const leftFlight: string[] = [];
  // Rulings IL1 and SE1 read every linked project's activity on a history's parcels and the DA
  // parcels: the parcels (with descendants) of each multi-phase master's DA set as assemble.ts
  // computes it (masterDa, here before netting, which only reads it), and of every project with a
  // pipeline row naming a development agreement.
  const daCtx = {
    projects: assessed.map((a) => a.proj),
    pipeline: parsed.pipeline,
    multiphase: input.multiphase,
    resolve,
    descendants: input.descendants
  };
  const families = new Map<string, ReadonlySet<ParcelId>>();
  const family = (proj: LinkedProject): ReadonlySet<ParcelId> => {
    let f = families.get(proj.id);
    if (f === undefined) {
      f = parcelFamily(proj, input.descendants);
      families.set(proj.id, f);
    }
    return f;
  };
  const daParcels = new Set<ParcelId>();
  for (const a of assessed) {
    if (a.multiPhase) {
      const da = masterDa(a.proj, daCtx);
      for (const id of [...da.daParcels, ...da.trackingParcels, ...da.descendants]) {
        daParcels.add(id);
      }
      // Review M8: a scheduled master's DA parcels do not carry their descendants; add them.
      for (const id of da.daParcels) for (const x of input.descendants(id)) daParcels.add(x);
    }
    if (a.multiPhase || a.proj.pipelineRows.some((r) => r.da !== null)) {
      for (const id of family(a.proj)) daParcels.add(id);
    }
  }
  const lapseInput: LapseInput = {
    asOf,
    family,
    daParcels,
    index: activityIndex(
      assessed.map((a) => ({
        proj: a.proj,
        days: [
          ...Object.values(a.entered),
          ...a.proj.permits.flatMap((q) => (q.filedDay === null ? [] : [q.filedDay]))
        ]
      }))
    )
  };
  for (const a of assessed) {
    if (a.status === 'suspended') {
      // Main's ruling 5 (Ruling I4): every unit-bearing permit suspended, so it leaves flight. Its
      // history stays open unless the history rules below end it: `suspend` does not block the
      // statutory exit, so a suspended project past its deadline still expires.
      counts['projects.excludedSuspended']++;
      counts['projects.excludedSuspendedUnits'] += a.units ?? 0;
      leftFlight.push(`${a.proj.id}: every permit suspended; left flight`);
    }
    // Refile-links spec, In flight: a filing tied into a later one leaves flight whatever the
    // counts, before the 25% rule below reads the in-flight set.
    const replacedBy = refile.tiedAway.get(a.proj.id);
    if (replacedBy !== undefined && a.status === 'inFlight') {
      a.status = 'superseded';
      counts['projects.excludedSuperseded']++;
      counts['projects.excludedSupersededUnits'] += a.units ?? 0;
      leftFlight.push(`${a.proj.id}: re-filed as ${replacedBy} (refiles.json); left flight`);
    }
    // A filing tied into a later one writes no history.
    if (replacedBy !== undefined) continue;
    if (a.proj.kind === 'pipelineOnly' || !a.inPopulation) continue;
    if (a.firstEntered === null) {
      counts['histories.droppedNoDates']++;
      continue;
    }
    withHistory.push(a);
    if (a.status === 'inFlight') {
      // Ruling I4: the statutory exit ends an in-flight project's history too, so it leaves
      // flight here, before DA netting, phasing and shared parcels read the in-flight set.
      if (applyExpiry(a, asOf)) {
        a.status = 'ended';
        counts['projects.excludedStatutory']++;
        counts['projects.excludedStatutoryUnits'] += a.units ?? 0;
        leftFlight.push(`${a.proj.id}: past statutory completion deadline; expired, left flight`);
      } else if (applyStreamlined(a, lapseInput)) {
        // Ruling SE1: a self-executing statute, so in flight too (the I4 precedent).
        a.status = 'ended';
        counts['projects.excludedStreamlinedExpiry']++;
        counts['projects.excludedStreamlinedExpiryUnits'] += a.units ?? 0;
        leftFlight.push(
          `${a.proj.id}: past its streamlined approval term (3 years and one extension); expired, left flight`
        );
      } else if (applyDeadVerdict(a, verdicts, asOf, verdictWarnings)) {
        // Ruling C3c: a curated imagery check found no building, so it leaves flight.
        a.status = 'verifiedDead';
        counts['projects.excludedVerifiedDead']++;
        counts['projects.excludedVerifiedDeadUnits'] += a.units ?? 0;
        leftFlight.push(
          `${a.proj.id}: curated check found no building (construction-verified.json); withdrawn, left flight`
        );
      } else {
        inFlightHistories.add(a.proj.id);
      }
    } else {
      applyStale(a, staleCtx, verdicts, verdictWarnings);
      applyStreamlined(a, lapseInput);
    }
    if (a.stale.streamlinedExempt) counts['histories.streamlinedExpiry.affordableExempt']++;
    if (lapseNoRule(a.proj, a.pathway, a.histEntered, a.histEnd)) counts['projects.lapseNoRule']++;
    if (a.stale.expiryExcludedComplete) {
      counts['histories.statutoryExpiry.excludedCompletePermit']++;
    }
  }
  // Partner ruling 3, Rulings SP1-SP3: after every other in-flight decision and before DA netting,
  // an in-flight PRJ-anchored project refiled under a strictly later Planning record (same PRJ
  // address, a shared block, units within 25%, a different earliest permit filing day) leaves
  // flight; the later one stays. T3 only: histories unchanged.
  const supersedeTested = assessed.filter(
    (a) => a.status === 'inFlight' && a.proj.kind === 'graph' && a.proj.primary !== null
  );
  const supersede = supersessions(
    supersedeTested.map((a) => ({
      id: a.proj.id,
      recordId: (a.proj.primary as NonNullable<typeof a.proj.primary>).recordId,
      address: a.proj.primary?.address ?? null,
      label: labelOf(a.proj, null),
      parcelIds: a.proj.parcelIds,
      units: a.units ?? 0,
      openDay: a.proj.primary?.openDay ?? null,
      firstPermitFiled: a.proj.permits.reduce<Day | null>(
        (m, q) => (q.filedDay !== null && (m === null || q.filedDay < m) ? q.filedDay : m),
        null
      )
    }))
  );
  for (const a of supersedeTested) {
    const keeper = supersede.superseded.get(a.proj.id);
    if (keeper === undefined) continue;
    a.status = 'superseded';
    counts['projects.excludedSuperseded']++;
    counts['projects.excludedSupersededUnits'] += a.units ?? 0;
    leftFlight.push(
      `${a.proj.id}: superseded by ${keeper} (same address, block and units); left flight`
    );
  }
  // Ruling IL1, after supersession (a superseded project's history is not in flight): an open
  // discretionary history at entitled with no permit, later child record, DA tie or other activity
  // on its parcels exits as a lapse a year after max(rule expiry, last observed) when the project
  // is not in flight, and is only flagged when it is (ruling 2d).
  const flagged: string[] = [];
  for (const a of withHistory) {
    const t = inferredLapse(a.proj, a.pathway, a.histEntered, a.histEnd, {
      asOf,
      family: family(a.proj),
      index: lapseInput.index,
      daParcels
    });
    if (t === null) continue;
    if (a.status === 'inFlight') {
      if (t.due > asOf) continue;
      counts['projects.lapseFlagged']++;
      counts['projects.lapseFlaggedUnits'] += a.units ?? 0;
      flagged.push(
        `in-flight project ${a.proj.id} (${a.units ?? 0} u) looks lapsed: entitled ${isoOf(a.histEntered.entitled as Day)}, rule expiry ${isoOf(t.expiry)}`
      );
    } else if (t.exitDay <= asOf) {
      a.stale.lapsed = true;
      replaceEnd(a, lapseExit(t.exitDay), a.histEntered, PR.stagesInferredLapse);
    }
  }
  warnings.push(...flagged.sort(cmp));
  for (const a of withHistory) {
    const h = history(a, input);
    histories.push(h);
    // Ruling U1: of the histories the two filing rules fire on, those that carried a later count
    // back to filing and those left with no `unitsAt.filed`.
    if (a.quality.has(PR.unitsSplitFiled) || a.quality.has(PR.unitsFiledZero)) {
      counts[
        h.unitsAt.filed === undefined
          ? 'histories.unitsFiledOmitted'
          : 'histories.unitsFiledCarried'
      ]++;
    }
  }
  warnings.push(...leftFlight.sort(cmp));
  // Ruling C3: an entry that met no open history (an unknown verdict there is simply unused).
  for (const v of verdicts.values()) {
    verdictWarnings.push(
      inFlightHistories.has(v.id)
        ? `construction-verified.json: ${v.id} is in flight; not applied (T3 is unchanged)`
        : `construction-verified.json: ${v.id} names no open history; not applied`
    );
  }
  warnings.push(...verdictWarnings.sort(cmp));

  // Spec 4.10.2 DA netting, before phasing, in master id order (assessed is in id order). The
  // netting projects are in-flight non-masters matching no pipeline row once DQ-2 has run (a
  // linked row is a match). A master netted to 0 fails the has-units test (4.7): it leaves flight
  // with status noUnits, and its parcels exclude nothing.
  const masters = assessed
    .filter((a) => a.status === 'inFlight' && a.multiPhase)
    .map((a) => ({ a, da: masterDa(a.proj, daCtx) }));
  // Main's ruling 3: per-master descendant counts.
  const nonMasters = assessed.filter((a) => a.status === 'inFlight' && !a.multiPhase);
  for (const { a, da } of masters) {
    const caseNo = a.proj.pipelineRows[0].caseNo as string;
    counts[`multiphase.descendants.${caseNo}`] = da.descendants.length;
  }
  // D1: the land of each in-flight master with no schedule. A record standing there that no permit
  // project is the building of loads as its own project and nets the master; the build fails on
  // one that is not among the projects netting that master (ruling conductor-10).
  const scheduleOf = new Map(input.multiphase.projects.map((e) => [e.caseNo, e.schedule]));
  // A parcel that is also a scheduled master's land has a phase to mark, and is not counted here.
  // `masters` is taken before netting, the same list the netting reads.
  const unscheduled = new Map<ParcelId, string>();
  const scheduledLand = new Set<ParcelId>();
  const landOf = (m: (typeof masters)[number]): ParcelId[] => [
    ...m.a.proj.parcelIds,
    ...m.da.daParcels,
    ...m.da.trackingParcels
  ];
  const isScheduled = (m: (typeof masters)[number]): boolean =>
    scheduleOf.get(m.a.proj.pipelineRows[0].caseNo as string) != null;
  for (const m of masters) if (isScheduled(m)) for (const id of landOf(m)) scheduledLand.add(id);
  for (const m of masters) {
    if (isScheduled(m)) continue;
    for (const id of landOf(m)) {
      if (!scheduledLand.has(id) && !unscheduled.has(id)) unscheduled.set(id, m.a.proj.id);
    }
  }
  // D1: a record that becomes a new AFF: project is an in-flight non-master with no pipeline row,
  // so it nets a master whose DA parcels it stands on, after the records' own projects.
  const newAffordable =
    opts.affordable === undefined
      ? []
      : newAffordableProjects(
          nonMasters.map((a) => ({
            id: a.proj.id,
            multiPhase: false,
            parcelIds: a.proj.parcelIds
          })),
          opts.affordable.records,
          resolve,
          { linkedToNone: opts.affordable.linkedToNone, partOf: opts.affordable.partOf }
        );
  const netting = netMasters(
    masters.map(({ a, da }) => ({ id: a.proj.id, units: a.units ?? 0, daParcels: da.daParcels })),
    [
      ...nonMasters
        .filter((a) => a.proj.pipelineRows.length === 0)
        .map((a) => ({ id: a.proj.id, units: a.units ?? 0, parcelIds: a.proj.parcelIds })),
      ...newAffordable
    ]
  );
  // Main's ruling 3 flag, after netting (Ruling B2): descendants held by non-DA projects, skipping
  // the projects that netted the master (they are DA-related by construction).
  const holders = nonMasters.map((x) => x.proj);
  masters.forEach(({ a, da }, k) => {
    const caseNo = a.proj.pipelineRows[0].caseNo as string;
    warnings.push(...descendantWarnings(caseNo, da, holders, new Set(netting[k].by)));
  });
  // D1: a phase marked separate for an affordable record is netted by that record's project; one
  // whose record nets nothing would leave its homes on the master's remaining phases. A record on
  // an unscheduled master's land must be among the projects netting that master (ruling
  // conductor-10).
  if (opts.affordable !== undefined) {
    checkUnscheduledNetted(newAffordable, unscheduled, netting);
    // Ruling conductor-10: a record's homes beyond what it took off its master, by master.
    const candidateUnits = new Map<string, number>([
      ...nonMasters
        .filter((a) => a.proj.pipelineRows.length === 0)
        .map((a): [string, number] => [a.proj.id, a.units ?? 0]),
      ...newAffordable.map((p): [string, number] => [p.id, p.units])
    ]);
    const beyond = homesBeyondMaster(
      netting,
      candidateUnits,
      new Set(newAffordable.map((p) => p.id))
    );
    for (const b of beyond) {
      const caseNo = b.master.replace(/^CASE:/, '');
      counts[`multiphase.notHeld.${caseNo}.${b.record}`] = b.beyond;
      warnings.push(
        `${caseNo}: ${b.record} has ${b.beyond} homes Planning's count did not hold (${b.homes} homes, ${b.homes - b.beyond} taken off the master)`
      );
    }
    const byCase = new Map(input.multiphase.projects.map((e) => [e.caseNo, e]));
    masters.forEach(({ a }, k) => {
      const entry = byCase.get(a.proj.pipelineRows[0].caseNo as string);
      const by = new Set(netting[k].by);
      for (const ph of recordPhases(entry ?? null)) {
        const id = ph.separateRef!.id;
        if (by.has(id)) continue;
        throw new AffordableMergeError(
          `${a.proj.id} phase '${ph.name}' is separate for ${id}, which nets no project from ` +
            `${a.proj.id}: the record does not load as an AFF: project on its land`
        );
      }
    });
  }
  const nettedR = new Map(netting.map((n) => [n.id, n.after]));
  const nettedOut = new Set<string>();
  masters.forEach(({ a }, k) => {
    const n = netting[k];
    const caseNo = a.proj.pipelineRows[0].caseNo as string;
    counts[`multiphase.netted.${caseNo}`] = n.before - n.after;
    if (n.after < n.before) a.quality.add(PR.multiphaseDaNetting);
    if (n.after === 0) {
      nettedOut.add(a.proj.id);
      a.status = 'noUnits';
      counts['multiphase.nettedOut']++;
      warnings.push(`${caseNo}: netted to 0 by ${n.by.join(', ')}; not in flight`);
    }
  });

  // Population / in-flight bookkeeping.
  let excludedAlterationUnits = 0;
  let excludedNoUnits = 0;
  for (const r of link.excludedRows) excludedAlterationUnits += r.newUnits ?? 0;
  for (const a of assessed) {
    counts[`projects.status.${a.status}`]++;
    if (!a.inPopulation) {
      // A DQ-2 linked row on a project outside the population counts apart (spec 4.3).
      for (const r of a.proj.pipelineRows) {
        if (r.linkedNoDate) excludedNoUnits += r.newUnits ?? 0;
        else excludedAlterationUnits += r.newUnits ?? 0;
      }
      continue;
    }
    if (a.status === 'staleOpen') {
      counts['projects.staleOpen']++;
      counts['projects.staleOpenUnits'] += a.units ?? 0;
    }
    if (a.status === 'netDropped') counts['projects.netDropped']++;
  }
  counts['projects.excludedAlterationUnits'] = excludedAlterationUnits;
  counts['projects.excludedNoUnits'] = excludedNoUnits;

  // Masters are phased after the non-master in-flight set is fixed.
  const inFlight = assessed.filter((a) => a.status === 'inFlight');
  const excluded = new Set<ParcelId>();
  for (const a of inFlight) if (!a.multiPhase) for (const id of a.proj.parcelIds) excluded.add(id);
  for (const p of newAffordable) for (const id of p.parcelIds) excluded.add(id);
  // Spec 4.6 ends only: a stale-open completion (T4d only) must not move a master's phases (T3).
  for (const a of withHistory) {
    if (a.end?.kind === 'complete') for (const id of a.proj.parcelIds) excluded.add(id);
  }
  const inFlightMasters = masters.filter(({ a }) => !nettedOut.has(a.proj.id));
  const masterOut = phaseMasters({
    masters: inFlightMasters.map(({ a, da }) => ({
      proj: a.proj,
      entitled: a.entered.entitled ?? null,
      units: nettedR.get(a.proj.id) as number,
      da
    })),
    excluded,
    projects: daCtx.projects,
    multiphase: input.multiphase,
    areaM2: input.areaM2,
    resolve,
    counts,
    warnings
  });

  // D1: by site, the homes on 100% affordable blocks of remaining phases not marked affordable, those
  // blocks sharing a lot with market blocks: they load as a market phase's (a stated limit).
  {
    const byCase = new Map(input.multiphase.projects.map((e) => [e.caseNo, e]));
    for (const { a } of inFlightMasters) {
      const caseNo = a.proj.pipelineRows[0].caseNo as string;
      const entry = byCase.get(caseNo);
      const n = entry === undefined ? 0 : affordableBlockHomesOf(entry);
      if (n === 0) continue;
      counts[`multiphase.affordableBlockHomes.${caseNo}`] = n;
      warnings.push(
        `${caseNo}: ${n} homes on affordable blocks of phases not marked affordable load as a market phase's`
      );
    }
  }

  // D1: each in-flight master's land for the record on a master's phase: its parcels, its tracking
  // parcels and the lots of its phases not built, separate ones among them (a new AFF: project's
  // parcels are no longer the master's).
  const masterParcels = new Map<ParcelId, string>();
  if (opts.affordable !== undefined) {
    const byCase = new Map(input.multiphase.projects.map((e) => [e.caseNo, e]));
    // A parcel two masters hold names the scheduled one, whose phase can be marked separate.
    const ordered = [...inFlightMasters].sort(
      (x, y) =>
        Number(byCase.get(y.a.proj.pipelineRows[0].caseNo as string)?.schedule != null) -
        Number(byCase.get(x.a.proj.pipelineRows[0].caseNo as string)?.schedule != null)
    );
    for (const { a, da } of ordered) {
      const entry = byCase.get(a.proj.pipelineRows[0].caseNo as string);
      const lots = (entry?.phases ?? []).filter((ph) => ph.status !== 'built');
      const ids = [
        ...(masterOut.byId.get(a.proj.id)?.parcelIds ?? []),
        ...da.trackingParcels,
        ...resolve(lots.flatMap((ph) => ph.blklots))
      ];
      for (const id of ids) if (!masterParcels.has(id)) masterParcels.set(id, a.proj.id);
    }
  }

  // T3 projects (assessed is in id order).
  const projects: InFlightProject[] = [];
  const t3: { a: Assessed; p: InFlightProject }[] = [];
  const resizedLines: string[] = [];
  const entries = new Map(input.multiphase.projects.map((e) => [e.caseNo, e]));
  for (const a of inFlight) {
    const m = masterOut.byId.get(a.proj.id);
    const parcelIds = m ? m.parcelIds : [...a.proj.parcelIds];
    const caseNo = a.proj.pipelineRows[0]?.caseNo ?? null;
    const curated = a.multiPhase && caseNo !== null ? (entries.get(caseNo)?.label ?? null) : null;
    const pathway = a.pathway ?? 'discretionary';
    if (a.pathway === null) counts['projects.pathwayDefaulted']++;
    if (m?.scoreOnly) a.quality.add(PR.multiphaseScoreOnly);
    const { stories, tier } = a.stories;
    const units = nettedR.get(a.proj.id) ?? (a.units as number);
    const affordable = affordableHomesOf(a.proj, a.multiPhase, units);
    if (affordable.clamped) a.quality.add(PR.affordableOverUnits);
    const sizes = sizesOf(a);
    const resized = sizes?.find((s) => s.change === 'resized');
    if (resized !== undefined) {
      // Refile-links spec, In flight: counted, and listed with both counts.
      counts['sizes.resized']++;
      resizedLines.push(
        `sizes: ${a.proj.id} resized: ${resized.units} homes at filing, ` +
          `${unitsAt(a.proj).permitFiled} at permit filing`
      );
    }
    const p: InFlightProject = orderProject({
      id: a.proj.id,
      label: labelOf(a.proj, curated),
      parcelIds,
      pathway,
      stage: lastStage(a.entered),
      history: a.entered,
      units,
      existingUnits: m
        ? existingUnitsAt(parcelIds, input.latestRollYear, input.assessorUnits)
        : a.existingLatest,
      affordableHomes: affordable.value,
      stories,
      storiesTier: tier,
      multiPhase: a.multiPhase,
      phases: m ? m.phases : null,
      ...(m ? { daHeights: m.daHeights } : {}),
      sources: sourcesOf(a.proj),
      quality: projectQuality(a.quality),
      ...(sizes === undefined ? {} : { sizes })
    });
    projects.push(p);
    t3.push({ a, p });
    counts['projects.inFlight']++;
    counts['projects.inFlightUnits'] += p.units;
    counts[`projects.byPathway.${p.pathway}`]++;
    counts[`projects.byStage.${p.stage}`]++;
    counts[`projects.stories.${tier === null ? 'null' : `tier${tier}`}`]++;
  }
  warnings.push(...resizedLines.sort(cmp));

  // Spec 4.8 shared parcels, once the set, DA netting and phasing are final: each parcel's
  // assessor units count once, for the project that entered it first. Histories keep their
  // at-filing value and never carry the rule.
  // D1: the affordable records join their projects or become AFF: projects first, so the shared
  // parcels below count their existing homes once.
  if (opts.affordable !== undefined) {
    const { records, spent, separateRecords, linkedToNone, partOf } = opts.affordable;
    const merged = mergeAffordableProjects(projects, records, spent, {
      asOf,
      resolve,
      existingUnits: (ids) => existingUnitsAt([...ids], input.latestRollYear, input.assessorUnits),
      separateRecords,
      masterParcels,
      unscheduled,
      linkedToNone,
      partOf
    });
    const before = new Set(projects.map((p) => p.id));
    const made = merged.projects.filter((p) => !before.has(p.id));
    // A part: record is made but nets no master: its homes come out of its filing.
    const netted = [
      ...newAffordable.map((p) => p.id),
      ...made.map((p) => p.id).filter((id) => partOf.has(id))
    ].sort(cmp);
    if (made.map((p) => p.id).join() !== netted.join()) {
      throw new BuildError(
        `D1: new AFF: projects ${made.map((p) => p.id).join()} are not those netted (${netted.join()})`
      );
    }
    projects.splice(0, projects.length, ...merged.projects);
    warnings.push(...merged.warnings);
    Object.assign(counts, merged.counts);
    // A part: record's homes are counted on its own project, not again on its filing.
    counts['projects.inFlightUnits'] -= merged.counts['projects.affordable.partHomes'];
    // The report's in-flight counts, the new AFF: projects among them.
    for (const p of made) {
      counts['projects.inFlight']++;
      counts['projects.inFlightUnits'] += p.units;
      counts[`projects.byPathway.${p.pathway}`]++;
      counts[`projects.byStage.${p.stage}`]++;
      counts[`projects.stories.${p.storiesTier === null ? 'null' : `tier${p.storiesTier}`}`]++;
    }
  }
  const shared = shareExisting(
    projects,
    (id) => input.assessorUnits(id, input.latestRollYear) ?? 0
  );
  const sharedById = new Map(shared.map((p) => [p.id, p]));
  for (let i = 0; i < projects.length; i++) projects[i] = shared[i];
  for (let i = 0; i < t3.length; i++) t3[i] = { a: t3[i].a, p: sharedById.get(t3[i].p.id)! };
  // Ruling refile-links-16, after re-files are tied and the existing homes shared: an addition in
  // flight beside its in-flight earlier, with more units than it, has at least the earlier's units
  // in flight as existing homes, so the two add the building's homes once. Otherwise it stands as
  // the records give it. Its history is unchanged.
  const inFlightById = new Map(projects.map((p) => [p.id, p]));
  const t3Index = new Map(t3.map((x, k) => [x.p.id, k]));
  for (let i = 0; i < projects.length; i++) {
    const p = projects[i];
    const earlierId = refile.additions.get(p.id);
    const earlier = earlierId === undefined ? undefined : inFlightById.get(earlierId);
    if (earlier === undefined || p.units <= earlier.units) continue;
    if (p.existingUnits >= earlier.units) continue;
    projects[i] = { ...p, existingUnits: earlier.units };
    const k = t3Index.get(p.id);
    if (k !== undefined) t3[k] = { a: t3[k].a, p: projects[i] };
  }

  // Ruling closing-18: a site's remaining phases' demolitions beside the existing homes on its lots.
  // The existing homes are the value written to the projects file, after the shared-parcel pass.
  for (const { a, p } of t3) {
    const caseNo = a.proj.pipelineRows[0]?.caseNo ?? null;
    const demolished = (p.phases ?? []).filter((ph) => ph.demolishes !== undefined);
    if (caseNo === null || demolished.length === 0) continue;
    const n = demolished.reduce((x, ph) => x + (ph.demolishes ?? 0), 0);
    counts[`multiphase.demolishes.${caseNo}`] = n;
    warnings.push(
      `${caseNo}: its remaining phases demolish ${n} homes; its lots hold ${p.existingUnits} existing homes`
    );
  }

  // V21 coverage: pipeline rows of population projects, rows of projects that ended excluded. A
  // master covers its rows with R before netting, even when netted out of flight (the netted units
  // are in flight as other projects). Ruling V1: a row DQ-2 dropped has no project and leaves V21
  // (its T14 rule counts it).
  const droppedIds = new Set(noDate.dropped.map((x) => x.id));
  const coverage = { matchedUnits: 0, rowUnits: 0, rows: 0 };
  for (const a of assessed) {
    if (!a.inPopulation || a.proj.pipelineRows.length === 0) continue;
    if (droppedIds.has(a.proj.id)) continue;
    // Rows of projects whose history ended are excluded, a stale-open end included (Ruling I4),
    // and so are a superseded project's rows: its keeper covers the same project (Ruling SP1).
    const ended = a.histEnd ?? a.end;
    if (ended !== null && ended.kind !== 'open') continue;
    if (a.status === 'superseded') continue;
    for (const r of a.proj.pipelineRows) {
      coverage.rows++;
      coverage.rowUnits += r.newUnits ?? 0;
    }
    if (a.status === 'inFlight' || nettedOut.has(a.proj.id)) coverage.matchedUnits += a.units ?? 0;
  }

  // Large-site massing spec 4.6: the district default height over in-flight and completed records.
  const tall = new Map<Assessed, { units: number | null }>();
  for (const { a, p } of t3) tall.set(a, { units: p.units });
  for (const a of withHistory) {
    if (a.histEnd?.kind === 'complete' && !tall.has(a)) tall.set(a, { units: a.units });
  }
  const dms = districtMaxStories(
    [...tall].map(([a, { units }]) => ({
      units,
      stories: a.stories.stories,
      storiesTier: a.stories.tier
    }))
  );
  counts['projects.districtMaxStories'] = dms?.stories ?? -1;
  counts['projects.districtMaxStories.n'] = dms?.n ?? 0;

  // RHNA completed net.
  const rhna = rhnaCompletedNet(parsed.housing, asOf);
  counts['rhna.units'] = rhna.value.units;
  for (const y of Object.keys(rhna.byYear)) {
    if (Object.hasOwn(input.hiNet, y)) counts[`rhna.crossCheck.${y}`] = rhna.byYear[Number(y)];
  }
  counts['rhna.xdhtLagDays'] = rhna.lagDays ?? -1;
  if (rhna.lagDays === null) {
    warnings.push('rhna.xdhtLagDays: xdht-4php has no valid first_completion_date');
  } else if (rhna.lagDays > XDHT_LAG_WARN_DAYS) {
    warnings.push(
      `rhna.xdhtLagDays ${rhna.lagDays} > ${XDHT_LAG_WARN_DAYS}: xdht-4php completions look stale`
    );
  }

  counts['histories.total'] = histories.length;
  counts['histories.ppaLagDays'] = Number.isFinite(link.ppaLag.days) ? link.ppaLag.days : -1;
  counts['histories.ppaLagN'] = link.ppaLag.n;
  counts['params.ppaUmbrellaDays'] = PPA_UMBRELLA_DAYS;
  counts['params.ppaUmbrellaDays.tier'] = 4;
  counts['params.referralToleranceDays'] = REFERRAL_TOLERANCE_DAYS;
  counts['params.referralToleranceDays.tier'] = 4;
  counts['pipeline.cutoffDay'] = pipelineCutoff;
  for (const k of Object.keys(link.counts).sort(cmp)) counts[k] = link.counts[k];
  for (const k of Object.keys(parsed.counts).sort(cmp)) counts[k] = parsed.counts[k];

  // T14: every pr.* rule, zeros included, once into the caller's counts (spec 4.11 Counting).
  const tallyInput: TallyInput = {
    parsed,
    assessed,
    withHistory,
    inFlight: t3,
    noDate,
    netting,
    supersede: { tested: supersede.tested, superseded: [...supersede.superseded.keys()] },
    rhna: rhna.tierUnrecorded,
    refiles: { candidates: refile.candidates }
  };
  for (const r of PR_RULES) recordQuality(counts, r.id, PR_TALLIES[r.id as PrRuleId](tallyInput));

  const file: ProjectsFile = {
    schema: 1,
    asOf,
    rhnaCompletedNet: rhna.value,
    ...(dms === undefined ? {} : { districtMaxStories: dms }),
    qualityRules: qualityRulesOf(projects),
    projects
  };
  const permits = permitRows(linked, parsed.pipeline, parsed.completions, resolve);

  return {
    histories,
    file,
    permits,
    counts,
    warnings,
    checks: {
      asOf,
      file,
      histories,
      coverage,
      rhna: { byYear: rhna.byYear, total: rhna.value.units },
      multiphase: {
        problems: masterOut.problems,
        fileProblems: checkMultiphaseFile(
          input.multiphase,
          parsed.pipeline.filter((r) => r.prx),
          asOf
        ),
        lastResort: masterOut.lastResort,
        scales: masterOut.scales,
        masters: Object.fromEntries(
          inFlightMasters.map(({ a, da }) => [
            a.proj.id,
            { daParcels: da.daParcels, trackingParcels: da.trackingParcels }
          ])
        )
      }
    }
  };
}
