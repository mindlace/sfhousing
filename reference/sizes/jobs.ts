/** What each job of the history adds, takes away and moves from one use to another. */
import type { ThingSummary } from '../history/summary';
import { wholeJobs, type WholeJob } from '../history/whole-jobs';
import type { FloorUse } from '../lib/uses';
import { lotsOf } from './case-of-work';
import { isCostShort } from './cost';
import { filedOn } from './days';
import { idsOfLots, inOrder } from './demolitions';
import type { Amount, ByUse, Flag, JobSize, Move, NoSize, Spreads } from './form';
import { byAfter, notToldTwice, planningOf, wordsOf } from './job-told';
import {
  cmp,
  each,
  idOf,
  keyOf,
  LET,
  only,
  sum,
  usesCome,
  usesLeft,
  workOf,
  type JobSources,
  type Moved,
  type Part,
  type Parts,
  type Place,
  type Said,
  type Told,
  type Work
} from './job-work';
import type { Looked, Why } from './looked';
import { amountFrom, asOne, reach, SQUARE_FEET, wholeFrom, type MeasuredSource } from './range';
import { roomsOf } from './rooms';
import { readSizesTable } from './rules';
import { readHandSameFloor } from './same-floor-by-hand';
import { floorPairs, sameFloor } from './same-floor';
import {
  completedOn,
  finishedByLot,
  holdersOf,
  LAST_BEFORE_FLIGHT,
  readSources,
  rollGrowth,
  shapeOf,
  yearIn
} from './spreads';
import { wholeBuilding } from './whole-building';
import { wholeMoves } from './whole-moves';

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

/** The other reading of a floor in doubt is that nothing is made. */
const inDoubt = (amount: Amount): Amount => ({ ...amount, low: 0 });
const inDoubtByUse = (of: ByUse): ByUse =>
  Object.fromEntries(Object.entries(of).map(([use, a]) => [use, inDoubt(a)]));
const isNone = (of: ByUse): boolean => Object.keys(of).length === 0;

/**
 * Sizes that together are held to the totals that other sources give: where one is far from them,
 * the low or the high of each is moved in proportion, so that their sum reaches it.
 */
function reachTotals(own: Amount[], others: Amount[][]): { sizes: Amount[]; disagree: boolean } {
  const totals = others.filter((of) => of.length > 0).map(asOne);
  if (own.length === 0 || totals.length === 0) return { sizes: own, disagree: false };
  const total = asOne(own);
  const { size, disagree } = reach(total, totals);
  const sizes = own.map((a) => {
    const part = a.squareFeet / total.squareFeet;
    return {
      ...a,
      low: size.low < total.low ? Math.min(a.low, Math.floor(part * size.low)) : a.low,
      high: size.high > total.high ? Math.max(a.high, Math.ceil(part * size.high)) : a.high
    };
  });
  return { sizes, disagree };
}

/** What reads the sizes of one work, and what it needs of the others. */
interface Reader {
  from: JobSources;
  spreads: Spreads;
  /** The live buildings of each lot, and the finished work. */
  byLot: Map<string, string[]>;
  finished: ReturnType<typeof finishedByLot>;
}

const amountOf = (
  w: Work,
  { spreads }: Reader,
  value: number,
  source: MeasuredSource,
  ids: string[]
): Amount => amountFrom({ value, source, class: w.class, spreads, from: ids });

function amountOfPart(w: Work, by: Reader, { squareFeet, source, share, ...p }: Part): Amount {
  const whole = amountOf(w, by, squareFeet, source, each(p.from));
  const amount: Amount = share
    ? {
        ...whole,
        low: Math.min(whole.low, Math.floor(share.low)),
        high: Math.max(whole.high, Math.ceil(share.high)),
        mark: 'estimated'
      }
    : whole;
  return p.isDoubtful ? inDoubt(amount) : amount;
}
const amountsOf = (w: Work, by: Reader, parts: Parts): ByUse =>
  Object.fromEntries([...parts].map(([use, p]) => [use, amountOfPart(w, by, p)]));

/** The largest cost that a permit of the work declares, as the cost of what it builds. */
const costOf = (w: Work, { costs }: JobSources) => ({
  cost: Math.max(0, ...w.keys.map((key) => costs.get(key) ?? 0)),
  summary: w.counted
});

