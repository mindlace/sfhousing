/**
 * How far off each source of a size is, measured: against Planning's figure on the buildings that
 * have both, and for a job against its words.
 */
import { CannotRun } from '../lib/cannot-run';
import type { DerivedItem } from '../lib/claim';
import type { Use } from '../lib/uses';
import type { ThingSummary } from '../history/summary';
import { wholeJobs } from '../history/whole-jobs';
import { casesOfWork, lotsOf, movesFloor } from './case-of-work';
import { yearIn } from './common';
import { costsOf, decadeOf, isCostFar } from './cost';
import { dayOf, filedOn } from './days';
import { readEnergy, type EnergyFloor } from './energy';
import { eachOnce, readRolls, readShapes, rollAt } from './extract';
import { areaFigures, onceEach, relationOf, roleOf, statedFigures } from './figures';
import type { Band, RollFloor, RollRun, ShapePiece, SizeClass, Spread, Spreads } from './form';
import { readHistory, readRecords, type History } from './inputs';
import { REACH, SQUARE_FEET } from './range';
import { readSizesTable } from './rules';
import { shareByUse, type UseFloor } from './shares';

/** What the sources say, read once. Rolls, shapes and reports are by lot, cases by thing. */
export interface SizeSources {
  history: History;
  cases: Map<string, string[]>;
  rolls: Map<string, RollRun[]>;
  shapes: Map<string, ShapePiece[]>;
  energy: Map<string, EnergyFloor[]>;
  /** Dollars that each permit declares, by thing. */
  costs: Map<string, number>;
  role: ReturnType<typeof roleOf>;
  relation: ReturnType<typeof relationOf>;
}

export function readSources(at: { repoRoot: string; dataDir: string }): SizeSources {
  const figures = readSizesTable(at.repoRoot, 'figures');
  return {
    history: readHistory(at.dataDir),
    cases: casesOfWork(at.dataDir, readSizesTable(at.repoRoot, 'case-of-work')),
    rolls: readRolls(at.dataDir),
    shapes: readShapes(at.dataDir),
    energy: readEnergy(at.dataDir),
    costs: costsOf(readRecords(at.dataDir).things),
    role: roleOf(at.dataDir, figures),
    relation: relationOf(at.dataDir, figures)
  };
}

/** One building that has Planning's figure and nothing else that could blur it. */
export interface Clean {
  thing: string;
  class: SizeClass;
  /** Square feet, without parking. */
  planning: number;
  roll: number | null;
  /** Cubic metres. */
  volume: number | null;
  footprintStories: number | null;
  /** Cubic metres on that footprint, whatever its height: `volume` only where it fits the stories. */
  drawnVolume: number | null;
}

/** A project of several buildings that each stand alone on their lots. */
export interface SharedProject {
  planning: number;
  /** What each would get by the homes and stories that they state; null where not all do. */
  stated: number[] | null;
  buildings: (Omit<Clean, 'thing' | 'planning' | 'roll'> & { roll: number })[];
}

/** What a source gives of one building or job, and what it is held against, in square feet. */
export interface Held {
  source: number;
  truth: number;
}
export interface LotShared extends Pick<Clean, 'thing' | 'class' | 'planning'> {
  /** Cubic metres. */
  volume: number;
  /** Its part of the lots' roll, as it has of the shape. */
  roll: number | null;
  /** Planning's housing over its homes, of 10 homes or more. */
  perHome: number | null;
  cost: number | null;
  summary: ThingSummary;
}

export interface Comparisons {
  /** Planning's housing over the homes, of buildings of 10 homes or more. */
  perHome: number[];
  /** The permit's cost over Planning's square feet, and the decade it was filed in. */
  perFoot: { decade: string | null; dollars: number }[];
  shared: SharedProject[];
  /** A building's part of the shape on a lot of several, against Planning's figure of it alone. */
  lotShared: LotShared[];
  /** The footprint against Planning's shops. */
  groundFloor: Held[];
  /** Words of added floor against Planning's change in the uses they name. */
  words: Held[];
  /** Added stories times the footprint, against the words. */
  stories: Held[];
  /** The change between two rolls where the floor grew, against the words. */
  rollChange: Held[];
  /** That change by a garage or storage made into homes, against the words or Planning's homes. */
  garage: Held[];
  /** The City's office entry against Planning's offices. */
  allocation: Held[];
  /** An energy report against Planning. */
  energy: Held[];
}

/** Under this a column of a new building is not floor: some hold the count of homes. */
export const LEAST_COLUMN = 300;
const LEAST_BUILDING = 1000;
/** The LiDAR was flown in spring 2023; what stood by this day is shown by what was flown over. */
export const LAST_BEFORE_FLIGHT = '2022-12-31';
/** Metres a story, on the mean: a shape under it is of another building, or of a part. */
const LEAST_HEIGHT = 1.7;
/**
 * A tower on a wide base has a low mean, and its highest point tells: at this many metres a story,
 * from `TOWER` stories on. Measured on the 65 finished buildings of so many stories, alone on their
 * lots, whose shape is theirs by its mean: the 2.5th centile of their highest point over their
 * stories, 2.907, rounded down to a tenth. `TOWER` is chosen. Of the 13 towers alone on their lots
 * that are let in so and that another source sizes too, 8 have it in the shape's low and high,
 * where 8 in 10 is usual.
 */
const LEAST_TOP = 2.9;
const TOWER = 10;
/** Square metres: under it a shape is a strip of a neighbour's mesh. */
const LEAST_FOOTPRINT = 20;
/** From as many homes on, the housing floor a home is held to what the clean buildings show. */
export const MANY_HOMES = 10;
/** Planning's homes over those of the history's buildings: over this, a building is missing. */
const MOST_HOMES = 1.25;
/** Planning's figure this many times both the roll and the shape, or this share of both, is far. */
const FAR = 3;
/**
 * The roll and the shape within this many times of each other agree. They are two measures of what
 * stands that know nothing of each other, so together they outweigh a figure or a cost.
 */
const AGREE = 1.5;
/** Whether a roll and a shape, both in square feet, agree. */
export const isAgreed = (roll: number, shape: number): boolean =>
  Math.max(roll, shape) <= AGREE * Math.min(roll, shape);

const listOf = (names: string | undefined): string[] => (names ?? '').split(',').filter(Boolean);
const kindOf = (s: ThingSummary): string => s.thing.values.kind;
const isLiveBuilding = (s: ThingSummary): boolean =>
  kindOf(s) === 'building' && s.thing.values.state !== 'ended';
const isDelivered = (s: ThingSummary): boolean => s.thing.values.state === 'delivered';
const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);

/** The day or year its floor was finished: the first certificate or the permit's completion. */
export const completedOn = (s: ThingSummary): string | null =>
  [dayOf(s, 'first-certificate'), dayOf(s, 'permit-completed')]
    .filter((d) => d !== null)
    .sort()[0] ?? null;

