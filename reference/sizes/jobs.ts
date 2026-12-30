/** What each job of the history adds, takes away and moves from one use to another. */
import { countedAmong } from '../history/space-jobs';
import type { ThingSummary } from '../history/summary';
import { wholeJobs, type WholeJob } from '../history/whole-jobs';
import type { FloorUse, Use } from '../lib/uses';
import { readBuildingSources, totalOf, type BuildingSources } from './buildings';
import { lotsOf, movesFloor } from './case-of-work';
import { filedOn } from './days';
import {
  buildingsShown,
  floorOf,
  idsOfColumns,
  idsOfLots,
  inOrder,
  isFloor,
  parkingOf,
  runsBefore,
  STOOD_BEFORE_FLIGHT,
  yearIn
} from './demolitions';
import { onceEach, statedFigures, type Role, type Stated } from './figures';
import type {
  Amount,
  ByUse,
  Flag,
  JobSize,
  Move,
  NoSize,
  RollRun,
  SizeClass,
  Spreads
} from './form';
import type { BuildingInputs } from './planning';
import { amountFrom, reach, SQUARE_FEET, wholeFrom, type MeasuredSource } from './range';
import { roomsOf, usesByRooms, type Rooms } from './rooms';
import { readSizesTable } from './rules';
import { readHandSameFloor } from './same-floor-by-hand';
import { floorPairs, sameFloor, type FloorPair } from './same-floor';
import {
  classOf,
  columnsOf,
  completedOn,
  figureOf,
  heightFits,
  holdersOf,
  rollChange,
  shapeOf,
  type SizeSources
} from './spreads';

type Said = 'yes' | 'no' | 'unsure';