/** What is read off the lots of the floor a job adds. */
interface ReadOff {
  source: 'stories' | 'roll-change';
  of: ByUse;
  /** What it comes to there, used or not. */
  squareFeet: number | null;
  /** Why it gives nothing; null where it does. */
  why: Why | null;
}

/** The stories the form adds, times the footprint of the building that stood. */
function byStories(w: Work, by: Reader, moved: Moved[]): ReadOff {
  const { things } = by.from.history;
  const storiesOf = (s: ThingSummary): number => Number(s.thing.values.storiesAdded ?? 0);
  const [taller] = [...w.members].sort((a, b) => storiesOf(b) - storiesOf(a));
  const lots = lotsOf(taller);
  const filed = filedOn(taller, 'permit-filed') ?? '';
  // A building put up since is what the shape shows, whole or in part.
  const isNew = lots
    .flatMap((lot) => by.byLot.get(lot) ?? [])
    .some((key) => (completedOn(things.get(key)!) ?? '9999') > filed);
  const { footprint } = shapeOf(by.from.shapes, lots, LAST_BEFORE_FLIGHT);
  const nothing = (why: Why, squareFeet: number | null = null): ReadOff => ({
    ...{ source: 'stories', of: {}, squareFeet, why }
  });
  if (storiesOf(taller) <= 0) return nothing('no-stories');
  if (footprint === null) return nothing('no-footprint');
  const value = storiesOf(taller) * footprint * SQUARE_FEET;
  const amount = amountOf(w, by, value, 'stories', idsOfLots(lots));
  if (isNew) return nothing('newer-building', amount.squareFeet);
  // An attic made into homes may be called a story too.
  const own = notToldTwice([[only(w.after) ?? 'unknown', amount]], moved.map(byAfter));
  if (own.length === 0) return nothing('told-as-moved', amount.squareFeet);
  const of = own.map(([use, a]) => [use, a.isDoubtful ? inDoubt(amount) : amount]);
  return {
    ...{ source: 'stories', of: Object.fromEntries(of), squareFeet: amount.squareFeet, why: null }
  };
}

/** A smaller share of the rolls' growth than this is no floor beside what was moved. */
const LEAST_LEFT = 0.02;

/** What the rolls show more after the work than before; `why` where they do not or cannot. */
function growthOf(w: Work, by: Reader): { growth: number } | { why: Why } {
  const daysOf = (day: (s: ThingSummary) => string | null): number[] =>
    w.members.flatMap((s) => day(s) ?? []).map(yearIn);
  const filed = daysOf((s) => filedOn(s, 'permit-filed'));
  const completed = daysOf(completedOn);
  if (!w.isDelivered || filed.length === 0 || completed.length === 0)
    return { why: 'job-not-finished' };
  const growth = rollGrowth(
    { rolls: by.from.rolls, finished: by.finished },
    {
      ...{ keys: w.keys, lots: w.lots },
      ...{ filed: Math.min(...filed), completed: Math.max(...completed) }
    }
  );
  return growth === null ? { why: 'no-growth' } : { growth };
}

/**
 * A garage or storage made into homes, of no stated size, by what the rolls grew: they hold no
 * garage, so all of the growth is the floor that was moved. Not for a job that may add floor too,
 * nor beside a move that has a size: the growth is of that floor as well, or of that alone.
 */
function garageByRolls(
  w: Work,
  by: Reader,
  others: Move[]
): { amount: Amount | null; looked: Looked } {
  const nothing = (why: Why): { amount: null; looked: Looked } => ({
    ...{ amount: null, looked: { source: 'roll-change', gives: null, why } }
  });
  if (!w.addsNone) return nothing('may-add-floor');
  if (others.some((m) => m.amount)) return nothing('told-as-moved');
  const read = growthOf(w, by);
  if ('why' in read) return nothing(read.why);
  const amount = amountFrom({
    ...{ value: read.growth, source: 'roll-change', class: w.class },
    ...{ spreads: by.spreads, from: idsOfLots(w.lots), by: by.spreads.moved.rollChange }
  });
  const isShort = isCostShort(costOf(w, by.from), amount.squareFeet, by.spreads);
  return {
    amount: isShort ? null : amount,
    looked: {
      ...{ source: 'roll-change', gives: { squareFeet: amount.squareFeet } },
      why: isShort ? 'cost-too-low' : 'used'
    }
  };
}