export const classOf = (uses: string[]): SizeClass =>
  uses.length === 1 && uses[0] === 'housing' ? 'homes-only' : 'other';

export const figureOf = (s: ThingSummary, name: string): number | null =>
  s.figures.find((f) => f.values.figure === name)?.figures.value ?? null;

/** The figures of a case that are Planning's own, before or after its work, parking among them. */
export const planningFigures = (planningCase: ThingSummary, side: 'before' | 'after') =>
  areaFigures(planningCase).filter((f) => f.origin === 'planning' && f.side === side);

/** Planning's columns of a case before or after its work, by use, without parking. */
export function columnsOf(planningCase: ThingSummary, side: 'before' | 'after'): UseFloor {
  const own = planningFigures(planningCase, side).filter((f) => f.use !== 'parking');
  return Object.fromEntries(own.map((f) => [f.use, f.squareFeet]));
}

/**
 * The columns of a case after its work that can be floor of the buildings that share it. Where they
 * are several, and none of them names housing or states a home, its housing is `ofAnother`: of a
 * building that the history does not have. It goes to none of them, so that the rest can be shared.
 * A building of no stated use is taken to have no housing, though nothing says that it has none.
 */
export function theirColumns(
  planningCase: ThingSummary,
  sharers: { summary: ThingSummary; uses: string[] }[]
): { columns: UseFloor; ofAnother: boolean } {
  const columns = columnsOf(planningCase, 'after');
  const { housing = 0, ...others } = columns;
  const ofAnother =
    housing >= LEAST_COLUMN &&
    sharers.length > 1 &&
    !sharers.some((b) => b.uses.includes('housing') || figureOf(b.summary, 'homesPermitted'));
  return { columns: ofAnother ? others : columns, ofAnother };
}

/** A building of a case, with the uses that the history lists for it. */
const withUses = (summary: ThingSummary): { summary: ThingSummary; uses: Use[] } => ({
  summary,
  uses: listOf(summary.thing.values.usesAfter) as Use[]
});

/** The homes a permit states; none where its uses are known and hold no housing. */
function homesOf(s: ThingSummary): number | null {
  const uses = listOf(s.thing.values.usesAfter);
  const none = uses.length > 0 && !uses.includes('housing');
  return figureOf(s, 'homesPermitted') ?? (none ? 0 : null);
}

/**
 * What a use of a figure is shared by where the buildings' shapes do not tell: housing by the homes
 * that each building states, which may be none, another use by its stories. Null where it does not
 * say.
 */
export const statedWeight = (s: ThingSummary, use: Use | 'parking'): number | null =>
  use === 'housing' ? homesOf(s) : figureOf(s, 'stories') || null;

/**
 * Whether Planning's figure is of more than these buildings: its homes are over 1.25 times theirs,
 * so another is missing from the history or was given up. Then it sizes none of them. Not told
 * where Planning states no homes, or a building that may hold some.
 */
export function isBuildingMissing(planningCase: ThingSummary, buildings: ThingSummary[]): boolean {
  const planned = figureOf(planningCase, 'homesAppliedFor');
  const homes = buildings.map(homesOf);
  if (planned === null || homes.includes(null)) return false;
  return planned > MOST_HOMES * sum(homes.map(Number));
}

/**
 * The one of several buildings whose homes are just those of Planning, where all of them have over
 * 1.25 times as many: then its figure is of that one alone. Null where nothing says so.
 */
export function onlyOneOf(planningCase: ThingSummary, buildings: ThingSummary[]): number | null {
  const planned = figureOf(planningCase, 'homesAppliedFor') ?? 0;
  const homes = buildings.map(homesOf);
  if (planned === 0 || homes.includes(null)) return null;
  if (sum(homes.map(Number)) <= MOST_HOMES * planned) return null;
  const at = homes.indexOf(planned);
  return at >= 0 && homes.lastIndexOf(planned) === at ? at : null;
}

/** Planning's homes and those of its buildings may be this share apart and be the same. */
const SAME_HOMES = 0.02;
/** Whether Planning states homes, and as many as these buildings together. */
export function hasSameHomes(planningCase: ThingSummary, buildings: ThingSummary[]): boolean {
  const planned = figureOf(planningCase, 'homesAppliedFor') ?? 0;
  const homes = buildings.map(homesOf);
  if (planned === 0 || homes.includes(null)) return false;
  const held = sum(homes.map(Number));
  return Math.abs(planned - held) <= SAME_HOMES * Math.max(planned, held);
}

/**
 * Whether Planning's figure is set aside as far from what stands: outside a third to three times
 * both the roll and the shape, where those two agree. All in square feet, of one building or of a
 * project's together; not told without both.
 */
export function isFarFromBoth(
  planning: number,
  roll: number | null,
  shape: number | null
): boolean {
  if (roll === null || shape === null) return false;
  if (!isAgreed(roll, shape)) return false;
  return [roll, shape].every((of) => planning > FAR * of || planning < of / FAR);
}

/** `isFarFromBoth` of a figure for these buildings together, by the heights a floor. */
export function isFarTogether(
  planning: number,
  buildings: Pick<Clean, 'class' | 'roll' | 'volume'>[],
  heights: Record<SizeClass, number | null>
): boolean {
  const all = (of: (number | null)[]): number | null =>
    of.includes(null) ? null : sum(of.map(Number));
  const shapes = buildings.map((b) => inSquareFeet(b.volume, heights[b.class]));
  return isFarFromBoth(planning, all(buildings.map((b) => b.roll)), all(shapes));
}

/** The lots' floor on one year's roll and the year built, null where it lists none. */
export function rollOf(
  rolls: SizeSources['rolls'],
  lots: string[],
  year: number
): { floor: number; built: number } | null {
  const runs = lots.flatMap((lot) => rollAt(rolls.get(lot) ?? [], year) ?? []);
  const floor = sum(runs.map((r) => r.floor));
  return floor > 0 ? { floor, built: Math.max(...runs.map((r) => r.built)) } : null;
}

const lastRoll = (rolls: SizeSources['rolls'], lots: string[]): number =>
  Math.max(0, ...lots.flatMap((lot) => (rolls.get(lot) ?? []).map((r) => r.last)));
const firstRoll = (rolls: SizeSources['rolls'], lots: string[]): number =>
  Math.min(Infinity, ...lots.flatMap((lot) => (rolls.get(lot) ?? []).map((r) => r.first)));

/**
 * The last year up to this one whose roll lists floor on the lots. A year whose floor is blank or 0
 * is passed over: it is never read as no building.
 */
export function lastRolled(
  rolls: SizeSources['rolls'],
  lots: string[],
  upTo: number
): number | null {
  const first = firstRoll(rolls, lots);
  for (let year = Math.min(upTo, lastRoll(rolls, lots)); year >= first; year--)
    if (rollOf(rolls, lots, year)) return year;
  return null;
}