/** What the sizes of jobs are made from. */
export interface JobSources extends SizeSources, Pick<BuildingSources, 'wordsOf'> {
  /** By thing, how the rooms are let before the work and after it. */
  rooms: Map<string, { before: Rooms; after: Rooms }>;
  /** The permits that may make one floor, and whether they do: by thing key. */
  pairs: FloorPair[];
  same: (a: string, b: string) => Said;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const keyOf = (id: string): string => `permit:${id}`;
const each = <T>(of: Iterable<T>): T[] => [...new Set(of)];
/** Every two of a list. */
const twosOf = <T>(list: T[]): [T, T][] =>
  list.flatMap((a, i) => list.slice(i + 1).map((b): [T, T] => [a, b]));

/**
 * The permits of the jobs, by the floor they make: a job of two floors parts, two jobs of one floor
 * join. Where the answer of two permits of one job is `unsure` the history's own join stands,
 * unless others of that job say that the two are apart. `across` are the pairs of two jobs that may
 * be one floor; all of them when absent.
 */
export function floorGroups(
  jobs: WholeJob[],
  same: (a: string, b: string) => Said,
  across: [string, string][] = twosOf(jobs).flatMap(([x, y]) =>
    x.permits.flatMap((a) => y.permits.map((b): [string, string] => [a, b]))
  )
): string[][] {
  const groupOf = new Map(jobs.flatMap((j) => j.permits).map((id) => [id, new Set([id])]));
  const join = (a: string, b: string): void => {
    const joined = new Set([...groupOf.get(a)!, ...groupOf.get(b)!]);
    for (const id of joined) groupOf.set(id, joined);
  };
  const said = ([a, b]: [string, string]): Said => same(keyOf(a), keyOf(b));
  const within = jobs.map((j) => twosOf(j.permits));
  for (const pair of [...within.flat(), ...across]) if (said(pair) === 'yes') join(...pair);
  for (const pairs of within)
    for (const pair of pairs) {
      const [x, y] = pair.map((id) => groupOf.get(id)!);
      if (x === y || said(pair) !== 'unsure') continue;
      const apart = pairs.some(
        ([a, b]) =>
          ((x.has(a) && y.has(b)) || (x.has(b) && y.has(a))) && same(keyOf(a), keyOf(b)) === 'no'
      );
      if (!apart) join(...pair);
    }
  return each(groupOf.values())
    .map((group) => [...group].sort(cmp))
    .sort((a, b) => cmp(a[0], b[0]));
}

type StatedRole = Stated & { role: Role };
type Place = FloorUse | 'parking';

/** The permits that make one floor, read together. */
interface Work {
  /** Thing keys, the counted one first. */
  keys: string[];
  members: ThingSummary[];
  counted: ThingSummary;
  lots: string[];
  adds: boolean;
  removes: boolean;
  changes: boolean;
  /** Whether it makes homes from a garage or storage. */
  garage: boolean;
  isDelivered: boolean;
  before: Use[];
  after: Use[];
  /** Whether its rooms are said to be let the same way before and after. */
  sameRooms: boolean;
  /** Whether hotel and housing are all that its lists of uses differ by. */
  isRoomsOnly: boolean;
  class: SizeClass;
  figures: StatedRole[];
}

const usesIn = (s: ThingSummary, side: 'usesBefore' | 'usesAfter'): Use[] =>
  (s.thing.values[side] ?? '').split(',').filter(Boolean) as Use[];
const LET: readonly Place[] = ['hotel', 'housing'];

/** What the Assessor's use codes name; the others (COMM, MISC, GOVT) are of no one use. */
const USE_OF_CODE: Partial<Record<string, Use>> = {
  ...{ SRES: 'housing', MRES: 'housing', COMO: 'office', COMR: 'retail' },
  ...{ COMH: 'hotel', IND: 'industrial' }
};
/**
 * Whether the roll shows homes, or floor of a use, that are not among the building's `uses`. It
 * gives many a building of offices alone 1 home, so one says nothing.
 */
const holdsOther = (runs: RollRun[], uses: Use[]): boolean =>
  runs.some(
    (r) =>
      (r.homes > 1 && !uses.includes('housing')) ||
      Object.entries(r.useCodes).some(([code, floor]) => {
        const use = USE_OF_CODE[code];
        return floor > 0 && use !== undefined && !uses.includes(use);
      })
  );

/** Words of a part of a building: a floor of it, a suite, a tenant's space. */
const OF_A_PART =
  /\b(suites?|ste|tenants?|spaces?|portion|part of|basement|bsm\w*|ground|grd|g ?\/ ?f|gf)\b|\bt\.? ?i\b|\bunit ?#? ?([a-z]|\d+)\b|#|\b\d+ ?(st|nd|rd|th|\/ ?f)\b|\b(first|second|third|fourth|fifth) fl|\b(fl|flr|floor|level) ?\d/i;
const OF_THE_WHOLE =
  /\b(all|entire|whole)\b[^.;,]{0,20}\b(fl\w*|bldg|building|structure|levels)\b|\bconver\w+[^.;,]{0,40}\b(bldg|building)\b[^.;,]{0,4}\b(in)?to\b/i;

function workOf(ids: string[], from: JobSources): Work {
  const { things } = from.history;
  const counted = countedAmong(ids.map((id) => things.get(keyOf(id))!));
  const own = keyOf(counted.thing.about.id);
  const keys = [own, ...ids.map(keyOf).filter((key) => key !== own)];
  const members = keys.map((key) => things.get(key)!);
  const makes = (change: string): boolean => members.some((s) => s.thing.values[change] === 'yes');
  // A revision may list as used before what the first permit makes: the changing one tells.
  const teller = members.find((s) => s.thing.values.changesUse === 'yes') ?? counted;
  const [listedBefore, listedAfter] = [usesIn(teller, 'usesBefore'), usesIn(teller, 'usesAfter')];
  const rooms = from.rooms.get(keyOf(teller.thing.about.id));
  const before = usesByRooms(listedBefore, rooms?.before ?? 'not-said');
  const after = usesByRooms(listedAfter, rooms?.after ?? 'not-said');
  const isIn = (uses: Use[], others: Use[]): boolean =>
    uses.every((use) => others.includes(use) || LET.includes(use));
  const answers = keys.flatMap((key) => from.rooms.get(key) ?? []);
  return {
    keys,
    members,
    counted,
    lots: each(members.flatMap(lotsOf)),
    adds: makes('addsFloorArea'),
    removes: makes('removesFloorArea'),
    changes: makes('changesUse'),
    garage: makes('homesFromGarage'),
    isDelivered: members.some((s) => s.thing.values.state === 'delivered'),
    before,
    after,
    sameRooms:
      answers.length > 0 &&
      answers.every((r) => r.before === r.after && r.before !== 'not-said' && r.before !== 'none'),
    isRoomsOnly:
      [...listedBefore, ...listedAfter].includes('hotel') &&
      isIn(listedBefore, listedAfter) &&
      isIn(listedAfter, listedBefore),
    class: classOf(after),
    figures: members.flatMap(statedFigures).map((f) => ({ ...f, role: from.role(f) }))
  };
}

/** A figure in square feet with where it is from, before it has a range. */
interface Part {
  squareFeet: number;
  source: 'planning' | 'words';
  from: string[];
  /** Not as its source states it, but its share of a figure. */
  isShare?: boolean;
}
interface Moved extends Part {
  before: Place;
  after: Place;
}
type Parts = Map<FloorUse, Part>;

/** What one source says of a job. */
interface Told {
  added: Parts;
  removed: Parts;
  moved: Moved[];
}

const only = <T>(list: T[]): T | null => (list.length === 1 ? list[0] : null);
/** The use that is no longer there after the work, or new with it, where there is one alone. */
const usesLeft = (w: Work): Use[] => w.before.filter((use) => !w.after.includes(use));
const usesCome = (w: Work): Use[] => w.after.filter((use) => !w.before.includes(use));
const placeLeft = (w: Work): Place => {
  const left = only(usesLeft(w));
  if (!w.garage) return left ?? 'unknown';
  return w.changes ? 'unknown' : 'parking';
};
const placeCome = (w: Work): FloorUse =>
  only(usesCome(w)) ?? (w.garage && !w.changes ? 'housing' : (only(w.after) ?? 'unknown'));

/** The figures by use, each use added up; a figure of no known use is of the one there is. */
function byUseOf(figures: Stated[], uses: Use[]): Parts {
  const out: Parts = new Map();
  for (const f of figures) {
    const use = f.use === 'unknown' ? (only(uses) ?? 'unknown') : f.use;
    const held = out.get(use) ?? { squareFeet: 0, from: [] };
    const squareFeet = held.squareFeet + f.squareFeet;
    out.set(use, { squareFeet, source: 'words', from: [...held.from, f.id] });
  }
  return out;
}

/** What the words and the City's lists give, each floor once, and whether some floor kept its use. */
function wordsOf(w: Work, from: JobSources): Told & { keepsUse: boolean } {
  const sided = w.figures.flatMap((f): StatedRole[] => {
    // No floor is added by a job that adds none: a figure called so is floor put to another use.
    const isMove = f.role.side === 'added' && !w.adds;
    if (isMove && !w.changes && !w.garage) return [];
    return [{ ...f, side: isMove ? 'converted' : f.role.side }];
  });
  const once = (sides: string[]): StatedRole[] => {
    const own = sided.filter((f) => sides.includes(f.side));
    return onceEach(own, from.relation) as StatedRole[];
  };
  const sidesOfMove = ['converted', 'converted-from'];
  const told = sided.filter((f) => sidesOfMove.includes(f.side));
  const moved: Moved[] = [];
  let keepsUse = false;
  for (const f of once(sidesOfMove)) {
    // Its uses may be told by another figure of the same floor.
    const same = told.filter((g) => g === f || onceEach([f, g], from.relation).length === 1);
    const known = [f, ...same];
    const before =
      known.map((g) => (g.side === 'converted-from' ? g.use : g.role.before)).find(Boolean) ??
      placeLeft(w);
    const after =
      known.find((g) => g.side === 'converted' && g.use !== 'unknown')?.use ?? placeCome(w);
    if (before === after && before !== 'unknown') {
      keepsUse = true;
      continue;
    }
    const held = moved.find((m) => m.before === before && m.after === after);
    if (held) {
      held.squareFeet += f.squareFeet;
      held.from.push(f.id);
    } else moved.push({ before, after, squareFeet: f.squareFeet, source: 'words', from: [f.id] });
  }
  return {
    added: byUseOf(once(['added']), w.after),
    removed: byUseOf(once(['removed']), w.before),
    moved,
    keepsUse
  };
}

/** A share in whole square feet, a stated figure to the hundredth: what is added up loses a bit. */
const settled = (squareFeet: number, isShare: boolean): number =>
  isShare ? Math.round(squareFeet) : Math.round(squareFeet * 100) / 100;

/**
 * What Planning's columns say of the job: of a use that falls and one that grows the smaller is
 * moved, and only the rest is added or taken away. `isAside` where columns are passed over, for
 * they are of more than the job, are no floor, or say what the history says the job does not do.
 */
function planningOf(
  w: Work,
  from: JobSources,
  others: (planningCase: string) => string[],
  words: Told
): (Told & { isAside: boolean }) | null {
  const { things } = from.history;
  const cases = each(w.keys.flatMap((key) => from.cases.get(key) ?? []));
  if (cases.length === 0) return null;
  const aside = { added: new Map(), removed: new Map(), moved: [], isAside: true };
  // The building stands, so a case with no floor before the work does not state it.
  const name = cases.find((c) =>
    Object.values(columnsOf(things.get(c)!, 'before')).some((n) => n > 0)
  );
  if (name === undefined) return aside;
  const kinds = others(name).map((key) => things.get(key)!.thing.values.kind);
  if (kinds.some((kind) => kind !== 'building' && kind !== 'demolition')) return aside;

  const planningCase = things.get(name)!;
  const [before, after] = (['before', 'after'] as const).map((s) => columnsOf(planningCase, s));
  const uses = each([...Object.keys(before), ...Object.keys(after)]) as Use[];
  const sound = uses.filter((use) => isFloor(before[use] ?? 0) && isFloor(after[use] ?? 0));
  const changed = sound.map((use) => ({ use, by: (after[use] ?? 0) - (before[use] ?? 0) }));
  const falls = changed.flatMap(({ use, by }) => (by < 0 ? [{ use, by: -by }] : []));
  const grows = changed.filter(({ by }) => by > 0);
  const [lost, made] = [sum(falls.map((f) => f.by)), sum(grows.map((g) => g.by))];
  const part = (squareFeet: number, isShare: boolean, ...of: Use[]): Part => ({
    squareFeet: settled(squareFeet, isShare),
    source: 'planning',
    from: of.flatMap((use) =>
      (['before', 'after'] as const).flatMap((side) => idsOfColumns(planningCase, side, [use]))
    ),
    isShare
  });
  /** `whole` of the uses that changed the one way, in proportion. */
  const sharedOut = (whole: number, among: typeof falls, isShare: boolean): Parts => {
    const all = sum(among.map((x) => x.by));
    return new Map(
      whole > 0 ? among.map((x) => [x.use, part((whole * x.by) / all, isShare, x.use)]) : []
    );
  };
  const nothing: Told = { added: new Map(), removed: new Map(), moved: [] };
  const isAside = sound.length < uses.length;

  if (kinds.includes('building')) {
    // What is new is the new building's. What fell was lost in the old one, unless in a demolition.
    if (!w.removes || kinds.includes('demolition')) return aside;
    return { ...nothing, removed: sharedOut(lost, falls, false), isAside };
  }
  // An addition that leaves less than there was: the addition alone is written as the floor after.
  if (lost > made && !w.removes && !w.changes) return aside;

  const [most, least] = [Math.max(lost, made), Math.min(lost, made)];
  const isShared = least > 0 && falls.length + grows.length > 2;
  const moved: Moved[] = falls.flatMap((f) =>
    grows.map((g) => ({
      ...part((f.by * g.by) / most, isShared, f.use, g.use),
      ...{ before: f.use, after: g.use }
    }))
  );
  let grown = made - least;
  if (grown > 0 && (w.garage || w.changes)) {
    const [stood, stays] = [parkingOf(planningCase, 'before'), parkingOf(planningCase, 'after')];
    const byColumns = Math.max(0, stood.squareFeet - stays.squareFeet);
    const inWords = words.moved.filter((m) => m.before === 'parking');
    if ((w.garage && !w.adds) || byColumns > 0) {
      // A garage made into homes adds nothing: with no addition beside it, all that grew was one.
      const taken = w.garage && !w.adds ? grown : Math.min(grown, byColumns);
      const isPart = isShared || grows.length > 1;
      for (const [use, p] of sharedOut(taken, grows, isPart))
        moved.push({ ...p, before: 'parking', after: use as Use });
      grown -= taken;
    } else if (inWords.length > 0) {
      moved.push(...inWords);
      grown = Math.max(0, grown - sum(inWords.map((m) => m.squareFeet)));
    }
  }
  const gone = lost - least;
  return {
    added: w.adds ? sharedOut(grown, grows, isShared || grown < made) : nothing.added,
    removed: w.removes ? sharedOut(gone, falls, isShared || gone < lost) : nothing.removed,
    moved: moved.filter((m) => m.squareFeet > 0),
    isAside: isAside || (!w.adds && grown > 1) || (!w.removes && gone > 1)
  };
}

/** The live work that is finished on each lot, by the year. */
function finishedByLot(from: SizeSources): Map<string, { key: string; year: number }[]> {
  const out = new Map<string, { key: string; year: number }[]>();
  for (const [key, s] of from.history.things) {
    const day = completedOn(s);
    if (day === null || !movesFloor(s)) continue;
    for (const lot of lotsOf(s))
      out.set(lot, [...(out.get(lot) ?? []), { key, year: yearIn(day) }]);
  }
  return out;
}

/** Every job of the history once, by the floor it makes. */
export function sizesOfJobs(from: JobSources, spreads: Spreads): JobSize[] {
  const { things, projects, projectOf } = from.history;
  const kindOf = (key: string): string => things.get(key)!.thing.values.kind;
  const isWork = (key: string): boolean => kindOf(key) !== 'building';
  const jobs = wholeJobs(projects, things);
  const inJob = new Set(jobs.flatMap((j) => j.permits));
  const idOf = (key: string): string => key.slice('permit:'.length);
  const works = from.pairs.filter(({ a, b }) => inJob.has(idOf(a)) && inJob.has(idOf(b)));
  const groups = floorGroups(
    jobs,
    from.same,
    works.map(({ a, b }) => [idOf(a), idOf(b)])
  ).map((ids) => workOf(ids, from));
  const groupOf = new Map(groups.flatMap((w) => w.keys.map((key) => [key, w])));

  /** What is said of a job's floor and that of a building beside it. */
  const ofBuilding = new Map<Work, Said>();
  for (const { a, b } of from.pairs) {
    const [work, building] = isWork(a) ? [a, b] : [b, a];
    const w = groupOf.get(work);
    if (!w || isWork(building)) continue;
    const said = from.same(work, building);
    if (said === 'yes' || (said === 'unsure' && !ofBuilding.has(w))) ofBuilding.set(w, said);
  }

  const { byCase, byLot } = holdersOf(from);
  const finished = finishedByLot(from);
  /** The other work a case is of; a permit that only repeats a building's floor is none. */
  const othersOf = (w: Work) => (planningCase: string) =>
    (byCase.get(planningCase) ?? []).filter((key) => {
      const other = groupOf.get(key);
      return other !== w && !(other && ofBuilding.get(other) === 'yes');
    });

  const amountOf = (w: Work, value: number, source: MeasuredSource, ids: string[]): Amount =>
    amountFrom({ value, source, class: w.class, spreads, from: ids });
  const amountOfPart = (w: Work, { squareFeet, source, from: ids, isShare }: Part): Amount => {
    const amount = amountOf(w, squareFeet, source, each(ids));
    return isShare ? { ...amount, mark: 'estimated' } : amount;
  };
  const amountsOf = (w: Work, parts: Parts): ByUse =>
    Object.fromEntries([...parts].map(([use, p]) => [use, amountOfPart(w, p)]));

  /** The stories the form adds, times the footprint of the building that stood. */
  const byStories = (w: Work): ByUse => {
    const storiesOf = (s: ThingSummary): number => Number(s.thing.values.storiesAdded ?? 0);
    const [taller] = [...w.members].sort((a, b) => storiesOf(b) - storiesOf(a));
    const lots = lotsOf(taller);
    const filed = filedOn(taller, 'permit-filed') ?? '';
    // A building put up since is what the shape shows, whole or in part.
    const isNew = lots
      .flatMap((lot) => byLot.get(lot) ?? [])
      .some((key) => (completedOn(things.get(key)!) ?? '9999') > filed);
    const { footprint } = shapeOf(from.shapes, lots, STOOD_BEFORE_FLIGHT);
    if (storiesOf(taller) <= 0 || isNew || footprint === null) return {};
    const value = storiesOf(taller) * footprint * SQUARE_FEET;
    return { [only(w.after) ?? 'unknown']: amountOf(w, value, 'stories', idsOfLots(lots)) };
  };

  /** What the rolls show more after the work than before, where nothing else was done there. */
  const byRolls = (w: Work): ByUse => {
    const daysOf = (day: (s: ThingSummary) => string | null): number[] =>
      w.members.flatMap((s) => day(s) ?? []).map(yearIn);
    const filed = daysOf((s) => filedOn(s, 'permit-filed'));
    const completed = daysOf(completedOn);
    if (!w.isDelivered || filed.length === 0 || completed.length === 0) return {};
    const found = rollChange(from.rolls, w.lots, Math.min(...filed), Math.max(...completed));
    if (!found || found.change <= 0) return {};
    const others = w.lots
      .flatMap((lot) => finished.get(lot) ?? [])
      .filter((o) => !w.keys.includes(o.key) && found.before <= o.year && o.year <= found.after);
    if (others.length > 0) return {};
    const amount = amountOf(w, found.change, 'roll-change', idsOfLots(w.lots));
    return { [only(w.after) ?? 'unknown']: amount };
  };

  const textsOf = (w: Work): string[] => w.keys.flatMap((key) => from.wordsOf(key).texts);
  const saysWhole = (w: Work): boolean => textsOf(w).some((text) => OF_THE_WHOLE.test(text));
  /** The jobs of each lot that make each change: a building is moved whole by one of them. */
  const changesOf = new Map<string, Set<Work>>();
  const changeOn = (w: Work, lot: string): string => `${lot} ${usesLeft(w)}>${usesCome(w)}`;
  for (const w of groups.filter((g) => g.changes))
    for (const on of w.lots.map((lot) => changeOn(w, lot)))
      changesOf.set(on, (changesOf.get(on) ?? new Set()).add(w));

  /**
   * The building as it stood, for a work that changes every use it is of. A permit's form says
   * nothing of the rest of its building, so the roll's floor is not used where the roll or the
   * words show a rest; and where no word says that it is whole, the low is 0.
   */
  const wholeOf = (w: Work): { total: Amount | null; isShared: boolean } => {
    // What stands after a work that adds no floor stood before it.
    const wholes = (side: 'before' | 'after'): Part[] => {
      const own = w.figures
        .map((f) => ({ ...f, side: f.role.side }))
        .filter((f) => f.side === side);
      return [...byUseOf(onceEach(own, from.relation), []).values()];
    };
    const [stood] = [wholes('before'), w.adds ? [] : wholes('after')].filter((p) => p.length > 0);
    if (stood) {
      const ids = stood.flatMap((p) => p.from);
      const value = sum(stood.map((p) => p.squareFeet));
      return { total: amountOf(w, value, 'words', ids), isShared: false };
    }
    const name = w.keys.flatMap((key) => from.cases.get(key) ?? [])[0];
    if (name !== undefined && !w.adds && othersOf(w)(name).length === 0) {
      const planningCase = things.get(name)!;
      const columns = Object.entries(columnsOf(planningCase, 'after')).filter(
        ([use, n]) => n > 0 && isFloor(n) && w.after.includes(use as Use)
      );
      const ids = idsOfColumns(
        planningCase,
        'after',
        columns.map(([use]) => use)
      );
      const value = sum(columns.map(([, n]) => n));
      if (value > 0) return { total: amountOf(w, value, 'planning', ids), isShared: false };
    }
    const beside = each(w.lots.flatMap((lot) => byLot.get(lot) ?? []));
    if (beside.length > 1 || buildingsShown(from.shapes, w.lots) > 1)
      return { total: null, isShared: true };
    const filed = filedOn(w.counted, 'permit-filed');
    const before = filed === null ? [] : runsBefore(from.rolls, w.lots, yearIn(filed));
    const runs = before.length > 0 || w.adds ? before : runsBefore(from.rolls, w.lots, Infinity);
    const isWhole = saysWhole(w);
    const others = w.lots
      .flatMap((lot) => [...(changesOf.get(changeOn(w, lot)) ?? [])])
      .filter((other) => other !== w && (!isWhole || saysWhole(other)));
    const isOfAPart = !isWhole && textsOf(w).some((text) => OF_A_PART.test(text));
    if (holdsOther(runs, w.before) || others.length > 0 || isOfAPart)
      return { total: null, isShared: false };
    const shape = w.adds
      ? { volume: null, footprint: null }
      : shapeOf(from.shapes, w.lots, STOOD_BEFORE_FLIGHT);
    const stories = figureOf(w.counted, 'stories');
    const { footprint } = shape;
    const b: BuildingInputs = {
      thing: w.keys[0],
      summary: w.counted,
      state: 'delivered',
      ...{ class: classOf(w.before), uses: w.before, codeOnly: [], rooms: 'not-said' },
      ...{ lots: w.lots, lotShared: false, part: 0, cases: [], beside: [], roll: floorOf(runs) },
      volume: heightFits(shape, stories) ? shape.volume : null,
      footprint,
      footprintStories: footprint !== null && stories ? footprint * SQUARE_FEET * stories : null,
      ...{ drawnVolume: footprint === null ? null : shape.volume },
      ...{ words: [], wordsByUse: [], office: null }
    };
    const { total } = totalOf(b, spreads);
    return { total: total && (isWhole ? total : { ...total, low: 0 }), isShared: false };
  };

  const sizeOf = (w: Work): JobSize => {
    const flags: Flag[] = [];
    const words = wordsOf(w, from);
    const planning = planningOf(w, from, othersOf(w), words);
    if (planning?.isAside) flags.push('planning-set-aside');
    const size: JobSize = {
      id: w.counted.thing.about.id,
      permits: w.keys.map(idOf).sort(cmp),
      projects: each(w.keys.flatMap((key) => projectOf.get(key) ?? [])).sort(cmp),
      state: w.isDelivered ? 'delivered' : 'open',
      ...{ added: {}, removed: {}, moved: [], flags }
    };
    const none: NoSize = w.lots.length === 0 ? 'no-lot' : 'no-source';
    const removed = planning?.removed.size ? planning.removed : words.removed;
    size.removed = amountsOf(w, removed);
    if (ofBuilding.get(w) === 'yes') {
      if (removed.size === 0) size.notCounted = 'floor-of-a-building';
      return size;
    }

    /** Between hotel and housing nothing moves where the rooms are let as they were. */
    const isMove = (m: Moved): boolean =>
      !(w.sameRooms && LET.includes(m.before) && LET.includes(m.after));
    const said = planning?.moved.length ? planning.moved : words.moved;
    const moved = said.filter(isMove);
    const isChangeAlone = w.changes && !w.adds && !w.removes && !w.garage;
    if (isChangeAlone && w.sameRooms && w.isRoomsOnly && moved.length === 0) {
      size.notCounted = 'same-rooms';
      return size;
    }
    if (isChangeAlone && words.keepsUse && moved.length === 0) {
      size.notCounted = 'no-change';
      return size;
    }

    size.moved = moved.map((m) => ({ from: m.before, to: m.after, amount: amountOfPart(w, m) }));
    const notSaid = (before: Place, after: Place): Move => ({
      ...{ from: before, to: after, amount: null },
      none: 'part-of-building-not-said'
    });
    if (w.changes && moved.length === 0) {
      const [left, come] = [usesLeft(w), usesCome(w)];
      const isEvery =
        left.length > 0 && come.length > 0 && !w.before.some((use) => w.after.includes(use));
      const { total, isShared } = isEvery ? wholeOf(w) : { total: null, isShared: false };
      const [before, after]: Place[] = [only(left) ?? 'unknown', only(come) ?? 'unknown'];
      size.moved.push(
        total
          ? { from: before, to: after, amount: wholeFrom(total, 'whole-building') }
          : notSaid(before, after)
      );
      if (isShared) flags.push('lot-shared');
    }
    const isGarageSized = moved.some((m) => m.before === 'parking');
    if (w.garage && !isGarageSized) size.moved.push(notSaid('parking', 'housing'));

    if (w.adds) {
      // What Planning has as moved may be called added in words.
      const isTold = (p: Part): boolean =>
        moved.some(
          (m) =>
            m.source === 'planning' && Math.abs(m.squareFeet - p.squareFeet) < 0.02 * p.squareFeet
        );
      const inWords = new Map([...words.added].filter(([, p]) => !isTold(p)));
      const sources = [
        amountsOf(w, planning?.added ?? new Map()),
        amountsOf(w, inWords),
        byStories(w),
        byRolls(w)
      ].filter((of) => Object.keys(of).length > 0);
      const [first = {}, ...passed] = sources;
      const uses = Object.entries(first) as [FloorUse, Amount][];
      const reached = uses.map(([use, a]) => ({
        use,
        ...reach(
          a,
          passed.flatMap((p) => p[use] ?? [])
        )
      }));
      size.added = Object.fromEntries(reached.map((r) => [r.use, r.size]));
      if (reached.some((r) => r.disagree)) flags.push('disagree');
      // Planning's growth and the rolls' hold the garage too, and nothing says how much it was.
      const isBoth = uses.some(([, a]) => a.source === 'planning' || a.source === 'roll-change');
      if (w.garage && !isGarageSized && isBoth) lowestOf(Object.values(size.added));
    }
    const isUnsized = (makes: boolean, of: ByUse): boolean => makes && Object.keys(of).length === 0;
    if (isUnsized(w.adds, size.added) || isUnsized(w.removes, size.removed)) size.none = none;
    size.flags = inOrder(flags);
    return size;
  };

  const sizeOfWork = new Map(groups.map((w) => [w, sizeOf(w)]));
  for (const [w, size] of sizeOfWork) {
    if (ofBuilding.get(w) === 'unsure') lowestOf(madeBy(size));
    highOfParts(w, size);
  }
  for (const { a, b } of works) {
    const [x, y] = [a, b].map((key) => sizeOfWork.get(groupOf.get(key)!)!);
    if (x !== y && from.same(a, b) === 'unsure') lowestOf(smallerOf(x, y));
  }
  return [...sizeOfWork.values()].sort((a, b) => cmp(a.id, b.id));

  /**
   * Of one floor by an answer in doubt, the high of what is added reaches the sum of its parts, as
   * they would be counted apart. Planning's figure is the whole of them either way.
   */
  function highOfParts(w: Work, size: JobSize): void {
    const ids = w.keys.map(idOf);
    const isUnsure = twosOf(w.keys).some(([a, b]) => from.same(a, b) === 'unsure');
    if (!isUnsure) return;
    const sure: WholeJob[] = ids.map((id) => ({
      ...{ permits: [id], projects: [], counted: id, state: 'open', areas: [] }
    }));
    const parts = floorGroups(sure, from.same).map((part) => sizeOf(workOf(part, from)));
    for (const [use, amount] of Object.entries(size.added) as [FloorUse, Amount][]) {
      if (amount.source === 'planning') continue;
      amount.high = Math.max(amount.high, sum(parts.map((p) => p.added[use]?.squareFeet ?? 0)));
    }
  }
}

/** What a job makes: what is new, and what is put to another use. */
const madeBy = (size: JobSize): Amount[] => [
  ...Object.values(size.added),
  ...size.moved.flatMap((m) => m.amount ?? [])
];
/** Of two jobs that may be one floor, what the smaller makes: the larger then holds it. */
function smallerOf(x: JobSize, y: JobSize): Amount[] {
  const [a, b] = [x, y].map((of) => sum(madeBy(of).map((amount) => amount.squareFeet)));
  if (a === 0 || b === 0) return [];
  return madeBy(a < b || (a === b && x.id < y.id) ? x : y);
}
/** The other reading of a floor in doubt is that nothing is made. */
function lowestOf(amounts: Amount[]): void {
  for (const amount of amounts) amount.low = 0;
}

/** What the committed data give of the jobs; the evidence is the slow part. */
export function readJobSources(at: { dataDir: string; repoRoot: string }): JobSources {
  const byAnswer = sameFloor(at.dataDir, readSizesTable(at.repoRoot, 'same-floor'));
  const pairOf = (a: string, b: string): string => [a, b].sort(cmp).join('+');
  const pairs = new Map(floorPairs(at.dataDir).map((p) => [pairOf(p.a, p.b), p]));
  const byHand = new Set<string>();
  for (const { permits } of readHandSameFloor(at.repoRoot)) {
    const [a, b] = [...permits].sort(cmp);
    byHand.add(pairOf(a, b));
    if (!pairs.has(pairOf(a, b))) pairs.set(pairOf(a, b), { a, b, kind: 'works' });
  }
  return {
    ...readBuildingSources(at),
    rooms: roomsOf(at.dataDir, readSizesTable(at.repoRoot, 'rooms')),
    pairs: [...pairs.values()],
    same: (a, b) => (byHand.has(pairOf(a, b)) ? 'yes' : byAnswer(a, b))
  };
}

export const jobSizes = (at: { dataDir: string; repoRoot: string }, spreads: Spreads): JobSize[] =>
  sizesOfJobs(readJobSources(at), spreads);
