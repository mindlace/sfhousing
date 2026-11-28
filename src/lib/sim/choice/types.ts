// Construction types, forms and the dated model inputs the developer's choice reads. Pure;
// relative imports only: the pipeline imports this file through timelapse/types.
import type { Day, Dollars, Provenance } from '../../timelapse/types';
import type { PrototypeId } from '../finance/prototypes';

/** Construction types modelled: V (wood frame), III (podium on wood), I (concrete or steel). */
export type BuildingType = 'V' | 'III' | 'I';
/** Codes 0, 1, 2. */
export const BUILDING_TYPES = ['V', 'III', 'I'] as const;

export type BuildingForm = 'plex' | 'walkup' | 'podium' | 'midrise' | 'block' | 'tower';
/** Codes 0 to 5. */
export const BUILDING_FORMS = ['plex', 'walkup', 'podium', 'midrise', 'block', 'tower'] as const;

/** Stories each type can be built to, inclusive. Type I's top is the physical maximum. */
export const TYPE_STORIES: Record<BuildingType, readonly [number, number]> = {
  V: [1, 6],
  III: [4, 8],
  I: [1, 80]
};
/** The Type I tower form starts here. */
export const TOWER_MIN_STORIES = 13;
export const TYPE_FORMS: Record<BuildingType, readonly BuildingForm[]> = {
  V: ['plex', 'walkup', 'podium'],
  III: ['podium', 'midrise'],
  I: ['midrise', 'block', 'tower']
};

export interface Option {
  type: BuildingType;
  form: BuildingForm;
  stories: number;
  homes: number;
  plates: number;
}

/** A value that holds from `from` until the next step's `from`. */
export interface DatedStep<T> {
  from: Day;
  value: T;
}

/** The last step with `from <= day`, or step 0 before the first. */
export function stepAt<T>(series: readonly DatedStep<T>[], day: Day): { index: number; value: T } {
  if (series.length === 0) throw new RangeError('stepAt needs a non-empty series');
  for (let i = 1; i < series.length; i++) {
    if (series[i].from < series[i - 1].from) throw new RangeError('stepAt needs sorted steps');
  }
  let index = 0;
  for (let i = 1; i < series.length; i++) if (series[i].from <= day) index = i;
  return { index, value: series[index].value };
}

export interface PriceStep {
  anchors: Record<
    PrototypeId,
    { stories: number; homes: number; costPerHome: Dollars; valuePerHome: Dollars }
  >;
  /** Cost per home above the top anchor, as a multiple of the top anchor's. */
  aboveTopCostRatio: number;
  carrying: { rate: number; drawn: number };
}

/** One element of cost per home. `id` is lower-case letters and hyphens, at most 24 characters. */
export interface CostPart {
  id: string;
  label: string;
  provenance: Provenance;
}

/** Cost per home as sourced parts; `shares` are per prototype, in `parts` order, summing to 1. */
export interface CostParts {
  parts: CostPart[];
  shares: Record<PrototypeId, number[]>;
}

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
}

/** Every element of cost per home in one part: what a calibration without `parts` reads as. */
export const NEUTRAL_COST_PARTS: CostParts = deepFreeze({
  parts: [
    {
      id: 'soft-costs',
      label: 'Cost per home',
      provenance: {
        tier: 4,
        label: 'Cost per home, one part (invented: not split)',
        sources: [],
        method: 'Every element of cost per home in one part until the cost parts are fitted.'
      }
    }
  ],
  shares: { A: [1], B: [1], C: [1], D: [1], E: [1] }
});

/** A stated change to one cost part, the value or the residual, from a date. */
export interface OutlookChange {
  /** A part id, `value` or `residual`. */
  what: string;
  from: Day;
  to: number;
  size: Provenance;
  date: Provenance;
}

export interface Outlook {
  id: string;
  label: string;
  line: string;
  changes: OutlookChange[];
}

export interface OutlookSet {
  default: string;
  outlooks: Outlook[];
}

const HOLD: Provenance = deepFreeze({
  tier: 4,
  label: "Today holds (owner's assumption)",
  sources: [],
  method: "Today's residual held for the whole window."
});

/**
 * K2: the shape of the `today-holds` outlook: no part or value change, and one residual change to
 * 1 on model month 1's first day (`asOf + 1`), which holds today's residual for the whole window.
 * Only tests call it: the dataset's outlook is built from `pipeline/enrichment/outlooks.json`,
 * whose label ("Today's costs hold") and line differ from this one's.
 */
export function todayHolds(asOf: Day): Outlook {
  return {
    id: 'today-holds',
    label: 'Today holds',
    line: "Costs, values and today's market stay as they are.",
    changes: [{ what: 'residual', from: asOf + 1, to: 1, size: HOLD, date: HOLD }]
  };
}

export type BonusCohort = 'market' | 'affordable';

export interface BonusModel {
  /** The share a bonus adds to the most homes an in-limit building holds, by prototype. */
  room: Record<BonusCohort, Record<PrototypeId, number>>;
  /** The share a bonus adds to the lot's story limit, by the same prototype, for both cohorts. */
  storyRoom: Record<PrototypeId, number>;
  /** Band edges on the most homes an in-limit building holds (999999 is any) and the share over. */
  takeUp: Record<BonusCohort, { upTo: number[]; share: number[] }>;
  localProgramStacks: boolean;
  /**
   * The statute's rule for a project whose homes are all affordable within half a mile of a major
   * transit stop: no density cap, and `addedStories` more stories than the lot's limit. `lots` is
   * the set of the dataset's lots within half a mile of a major transit stop, a base64 bit set
   * over the rows of parcels.bin, row i in bit i mod 8 of byte floor(i ÷ 8). Null when the law
   * file has no near-transit rule.
   */
  nearTransit: { addedStories: number; lots: string } | null;
  provenance: Record<
    'room' | 'storyRoom' | 'takeUp' | 'localProgramStacks' | 'nearTransit',
    Provenance
  >;
}

export interface ChoiceModel {
  prices: DatedStep<PriceStep>[];
  parts: CostParts;
  choiceSpread: number;
  affordableRule: 'most-homes' | 'market';
  provenance: Record<
    | 'anchors'
    | 'aboveTopCostRatio'
    | 'carrying'
    | 'choiceSpread'
    | 'affordableRule'
    | 'locationValue',
    Provenance
  >;
}

export interface HeightTimeStep {
  permitIssued: number[];
  construction: number[];
  constructionMonths: number[];
}

export interface HeightTimeModel {
  /** Band edges in stories; 999 is "any", fixed across steps. */
  upTo: number[];
  steps: DatedStep<HeightTimeStep>[];
  provenance: Provenance;
}