/**
 * What the rolls show more after the work than before, where nothing else was done there. They grow
 * by a garage made into homes too, which is moved and not added.
 */
function byRolls(w: Work, by: Reader, moved: Moved[]): ReadOff {
  const nothing = (why: Why, squareFeet: number | null = null): ReadOff => ({
    ...{ source: 'roll-change', of: {}, squareFeet, why }
  });
  const read = growthOf(w, by);
  if ('why' in read) return nothing(read.why);
  const all = amountOf(w, by, read.growth, 'roll-change', idsOfLots(w.lots));
  // Floor of no known use was none of the roll's, but where the job changes a use.
  const isNew = w.garage || !w.changes;
  const newOnRoll = moved.filter(
    (m) => m.before === 'parking' || (isNew && m.before === 'unknown')
  );
  const taken = Math.round(sum(newOnRoll.map((m) => m.squareFeet)));
  // What is left is no surer than the two are together.
  if (taken > 0 && all.squareFeet - taken < LEAST_LEFT * all.squareFeet)
    return nothing('told-as-moved', all.squareFeet);
  const rest = { squareFeet: all.squareFeet - taken, low: 0, high: all.high - taken };
  const left = taken > 0 ? { ...all, ...rest } : all;
  const of = { [only(w.after) ?? 'unknown']: left };
  return { source: 'roll-change', of, squareFeet: left.squareFeet, why: null };
}
/** Square feet: a small job's cost is often stated low, and speaks against no more than its low. */
const LARGE = 10_000;
const total = (of: ByUse): number => sum(Object.values(of).map((a) => a.squareFeet));
/**
 * What a job adds by its first source, its range held to the others, and what the lots gave. Where
 * the permit's cost could not have built that much, by the first that it could; with none of those,
 * over 10,000 square feet are not added at all. `aside` are the stated ones passed over.
 */
function addedBy(
  w: Work,
  by: Reader,
  { planning, words, moved }: { planning: Parts; words: Parts; moved: Moved[] }
): { added: ByUse; flags: Flag[]; looked: Looked[]; aside: ('planning' | 'words')[] } {
  const isShort = (of: ByUse): boolean => isCostShort(costOf(w, by.from), total(of), by.spreads);
  // Words may repeat what Planning has as moved.
  const plannedMoves = moved.filter((m) => m.source === 'planning').map(byAfter);
  const alsoAdded = sum([...planning.values()].map((p) => p.squareFeet));
  const inWords = new Map(notToldTwice([...words], plannedMoves, alsoAdded));
  const stated = [amountsOf(w, by, planning), amountsOf(w, by, inWords)];
  const readings = [byStories, byRolls];
  const read = readings.map((of) => of(w, by, moved));
  const found = read.map(({ of }) => of).filter((of) => !isNone(of));
  const given = [...stated, ...found.filter((of) => !isShort(of))].filter((of) => !isNone(of));
  const sound = given.filter((of) => !isShort(of));
  const isAside =
    given.length > 0 && isShort(given[0]) && (sound.length > 0 || total(given[0]) > LARGE);
  const [first = {}, ...passed] = isAside ? sound : given;
  const aside = (['planning', 'words'] as const).filter(
    (_, i) => isAside && !isNone(stated[i]) && isShort(stated[i])
  );
  // Whether floor said to be added is what was moved: by the words, or by all that is read.
  const isWordsTold = planning.size === 0 && inWords.size < words.size;
  const isReadTold =
    isNone(first) && found.length === 0 && readings.some((of) => !isNone(of(w, by, []).of));
  const isTold = isWordsTold || isReadTold;
  const [used] = Object.values(first);
  const looked = read.map(({ source, of, squareFeet, why }): Looked => {
    const own = why ?? (of === first ? 'used' : isShort(of) ? 'cost-too-low' : 'after');
    return {
      ...{ source, gives: squareFeet === null ? null : { squareFeet }, why: own },
      ...(own === 'after' && { after: used.source })
    };
  });
  if (isNone(first))
    return {
      added: {},
      flags:
        isTold && !isAside
          ? ['told-as-moved']
          : [
              ...(aside.includes('planning') ? (['planning-set-aside'] as const) : []),
              ...(isAside || found.length > 0 ? (['cost-too-low'] as const) : [])
            ],
      ...{ looked, aside }
    };

  const uses = Object.entries(first) as [FloorUse, Amount][];
  const byUse = uses.map(([use, a]) =>
    reach(
      a,
      passed.flatMap((p) => p[use] ?? [])
    )
  );
  const whole = reachTotals(
    uses.map(([, a]) => a),
    passed.map((p) => Object.values(p))
  );
  const sizes = byUse.map(({ size }, i) => ({
    ...size,
    low: Math.min(size.low, whole.sizes[i].low),
    high: Math.max(size.high, whole.sizes[i].high)
  }));
  const added: ByUse = Object.fromEntries(uses.map(([use], i) => [use, sizes[i]]));
  const isDisagreed = whole.disagree || byUse.some((r) => r.disagree);
  const flags: Flag[] = [
    ...(aside.includes('planning') ? (['planning-set-aside'] as const) : []),
    ...(isDisagreed ? (['disagree'] as const) : []),
    ...(isTold ? (['told-as-moved'] as const) : [])
  ];
  // The words' own floor is told, so what is read beside them may be the same.
  if (isTold && inWords.size === 0) return { added: inDoubtByUse(added), flags, looked, aside };
  return isShort(first)
    ? { added: inDoubtByUse(added), flags: [...flags, 'cost-apart'], looked, aside }
    : { added, flags, looked, aside };
}

