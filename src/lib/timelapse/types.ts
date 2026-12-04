/**
 * Shared FZP timelapse types (design doc rows T2, T4, T4a-d). Relative imports only: the data
 * pipeline imports this file by path. Worker-safe: no zod, no DOM.
 */
import type { ParcelId } from '../data/parcel';
import type { Day } from './time';
import type { CarModel } from '../sim/cars/types';
import type { BonusModel, ChoiceModel, HeightTimeModel, OutlookSet } from '../sim/choice/types';

export type { Day } from './time';
// re-exported so the calibration parser keeps its import list (model.test.ts AC-7)
export { isRoundSettingId } from './round-setting-id';

// T2: stages, pathways and exits.

export type Stage =
  | 'preApplication'
  | 'filed'
  | 'entitled'
  | 'permitFiled'
  | 'permitIssued'
  | 'construction'
  | 'complete';
export type Pathway = 'discretionary' | 'streamlined' | 'permitOnly';
export type ExitReason = 'withdrawn' | 'disapproved' | 'cancelled' | 'expired';

/** The stages in T2 order. `preApplication` is optional on every pathway. */
export const STAGE_ORDER = [
  'preApplication',
  'filed',
  'entitled',
  'permitFiled',
  'permitIssued',
  'construction',
  'complete'
] as const satisfies readonly Stage[];

export const PATHWAYS = [
  'discretionary',
  'streamlined',
  'permitOnly'
] as const satisfies readonly Pathway[];

/** Within a month, outcomes are ordered advance first, then `EXIT_ORDER`. */
export const EXIT_ORDER: ExitReason[] = ['withdrawn', 'disapproved', 'cancelled', 'expired'];

/** The stages a pathway passes through, in order. A fresh array on every call. */
export function pathwayStages(p: Pathway): Stage[] {
  if (p === 'permitOnly') {
    return ['preApplication', 'permitFiled', 'permitIssued', 'construction', 'complete'];
  }
  return [...STAGE_ORDER];
}

// T4: calibration.

export interface Provenance {
  tier: 0 | 1 | 2 | 3 | 4;
  label: string;
  sources: { label: string; url: string }[];
  method: string;
  n?: number;
  window?: [from: string, to: string];
}

export interface Transition {
  months: number;
  advance: number[]; // cumulative incidence by month 1..months
  exit: Partial<Record<ExitReason, number[]>>;
  tail: { advance: number; exit: Partial<Record<ExitReason, number>> }; // constant monthly hazards beyond months
  provenance: Provenance;
  tailProvenance: Provenance; // tier 2: extrapolation beyond the observed months
}

/** F1: the City's roster of pre-construction affordable homes (ruling conductor-17). */
export interface FundingRoster {
  homes: number;
  developments: number;
  asOf: string;
  provenance: Provenance;
}

/** The `scenarios/fzp/calibration.json` object. Keys are emitted in this order. */
export interface Calibration {
  schema: 1;
  asOf: Day;
  transitions: Record<Pathway, Partial<Record<Exclude<Stage, 'complete'>, Transition>>>;
  initiation: InitiationModel;
  pathwayForNew: Record<Pathway, number> & { provenance: Provenance };
  ppaShare: Record<Pathway, number> & { provenance: Provenance }; // share of new projects that start at preApplication
  revision: RevisionModel;
  streamlinedForLocalProgram: Provenance; // tier 2: Local Program projects use the streamlined tables
  phaseGap: { days: number[]; provenance: Provenance }; // days: empirical gaps between successive phases' permitFiled
  /** F2: the market term and its slope; absent means shift 0 and no slope (no programme can be compiled). */
  market?: MarketModel;
  /**
   * F12: the pathway shares of projects of 10 homes or more, first recorded in the planning-side
   * window, whose Planning record proposes at least 95% affordable homes (sum to 1).
   */
  affordableRoutes?: Record<Pathway, number> & { provenance: Provenance };
  /**
   * F12: today's public funding of affordable homes. `provenance` holds one entry per pool in
   * `pools` order, then one for the programmes' `tiers` and `minHomes`. Absent means no baseline
   * funding.
   */
  baselineFunding?: {
    pools: Pool[];
    programmes: Programme[];
    provenance: Provenance[];
    check: FundingCheck;
    /**
     * The City's new 100% affordable homes not yet in construction, the developments they are
     * in, and the day of the count. Absent, the line has no cap.
     */
    roster?: FundingRoster;
  };
  /** The car-ownership model (`src/lib/sim/cars`); absent means no car model. */
  cars?: CarModel;
  /** The developer's choice among building options (`src/lib/sim/choice`); optional until written. */
  choice?: ChoiceModel;
  /** Construction-time multipliers and months by height band; optional until written. */
  heightTime?: HeightTimeModel;
  /** K2: the named outlooks the world setting picks from; absent means none. */
  outlooks?: OutlookSet;
  /** B1: the bonus room by law and the take-up by records; absent means no bonus. */
  bonus?: BonusModel;
  /** C1: the fitted affordable model; absent means no public money can run. */
  affordable?: AffordableModel;
  /** C2: the programmes with rounds and the settings over them; optional until the cut-over. */
  rounds?: RoundsModel;
}

