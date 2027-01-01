/** Planning's floor for a building: its case's own columns, or the building's share of them. */
import { thingKey } from '../group/things';
import type { ThingSummary } from '../history/summary';
import type { Use } from '../lib/uses';
import type { Stated } from './figures';
import type { Flag, SizeClass, Spreads } from './form';
import type { Why } from './looked';
import { squareFeetOf } from './range';
import type { Rooms } from './rooms';
import { partsOf, shareByUse, type UseFloor } from './shares';
import {
  columnsOf,
  completedOn,
  figureOf,
  hasSameHomes,
  isBuildingMissing,
  isFarTogether,
  isFlown,
  LEAST_COLUMN,
  onlyOneOf,
  MANY_HOMES,
  planningFigures,
  statedWeight
} from './spreads';

/** What the sources say of one building of the history, each by the rules it is used by. */
export interface BuildingInputs {
  /** Its thing key. */
  thing: string;
  summary: ThingSummary;
  state: 'delivered' | 'open' | 'ended';
  class: SizeClass;
  /** Its uses after the work, hotel and housing as its rooms say, without those of `codeOnly`. */
  uses: Use[];
  /** The uses that only an occupancy code of its form names. */
  codeOnly: Use[];
  /** How its rooms are let. */
  rooms: Rooms;
  lots: string[];
  /**
   * The cases of its work, approved ones first and of those the latest: the first is its case. An
   * approval is not needed, since for many cases the City's list records no decision.
   */
  cases: ThingSummary[];
  /**
   * Whether its case is of its work alone and nothing is taken down for it, so that what stood
   * there stays; not so where it is left out.
   */
  besideOld?: boolean;
  /** The buildings of its project and those its case is of, itself among them. */
  beside: BuildingInputs[];
  /** Square feet, alone on its lots: the first roll that shows the building. */
  roll: number | null;
  /** Cubic metres, high enough for its stories. */
  volume: number | null;
  /** Square metres. */
  footprint: number | null;
  /** Square feet. */
  footprintStories: number | null;
  /** Cubic metres on the footprint, whatever its height; not told where it is left out. */
  drawnVolume?: number | null;
  /** Whether the shape and the footprint are its part of what stands on its lots. */
  lotShared: boolean;
  /** Dollars that its permit declares; a size is not held to it where it is left out. */
  cost?: number | null;
  /** What its part of a project's figure goes by, in square feet; 0 where no shape shows it. */
  part: number;
  /** What its words say stands after the work, each floor once: of any use, and of a known use. */
  words: Stated[];
  wordsByUse: Stated[];
  /** The City's office approval of its project, where it is the one building with offices. */
  office: { squareFeet: number; from: string[] } | null;
}

export interface PlanningFloor {
  /** Its thing key. */
  case: string;
  byUse: UseFloor;
  parking: number;
  /** The ids of the figures. */
  from: string[];
}

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
export const floorSum = ({ byUse }: PlanningFloor): number => sum(Object.values(byUse));
const usesOf = (byUse: UseFloor): Use[] => Object.keys(byUse) as Use[];
const isMissingFor = (planningCase: ThingSummary, buildings: BuildingInputs[]): boolean =>
  isBuildingMissing(
    planningCase,
    buildings.map((b) => b.summary)
  );

/**
 * The buildings that share a case's figure: those of which it is the first case. A building with
 * another case first is sized by that one. Where the figure is for more homes than they have, the
 * buildings with no case at all are in it too, unless another case is short of homes as well: then
 * nothing says which of the two they are of. Where it is for just the homes of one, it is that
 * one's alone.
 */
function sharersOf(planningCase: ThingSummary, buildings: BuildingInputs[]): BuildingInputs[] {
  const holding = (c: ThingSummary) => buildings.filter((b) => b.cases[0] === c);
  const firsts = [...new Set(buildings.flatMap((b) => b.cases.slice(0, 1)))];
  const short = firsts.filter((c) => isMissingFor(c, holding(c)));
  const isShort = short.length === 1 && short[0] === planningCase;
  const all = buildings.filter(
    (b) => b.cases[0] === planningCase || (isShort && b.cases.length === 0)
  );
  const one = onlyOneOf(
    planningCase,
    all.map((b) => b.summary)
  );
  return one === null ? all : [all[one]];
}