/** What a roll that shows a new building lists on its lots. */
export interface ShownRoll {
  /** Of the parcels of a fitting year, and of those with no year. */
  own: RollFloor;
  /** Of the rest, which stood before by their year. */
  older: RollFloor;
}

/**
 * The rolls after the completion that show the new building, in order: those with a year built no
 * earlier than the year before the filing.
 */
export function* rollsWith(
  rolls: SizeSources['rolls'],
  lots: string[],
  completed: number,
  filed: number
): Generator<ShownRoll> {
  for (let year = completed + 1; year <= lastRoll(rolls, lots); year++) {
    const roll = rollOf(rolls, lots, year);
    if (!roll || roll.built < filed - 1) continue;
    const shown: ShownRoll = { own: { floor: 0, homes: 0 }, older: { floor: 0, homes: 0 } };
    for (const run of lots.flatMap((lot) => rollAt(rolls.get(lot) ?? [], year) ?? []))
      for (const [built, of] of Object.entries(run.byYear ?? { [run.built]: run })) {
        const to = Number(built) > 0 && Number(built) < filed - 1 ? shown.older : shown.own;
        to.floor += of.floor;
        to.homes += of.homes;
      }
    yield shown;
  }
}

export const firstRollWith = (...of: Parameters<typeof rollsWith>): ShownRoll | null =>
  rollsWith(...of).find(() => true) ?? null;

/**
 * The floor of a finished building by the first roll that shows it: of the parcels built with it.
 * Or of all of them, where the roll has an old year for some of its own units: where those built
 * with it hold fewer homes than the permit states, all together hold just as many, and one building
 * stands there. Then no home on the lots is another building's. It reads one roll: where that still
 * lists a building since taken down and lacks a new home, the sum could fit by chance; no committed
 * case does. Null where no source gives its days. It says nothing of a building that is not alone on
 * its lots.
 */
export function rollOfFinished(
  { rolls, shapes }: Pick<SizeSources, 'rolls' | 'shapes'>,
  s: ThingSummary
): number | null {
  const [completed, filed] = [completedOn(s), filedOn(s, 'permit-filed')];
  if (completed === null || filed === null) return null;
  const lots = lotsOf(s);
  const shown = firstRollWith(rolls, lots, yearIn(completed), yearIn(filed));
  if (shown === null) return null;
  const { own, older } = shown;
  const homes = figureOf(s, 'homesPermitted') ?? 0;
  const isAllOfIt =
    own.homes < homes &&
    own.homes + older.homes === homes &&
    buildingsShown(shapes, lots, isFlown(completed)) === 1;
  return isAllOfIt ? own.floor + older.floor : own.floor;
}

/** The floor of the first roll after a work's completion, less that of the last before it. */
export function rollChange(
  rolls: SizeSources['rolls'],
  lots: string[],
  filed: number,
  completed: number
): { change: number; before: number; after: number } | null {
  const before = lastRolled(rolls, lots, filed);
  if (before === null) return null;
  let after = completed + 1;
  while (after <= lastRoll(rolls, lots) && !rollOf(rolls, lots, after)) after++;
  const [first, last] = [rollOf(rolls, lots, before), rollOf(rolls, lots, after)];
  return first && last ? { change: last.floor - first.floor, before, after } : null;
}

type Finished = Map<string, { key: string; year: number }[]>;
/** By lot, the years in which work that makes or takes floor was finished. */
export function finishedByLot(things: ReadonlyMap<string, ThingSummary>): Finished {
  const finished: Finished = new Map();
  for (const [key, s] of things) {
    const day = completedOn(s);
    if (day === null || !movesFloor(s)) continue;
    for (const lot of lotsOf(s))
      finished.set(lot, [...(finished.get(lot) ?? []), { key, year: yearIn(day) }]);
  }
  return finished;
}

/**
 * What the rolls show more after a work than before it; null where the floor did not grow, or where
 * other work on the lots was finished between the two. `keys` are the permits of the work.
 */
export function rollGrowth(
  { rolls, finished }: { rolls: SizeSources['rolls']; finished: Finished },
  work: { keys: string[]; lots: string[]; filed: number; completed: number }
): number | null {
  const found = rollChange(rolls, work.lots, work.filed, work.completed);
  if (!found || found.change <= 0) return null;
  const isBetween = work.lots
    .flatMap((lot) => finished.get(lot) ?? [])
    .some((o) => !work.keys.includes(o.key) && found.before <= o.year && o.year <= found.after);
  return isBetween ? null : found.change;
}

export interface LotsShape {
  /** Cubic metres. */
  volume: number | null;
  /** Square metres. */
  footprint: number | null;
  /** Metres, of the highest point; not told where it is left out. */
  top?: number | null;
}
/** A footprint in square metres; none where it is only a strip, whatever it would be used for. */
export const footprintOf = (squareMetres: number | null): number | null =>
  squareMetres !== null && squareMetres >= LEAST_FOOTPRINT ? squareMetres : null;

/** Whether it was finished when the LiDAR was flown; not one with no completion. */
export const isFlown = (completed: string | null): boolean =>
  completed !== null && completed <= LAST_BEFORE_FLIGHT;

/** The pieces on the lots that were there at the flight, or those built after it. */
const piecesOf = (shapes: SizeSources['shapes'], lots: string[], flown: boolean): ShapePiece[] =>
  eachOnce(lots.flatMap((lot) => shapes.get(lot) ?? [])).filter((p) => p.afterFlight !== flown);

/**
 * How many buildings the lots hold: of those that the flight of 2023 shows, or of those built after
 * it. A strip or a shed's corner is none.
 */
export const buildingsShown = (
  shapes: SizeSources['shapes'],
  lots: string[],
  flown = true
): number =>
  new Set(
    piecesOf(shapes, lots, flown)
      .filter((p) => footprintOf(p.footprint) !== null)
      .map((p) => p.building)
  ).size;

/**
 * What the shapes say of a building on its lots. One finished by the end of 2022 was flown over;
 * of a later one, or one with no completion, only a piece built after the flight shows its
 * footprint, and none its volume.
 */
export function shapeOf(
  shapes: SizeSources['shapes'],
  lots: string[],
  completed: string | null
): LotsShape {
  const flown = isFlown(completed);
  const pieces = piecesOf(shapes, lots, flown);
  const [volume, footprint] = [
    sum(pieces.map((p) => p.volume)),
    sum(pieces.map((p) => p.footprint))
  ];
  return {
    volume: flown && volume > 0 ? volume : null,
    footprint: footprintOf(footprint),
    top: flown && pieces.length > 0 ? Math.max(...pieces.map((p) => p.top)) : null
  };
}

/**
 * Whether a shape is this building's: on a footprint, and high enough for its stories. Not where
 * no stories are given. Of several on one lot, `stories` are their mean and `tallest` the most.
 */