export interface AffordableModel {
  /** Stage tables of affordable projects on the ministerial route. A stage absent reads the market's. */
  transitions: Partial<Record<Exclude<Stage, 'complete' | 'permitIssued'>, Transition>>;
  /** Days from a bond award to construction start, as recorded. */
  closingDays: { days: number[]; provenance: Provenance };
  predevelopmentPerHome: { dollars: Dollars; provenance: Provenance };
  /** What the City pays for a site it buys, per home. */
  acquisitionPerHome: { dollars: Dollars; provenance: Provenance };
  /** The City's whole part per home in its recent commitments, site and predevelopment included, for the pipeline rule's first year. */
  gapPerHome: { dollars: Dollars; provenance: Provenance };
  yearsToConstruction: { years: number; provenance: Provenance };
  /**
   * The homes a City call's site may hold, and the homes of each site the calls have selected
   * (ascending; absent, a site takes its lot's own building).
   */
  call: { minHomes: number; maxHomes: number; homes?: number[]; provenance: Provenance };
  /** Terms of the draw among admitted lots; null means an even draw. */
  siteDraw: { terms: InitiationModel['terms']; provenance: Provenance } | null;
  /** Sponsors' own projects: how many a year, and the homes of each on record. */
  own: { perYear: number; homes: number[]; provenance: Provenance };
  /** Days between successive affordable phases of one site. */
  phaseGap: { days: number[]; provenance: Provenance };
}

export interface RoundProgramme {
  /** The baseline pool id whose programmes are awarded by this programme's rounds. */
  pool: string;
  label: string;
  /** True for the bond and credit programme: its award is what construction waits for. */
  closes: boolean;
  /** Null when the pool holds its own rounds; else the pool whose rounds it is applied for in, and how. */
  rides: { on: string; how: 'with' | 'behind' } | null;
  /** Recorded award days after the dataset date, ascending. */
  recorded: Day[];
  /** After the last recorded day, a round is held on each of these days of every year. */
  yearly: { month: number; day: number }[];
  /** Days before a round's award day by which a project must be ready. */
  leadDays: number;
  /** San Francisco applications awarded over decided, under the rules in force today. */
  odds: { awarded: number; decided: number };
  /** The most one application may ask, by round day; null dollars means no cap. */
  caps: { from: Day; dollars: Dollars | null }[];
  startWithin: { days: number; extension: number } | null;
  provenance: Provenance;
}

export interface RoundSetting {
  id: string;
  label: string;
  line: string;
  /** A multiple on each programme's odds, by pool id; a pool absent is at 1. */
  multiples: Record<string, number>;
  provenance: Provenance;
}

export interface RoundsModel {
  programmes: RoundProgramme[];
  /** The pool id of the programme a State pool a policy adds is a further source of. */
  addedState: string;
  settings: { default: string; list: RoundSetting[] };
}

// T4a: initiation.

export type FeatureId =
  | 'potentialRatio' // yield units at full envelope ÷ max(existingUnits, 1); base variant uses the density-capped base yield (T13), FZP variant the Local Program yield (T11) — this is how density decontrol is seen
  | 'existingUnits'
  | 'lotAreaM2'
  | 'yearBuilt'
  | 'storiesGap' // envelope stories − existing stories
  | 'improvementShare' // improvement ÷ (land + improvement) assessed value
  | 'rentControlLikely' // 0/1: ≥ 2 units and built < 1979
  | 'landUseClass' // categorical: residential, mixed, commercial, pdr, vacant, other
  | 'choiceMargin' // best allowed option's residual ÷ (meanOptionHomes × meanOptionCost), choose.ts
  | 'valueOverCost'; // location value ÷ the least cost with carrying per value of a gaining option, choose.ts