/** A job's size, and what each source gave of it, in the order they are taken. */
export interface JobRead {
  size: JobSize;
  looked: Looked[];
}
/** Every job of the history once, by the floor it makes. */
export const sizesOfJobs = (from: JobSources, spreads: Spreads): JobSize[] =>
  readJobs(from, spreads).map(({ size }) => size);

export function readJobs(from: JobSources, spreads: Spreads): JobRead[] {
  const { things, projects, projectOf } = from.history;
  const kindOf = (key: string): string => things.get(key)!.thing.values.kind;
  const isWork = (key: string): boolean => kindOf(key) !== 'building';
  const jobs = wholeJobs(projects, things);
  const inJob = new Set(jobs.flatMap((j) => j.permits));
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
  const by: Reader = { from, spreads, byLot, finished: finishedByLot(things) };
  /** The other work a case is of; a permit that only repeats a building's floor is none. */
  const othersOf = (w: Work) => (planningCase: string) =>
    (byCase.get(planningCase) ?? []).filter((key) => {
      const other = groupOf.get(key);
      return other !== w && !(other && ofBuilding.get(other) === 'yes');
    });
  const wholes = wholeMoves(from, spreads, groups, {
    jobs,
    buildingsOn: (lot) => byLot.get(lot) ?? [],
    othersOf
  });

  const sizeOf = (w: Work): JobRead => {
    const words = wordsOf(w, from);
    const planning = planningOf(w, from, othersOf(w), words);
    const flags: Flag[] = planning?.isAside ? ['planning-set-aside'] : [];
    const size: JobSize = {
      id: w.counted.thing.about.id,
      permits: w.keys.map(idOf).sort(cmp),
      projects: each(w.keys.flatMap((key) => projectOf.get(key) ?? [])).sort(cmp),
      state: w.isDelivered ? 'delivered' : 'open',
      ...{ added: {}, removed: {}, moved: [], flags }
    };
    const none: NoSize = w.lots.length === 0 ? 'no-lot' : 'no-source';
    const removed = planning?.removed.size ? planning.removed : words.removed;
    size.removed = amountsOf(w, by, removed);
    if ([...removed.values()].some((p) => p.isDoubtful)) flags.push('disagree');
    /** What the lots gave of the floor added, and the building of a change; `why` of the rest. */
    let onLots = (['stories', 'roll-change'] as const).map((source): Looked => ({
      ...{ source, gives: null, why: 'adds-no-floor' }
    }));
    let ofWhole: Why = 'changes-no-use';
    let tooDear: ('planning' | 'words')[] = [];
    const read = (why?: Why): JobRead => {
      return {
        size,
        looked: [
          ...lookedInWords(w, size, planning, words, { why, tooDear }),
          ...(why ? onLots.map((l) => ({ ...l, why })) : onLots),
          { source: 'whole-building', gives: { said: wholes.said(w) }, why: why ?? ofWhole }
        ]
      };
    };
    if (ofBuilding.get(w) === 'yes') {
      if (removed.size === 0) size.notCounted = 'floor-of-a-building';
      size.flags = inOrder(flags);
      return read('counted-with-building');
    }

    /** Between hotel and housing nothing moves where the rooms are let as they were. */
    const isMove = (m: Moved): boolean =>
      !(w.sameRooms && LET.includes(m.before) && LET.includes(m.after));
    // Floor that Planning has as added, and the words as changed, is made once.
    const plannedAdded = [...(planning?.added ?? new Map())];
    const said = planning?.moved.length
      ? planning.moved
      : notToldTwice(words.moved.map(byAfter), plannedAdded).map(([, m]) => m);
    const moved = said.filter(isMove);
    const isChangeAlone = w.changes && !w.adds && !w.removes && !w.garage;
    if (isChangeAlone && moved.length === 0) {
      if (w.sameRooms && w.isRoomsOnly) size.notCounted = 'same-rooms';
      else if (words.keepsUse) size.notCounted = 'no-change';
      if (size.notCounted) return read(w.sameRooms && w.isRoomsOnly ? 'same-rooms' : 'keeps-use');
    }

    size.moved = movesOf(w, moved, words.moved, flags);
    // A change that Planning has as added is sized there.
    const isToldAsAdded = words.moved.length > 0 && said.length === 0;
    if (w.changes && moved.length === 0 && !isToldAsAdded) {
      const { move, why } = changeOf(w, flags);
      size.moved.push(move);
      ofWhole = why;
    } else if (w.changes) ofWhole = isToldAsAdded ? 'told-as-added' : 'figure-gives-it';
    const isGarageSized = moved.some((m) => m.before === 'parking');
    if (w.garage && !isGarageSized) {
      const isAlone = !w.adds && words.added.size === 0;
      const read = isAlone ? garageByRolls(w, by, size.moved) : null;
      if (read) onLots = onLots.map((l) => (l.source === 'roll-change' ? read.looked : l));
      const { amount } = read ?? { amount: null };
      size.moved.push(
        amount ? { from: 'parking', to: 'housing', amount } : notSaid('parking', 'housing')
      );
    }

    const own = { planning: planning?.added ?? new Map(), words: words.added, moved };
    if (w.adds || words.added.size > 0) {
      const { added, flags: more, looked, aside } = addedBy(w, by, own);
      [onLots, tooDear] = [looked, aside];
      flags.push(...more, ...(w.adds ? [] : (['disagree'] as const)));
      // Planning's growth and the rolls' hold the garage too, and nothing says how much it was.
      const isBoth = Object.values(added).some((a) => HOLDS_GARAGE.includes(a.source));
      size.added = w.garage && !isGarageSized && isBoth ? inDoubtByUse(added) : added;
    }
    const isSaid = flags.some((flag) => flag === 'cost-too-low' || flag === 'told-as-moved');
    if ((w.adds && isNone(size.added) && !isSaid) || (w.removes && isNone(size.removed)))
      size.none = none;
    size.flags = inOrder(flags);
    return read();
  };

  /** The floor that is said to be moved, held to what the words say where Planning goes first. */
  function movesOf(w: Work, moved: Moved[], inWords: Moved[], flags: Flag[]): Move[] {
    const own = moved.map((m) => amountOfPart(w, by, m));
    const isPlannings = moved.some((m) => m.source === 'planning');
    const others = isPlannings ? inWords.map((m) => amountOfPart(w, by, m)) : [];
    const { sizes, disagree } = reachTotals(own, [others]);
    if (disagree) flags.push('disagree');
    const changed = moved.filter((m) => m.source === 'planning' && m.before !== 'parking');
    const isTooMuch =
      changed.length > 0 && wholes.isTooMuch(w, sum(changed.map((m) => m.squareFeet)));
    return moved.map((m, i) => ({
      ...{ from: m.before, to: m.after },
      amount: isTooMuch && changed.includes(m) ? inDoubt(sizes[i]) : sizes[i]
    }));
  }

  /** A change of use that no figure sizes: the building where every use of it leaves, or no size. */
  function changeOf(w: Work, flags: Flag[]): { move: Move; why: Why } {
    const [left, come] = [usesLeft(w), usesCome(w)];
    const { total, isShared, why } = wholes.sizeOf(w);
    if (isShared) flags.push('lot-shared');
    const [before, after]: Place[] = [only(left) ?? 'unknown', only(come) ?? 'unknown'];
    const move: Move = total
      ? { from: before, to: after, amount: wholeFrom(total, 'whole-building') }
      : notSaid(before, after);
    return { move, why };
  }

  const readOf = new Map(groups.map((w) => [w, sizeOf(w)]));
  for (const [w, { size }] of readOf) {
    if (ofBuilding.get(w) === 'unsure') lowestOf(madeBy(size));
    highOfParts(w, size);
  }
  for (const { a, b } of works) {
    const [x, y] = [a, b].map((key) => readOf.get(groupOf.get(key)!)!.size);
    if (x !== y && from.same(a, b) === 'unsure') lowestOf(smallerOf(x, y));
  }
  return [...readOf.values()].sort((a, b) => cmp(a.size.id, b.size.id));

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
    const parts = floorGroups(sure, from.same).map((part) => sizeOf(workOf(part, from)).size);
    for (const [use, amount] of Object.entries(size.added) as [FloorUse, Amount][]) {
      if (amount.source === 'planning') continue;
      amount.high = Math.max(amount.high, sum(parts.map((p) => p.added[use]?.squareFeet ?? 0)));
    }
  }
}

