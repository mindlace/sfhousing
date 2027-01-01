/**
 * The form of a size: gross square feet without parking, by use, each with its source and the low
 * and high it may be off by.
 */
import { z } from 'zod';
import { FLOOR_USES, type FloorUse } from '../lib/uses';

export const SIZE_SOURCES = [
  // a building's total
  'planning',
  'planning-share',
  'planning-share-stated',
  'roll',
  'shape',
  'shape-share',
  'footprint',
  'footprint-share',
  /** What the permit's form says by itself: that the thing is a garage, and holds no floor. */
  'form',
  // a use of it
  'office-allocation',
  'words',
  'ground-floor',
  'one-use',
  // a job
  'stories',
  'roll-change',
  'whole-building',
  'by-hand'
] as const;
export type SizeSource = (typeof SIZE_SOURCES)[number];

export interface Amount {
  /** low < squareFeet < high, unless squareFeet is 0. */
  squareFeet: number;
  low: number;
  high: number;
  mark: 'stated' | 'estimated';
  source: SizeSource;
  /** Of a use or a move that takes a building's whole total: what gave that total. */
  basis?: SizeSource;
  /** Ids of history figures, answers, lot:<id>, or form:<thing>. */
  from: string[];
}
export type ByUse = Partial<Record<FloorUse, Amount>>;

export const NO_SIZES = [
  'no-source',
  'not-shared',
  'part-of-building-not-said',
  'buildings-missing',
  'no-lot'
] as const;
export type NoSize = (typeof NO_SIZES)[number];

export const FLAGS = [
  'disagree',
  'planning-set-aside',
  'planning-over-band',
  'planning-more-homes',
  'planning-not-shared',
  /** The growth of a case, given to a new building beside an old one. */
  'over-lot-shape',
  'footprint-set-aside',
  'lot-set-aside',
  'lot-outside-band',
  'cost-apart',
  /** The declared cost is under what the floor of the only source costs, so it adds none. */
  'cost-too-low',
  /** Floor that is said to be added is the floor under `moved`, and stands there alone. */
  'told-as-moved',
  'use-without-column',
  'code-only-use',
  'energy-far',
  'lot-shared'
] as const;
export type Flag = (typeof FLAGS)[number];

/** A building after its work, or a demolished one before it. */
export interface ThingSize {
  thing: string;
  side: 'after' | 'before';
  total: Amount | null;
  byUse: ByUse;
  parking: Amount | null;
  none?: NoSize;
  flags: Flag[];
  /** The building whose floor this permit repeats; such a one has no size of its own. */
  sameAs?: string;
}

export interface Move {
  from: FloorUse | 'parking';
  to: FloorUse | 'parking';
  amount: Amount | null;
  none?: NoSize;
}

/** One job of floor area or use: the permits that make one floor. */
export interface JobSize {
  /** The counted permit. */
  id: string;
  permits: string[];
  projects: string[];
  state: 'delivered' | 'open';
  added: ByUse;
  removed: ByUse;
  moved: Move[];
  none?: NoSize;
  flags: Flag[];
  /** Set when it changes no floor of its own: it is in no total. */
  notCounted?: 'floor-of-a-building' | 'no-change' | 'same-rooms';
}

/** Why a project's plan may be none of the floor to come: its low is 0. */
export const PROJECT_FLAGS = [
  /** A live building, open or finished after the case was filed, is on one of its lots. */
  'built-on-lot',
  /** A later plan of a quarter of its floor or more is for one of its lots. */
  'later-plan-on-lot'
] as const;
export type ProjectFlag = (typeof PROJECT_FLAGS)[number];

/** What Planning gives a project as a whole: for projects under way with no building yet. */
export interface ProjectSize {
  project: string;
  case: string;
  after: ByUse;
  before: ByUse;
  flags: ProjectFlag[];
}

export interface LotShape {
  lot: string;
  squareFeet: number;
  low: number;
  high: number;
}

/** Square feet and homes on a roll. */
export interface RollFloor {
  floor: number;
  homes: number;
}

export interface RollRun {
  lot: string;
  first: number;
  last: number;
  floor: number;
  built: number;
  builtFirst: number;
  /**
   * The floor and homes of the parcels by the year each was built, `0` where the roll has none. A
   * house or condominium with no count of homes on the roll is one here. Left out where `built`,
   * `floor` and `homes` say the same.
   */
  byYear?: Record<string, RollFloor>;
  stories: number;
  homes: number;
  parcels: number;
  useCodes: Record<string, number>;
}