/** A feature's bin whose fitted fall was kept, with its standard error. */
export interface KeptFall {
  feature: FeatureId;
  atBin: number;
  fall: number;
  standardError: number;
}

export interface InitiationModel {
  kind: 'logit-monthly';
  intercept: number;
  terms: {
    feature: FeatureId;
    bins: number[]; // ascending edges; categorical features use category index
    coef: number[]; // one per bin
  }[];
  /** Months the value term lags the start; 0 until fitted. */
  valueLagMonths: 0 | 12 | 24;
  keptFalls: KeptFall[];
  provenance: Provenance;
}

// T4c: revision.

export interface RevisionModel {
  at: {
    stage: Stage; // applied on entering this stage
    probability: number;
    ratio: { edges: number[]; probs: number[] }; // histogram of new units ÷ previous units
  }[];
  provenance: Provenance;
}

// T4d: project histories (pipeline-internal).

export interface ProjectHistory {
  id: string;
  pathway: Pathway | null; // null = unclassifiable: excluded from per-pathway tables, included in pooled ones
  parcelIds: ParcelId[];
  entered: Partial<Record<Stage, Day>>;
  end:
    | { kind: 'complete'; day: Day }
    | { kind: 'exit'; stage: Stage; reason: ExitReason; day: Day }
    | { kind: 'open'; lastObserved: Day };
  unitsAt: Partial<Record<Stage, number>>; // current proposed units from the record that represents each stage: PRJ → 'filed', site/full permit → 'permitFiled', TCO/CFC certified → 'complete'; cross-record, not snapshots (tier 2)
  existingUnits: number; // assessor units at filing: the roll year of the first entered day, clamped to 2007..latest
  storiesProposed: number | null;
  baseStoriesAtFiling: number | null; // current base height proxy, tier 3: no pre-FZP height map exists
  sources: {
    dataset: string;
    id: string;
    key?: string; // field to query, e.g. 'case_no'; absent = the dataset's record-id field
  }[];
  quality: string[]; // sorted T14 rule ids that changed or estimated a value of this history; [] if none
  /** The primary Planning record's `number_of_units_prop` and `number_affordable_units_prop`;
   * null when the project has no primary Planning record. Absent (hand-built histories) = null. */
  planningProposed?: { units: number | null; affordable: number | null } | null;
}

/** `pipeline/.cache/derived/<datasetVersion>/project-histories.json`; never shipped. */
export type ProjectHistoriesFile = { schema: 1; asOf: Day; histories: ProjectHistory[] };

// F1: money and income tiers (sim-financing step 0).

/** Whole constant dollars of the dataset's `asOf` year. */
export type Dollars = number;
export type IncomeTier = 'veryLow' | 'low' | 'moderate' | 'aboveModerate';
export const INCOME_TIERS = [
  'veryLow',
  'low',
  'moderate',
  'aboveModerate'
] as const satisfies readonly IncomeTier[];
/** `unrecorded` is income-restricted homes whose tier the records do not give. */
export type TierUnits = Record<IncomeTier, number> & { unrecorded: number };
export type ProjectKind = 'market' | 'affordable';

// F2: the market term.

/**
 * From `from` on, `logOdds` is added to every lot's initiation log-odds. Steps are strictly
 * ascending by `from` and the first is at or before `asOf`.
 */
export interface MarketStep {
  from: Day;
  logOdds: number;
}

/** How much of today's residual persists from one year to the next. */
export interface MarketPersistence {
  yearly: number;
  standardError: number;
  years: number;
  provenance: Provenance;
}

/** Today's residual held for the whole window; the neutral persistence. */
export const PERSISTENCE_HELD: Provenance = {
  tier: 4,
  label: 'held: not fitted (invented)',
  sources: [],
  method: "Today's residual held for the whole window until persistence is fitted."
};

export interface MarketModel {
  today: {
    /** natural log of observed starts over implied starts in the last three panel years */
    all: number;
    /** the same, with the observed count restricted to starts not proposing at least 95% affordable homes */
    private: number;
    /** first and last of the panel years */
    years: [number, number];
    observed: { all: number; private: number };
    implied: number;
    provenance: Provenance;
  };
  /** the Controller's coefficients on its own indices: reported, never applied */
  crossCheck: { logOdds: number; provenance: Provenance };
  persistence: MarketPersistence;
  slope: {
    /** log-odds shift for public money equal to 100% of a project's construction cost */
    perCostShare: number;
    provenance: Provenance;
    /** the same quantity from the Controller's cost and price coefficients: reported, never applied */
    crossChecks: {
      costCoefficient: number;
      priceCoefficient: number;
      fromResidual: number;
      provenance: Provenance;
    };
  };
}

