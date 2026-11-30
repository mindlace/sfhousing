import type { ParcelId } from '$lib/data/parcel';
import type { limitStatements } from '$lib/sim/finance';
import type { LedgerEvent } from '$lib/sim/world/types';
import type {
  Massing,
  Schedule,
  TargetProgressAt,
  TimelineScore
} from '$lib/sim/world/input/types';
import type { ProjectsFile, QualityRuleRef } from '$lib/timelapse/projects';
import type { Day } from '$lib/timelapse/time';
import type { PoolKind, TierUnits } from '$lib/timelapse/types';
import type { CarSnapshot } from '../cars/columns';
import type { FinanceFrame } from '../policy/frame';
import type { Statics } from '../statics';
import type { World, WorldEvent } from '../types';

/** Today's `TimelineScore['shown']` entry. */
export type MonthRow = TimelineScore['shown'][number];

export interface PlanRow {
  entitledNew: number;
  completedNetNew: number;
}

/** One month's entry of every per-month series in today's `TimelineScore['money']`. */
export interface MoneyRow {
  pools: {
    id: string;
    label: string;
    kind: PoolKind;
    received: number;
    committed: number;
    out: number;
    spent: number;
    repaid: number;
    lost: number;
    lostCredit: number;
    /** Dollars lapsed in this month. */
    lapsed: number;
    /**
     * The first day the pool was closed, once the day before it (the pool's spent day) is within
     * this month; null before. A row built without it reads as null.
     */
    closed?: Day | null;
    /** The pool is closed at the end of this calendar month. A row without it reads as false. */
    shut?: boolean;
    /** The run's input names it a round pool (the frame's `finance.round`). */
    round: boolean;
    /** Its 'round' events dated in this month; 0 on a balance pool. */
    applications: number;
    /** Its 'round' events won in this month; 0 on a balance pool. */
    awards: number;
  }[];
  fundedHomes: number;
  /** Homes in 'displaced' events by each event's own day (rule 2). */
  displacedHomes: number;
  /**
   * The displaced homes of funded projects completed by this month (rule 12): the term of the
   * `perAddedHome` and `displacedShare` denominators, paired with `fundedHomes`, which also counts
   * at completion.
   */
  displacedHomesCompleted: number;
  publicSpent: number;
  /** Homes ready and not yet awarded at the end of this month. */
  waiting: number;
  /** The City's pipeline at the end of this month: homes of City-backed rows not yet building. */
  pipeline: number;
}

/**
 * Today's `TimelineScore['money']`, its series cut at `filledThrough`, with rule 12's figures read
 * at `filledThrough`: today's `perAddedHome` and `displacedShare` over `displacedHomesCompleted`.
 */
export type MoneyView = NonNullable<TimelineScore['money']> & {
  /** `MoneyRow.displacedHomesCompleted` by month. */
  displacedHomesCompleted: number[];
  /** Public money per added home at `filledThrough`, all money and the City's; null as today's. */
  perAddedHome: { all: number | null; city: number | null };
  /** Displaced homes (of completed funded projects) over funded homes at `filledThrough`. */
  displacedShare: number | null;
  /**
   * `perAddedHome` by month: entry i is the figure read at calendar month i (null where none are
   * added); entry `filledThrough` equals `perAddedHome`.
   */
  perAddedHomeByMonth: { all: (number | null)[]; city: (number | null)[] };
  /** Public money gone over homes funded projects completed, at `filledThrough`; unset until the money results land. */
  perFundedHome?: { all: number | null; city: number | null };
  /** `perFundedHome` by month, as `perAddedHomeByMonth`. */
  perFundedHomeByMonth?: { all: (number | null)[]; city: (number | null)[] };
  /** `displacedShare` by month, as `perAddedHomeByMonth`; entry `filledThrough` equals it. */
  displacedShareByMonth: (number | null)[];
  /** Each pool's `closed` at `filledThrough`, by pool id: null while it has not closed. */
  closed: Record<string, Day | null>;
  /** Each pool's `shut` by calendar month, by pool id; one entry per filled month. */
  shut: Record<string, boolean[]>;
};

