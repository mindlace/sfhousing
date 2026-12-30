/** Planning's floor for a building: its case's own columns, or the building's share of them. */
import type { ThingSummary } from '../history/summary';
import { thingKey } from '../group/things';
import { parseAreaFigure, type Use } from '../lib/uses';
import { statedFigures, type Stated } from './figures';
import type { Flag, SizeClass, Spreads } from './form';
import { squareFeetOf } from './range';
import type { Rooms } from './rooms';
import { columnsOf, figureOf, isBuildingMissing, isFarFromBoth, LEAST_COLUMN } from './spreads';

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
  /** The cases of its work, the latest approval first: that one is its case. */
  cases: ThingSummary[];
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
  /** Whether the shape and the footprint are its part of what stands on its lots. */
  lotShared: boolean;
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
  byUse: Partial<Record<Use, number>>;
  parking: number;
  /** The ids of the figures. */
  from: string[];
}

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
export const floorSum = ({ byUse }: PlanningFloor): number => sum(Object.values(byUse));
const usesOf = (byUse: PlanningFloor['byUse']): Use[] => Object.keys(byUse) as Use[];

/** The buildings that the case is of. */
const holdersIn = (planningCase: ThingSummary, buildings: BuildingInputs[]): BuildingInputs[] =>
  buildings.filter((b) => b.cases.includes(planningCase));

/** The parking of a case after its work, and the id of its figure. */
function parkingOf(planningCase: ThingSummary): { squareFeet: number; from: string[] } {
  const figure = planningCase.figures.find((f) => {
    const area = parseAreaFigure(f.values.figure);
    return area?.side === 'after' && area.use === 'parking';
  });
  const squareFeet = figure?.figures.value ?? 0;
  return squareFeet < LEAST_COLUMN
    ? { squareFeet: 0, from: [] }
    : { squareFeet, from: [figure!.id] };
}

/**
 * Hotel and housing as the rooms say, where Planning has a column of only the other of the two. The
 * columns of several buildings are left: one of them may hold the homes and another the rooms.
 */
function columnsByRooms(b: BuildingInputs, byUse: PlanningFloor['byUse']): PlanningFloor['byUse'] {
  const { hotel, housing, ...rest } = byUse;
  if (b.rooms === 'night' && hotel === undefined && housing !== undefined)
    return { ...rest, hotel: housing };
  if (b.rooms === 'homes' && housing === undefined && hotel !== undefined)
    return { ...rest, housing: hotel };
  return byUse;
}

/** The columns of the building's case that are floor, whole, and whether one is set aside. */
function floorOf(b: BuildingInputs): { floor: PlanningFloor; tooSmall: boolean } | null {
  const [planningCase] = b.cases;
  if (!planningCase) return null;
  const all = Object.entries(columnsOf(planningCase, 'after')).filter(([, n]) => n > 0);
  const byUse = Object.fromEntries(all.filter(([, n]) => n >= LEAST_COLUMN));
  const parking = parkingOf(planningCase);
  const ids = statedFigures(planningCase)
    .filter((f) => f.origin === 'planning' && f.side === 'after' && f.use in byUse)
    .map((f) => f.id);
  const floor = {
    case: thingKey(planningCase.thing.about),
    byUse: holdersIn(planningCase, b.beside).length > 1 ? byUse : columnsByRooms(b, byUse),
    parking: parking.squareFeet,
    from: [...ids, ...parking.from]
  };
  return { floor, tooSmall: usesOf(byUse).length < all.length };
}

/**
 * The building's uses that Planning has no column of. Where nothing says how the rooms of a hotel
 * are let or how many homes it has, a column of one of the two is taken for both.
 */
function withoutColumn(b: BuildingInputs, { byUse }: PlanningFloor): Use[] {
  const inDoubt =
    b.rooms === 'not-said' &&
    b.uses.includes('hotel') &&
    !figureOf(b.summary, 'homesPermitted') &&
    (byUse.hotel ?? byUse.housing) !== undefined;
  return b.uses.filter(
    (use) => !(use in byUse) && !(inDoubt && (use === 'hotel' || use === 'housing'))
  );
}

/** Planning's figure for the building, or null with why it is set aside. */
export function planningFloor(
  b: BuildingInputs
): { floor: PlanningFloor } | { setAside: 'no-case' | 'homes-without-column' | 'not-floor' } {
  const found = floorOf(b);
  if (!found) return { setAside: 'no-case' };
  if (usesOf(found.floor.byUse).length === 0) return { setAside: 'not-floor' };
  if (withoutColumn(b, found.floor).includes('housing'))
    return { setAside: 'homes-without-column' };
  return { floor: found.floor };
}