export interface ShapePiece {
  lot: string;
  building: string;
  volume: number;
  footprint: number;
  top: number;
  afterFlight: boolean;
  /** The first lot that holds the same mesh: this piece is the whole building again, not a cut. */
  sameAs?: string;
}

export type SizeClass = 'homes-only' | 'other';

export interface Spread {
  n: number;
  middle: number;
  low: number;
  high: number;
  /** What it was held against, over the sizes made from it, both added up: a sum's lean. */
  truthOverSizes: number;
}

/**
 * What the clean buildings have by Planning's figures: square feet of housing a home, or dollars of
 * the permit's cost a square foot.
 */
export interface Band {
  n: number;
  /** The share of the buildings that lie from `low` to `high`, as many left out at either end. */
  holds: number;
  low: number;
  high: number;
}

export interface Spreads {
  /** Metres. */
  heightPerFloor: Record<SizeClass, number>;
  /** On a log scale. */
  planning: Record<SizeClass, { ownError: number }>;
  roll: Record<SizeClass, Spread>;
  shape: Record<SizeClass, Spread>;
  footprint: Record<SizeClass, Spread>;
  /** A share that goes by the buildings' shapes. */
  share: Spread;
  /** A building's part, by its stories, of the shape on a lot of several. */
  lotShare: Spread;
  /** One that goes by what their permits state: the homes, or the stories. */
  statedShare: Spread;
  /** Of the buildings of 10 homes or more. */
  housingPerHome: Band;
  /** By the first year of the decade the permit was filed in, where enough were; and of all years. */
  costPerFoot: { decades: Partial<Record<string, Band>>; all: Band };
  groundFloor: Spread;
  added: { words: Spread; stories: Spread; rollChange: Spread };
  /** Of a garage made into homes: the rolls take it in as it is, and an addition with more. */
  moved: { rollChange: Spread };
  allocation: Spread;
  energy: Spread;
}

const id = z.string().min(1);
const number = z.number().nonnegative();
const floorUse = z.enum(FLOOR_USES);
const useOrParking = z.enum([...FLOOR_USES, 'parking']);
const noSize = z.enum(NO_SIZES);
const flags = z.array(z.enum(FLAGS));

/** No size has a width of 0, but a use stated as none is 0 and no more. */
const holds = (a: { squareFeet: number; low: number; high: number }): boolean =>
  a.squareFeet === 0 ? a.low === 0 : a.low < a.squareFeet && a.squareFeet < a.high;
const HOLDS = 'low and high must lie on both sides of squareFeet';

/** The sources that take a total as it stands, and name what gave it. */
const TAKES_TOTAL: readonly SizeSource[] = ['one-use', 'whole-building'];
const hasBasis = ({ source, basis }: Pick<Amount, 'source' | 'basis'>): boolean =>
  TAKES_TOTAL.includes(source)
    ? basis !== undefined && !TAKES_TOTAL.includes(basis)
    : basis === undefined;

export const amountSchema: z.ZodType<Amount> = z
  .strictObject({
    squareFeet: number,
    low: number,
    high: number,
    mark: z.enum(['stated', 'estimated']),
    source: z.enum(SIZE_SOURCES),
    basis: z.enum(SIZE_SOURCES).optional(),
    from: z.array(id).min(1)
  })
  .refine(holds, HOLDS)
  .refine(hasBasis, 'one-use and whole-building name the source of the total, and no other does');

const byUse: z.ZodType<ByUse> = z.partialRecord(floorUse, amountSchema);