export function heightFits(
  shape: LotsShape,
  stories: number | null,
  tallest: number | null = stories
): boolean {
  const footprint = footprintOf(shape.footprint);
  if (shape.volume === null || footprint === null || stories === null) return false;
  if (shape.volume / footprint >= LEAST_HEIGHT * stories) return true;
  return tallest !== null && tallest >= TOWER && (shape.top ?? 0) >= LEAST_TOP * tallest;
}

/**
 * A building's shape by the rules it is used by. On lots that hold several, `beside` are all of
 * them that the shape shows, itself among them: the volume is shared out by their stories, evenly
 * where one's are not known, and the footprint evenly, since nothing says which piece is whose.
 */
export function shapeAmong(
  from: Pick<SizeSources, 'shapes'>,
  s: ThingSummary,
  beside: ThingSummary[] = [s]
): LotsShape & Pick<Clean, 'footprintStories' | 'drawnVolume'> {
  const lots = [...new Set(beside.flatMap(lotsOf))];
  const shape = shapeOf(from.shapes, lots, completedOn(s));
  const pieces = piecesOf(from.shapes, lots, isFlown(completedOn(s)));
  const [stories, all] = [figureOf(s, 'stories'), beside.map((b) => figureOf(b, 'stories'))];
  const footprint = shape.footprint === null ? null : footprintOf(shape.footprint / beside.length);
  const known = stories !== null && !all.includes(null);
  const total = sum(all.map(Number));
  const part = beside.length > 1 ? Number(stories) / total : 1;
  const drawn = sum(pieces.map((p) => p.volume)) * (known && total > 0 ? part : 1 / beside.length);
  const tallest = Math.max(...all.map(Number));
  const fits = known && part > 0 && heightFits(shape, total / beside.length, tallest);
  return {
    volume: fits ? shape.volume! * part : null,
    footprint,
    footprintStories: footprint !== null && stories ? footprint * SQUARE_FEET * stories : null,
    drawnVolume: footprint !== null && drawn > 0 ? drawn : null
  };
}

/**
 * The finished buildings that the shape of a building's lots shows, over the lots they share;
 * `byLot` as `holdersOf` gives it.
 */
export function shownWith(
  things: History['things'],
  byLot: Map<string, string[]>,
  key: string
): ThingSummary[] {
  const flown = isFlown(completedOn(things.get(key)!));
  const isShown = (other: string): boolean => {
    const s = things.get(other)!;
    return isDelivered(s) && isFlown(completedOn(s)) === flown;
  };
  const reached = new Set([key]);
  for (const at of reached)
    for (const lot of lotsOf(things.get(at)!))
      for (const other of byLot.get(lot) ?? []) if (isShown(other)) reached.add(other);
  return [...reached].map((k) => things.get(k)!);
}

/**
 * The live buildings of each project and lot, and the live work that each case is of. `repeats` are
 * permits left out, each of a floor that another permit is counted for.
 */
export function holdersOf(
  { history, cases }: SizeSources,
  repeats: { has(key: string): boolean } = new Set()
) {
  const add = (to: Map<string, string[]>, at: string, key: string): void => {
    const list = to.get(at);
    if (list) list.push(key);
    else to.set(at, [key]);
  };
  const [byProject, byLot, byCase] = [1, 2, 3].map(() => new Map<string, string[]>());
  for (const [key, s] of history.things) {
    if (!isLiveBuilding(s) || repeats.has(key)) continue;
    const project = history.projectOf.get(key);
    if (project !== undefined) add(byProject, project, key);
    for (const lot of new Set(lotsOf(s))) add(byLot, lot, key);
  }
  for (const [key, list] of cases) {
    const s = history.things.get(key);
    if (!s || repeats.has(key) || !movesFloor(s) || s.thing.values.state === 'ended') continue;
    for (const planningCase of list) add(byCase, planningCase, key);
  }
  const alone = (key: string): boolean => {
    const lots = lotsOf(history.things.get(key)!);
    return lots.length > 0 && lots.every((lot) => byLot.get(lot)!.length === 1);
  };
  return { byProject, byLot, byCase, alone };
}

/** What the roll and the shape say of a finished building, each by the rules it is used by. */
function readBuilding(from: SizeSources, s: ThingSummary): Omit<Clean, 'thing' | 'planning'> {
  const { volume, footprintStories, drawnVolume } = shapeAmong(from, s);
  return {
    class: classOf(listOf(s.thing.values.usesAfter)),
    roll: rollOfFinished(from, s),
    volume,
    footprintStories,
    drawnVolume
  };
}

/**
 * Planning's total after the work, where it is of these buildings alone and has a column of floor
 * for each of their uses.
 */
function plannedFor(
  planningCase: ThingSummary | undefined,
  buildings: ThingSummary[]
): number | null {
  const uses = [...new Set(buildings.flatMap((s) => listOf(s.thing.values.usesAfter)))];
  if (!planningCase || uses.length === 0 || isBuildingMissing(planningCase, buildings)) return null;
  const sharers = buildings.map(withUses);
  const columns: Partial<Record<string, number>> = theirColumns(planningCase, sharers).columns;
  if (uses.some((use) => (columns[use] ?? 0) < LEAST_COLUMN)) return null;
  return sum(Object.values(columns).map((n) => n ?? 0));
}

/**
 * The delivered buildings that Planning has a figure of alone: the one live building of their
 * project and of their case, with a column for each of their uses, over 1,000 square feet, and
 * most of the homes that Planning has.
 */
function* plannedAlone(
  { history: { things, projectOf }, cases }: SizeSources,
  { byProject, byCase }: ReturnType<typeof holdersOf>
): Generator<{ key: string; s: ThingSummary; planning: number }> {
  const isBuilding = (key: string): boolean => kindOf(things.get(key)!) === 'building';
  for (const [key, s] of things) {
    if (!isLiveBuilding(s) || !isDelivered(s)) continue;
    if ((byProject.get(projectOf.get(key) ?? '') ?? []).length > 1) continue;
    const planningCase = cases.get(key)?.[0];
    if (planningCase === undefined) continue;
    if (byCase.get(planningCase)!.filter(isBuilding).length > 1) continue;
    const planning = plannedFor(things.get(planningCase), [s]);
    if (planning !== null && planning > LEAST_BUILDING) yield { key, s, planning };
  }
}

/**
 * The buildings to measure on: those that Planning has a figure of alone, alone on their lots, and
 * with a figure not far from both the roll and the shape.
 */
export function cleanBuildings(from: SizeSources): Clean[] {
  const holders = holdersOf(from);
  const out = [...plannedAlone(from, holders)]
    .filter(({ key }) => holders.alone(key))
    .map(({ key, s, planning }): Clean => ({ thing: key, planning, ...readBuilding(from, s) }));
  return (['homes-only', 'other'] as const).flatMap((of) =>
    withoutFar(out.filter((c) => c.class === of))
  );
}