/** Parts of a whole by their weights, in whole square feet, that add up to it. */
export function partsOf(whole: number, weights: number[]): number[] {
  const all = sum(weights);
  let [weight, given] = [0, 0];
  return weights.map((w, i) => {
    weight += w;
    const upTo = i === weights.length - 1 ? whole : Math.round((whole * weight) / all);
    const part = upTo - given;
    given = upTo;
    return part;
  });
}

/**
 * Planning's figure shared over the buildings that the case is of, by thing: each use over those
 * whose permits name it, or over all where none does, by the building's part. One of several that
 * have to share a use and of which no shape shows one get none of the figure.
 */
export function sharePlanning(
  floor: PlanningFloor,
  buildings: BuildingInputs[]
): Map<string, PlanningFloor> | 'buildings-missing' {
  const planningCase = buildings
    .flatMap((b) => b.cases)
    .find((c) => thingKey(c.thing.about) === floor.case)!;
  if (
    isBuildingMissing(
      planningCase,
      buildings.map((b) => b.summary)
    )
  )
    return 'buildings-missing';
  const own = holdersIn(planningCase, buildings);
  const isShown = (list: BuildingInputs[]): boolean =>
    list.length === 1 || list.every((b) => b.part > 0);
  const share = (whole: number, list: BuildingInputs[]): number[] =>
    list.length === 1
      ? [whole]
      : partsOf(
          whole,
          list.map((b) => b.part)
        );

  const out = new Map<string, PlanningFloor>();
  const unshown = new Set<string>();
  for (const use of usesOf(floor.byUse)) {
    const naming = own.filter((b) => b.uses.includes(use));
    const to = naming.length > 0 ? naming : own;
    if (!isShown(to)) {
      for (const b of to) unshown.add(b.thing);
      continue;
    }
    share(floor.byUse[use]!, to).forEach((squareFeet, i) => {
      const { thing } = to[i];
      const held = out.get(thing) ?? { ...floor, byUse: {}, parking: 0 };
      out.set(thing, { ...held, byUse: { ...held.byUse, [use]: squareFeet } });
    });
  }
  for (const thing of unshown) out.delete(thing);
  if (isShown(own))
    share(floor.parking, own).forEach((parking, i) => {
      const held = out.get(own[i].thing);
      if (held) out.set(own[i].thing, { ...held, parking });
    });
  return out;
}

/** What Planning says of a building. */
export interface PlanningPart {
  /** Its own columns or its share of them; null where they say nothing of it. */
  floor: PlanningFloor | null;
  /** Whether they are its share of a figure for several buildings. */
  isShare: boolean;
  /** Whether they add up to the building; if not, they are only read for its uses. */
  isTotal: boolean;
  /** Whether they are far from what stands, so that they say no more than how the uses compare. */
  isFar: boolean;
  /** Whether Planning's homes are over 1.25 times those of the buildings. */
  isMissing: boolean;
  /** The building's uses with no column. */
  unsized: Use[];
  flags: Flag[];
}

/** Whether the figure is outside a third to three times both what the rolls and the shapes give. */
function isFar(floor: PlanningFloor, own: BuildingInputs[], spreads: Spreads): boolean {
  const all = (of: (number | null)[]): number | null =>
    of.includes(null) ? null : sum(of.map(Number));
  const shapes = own.map((b) =>
    b.volume === null ? null : squareFeetOf(b.volume, 'shape', b.class, spreads)
  );
  return isFarFromBoth(floorSum(floor), all(own.map((b) => b.roll)), all(shapes));
}

export function planningOf(b: BuildingInputs, spreads: Spreads): PlanningPart {
  const nothing: PlanningPart = {
    floor: null,
    isShare: false,
    isTotal: false,
    isFar: false,
    isMissing: false,
    unsized: [],
    flags: []
  };
  const found = floorOf(b);
  if (!found) return nothing;
  const flags: Flag[] = found.tooSmall ? ['planning-set-aside'] : [];
  if (usesOf(found.floor.byUse).length === 0) return { ...nothing, flags };
  const shares = sharePlanning(found.floor, b.beside);
  if (shares === 'buildings-missing')
    return { ...nothing, isMissing: true, flags: ['planning-set-aside'] };
  const floor = shares.get(b.thing);
  if (!floor) return { ...nothing, flags };
  const own = holdersIn(b.cases[0], b.beside);
  const part = { ...nothing, floor, isShare: own.length > 1, unsized: withoutColumn(b, floor) };
  // Columns that leave out some homes are under what stands, and say nothing against themselves.
  const isWhole = !own.some((o) => withoutColumn(o, found.floor).includes('housing'));
  if (isWhole && isFar(found.floor, own, spreads))
    return { ...part, isFar: true, flags: ['planning-set-aside'] };
  if (part.unsized.length > 0) flags.push('use-without-column');
  return { ...part, isTotal: !part.unsized.includes('housing'), flags };
}