export const thingSizeSchema: z.ZodType<ThingSize> = z
  .strictObject({
    thing: id,
    side: z.enum(['after', 'before']),
    total: amountSchema.nullable(),
    byUse,
    parking: amountSchema.nullable(),
    none: noSize.optional(),
    flags,
    sameAs: id.optional()
  })
  .superRefine((t, ctx) => {
    const no = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (t.sameAs !== undefined) {
      if (t.total || t.parking || Object.keys(t.byUse).length > 0)
        no('a thing with sameAs has no size of its own');
      if (t.none !== undefined) no('sameAs is the reason: a thing with it has no none');
      return;
    }
    const total = t.total;
    if (!total) {
      if (t.none === undefined) no('a thing has a total or a reason for none');
      if (Object.keys(t.byUse).length > 0) no('a thing with no total has no uses');
      return;
    }
    if (t.none !== undefined) no('a thing with a total has no reason for none');
    const uses = Object.values(t.byUse);
    const sum = uses.reduce((s, a) => s + a.squareFeet, 0);
    // 1 square foot of rounding.
    if (Math.abs(sum - total.squareFeet) > 1)
      no(`the uses add up to ${sum}, the total is ${total.squareFeet}`);
    for (const a of uses) {
      if (a.squareFeet !== total.squareFeet) continue;
      if (a.low !== total.low || a.high !== total.high)
        no('a use that is the whole total has the low and high of the total');
    }
  });

const moveSchema = z
  .strictObject({
    from: useOrParking,
    to: useOrParking,
    amount: amountSchema.nullable(),
    none: noSize.optional()
  })
  .refine(
    (m) => (m.amount === null) === (m.none !== undefined),
    'a move has an amount or a reason for none, not both'
  );

export const jobSizeSchema: z.ZodType<JobSize> = z
  .strictObject({
    id,
    permits: z.array(id),
    projects: z.array(id),
    state: z.enum(['delivered', 'open']),
    added: byUse,
    removed: byUse,
    moved: z.array(moveSchema),
    none: noSize.optional(),
    flags,
    notCounted: z.enum(['floor-of-a-building', 'no-change', 'same-rooms']).optional()
  })
  .refine((j) => {
    const sized = Object.keys(j.added).length + Object.keys(j.removed).length + j.moved.length;
    const isTold = j.none !== undefined || j.notCounted !== undefined;
    return sized > 0 || isTold || j.flags.includes('cost-too-low');
  }, 'a job that adds, removes and moves nothing has none, notCounted or cost-too-low');

export const projectSizeSchema: z.ZodType<ProjectSize> = z.strictObject({
  project: id,
  case: id,
  after: byUse,
  before: byUse,
  flags: z.array(z.enum(PROJECT_FLAGS))
});

export const lotShapeSchema: z.ZodType<LotShape> = z
  .strictObject({ lot: id, squareFeet: z.number().positive(), low: number, high: number })
  .refine(holds, HOLDS);

export const rollRunSchema: z.ZodType<RollRun> = z.strictObject({
  lot: id,
  first: z.number().int(),
  last: z.number().int(),
  floor: number,
  built: z.number(),
  builtFirst: z.number(),
  byYear: z.record(z.string(), z.strictObject({ floor: number, homes: number })).optional(),
  stories: number,
  homes: number,
  parcels: number,
  useCodes: z.record(z.string(), number)
});

export const shapePieceSchema: z.ZodType<ShapePiece> = z.strictObject({
  lot: id,
  building: id,
  volume: number,
  footprint: number,
  top: z.number(),
  afterFlight: z.boolean(),
  sameAs: id.optional()
});

const spread: z.ZodType<Spread> = z
  .strictObject({
    n: z.number().int().nonnegative(),
    middle: number,
    low: number,
    high: number,
    truthOverSizes: z.number().positive()
  })
  .refine((s) => s.low < s.high, 'a spread has a low under its high');
const byClass = <T extends z.ZodType>(each: T) =>
  z.strictObject({ 'homes-only': each, other: each });

const band = z
  .strictObject({
    n: z.number().int().nonnegative(),
    holds: z.number().positive().max(1),
    low: number,
    high: number
  })
  .refine((b) => b.low < b.high, 'a band has a low under its high');
export const spreadsSchema: z.ZodType<Spreads> = z.strictObject({
  heightPerFloor: byClass(z.number().positive()),
  planning: byClass(z.strictObject({ ownError: number })),
  roll: byClass(spread),
  shape: byClass(spread),
  footprint: byClass(spread),
  share: spread,
  lotShare: spread,
  statedShare: spread,
  housingPerHome: band,
  costPerFoot: z.strictObject({ decades: z.record(z.string().regex(/^\d{3}0$/), band), all: band }),
  groundFloor: spread,
  added: z.strictObject({ words: spread, stories: spread, rollChange: spread }),
  moved: z.strictObject({ rollChange: spread }),
  allocation: spread,
  energy: spread
});