/**
 * Whether most of the floor that a case has after its work may have stood there before: of each use
 * the lesser of the two. Then its figure is of far more than what was built.
 */
function isMostlyKept(planningCase: ThingSummary): boolean {
  const [before, after] = (['before', 'after'] as const).map(
    (side): Partial<Record<string, number>> => columnsOf(planningCase, side)
  );
  const uses = Object.keys(after);
  const kept = sum(uses.map((use) => Math.min(before[use] ?? 0, after[use] ?? 0)));
  return 2 * kept > sum(uses.map((use) => after[use] ?? 0));
}
/** The buildings beside others on their lots that have a part of the shape there. */
export function lotSharedOf(from: SizeSources): LotShared[] {
  const { things } = from.history;
  const holders = holdersOf(from);
  return [...plannedAlone(from, holders)].flatMap(({ key, s, planning }): LotShared[] => {
    const shown = shownWith(things, holders.byLot, key);
    const { volume } = shapeAmong(from, s, shown);
    const planningCase = things.get(from.cases.get(key)![0])!;
    if (shown.length === 1 || volume === null || isMostlyKept(planningCase)) return [];
    const lots = [...new Set(shown.flatMap(lotsOf))];
    const [last, filed] = [
      Math.max(...shown.map((b) => yearIn(completedOn(b)!))),
      filedOn(s, 'permit-filed')
    ];
    const roll = filed === null ? null : firstRollWith(from.rolls, lots, last, yearIn(filed));
    const part = volume / shapeOf(from.shapes, lots, completedOn(s)).volume!;
    const homes = homesOf(s) ?? 0;
    const { housing = 0 } = columnsOf(planningCase, 'after');
    return [
      {
        ...{ thing: key, planning, volume, summary: s, cost: from.costs.get(key) ?? null },
        class: classOf(listOf(s.thing.values.usesAfter)),
        // The shape is of all that stands on the lots, so the roll is too.
        roll: roll === null ? null : (roll.own.floor + roll.older.floor) * part,
        perHome: homes >= MANY_HOMES && housing >= LEAST_COLUMN ? housing / homes : null
      }
    ];
  });
}

/** The height a floor that brings the middle building to Planning's figure; null with no shape. */
function heightOf(clean: Clean[]): number | null {
  const heights = having(clean, 'volume').map((c) => (c.volume * SQUARE_FEET) / c.planning);
  return heights.length > 0 ? rounded(centile(heights, 0.5)) : null;
}
const inSquareFeet = (volume: number | null, height: number | null): number | null =>
  volume !== null && height !== null ? (volume * SQUARE_FEET) / height : null;

/** The buildings of one class whose figure is used, by the height that the ones left give. */
function withoutFar(own: Clean[]): Clean[] {
  const height = heightOf(own);
  const near = own.filter(
    (c) => !isFarFromBoth(c.planning, c.roll, inSquareFeet(c.volume, height))
  );
  return near.length === own.length ? own : withoutFar(near);
}

/**
 * Projects of two buildings or more, all delivered and alone on their lots with a roll each, whose
 * figure is used: not far from both the rolls and the shapes together.
 */
function sharedProjects(from: SizeSources, clean: Clean[]): SharedProject[] {
  const { things } = from.history;
  const { byProject, alone } = holdersOf(from);
  const height = {
    'homes-only': heightOf(clean.filter((c) => c.class === 'homes-only')),
    other: heightOf(clean.filter((c) => c.class === 'other'))
  };
  const out: SharedProject[] = [];
  for (const keys of byProject.values()) {
    const own = keys.map((key) => things.get(key)!);
    if (keys.length < 2 || !own.every(isDelivered) || !keys.every(alone)) continue;
    const cases = new Set(keys.map((key) => from.cases.get(key)?.[0]));
    const [name] = cases;
    const planningCase = name === undefined ? undefined : things.get(name);
    if (cases.size > 1 || !planningCase) continue;
    const planning = plannedFor(planningCase, own);
    if (planning === null) continue;
    const buildings = own.map((s) => readBuilding(from, s));
    const sized = buildings.flatMap(({ roll, ...b }) =>
      roll !== null && (b.volume ?? b.footprintStories) !== null ? [{ ...b, roll }] : []
    );
    if (sized.length < own.length) continue;
    if (isFarTogether(planning, sized, height)) continue;
    const sharers = own.map(withUses);
    const { shares, unshared } = shareByUse(
      theirColumns(planningCase, sharers).columns,
      sharers,
      ({ summary }, use) => statedWeight(summary, use)
    );
    const stated =
      unshared.size > 0 ? null : sharers.map((b) => sum(Object.values(shares.get(b) ?? {})));
    out.push({ planning, stated, buildings: sized });
  }
  return out;
}

/**
 * The one approval of offices that the City's list has of a project. An approval that was changed
 * later says no more what was built, and with two nothing says which building each is of.
 */
export function approvalOf(
  project: DerivedItem | undefined
): { case: string; squareFeet: number } | null {
  const entries = JSON.parse(project?.values.officeAllocated ?? '[]') as {
    case: string;
    event: string;
    squareFeet: number;
  }[];
  return entries.length === 1 && entries[0].event === 'office-approved' ? entries[0] : null;
}

type OfBuildings = Pick<
  Comparisons,
  'perHome' | 'perFoot' | 'groundFloor' | 'allocation' | 'energy'
>;
/** The comparisons that rest on a clean building: its homes, shops, offices and energy report. */
function ofBuildings(from: SizeSources, clean: Clean[]): OfBuildings {
  const { things, projects, projectOf } = from.history;
  const projectById = new Map(projects.map((p) => [p.about.id, p]));
  const out: OfBuildings = {
    perHome: [],
    perFoot: [],
    groundFloor: [],
    allocation: [],
    energy: []
  };
  for (const { thing, planning } of clean) {
    const s = things.get(thing)!;
    const columns = columnsOf(things.get(from.cases.get(thing)![0])!, 'after');
    const homes = homesOf(s) ?? 0;
    if (homes >= MANY_HOMES && (columns.housing ?? 0) >= LEAST_COLUMN)
      out.perHome.push(columns.housing! / homes);
    const cost = from.costs.get(thing);
    if (cost) out.perFoot.push({ decade: decadeOf(s), dollars: cost / planning });
    const { footprint } = shapeOf(from.shapes, lotsOf(s), completedOn(s));
    const uses = Object.entries(columns).filter(([, floor]) => floor > 0);
    if (
      footprint !== null &&
      uses
        .map(([use]) => use)
        .sort()
        .join() === 'housing,retail'
    )
      out.groundFloor.push({ source: footprint * SQUARE_FEET, truth: columns.retail! });

    const approval = approvalOf(projectById.get(projectOf.get(thing) ?? ''));
    if (approval && columns.office)
      out.allocation.push({ source: approval.squareFeet, truth: columns.office });

    const filed = filedOn(s, 'permit-filed');
    const floors = lotsOf(s).flatMap((lot) => from.energy.get(lot) ?? []);
    // A building on several lots has its one report on each.
    const reports = new Set(floors.map((f) => `${f.squareFeet} ${f.yearBuilt} ${f.type}`));
    const [report] = floors;
    if (reports.size === 1 && filed !== null && (report.yearBuilt ?? Infinity) >= yearIn(filed) - 1)
      out.energy.push({ source: report.squareFeet, truth: planning });
  }
  return out;
}