/** The score numbers for a run of final months, one entry per calendar month from `from`. */
export interface SeriesChunk {
  from: number;
  /** The plan world's rows. */
  rows: MonthRow[];
  /** The plan world's rows minus its twin's, month by month. */
  planEffect: PlanRow[];
  money: MoneyRow[] | null;
  tiers: TierUnits[] | null;
  /** The plan world's cars; null for a world without a car system. */
  cars: CarRow[] | null;
  /** Homes ready and not yet awarded, from the money rows. Optional for good; absent reads as null. */
  waiting?: number[] | null;
  /** The City's pipeline homes, from the money rows. Optional for good; absent reads as null. */
  pipeline?: number[] | null;
}

/** One calendar month's cars: the last model month ending in it, or the one before it. */
export interface CarRow {
  households: number;
  cars: number;
  carless: number;
  /** Null when no project started in that model month. */
  spacesPerHome: number | null;
  /** Cars per household by zone (NaN for a zone with no households); null before the first filled month. */
  zones: Float32Array | null;
}

/** The plan world's cars as the page reads them, one entry per filled calendar month. */
export interface CarsView {
  households: number[];
  cars: number[];
  carless: number[];
  /** `cars / households`; null at 0 households. */
  perHousehold: (number | null)[];
  spacesPerHome: (number | null)[];
  zones: (Float32Array | null)[];
}

/**
 * One world's series as plain data that `structuredClone` copies. Per-row columns are indexed by
 * the world's project row and grow as rows start; per-month arrays hold `SERIES_FIELDS` entries
 * per calendar month (pipeline, new, entitledNew, exited, `inProgress` in LIVE order, then the
 * funded homes, the homes waiting for money and those in the City's pipeline, then the homes by
 * income tier in `TIER_FIELDS` order). Every funded world files money and tiers; a chunk carries
 * the plan world's.
 */
export interface WorldSeriesData {
  version: 7;
  /** The last model month passed to `stepped`; 0 before any. */
  stepped: number;
  /** `finalThrough()`. */
  final: number;
  /** The last month whose prefix sums are in `sum`, -1 when none. */
  summed: number;
  /** One past the highest row started. */
  rows: number;
  /** Funded rows whose step was stepped with their completion filed and no `'award'` (a feed bug). */
  unawarded: number;
  /** LIVE index of the open span, -1 none, -2 not started. */
  stage: Int8Array;
  /** Start day of the open span. */
  since: Int32Array;
  /** Current units (0 for a master). */
  units: Int32Array;
  /** A simulated row's entitled day after the dataset date, else `NO_DAY`. */
  entitled: Int32Array;
  /** A master's units of phases not yet filed. */
  pending: Int32Array;
  /** A master's filed phases, bit `phase - 1` of each (a phase files once). */
  filed: Int32Array;
  /**
   * A funded row's award day (its `'award'` event), else `NO_DAY`; `NO_DAY + 1` while a row that
   * completed first awaits it, `NO_DAY + 2` once its step was stepped without it.
   */
  award: Int32Array;
  /**
   * An affordable row's money bits: 1 affordable, 2 City-backed, 4 in the waiting homes, 8 in the
   * City's pipeline homes.
   */
  money: Uint8Array;
  /** A funded row's completion day, else `NO_DAY`. */
  done: Int32Array;
  /** Per-month deltas. */
  delta: Int32Array;
  /** Per-month prefix sums through `summed`. */
  sum: Int32Array;
  /** The round pools that had a 'round' event, in the order first seen. */
  roundPools: string[];
  /**
   * Per round pool, in `roundPools` order, a block of `2 × (lastIndex + 1)` counts: applications
   * by calendar month, then awards by calendar month (not running totals).
   */
  roundCounts: Int32Array;
  /**
   * Cars by calendar month, 4 entries each (households, cars, carless, spaces per home; NaN
   * households: no model month filed there yet, NaN spaces: none started). Length 0 until the
   * first snapshot.
   */
  carRows: Float64Array;
  /** Cars per household by zone, `carZoneCount` entries per calendar month; empty as `carRows`. */
  carZones: Float32Array;
  /** The zones per month in `carZones`; 0 until the first snapshot. */
  carZoneCount: number;
}