/** The case whose figure a building is in, and the buildings that share it. */
interface InFigure {
  planningCase: ThingSummary;
  sharers: BuildingInputs[];
  /** Those and all the others of their projects and of the case. */
  all: BuildingInputs[];
}
function figureFor(b: BuildingInputs): InFigure | null {
  const [planningCase] = b.cases;
  if (planningCase) {
    const holding = b.beside.filter((o) => o.cases[0] === planningCase);
    // The case may be of buildings in two projects: each sees the same ones.
    const all = [...new Set(holding.flatMap((o) => o.beside))];
    return { planningCase, sharers: sharersOf(planningCase, all), all };
  }
  for (const o of b.beside) {
    const found = o.cases.length > 0 ? figureFor(o) : null;
    if (found?.sharers.includes(b)) return found;
  }
  return null;
}

/**
 * Hotel and housing as the rooms say, where Planning has a column of only the other of the two. The
 * columns of several buildings are left: one of them may hold the homes and another the rooms.
 */
function columnsByRooms(b: BuildingInputs, byUse: UseFloor): UseFloor {
  const { hotel, housing, ...rest } = byUse;
  if (b.rooms === 'night' && hotel === undefined && housing !== undefined)
    return { ...rest, hotel: housing };
  if (b.rooms === 'homes' && housing === undefined && hotel !== undefined)
    return { ...rest, housing: hotel };
  return byUse;
}

/**
 * Whether the housing of a case of several buildings is of another that the history does not have:
 * none of them names housing or states a home. It is given to none, so that the rest can be shared.
 */
const isHousingOfAnother = (sharers: BuildingInputs[]): boolean =>
  sharers.length > 1 &&
  !sharers.some((b) => b.uses.includes('housing') || figureOf(b.summary, 'homesPermitted'));

/** The columns of a case that are floor of its buildings, whole. */
interface CaseFloor {
  floor: PlanningFloor;
  /** Whether a column is set aside as no floor. */
  tooSmall: boolean;
  /** Whether its housing is set aside as another building's (`isHousingOfAnother`). */
  ofAnother: boolean;
  /** The uses that it states as none. Homes are none of them: 0 there is a figure left out. */
  none: Use[];
}
function floorOf({ planningCase, sharers }: InFigure): CaseFloor {
  const all = columnsOf(planningCase, 'after');
  const ofAnother = (all.housing ?? 0) >= LEAST_COLUMN && isHousingOfAnother(sharers);
  const isTheirs = (use: string): boolean => !(ofAnother && use === 'housing');
  const isFloor = planningFigures(planningCase, 'after').filter(
    (f) => f.squareFeet >= LEAST_COLUMN && isTheirs(f.use)
  );
  const byUse = Object.fromEntries(
    usesOf(all).flatMap((use) => {
      const floor = all[use]!;
      return floor >= LEAST_COLUMN && isTheirs(use) ? [[use, floor]] : [];
    })
  );
  const parking = sum(isFloor.filter((f) => f.use === 'parking').map((f) => f.squareFeet));
  return {
    floor: {
      case: thingKey(planningCase.thing.about),
      byUse: sharers.length === 1 ? columnsByRooms(sharers[0], byUse) : byUse,
      parking,
      from: isFloor.map((f) => f.id)
    },
    tooSmall: usesOf(all).some((use) => all[use]! > 0 && all[use]! < LEAST_COLUMN),
    ofAnother,
    none: usesOf(all).filter((use) => all[use] === 0 && use !== 'housing')
  };
}

/**
 * The building's uses that Planning has no column of. Where nothing says how the rooms of a hotel
 * are let or how many homes it has, a column of one of the two is taken for both.
 */
function withoutColumn(b: BuildingInputs, byUse: UseFloor, none: Use[]): Use[] {
  const inDoubt =
    b.rooms === 'not-said' &&
    b.uses.includes('hotel') &&
    !figureOf(b.summary, 'homesPermitted') &&
    (byUse.hotel ?? byUse.housing) !== undefined;
  return b.uses.filter(
    (use) =>
      !(use in byUse) && !none.includes(use) && !(inDoubt && (use === 'hotel' || use === 'housing'))
  );
}

/** Planning's figure for the building, or null with why it is set aside. */
export function planningFloor(
  b: BuildingInputs
): { floor: PlanningFloor } | { setAside: 'no-case' | 'homes-without-column' | 'not-floor' } {
  const found = figureFor(b);
  if (!found) return { setAside: 'no-case' };
  const { floor, none } = floorOf(found);
  if (usesOf(floor.byUse).length === 0) return { setAside: 'not-floor' };
  if (withoutColumn(b, floor.byUse, none).includes('housing'))
    return { setAside: 'homes-without-column' };
  return { floor };
}