/** The comparisons that rest on added floor, over the jobs of one permit. */
function ofAdditions(from: SizeSources): Pick<Comparisons, 'words' | 'stories' | 'rollChange'> {
  const { things, projects } = from.history;
  const { byCase } = holdersOf(from);
  const finished = finishedByLot(things);
  const out = { words: [], stories: [], rollChange: [] } as Pick<
    Comparisons,
    'words' | 'stories' | 'rollChange'
  >;
  for (const { permits } of wholeJobs(projects, things)) {
    const key = `permit:${permits[0]}`;
    const s = things.get(key)!;
    if (permits.length > 1 || s.thing.values.addsFloorArea !== 'yes') continue;
    const figures = statedFigures(s).map((f) => ({ ...f, side: from.role(f).side }));
    const added = onceEach(
      figures.filter((f) => f.side === 'added'),
      from.relation
    );
    const words = sum(added.map((f) => f.squareFeet));
    if (words <= 0) continue;

    const planningCase = from.cases.get(key)?.[0];
    const named = [...new Set(added.map((f) => f.use))];
    // Words often name one use of several that a case adds, and a job takes them use by use.
    if (
      planningCase !== undefined &&
      byCase.get(planningCase)!.length === 1 &&
      !named.includes('unknown')
    ) {
      const [before, after] = (['before', 'after'] as const).map((side) => {
        const columns: Partial<Record<string, number>> = columnsOf(things.get(planningCase)!, side);
        return sum(named.map((use) => columns[use] ?? 0));
      });
      if (after > before) out.words.push({ source: words, truth: after - before });
    }

    const lots = lotsOf(s);
    // The building was there before the flight, whenever its work was finished.
    const { footprint } = shapeOf(from.shapes, lots, LAST_BEFORE_FLIGHT);
    const stories = Number(s.thing.values.storiesAdded ?? 0);
    if (stories > 0 && footprint !== null)
      out.stories.push({ source: stories * footprint * SQUARE_FEET, truth: words });

    const [filed, completed] = [filedOn(s, 'permit-filed'), completedOn(s)];
    if (!isDelivered(s) || filed === null || completed === null) continue;
    const growth = rollGrowth(
      { rolls: from.rolls, finished },
      { keys: [key], lots, filed: yearIn(filed), completed: yearIn(completed) }
    );
    if (growth !== null) out.rollChange.push({ source: growth, truth: words });
  }
  return out;
}

/**
 * The change between rolls that a garage or storage made into homes brings, over the jobs of one
 * permit that surely do nothing else to the floor: against its words, else what Planning's homes
 * grew.
 */
function ofGarages(from: SizeSources): Held[] {
  const { things, projects } = from.history;
  const { byCase } = holdersOf(from);
  const finished = finishedByLot(things);
  return wholeJobs(projects, things).flatMap(({ permits }): Held[] => {
    const key = `permit:${permits[0]}`;
    const s = things.get(key)!;
    const { homesFromGarage, addsFloorArea, changesUse } = s.thing.values;
    if (permits.length > 1 || homesFromGarage !== 'yes') return [];
    if (addsFloorArea !== 'no' || changesUse === 'yes') return [];
    const [filed, completed] = [filedOn(s, 'permit-filed'), completedOn(s)];
    if (!isDelivered(s) || filed === null || completed === null) return [];
    const work = { keys: [key], lots: lotsOf(s) };
    const growth = rollGrowth(
      { rolls: from.rolls, finished },
      { ...work, filed: yearIn(filed), completed: yearIn(completed) }
    );
    if (growth === null) return [];
    const figures = statedFigures(s).map((f) => ({ ...f, side: from.role(f).side }));
    // No floor is added, so that a figure called so is the garage.
    const made = figures.filter((f) => f.side === 'added' || f.side === 'converted');
    const words = sum(onceEach(made, from.relation).map((f) => f.squareFeet));
    if (words > 0) return [{ source: growth, truth: words }];
    const name = from.cases.get(key)?.[0];
    if (name === undefined || byCase.get(name)!.length > 1) return [];
    const [before = 0, after = 0] = (['before', 'after'] as const).map(
      (side) => columnsOf(things.get(name)!, side).housing
    );
    if (before < LEAST_COLUMN || after <= before) return [];
    return [{ source: growth, truth: after - before }];
  });
}

export const comparisonsOf = (from: SizeSources, clean: Clean[]): Comparisons => ({
  shared: sharedProjects(from, clean),
  lotShared: lotSharedOf(from),
  ...ofBuildings(from, clean),
  ...ofAdditions(from),
  garage: ofGarages(from)
});

/** The value under which a share of the values lie, between two of them where it falls so. */
function centile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const at = share * (sorted.length - 1);
  const [low, high] = [sorted[Math.floor(at)], sorted[Math.ceil(at)]];
  return low + (high - low) * (at - Math.floor(at));
}
/** Four figures: what is read back is what was measured, on any machine. */
const rounded = (n: number): number => Number(n.toPrecision(4));

/** Under 10 values the 10th and 90th centile are the ends of the list and no more. */
const LEAST_MEASURED = 10;
/** From as many buildings on, a share goes by what was measured of shares alone. */
const LEAST_SHARES = 30;
/**
 * No figure of the data: it only keeps a source that never differs, on made data or on a few
 * buildings, from being given a width of 0.
 */
const LEAST_ERROR = 0.01;

function enough(name: string, values: unknown[]): void {
  if (values.length < LEAST_MEASURED)
    throw new CannotRun(`${name}: ${values.length} to measure on, under ${LEAST_MEASURED}`);
}

/** How a size is made of what a source gives: as it stands, or divided by the measured middle. */
const AS_GIVEN = (source: number): number => source;
const DIVIDED = (source: number, middle: number): number => source / middle;

function spreadOf(
  name: string,
  held: Held[],
  sizeOf: (source: number, middle: number) => number,
  ratioOf = ({ source, truth }: Held): number => source / truth
): Spread {
  enough(name, held);
  const ratios = held.map(ratioOf);
  const middle = centile(ratios, 0.5);
  const least = Math.exp(REACH * LEAST_ERROR);
  return {
    n: held.length,
    middle: rounded(middle),
    low: rounded(Math.min(centile(ratios, 0.1), middle / least)),
    high: rounded(Math.max(centile(ratios, 0.9), middle * least)),
    truthOverSizes: rounded(
      sum(held.map((h) => h.truth)) / sum(held.map((h) => sizeOf(h.source, middle)))
    )
  };
}