/**
 * What Planning and the words gave of a job, by its made size. `why` is said of all that is not in
 * it, where the job is in no total, and `tooDear` are those whose floor added is passed over.
 */
function lookedInWords(
  w: Work,
  size: JobSize,
  planning: ReturnType<typeof planningOf>,
  words: ReturnType<typeof wordsOf>,
  { why, tooDear }: { why: Why | undefined; tooDear: ('planning' | 'words')[] }
): Looked[] {
  const own = [...madeBy(size), ...Object.values(size.removed)];
  const isUsed = (source: 'planning' | 'words'): boolean => own.some((a) => a.source === source);
  const isTelling = ({ added, removed, moved }: Told): boolean =>
    added.size + removed.size + moved.length > 0;
  const beside = (): Pick<Looked, 'why' | 'after'> =>
    why
      ? { why }
      : isUsed('planning')
        ? { why: 'after', after: 'planning' }
        : { why: w.sameRooms ? 'same-rooms' : 'told-as-moved' };
  const planned = (): Why => {
    if (tooDear.includes('planning')) return 'cost-too-low';
    if (isUsed('planning')) return 'used';
    if (!planning) return 'no-case';
    if (planning.isAside) return 'columns-set-aside';
    return isTelling(planning) ? beside().why : 'no-change-told';
  };
  const inWords = (): Pick<Looked, 'why' | 'after'> => {
    if (tooDear.includes('words')) return { why: 'cost-too-low' };
    if (isUsed('words')) return { why: 'used' };
    if (w.figures.length === 0) return { why: 'none-stated' };
    if (isTelling(words)) return beside();
    return { why: words.keepsUse ? 'keeps-use' : 'no-change-told' };
  };
  return [
    { source: 'planning', gives: planning && { told: planning }, why: planned() },
    { source: 'words', gives: w.figures.length > 0 ? { told: words } : null, ...inWords() }
  ];
}

/** The sources whose growth is of a garage made into homes too. */
const HOLDS_GARAGE: readonly string[] = ['planning', 'roll-change'];
const notSaid = (before: Place, after: Place): Move => ({
  ...{ from: before, to: after, amount: null },
  none: 'part-of-building-not-said'
});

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
/** Each is in doubt, as `inDoubt` has it, once the job's size is made. */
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
    ...readSources(at),
    rooms: roomsOf(at.dataDir, readSizesTable(at.repoRoot, 'rooms')),
    pairs: [...pairs.values()],
    wholeBuilding: wholeBuilding(at.dataDir),
    same: (a, b) => (byHand.has(pairOf(a, b)) ? 'yes' : byAnswer(a, b))
  };
}

export const jobSizes = (at: { dataDir: string; repoRoot: string }, spreads: Spreads): JobSize[] =>
  sizesOfJobs(readJobSources(at), spreads);