/** What gives a building its columns: the case whole, or a share by shapes or by what is stated. */
type PlanningSource = 'planning' | 'planning-share' | 'planning-share-stated';

/** A building's part of a figure, and the uses of which it has none: it states 0 homes. */
interface Share {
  floor: PlanningFloor;
  none: Use[];
}

/**
 * A figure shared over its buildings by their shapes; where one of a use has none, for all of them
 * by the homes and the stories that they state. The parking goes over all of them. A share too small
 * to be floor is none: the building is one that the figure cannot be shared to.
 */
function shareOut(floor: PlanningFloor, sharers: BuildingInputs[]) {
  const byShape = shareByUse(floor.byUse, sharers, (b) => b.part || null);
  const isStated = byShape.unshared.size > 0;
  const weightOf = (b: BuildingInputs, use: Use | 'parking'): number | null =>
    isStated ? statedWeight(b.summary, use) : b.part || null;
  const { shares, unshared } = isStated ? shareByUse(floor.byUse, sharers, weightOf) : byShape;
  const weights = sharers.length > 1 ? sharers.map((b) => weightOf(b, 'parking')) : [1];
  const parking = weights.includes(null) ? [] : partsOf(floor.parking, weights.map(Number));
  const source: PlanningSource =
    sharers.length === 1 ? 'planning' : isStated ? 'planning-share-stated' : 'planning-share';
  const out = new Map<string, Share>();
  for (const [b, given] of shares) {
    const [some, none] = [true, false].map((isSome) =>
      usesOf(given).filter((use) => given[use]! > 0 === isSome)
    );
    if (some.length === 0) continue;
    const byUse = Object.fromEntries(some.map((use) => [use, given[use]!]));
    const own = { ...floor, byUse, parking: parking[sharers.indexOf(b)] ?? 0 };
    if (sharers.length > 1 && floorSum(own) < LEAST_COLUMN) {
      unshared.add(b);
      continue;
    }
    out.set(b.thing, { floor: own, none });
  }
  return { shares: out, unshared: new Set([...unshared].map((b) => b.thing)), source };
}

/**
 * Planning's figure shared over the buildings that it is for, by thing. A building of a use that
 * could not be shared gets none of the figure.
 */
export function sharePlanning(
  floor: PlanningFloor,
  buildings: BuildingInputs[]
): Map<string, PlanningFloor> | 'buildings-missing' {
  const planningCase = buildings
    .flatMap((b) => b.cases)
    .find((c) => thingKey(c.thing.about) === floor.case)!;
  if (isMissingFor(planningCase, buildings)) return 'buildings-missing';
  const { shares } = shareOut(floor, sharersOf(planningCase, buildings));
  return new Map([...shares].map(([thing, share]) => [thing, share.floor]));
}

/** What Planning says of a building. */
export interface PlanningPart {
  /** Its own columns or its share of them; null where they say nothing of it. */
  floor: PlanningFloor | null;
  source: PlanningSource;
  /** Whether they add up to the building; if not, they are only read for its uses. */
  isTotal: boolean;
  /** Whether they are far from what stands, so that they say no more than how the uses compare. */
  isFar: boolean;
  /** Whether Planning's homes are over 1.25 times those of the buildings. */
  isMissing: boolean;
  /** Whether it is one of several whose figure nothing tells how to share. */
  isUnshared: boolean;
  /** The building's uses with no column. */
  unsized: Use[];
  flags: Flag[];
  /** Why they are no total; null where they are one. */
  why: Why | null;
}

/**
 * Whether so much housing floor is outside what the clean buildings of 10 homes or more have a
 * home: then it is a whole site's, or it is no floor of all the homes.
 */
export function isOutsideBand(
  b: BuildingInputs,
  housing: number | undefined,
  { housingPerHome: { low, high } }: Spreads
): boolean {
  const homes = figureOf(b.summary, 'homesPermitted') ?? 0;
  if (homes < MANY_HOMES || housing === undefined) return false;
  return housing < low * homes || housing > high * homes;
}

/** Whether a housing floor outside the band is over it. */
const isOverBand = (b: BuildingInputs, housing: number, { housingPerHome }: Spreads): boolean =>
  housing > housingPerHome.high * figureOf(b.summary, 'homesPermitted')!;

/**
 * A new building on the lot of one that stays: the floor that its case adds is the new one's, where
 * the case gives the floor of both. That it does is assumed: Planning has more homes than the new
 * building, some floor stood before and none goes, but nothing states that its homes are of both.
 * Null where any of that is not so.
 */