/** The error of one figure against another, on a log scale, by the middle 80% of their ratios. */
function difference(ratios: number[]): number {
  const logs = ratios.map(Math.log);
  return (centile(logs, 0.9) - centile(logs, 0.1)) / (2 * REACH);
}

/**
 * Planning's own error, on the buildings that all three size: half of its squared difference from
 * the roll, plus from the shape, less the roll's from the shape. Where the three do not fit
 * together that way, no less than the smallest difference shared evenly by its two.
 */
function ownErrorOf(name: string, buildings: { planning: number; roll: number; shape: number }[]) {
  enough(name, buildings);
  const toRoll = difference(buildings.map((b) => b.planning / b.roll));
  const toShape = difference(buildings.map((b) => b.planning / b.shape));
  const between = difference(buildings.map((b) => b.roll / b.shape));
  const own = Math.sqrt(Math.max(0, (toRoll ** 2 + toShape ** 2 - between ** 2) / 2));
  const least = Math.min(toRoll, toShape, between) / Math.SQRT2;
  return rounded(Math.max(own, least, LEAST_ERROR));
}

const CLASS_NAMES: Record<SizeClass, string> = { 'homes-only': 'homes only', other: 'other uses' };
/** The buildings that a source sizes too, with what it gives. */
const having = <C extends Clean, K extends 'roll' | 'volume' | 'footprintStories'>(
  clean: C[],
  source: K
): (C & Record<K, number>)[] => clean.filter((c): c is C & Record<K, number> => c[source] !== null);

function measureClass(clean: Clean[], of: SizeClass) {
  const own = clean.filter((c) => c.class === of);
  const name = (source: string): string => `${source}, ${CLASS_NAMES[of]}`;
  const shaped = having(own, 'volume');
  enough(name('the shape'), shaped);
  const height = heightOf(own)!;
  const against = (c: Clean, source: number): Held => ({ source, truth: c.planning });
  const shapeOver = (c: { volume: number }): number => (c.volume * SQUARE_FEET) / height;
  const three = having(shaped, 'roll');
  return {
    height,
    roll: spreadOf(
      name('the roll'),
      having(own, 'roll').map((c) => against(c, c.roll)),
      AS_GIVEN
    ),
    shape: spreadOf(
      name('the shape'),
      shaped.map((c) => against(c, shapeOver(c))),
      AS_GIVEN
    ),
    footprint: spreadOf(
      name('footprint times stories'),
      having(own, 'footprintStories').map((c) => against(c, c.footprintStories)),
      DIVIDED
    ),
    ownError: ownErrorOf(
      name('Planning, the roll and the shape'),
      three.map((c) => ({ ...c, shape: shapeOver(c) }))
    )
  };
}

/**
 * How far a share of a project's figure is off. It goes by the buildings' shapes, so on few
 * buildings nothing shows that it is better known than a shape: on fewer than 30 its low and high
 * are the wider of its own and the shape's, and on fewer than 10 it takes the shape's alone. Of the
 * shape's two classes each end is the wider, since the buildings of a project may be of both.
 */
export function shareSpread(held: Held[], shape: Spreads['shape']): Spread {
  const [low, high] = [
    Math.min(...Object.values(shape).map((s) => s.low)),
    Math.max(...Object.values(shape).map((s) => s.high))
  ];
  // Shares add up to the figure they are of, so that a sum of them has no lean to measure.
  if (held.length < LEAST_MEASURED)
    return { n: held.length, middle: 1, low, high, truthOverSizes: 1 };
  const own = spreadOf("a building's share of its project", held, AS_GIVEN);
  if (held.length >= LEAST_SHARES) return own;
  return { ...own, low: Math.min(own.low, low), high: Math.max(own.high, high) };
}
/** The range of a share by what is stated: by the shapes it would be known as well or better. */
function statedShareSpread(held: Held[], shape: Spreads['shape'], share: Spread): Spread {
  const own = shareSpread(held, shape);
  return { ...own, low: Math.min(own.low, share.low), high: Math.max(own.high, share.high) };
}

/**
 * The share of the clean buildings that the band of housing a home holds. Not all: the very ends
 * are figures that the roll and the shape speak against. Not the 80% of the other ranges either:
 * these are sound figures of buildings whose sources agree, and a band sets a figure aside
 * outright, so it may cost no more than one in a hundred at either end.
 */
const BAND_HOLDS = 0.98;
function bandOf(name: string, values: number[]): Band {
  enough(name, values);
  const out = (1 - BAND_HOLDS) / 2;
  const [low, high] = [centile(values, out), centile(values, 1 - out)].map(rounded);
  return { n: values.length, holds: BAND_HOLDS, low, high };
}

/** A decade with fewer clean buildings has no band of its own: its ends would be two buildings. */
const LEAST_IN_DECADE = 20;
function costPerFoot(perFoot: Comparisons['perFoot']): Spreads['costPerFoot'] {
  const name = 'the dollars a square foot';
  const decades = [...new Set(perFoot.flatMap(({ decade }) => decade ?? []))].sort();
  const held = decades
    .map((d) => [d, perFoot.filter((p) => p.decade === d).map((p) => p.dollars)] as const)
    .filter(([, dollars]) => dollars.length >= LEAST_IN_DECADE);
  return {
    decades: Object.fromEntries(held.map(([d, dollars]) => [d, bandOf(name, dollars)])),
    all: bandOf(
      name,
      perFoot.map((p) => p.dollars)
    )
  };
}

/** What the range of a share is of, where it is not its own. */
function shareNote({ n }: Spread): string {
  if (n < LEAST_MEASURED)
    return ` (on fewer than ${LEAST_MEASURED} buildings: the shape's middle and range)`;
  return n < LEAST_SHARES
    ? ` (on fewer than ${LEAST_SHARES} buildings: no narrower than the shape)`
    : '';
}

/** Each building's part of a project's figure, against its roll. */
function sharesHeld(
  { planning, buildings }: SharedProject,
  spreads: Pick<Spreads, 'heightPerFloor' | 'footprint'>
): Held[] {
  const parts = buildings.map((b) => partOf(b, spreads));
  return buildings.map((b, i) => ({
    source: (planning * parts[i]) / sum(parts),
    truth: b.roll
  }));
}

/**
 * Whether footprint times stories is more floor than its own volume can be: by the scaled size, a
 * height a floor under the 10th centile of the clean buildings, which is the end of the shape's
 * range. The lowest of them would say nothing, since some shapes are only a part of the building.
 */