// F5: pools.

/**
 * A yearly inflow arrives on `from` and on the same month and day of each later year (29 February
 * becomes 28 February in a common year), up to `to` inclusive; an arrival before the run's
 * `asOf` is never received.
 */
export type Inflow =
  | { kind: 'once'; day: Day; dollars: Dollars }
  | { kind: 'yearly'; from: Day; to: Day | null; dollarsPerYear: Dollars };

export type PoolKind =
  'goBond' | 'cop' | 'generalRevenue' | 'dedicatedTax' | 'state' | 'federal' | 'bank';

export interface Pool {
  id: string;
  kind: PoolKind;
  label: string;
  inflows: Inflow[];
  /** non-null exactly for `goBond` and `cop`; rate in (0, 0.25], termYears 1 to 40 */
  debt: { rate: number; termYears: number } | null;
  /** dollars a pool may have committed or out per dollar received: 1 for every kind but `bank` */
  leverage: number;
  /** Unspent, uncommitted money is lost on each arrival date of the pool's yearly inflow. */
  lapse?: 'yearly';
  /**
   * How many of a year's arrivals a lapsing pool may hold at once: the largest year's take in its
   * record over the mean year's, computed by the pipeline, at least 1. Absent, 1: the pool keeps
   * nothing at an arrival.
   */
  holdYears?: number;
}

/** The federal homes per year and the stock waiting for money, as records give them. */
export interface FundingRecord {
  federalHomesPerYear: number;
  federalHomesThreeYearRange: [number, number];
  waitingHomes: { homes: number; projects: number; asOf: string }[];
  /** Homes with a bond and credit award a year, 2018 to the dataset year. */
  awardedHomesPerYear?: number;
  awardedHomesThreeYearRange?: [number, number];
  /** Of projects awarded, the share that won on the first application. */
  firstTryShare?: { awarded: number; first: number };
  /** Of homes awarded, those of records whose origin is `own`. */
  ownShare?: { homes: number; own: number };
  /** Of City-backed awards, those holding State housing money: an award of any State programme but the State's tax credits. */
  stateMoneyShare?: { awards: number; withState: number };
  /** The City's count of its pre-construction pipeline, new construction only. */
  pipelineHomes?: { homes: number; asOf: string }[];
  monthsSiteToConstruction?: { low: number; high: number };
  provenance: Provenance[];
}

export interface FundingCheck {
  impliedHomesPerYear: number;
  observedHomesPerYear: number;
  record?: FundingRecord;
  provenance: Provenance;
}

// F6: programmes.

/**
 * A grant pays `share` (0 < share <= 1) of the project's uncovered cost per home. A loan lends
 * `costShare` of cost per home at `rate`, repaid to its pool on completion; `requiredReturn`,
 * when set, is the return the lent capital accepts in place of the market's (0.01 to 0.25). A
 * guarantee covers a private loan of `costShare` of cost per home and holds `reserve` (a share of
 * that loan) in its pool until completion.
 */
export type Instrument =
  | { kind: 'grant'; share: number }
  | { kind: 'loan'; costShare: number; rate: number; requiredReturn: number | null }
  | { kind: 'guarantee'; costShare: number; reserve: number };

export interface Programme {
  id: string;
  label: string;
  /** a pool id */
  pool: string;
  reach: ProjectKind;
  instrument: Instrument;
  from: Day;
  to: Day | null;
  /** a whole number, 0 to 10,000 */
  minHomes: number;
  /** shares summing to 1; required for `reach: 'affordable'`, null otherwise */
  tiers: Record<IncomeTier, number> | null;
}

// F8: market terms.

export type TermKey =
  'constructionRate' | 'constructionYears' | 'requiredReturn' | 'guaranteeRateCut' | 'lossOnExit';

/** Each term a number, or null when it is unsourced and not typed; `custom` names the typed ones. */
export type ResolvedTerms = Record<TermKey, number | null> & { custom: TermKey[] };

// F14: a legal limit the policy's borrowing meets or exceeds.

export type LimitStatement = {
  id: 'goRate' | 'goCap' | 'goVote' | 'copCap';
  exceeded: boolean;
  text: string;
  provenance: Provenance;
};