function growthOf(b: BuildingInputs, planningCase: ThingSummary): PlanningFloor | null {
  if (!b.besideOld) return null;
  const [before, after] = (['before', 'after'] as const).map((side) =>
    columnsOf(planningCase, side)
  );
  const stood = sum(Object.values(before));
  const falls = usesOf(before).some((use) => (after[use] ?? 0) < before[use]!);
  const byUse = Object.fromEntries(
    usesOf(after).flatMap((use) => {
      const grown = after[use]! - (before[use] ?? 0);
      return grown >= LEAST_COLUMN ? [[use, grown]] : [];
    })
  );
  if (stood < LEAST_COLUMN || falls || usesOf(byUse).length === 0) return null;
  const from = (['after', 'before'] as const).flatMap((side) =>
    planningFigures(planningCase, side).flatMap((f) => (f.use in byUse ? [f.id] : []))
  );
  return { case: thingKey(planningCase.thing.about), byUse, parking: 0, from };
}

/** Whether so much floor is over what the shape of its whole lot can be, the old building's too. */
function isOverLot(b: BuildingInputs, squareFeet: number, spreads: Spreads): boolean {
  if (!b.drawnVolume || b.lotShared || !isFlown(completedOn(b.summary))) return false;
  const shape = squareFeetOf(b.drawnVolume, 'shape', b.class, spreads);
  return squareFeet > shape / spreads.shape[b.class].low;
}

export function planningOf(b: BuildingInputs, spreads: Spreads): PlanningPart {
  const nothing: PlanningPart = {
    floor: null,
    source: 'planning',
    isTotal: false,
    isFar: false,
    isMissing: false,
    isUnshared: false,
    unsized: [],
    flags: [],
    why: 'no-case'
  };
  const found = figureFor(b);
  if (!found) return nothing;
  const { planningCase, sharers, all } = found;
  const { floor: stands, tooSmall, ofAnother, none } = floorOf(found);
  const flags: Flag[] = tooSmall || ofAnother ? ['planning-set-aside'] : [];
  if (usesOf(stands.byUse).length === 0)
    return { ...nothing, flags, why: ofAnother ? 'no-floor-of-it' : 'no-floor-after' };
  const isMissing = isMissingFor(planningCase, all);
  const growth = isMissing && sharers.length === 1 ? growthOf(b, planningCase) : null;
  const whole = growth ?? stands;
  if (!growth && isMissing)
    return {
      ...{ ...nothing, isMissing: true, flags: ['planning-set-aside'] },
      why: 'buildings-missing'
    };
  if (growth && isOverLot(b, floorSum(growth), spreads)) flags.push('over-lot-shape');
  const { shares, unshared, source } = shareOut(whole, sharers);
  if (unshared.has(b.thing))
    return {
      ...{ ...nothing, isUnshared: true, flags: [...flags, 'planning-not-shared'] },
      why: 'not-shared'
    };
  const share = shares.get(b.thing);
  if (!share) return { ...nothing, flags, why: 'no-floor-of-it' };
  const { floor } = share;
  // The project has the homes, but the others of it are sized by a case of their own.
  if (!growth && isMissingFor(planningCase, sharers)) flags.push('planning-more-homes');
  if (isOutsideBand(b, floor.byUse.housing, spreads)) {
    // Over it, a figure for just the homes of its buildings is no whole site's: large homes.
    const isTheirs = hasSameHomes(
      planningCase,
      sharers.map((o) => o.summary)
    );
    if (!isTheirs || !isOverBand(b, floor.byUse.housing!, spreads))
      return { ...nothing, flags: ['planning-set-aside'], why: 'outside-band' };
    flags.push('planning-over-band');
  }
  const unsized = withoutColumn(b, floor.byUse, [...none, ...share.none]);
  const part = { ...nothing, floor, source, unsized };
  // Columns that leave out some homes are under what stands, and say nothing against themselves.
  const isWhole = !sharers.some((o) => withoutColumn(o, whole.byUse, none).includes('housing'));
  if (isWhole && isFarTogether(floorSum(whole), sharers, spreads.heightPerFloor))
    return { ...part, isFar: true, flags: ['planning-set-aside'], why: 'far-from-standing' };
  if (part.unsized.length > 0) flags.push('use-without-column');
  const isTotal = !part.unsized.includes('housing');
  return { ...part, isTotal, flags, why: isTotal ? null : 'no-homes-column' };
}