export function isTooLow(
  b: Pick<Clean, 'class' | 'footprintStories'> & Partial<Pick<Clean, 'drawnVolume'>>,
  spreads: Pick<Spreads, 'heightPerFloor' | 'footprint' | 'shape'>
): boolean {
  if (b.footprintStories === null || !b.drawnVolume) return false;
  const size = b.footprintStories / spreads.footprint[b.class].middle;
  const lowest = spreads.heightPerFloor[b.class] * spreads.shape[b.class].low;
  return (b.drawnVolume * SQUARE_FEET) / size < lowest;
}

/**
 * What a building's part of a project's figure goes by, in square feet: its shape, else its
 * footprint times stories, each turned by its own scale so that the two compare. 0 with neither.
 * Only the proportion counts here, so a footprint that is too low to be a source gives one too.
 */
export function partOf(
  b: Pick<Clean, 'class' | 'volume' | 'footprintStories'>,
  spreads: Pick<Spreads, 'heightPerFloor' | 'footprint'>
): number {
  if (b.volume !== null) return (b.volume * SQUARE_FEET) / spreads.heightPerFloor[b.class];
  return (b.footprintStories ?? 0) / spreads.footprint[b.class].middle;
}

/**
 * Each part of a shape on a lot of several beside Planning's figure of the building, where that
 * figure passes what is asked of the others that a spread is measured on: not far from both the
 * roll and the shape, and its housing a home in the band. And as such a part is used: not where the
 * permit's cost could not have built it, or built far more.
 */
export function partsHeld(
  parts: LotShared[],
  by: Pick<Spreads, 'heightPerFloor' | 'housingPerHome' | 'costPerFoot'>
): (Held & { thing: string })[] {
  const { low, high } = by.housingPerHome;
  return parts.flatMap(({ thing, class: of, volume, planning, roll, perHome, cost, summary }) => {
    const source = inSquareFeet(volume, by.heightPerFloor[of])!;
    const isOutside = perHome !== null && (perHome < low || perHome > high);
    const isLeftOut =
      isOutside ||
      isFarFromBoth(planning, roll, source) ||
      isCostFar({ cost, summary }, source, by);
    return isLeftOut ? [] : [{ thing, source, truth: planning }];
  });
}

export function measureSpreads(clean: Clean[], more: Comparisons): Spreads {
  const measured = {
    'homes-only': measureClass(clean, 'homes-only'),
    other: measureClass(clean, 'other')
  };
  type Measured = (typeof measured)['other'];
  const byClass = <T>(of: (m: Measured) => T): Record<SizeClass, T> => ({
    'homes-only': of(measured['homes-only']),
    other: of(measured.other)
  });
  const heightPerFloor = byClass((m) => m.height);
  const footprint = byClass((m) => m.footprint);
  const shape = byClass((m) => m.shape);
  const share = shareSpread(
    more.shared.flatMap((p) => sharesHeld(p, { heightPerFloor, footprint })),
    shape
  );
  const costs = costPerFoot(more.perFoot);
  const housingPerHome = bandOf('the housing floor a home', more.perHome);
  const parts = partsHeld(more.lotShared, { heightPerFloor, housingPerHome, costPerFoot: costs });
  const byStated = more.shared.flatMap(({ stated, buildings }) =>
    (stated ?? []).map((source, i) => ({ source, truth: buildings[i].roll }))
  );
  return {
    heightPerFloor,
    planning: byClass(({ ownError }) => ({ ownError })),
    roll: byClass((m) => m.roll),
    shape,
    footprint,
    share,
    lotShare: shareSpread(parts, shape),
    statedShare: statedShareSpread(byStated, shape, share),
    housingPerHome,
    costPerFoot: costs,
    groundFloor: spreadOf(
      'shops on the ground floor',
      more.groundFloor,
      (footprint, middle) => footprint * middle,
      ({ source, truth }) => truth / source
    ),
    added: {
      words: spreadOf('words of added floor', more.words, AS_GIVEN),
      stories: spreadOf('added stories', more.stories, DIVIDED),
      rollChange: spreadOf('the change between rolls', more.rollChange, DIVIDED)
    },
    moved: {
      rollChange: spreadOf('the change between rolls by a garage', more.garage, DIVIDED)
    },
    allocation: spreadOf('the office allocation', more.allocation, AS_GIVEN),
    energy: spreadOf('the energy reports', more.energy, AS_GIVEN)
  };
}

/** The spreads as the committed data give them. */
export function spreadsOfData(at: { repoRoot: string; dataDir: string }): Spreads {
  const from = readSources(at);
  const clean = cleanBuildings(from);
  return measureSpreads(clean, comparisonsOf(from, clean));
}

/** The spreads as `sizes spreads` prints them. */
export function linesOf(s: Spreads): string[] {
  const line = (name: string, { n, middle, low, high, truthOverSizes }: Spread): string =>
    `${name}: n ${n} middle ${middle} low ${low} high ${high} truth over sizes ${truthOverSizes}`;
  const ofBand = (name: string, { n, low, high, holds }: Band): string =>
    `${name}: n ${n} low ${low} high ${high} (the middle ${100 * holds}%)`;
  return [
    ...(['homes-only', 'other'] as const).flatMap((of) => {
      const name = CLASS_NAMES[of];
      return [
        `${name}: height per floor ${s.heightPerFloor[of]} m`,
        `${name}: Planning's own error ${s.planning[of].ownError}`,
        line(`${name}: roll`, s.roll[of]),
        line(`${name}: shape`, s.shape[of]),
        line(`${name}: footprint times stories`, s.footprint[of])
      ];
    }),
    line("a building's share of its project", s.share) + shareNote(s.share),
    line('a part of the shape on a lot of several', s.lotShare) + shareNote(s.lotShare),
    line('such a share by the homes or stories stated', s.statedShare) + shareNote(s.statedShare),
    ofBand(`housing floor a home, of ${MANY_HOMES} homes or more`, s.housingPerHome),
    ...Object.entries(s.costPerFoot.decades).map(([decade, band]) =>
      ofBand(`dollars a square foot, filed in the ${decade}s`, band!)
    ),
    ofBand('dollars a square foot, of all years', s.costPerFoot.all),
    line('shops over the footprint', s.groundFloor),
    line('words of added floor', s.added.words),
    line('added stories times footprint', s.added.stories),
    line('change between rolls', s.added.rollChange),
    line('change between rolls by a garage made into homes', s.moved.rollChange),
    line('office allocation', s.allocation),
    line('energy reports', s.energy)
  ];
}

/** `sizes spreads`: prints them, a line each; nothing is written. */
export async function spreadsCommand(
  args: string[],
  at: { repoRoot: string; dataDir: string }
): Promise<number> {
  if (args.length > 0) throw new CannotRun('usage: npx tsx reference/cli.ts sizes spreads');
  for (const line of linesOf(spreadsOfData(at))) console.log(line);
  return 0;
}