/** One world's series by calendar month, fed by the runner. */
export interface WorldSeries {
  add(e: WorldEvent, world: World, statics: Statics): void;
  /**
   * The world's car state at creation (model month 0, the dataset date), before any `stepped`:
   * filed in the calendar month holding the dataset date, so that month has today's households
   * rather than zeros. Null (no car system) files nothing.
   */
  created(cars: CarSnapshot | null): void;
  /** Called after each step with the model month just stepped. */
  stepped(month: number, cars?: CarSnapshot | null): void;
  finalThrough(): number;
  rows(from: number, through: number): MonthRow[];
  data(): WorldSeriesData;
}

/** Joined into each pool's money series: dollars lapsed in each month. */
export interface MoneyLapse {
  lapsed: number[];
}

/** The plan world's money inputs. */
export interface MoneyFeed {
  ledger: LedgerEvent[];
  finance: FinanceFrame;
  world: World;
  statics: Statics;
}

/** What the page needs once. */
export interface ScoreStatics {
  asOf: Day;
  /** `months[i]` is the first day of calendar month i, from the dataset date's month. */
  months: Day[];
  /** The last calendar month whose last day is at or before the last day of model month `windowMonths`. */
  lastIndex: number;
  baseline: ProjectsFile['rhnaCompletedNet'];
  tierBaseline: TierUnits | null;
  phasing: TimelineScore['phasing'];
  references: TimelineScore['references'];
  compare: 'plan' | 'preFzp';
  limits: ReturnType<typeof limitStatements> | null;
  /** Each debt pool's terms as plain data (rule 12's `owed`); null without finance. */
  debts: { pool: string; debt: { rate: number; termYears: number } }[] | null;
}

/** What the page reads; every series has `filledThrough + 1` entries. */
export interface TimelineView {
  months: Day[];
  lastIndex: number;
  /** -1 before the first chunk. */
  filledThrough: number;
  rows: MonthRow[];
  planEffect: PlanRow[];
  targets: TargetProgressAt[];
  tierTargets: TargetProgressAt[] | null;
  money: MoneyView | null;
  tiers: TierUnits[] | null;
  cars: CarsView | null;
  baseline: TimelineScore['baseline'];
  phasing: TimelineScore['phasing'];
  references: TimelineScore['references'];
  compare: 'plan' | 'preFzp';
  /** `money.waiting`: homes waiting for money by month. Optional for good; absent reads as null. */
  waitingMoney?: number[] | null;
  /** `money.pipeline`: the City's pipeline homes by month. Optional for good; absent reads as null. */
  pipelineMoney?: number[] | null;
}

/** What `cardAt` needs beyond the world. */
export interface CardDeps {
  qualityRules: Map<string, QualityRuleRef>;
  building(s: Schedule, k: number): Massing;
  logOnce(key: string, msg: string): void;
  record(parcelId: ParcelId): {
    neighborhood: string;
    landUse: string;
    eligible: boolean;
    underwater?: true;
    existingUnits: number;
  } | null;
  /**
   * The stories the lot can build under `allowed`, for the lot-limits line of an eligible,
   * unprotected lot: the host's generate call (`simKey` memo) on the lot's record, else
   * `lotBuildableStories(polygon, allowed, existingUnits)`. Null where neither builds (no usable
   * site polygon, `allowed` under 1), as today's `LotLimits.buildable`; the card passes it through.
   * The card has no polygon or generator.
   */
  buildable(parcelId: ParcelId, allowed: number, existingUnits: number): number | null;
}
