/** A size by use for each demolition of the history: the building before the work that takes it. */
import type { ThingSummary } from '../history/summary';
import type { Use } from '../lib/uses';
import type { BuildingSources } from './buildings';
import { lotsOf } from './case-of-work';
import { cmp, inOrder, yearIn } from './common';
import { filedOn } from './days';
import { eachOnce, rollAt } from './extract';
import { onceEach, statedFigures } from './figures';
import type { Amount, ByUse, Flag, RollRun, SizeClass, Spreads, ThingSize } from './form';
import type { Looked, LookedAt, Why } from './looked';
import type { BuildingInputs } from './planning';
import { amountFrom, reach, SQUARE_FEET, squareFeetOf } from './range';
import { usesByRooms, type Rooms } from './rooms';
import { partsOf, shareByUse, type UseFloor } from './shares';
import { asGarage, codeOnlyUses, isGarage, splitByUse } from './split';
import {
  classOf,
  columnsOf,
  completedOn,
  figureOf,
  footprintOf,
  holdersOf,
  isFlown,
  LAST_BEFORE_FLIGHT,
  lastRolled,
  LEAST_COLUMN,
  planningFigures,
  shapeOf,
  type SizeSources
} from './spreads';

/** What the sizes of demolitions are made from. */
export interface DemolitionSources extends BuildingSources {
  /** By thing, how the rooms were let before the work. */
  roomsBefore: Map<string, Rooms>;
}

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const isEnded = (s: ThingSummary): boolean => s.thing.values.state === 'ended';
export const idsOfLots = (lots: string[]): string[] => lots.map((lot) => `lot:${lot}`);

/** A column that is floor, or none of it: some of the small ones hold the count of homes. */
export const isFloor = (squareFeet: number): boolean =>
  squareFeet === 0 || squareFeet >= LEAST_COLUMN;

/** Planning's own figure of the parking before or after a case's work; 0 where it gives none. */
export function parkingOf(planningCase: ThingSummary, side: 'before' | 'after') {
  const figures = planningFigures(planningCase, side).filter(({ use }) => use === 'parking');
  const squareFeet = sum(figures.map((f) => f.squareFeet));
  return squareFeet > 0 && isFloor(squareFeet)
    ? { squareFeet, from: figures.map((f) => f.id) }
    : { squareFeet: 0, from: [] };
}

/** The ids of Planning's figures of a case before or after its work, of these uses. */
export const idsOfColumns = (
  planningCase: ThingSummary,
  side: 'before' | 'after',
  uses: string[]
): string[] =>
  planningFigures(planningCase, side).flatMap((f) => (uses.includes(f.use) ? [f.id] : []));

/**
 * The rolls of the lots as they were before a permit's own building. A new one is on the roll from
 * the year before the filing on, as `rollAfter` has it.
 */
const rollsOfOld = (
  rolls: SizeSources['rolls'],
  lots: string[],
  filed: string | null
): SizeSources['rolls'] =>
  new Map(
    lots.map((lot) => [
      lot,
      (rolls.get(lot) ?? []).filter((r) => filed === null || r.built < yearIn(filed) - 1)
    ])
  );

/** What the last roll up to a year that lists floor shows on the lots, by its runs. */
export function runsBefore(rolls: SizeSources['rolls'], lots: string[], upTo: number): RollRun[] {
  const year = lastRolled(rolls, lots, upTo);
  return year === null ? [] : lots.flatMap((lot) => rollAt(rolls.get(lot) ?? [], year) ?? []);
}
/** The floor of what a roll shows; null where it shows none. */
export const floorOf = (runs: RollRun[]): number | null => sum(runs.map((r) => r.floor)) || null;

/** How many buildings the flight of 2023 shows on the lots; a strip or a shed's corner is none. */
export function buildingsShown(shapes: SizeSources['shapes'], lots: string[]): number {
  const pieces = eachOnce(lots.flatMap((lot) => shapes.get(lot) ?? []));
  const own = pieces.filter((p) => !p.afterFlight && footprintOf(p.footprint) !== null);
  return new Set(own.map((p) => p.building)).size;
}

/**
 * Whether another building stood on a demolition's lots too: another was taken down there, one of
 * the history was finished before it, or the flight shows one more than there would be.
 */
function lotSharing(from: DemolitionSources): (key: string) => boolean {
  const { things } = from.history;
  const { byLot } = holdersOf(from);
  const taken = new Map<string, string[]>();
  for (const [key, s] of things)
    if (s.thing.values.kind === 'demolition' && !isEnded(s))
      for (const lot of lotsOf(s)) taken.set(lot, [...(taken.get(lot) ?? []), key]);
  return (key) => {
    const s = things.get(key)!;
    const lots = lotsOf(s);
    if (lots.some((lot) => (taken.get(lot) ?? []).some((other) => other !== key))) return true;
    const filed = filedOn(s, 'permit-filed') ?? '';
    const own = lots.flatMap((lot) => byLot.get(lot) ?? []).map((k) => completedOn(things.get(k)!));
    if (own.some((completed) => completed !== null && completed < filed)) return true;
    const shown = buildingsShown(from.shapes, lots);
    // Gone before the flight: what it shows is what was put up since, or another building.
    return isFlown(completedOn(s)) ? shown > 0 && own.length === 0 : shown > 1;
  };
}

/** The live demolitions that have a lot in common, one after another, by each of them. */
function demolitionsTogether(from: DemolitionSources): Map<string, Set<string>> {
  const groupOf = new Map<string, Set<string>>();
  const byLot = new Map<string, string>();
  for (const [key, s] of from.history.things) {
    if (s.thing.values.kind !== 'demolition' || isEnded(s)) continue;
    groupOf.set(key, new Set([key]));
    for (const lot of lotsOf(s)) {
      const joined = new Set([...groupOf.get(byLot.get(lot) ?? key)!, ...groupOf.get(key)!]);
      for (const each of joined) groupOf.set(each, joined);
      byLot.set(lot, key);
    }
  }
  return groupOf;
}

interface ClearedLots {
  lots: string[];
  /** Square feet on the last roll before the work. */
  floor: number;
}
/**
 * The lots of demolitions that surely took everything there was, with the floor of the last roll
 * before the first of them: all of them are done, no older building of the history stands there,
 * and the last roll, of a later year, shows nothing older. Null where any of that is not so.
 */
function clearedLots(
  keys: string[],
  from: DemolitionSources,
  buildingsOn: (lot: string) => string[]
): ClearedLots | null {
  const own = keys.map((key) => from.history.things.get(key)!);
  const lots = [...new Set(own.flatMap(lotsOf))];
  const filed = own.flatMap((s) => filedOn(s, 'permit-filed') ?? []).sort()[0];
  const done = own.map(completedOn);
  if (filed === undefined || done.includes(null)) return null;
  const stood = lots.flatMap(buildingsOn).map((key) => completedOn(from.history.things.get(key)!));
  if (stood.some((completed) => completed !== null && completed < filed)) return null;

  const runs = lots.flatMap((lot) => from.rolls.get(lot) ?? []);
  const last = Math.max(0, ...runs.map((r) => r.last));
  if (last <= Math.max(...done.map((day) => yearIn(day!)))) return null;
  const isOlder = (r: RollRun): boolean => r.floor > 0 && r.builtFirst < yearIn(filed) - 1;
  if (runs.some((r) => r.last === last && isOlder(r))) return null;
  const floor = floorOf(runsBefore(rollsOfOld(from.rolls, lots, filed), lots, yearIn(filed)));
  return floor === null ? null : { lots, floor };
}

/** Planning's floor before a case's work, by use, but for a use with the very same floor after. */
function goneBy(planningCase: ThingSummary): { stood: number; gone: [Use, number][] } {
  const after = columnsOf(planningCase, 'after');
  const stood = Object.entries(columnsOf(planningCase, 'before')).filter(([, n]) => n > 0);
  const gone = stood.filter(([use, n]) => n >= LEAST_COLUMN && after[use as Use] !== n);
  return { stood: stood.length, gone: gone as [Use, number][] };
}

/** Planning's floor before the work, by use, of a case whose floor is this one's alone; else why. */
function plannedBefore(
  key: string,
  from: DemolitionSources,
  byCase: Map<string, string[]>
): { case: ThingSummary; byUse: Partial<Record<Use, number>> } | Why {
  const { things } = from.history;
  const [name] = from.cases.get(key) ?? [];
  if (name === undefined) return 'no-case';
  const others = (byCase.get(name) ?? []).filter((k) => k !== key);
  // Of several works on what stood there, nothing says which floor is whose.
  if (others.some((k) => things.get(k)!.thing.values.kind !== 'building')) return 'several-works';
  const planningCase = things.get(name)!;
  const { stood, gone } = goneBy(planningCase);
  if (gone.length === 0) return stood > 0 ? 'floor-stays' : 'no-floor-before';
  return { case: planningCase, byUse: Object.fromEntries(gone) };
}

/** Whether the words' figures leave out a use of the building, so that their total does too. */
const leavesUseOut = ({ words, uses }: BuildingInputs): boolean => {
  const named = words.map((f) => f.use);
  return !named.includes('unknown') && uses.some((use) => !named.includes(use));
};
/** What the words or a list say was taken down; a use that they leave out is not in it. */
function wordsTotal({ words, class: of }: BuildingInputs, spreads: Spreads): Amount | null {
  if (words.length === 0) return null;
  const [value, from] = [sum(words.map((f) => f.squareFeet)), words.map((f) => f.id)];
  return amountFrom({ value, source: 'words', class: of, spreads, from });
}

const homesTaken = (s: ThingSummary): number => figureOf(s, 'homesRemoved') ?? 0;

const NUMBERS = 'one two three four five six seven eight nine ten'.split(' ');
const STORIES = new RegExp(
  `\\b(\\d+|${NUMBERS.join('|')})(?: ?\\(\\d+\\))?[ -]*stor(?:y|ie|ey)`,
  'gi'
);
/** The most stories that words tell of; null where they tell of none. */
function storiesIn(texts: string[]): number | null {
  const told = texts
    .flatMap((text) => [...text.matchAll(STORIES)].map(([, n]) => n.toLowerCase()))
    .map((n) => (NUMBERS.includes(n) ? NUMBERS.indexOf(n) + 1 : Number(n)));
  return told.length > 0 ? Math.max(...told) : null;
}
/**
 * The most floor that what stood on a demolition's lots can have had: the footprint there times the
 * stories its words tell, else the volume, each by the least that such a figure has been of the
 * floor. Null where it was gone before the flight, or nothing shows what stood.
 */
function mostOnLots(
  s: ThingSummary,
  { shapes, wordsOf }: DemolitionSources,
  key: string,
  { class: of, spreads }: { class: SizeClass; spreads: Spreads }
): number | null {
  if (isFlown(completedOn(s))) return null;
  const { footprint, volume } = shapeOf(shapes, lotsOf(s), LAST_BEFORE_FLIGHT);
  const stories = storiesIn(wordsOf(key).texts);
  // A strip is a neighbour's, and where a new building stands the old one's shape is gone.
  if (footprint === null || shapeOf(shapes, lotsOf(s), null).footprint !== null) return null;
  if (stories !== null) return (footprint * SQUARE_FEET * stories) / spreads.footprint[of].low;
  if (volume === null) return null;
  return squareFeetOf(volume, 'shape', of, spreads) / spreads.shape[of].low;
}

/**
 * The size of each of some demolitions as a part of what they all took off their lots: by the homes
 * they took where all of them state them, else evenly. A part may be anything up to the whole.
 */
function partsOfLots(
  own: ThingSummary[],
  { lots, floor }: ClearedLots,
  spreads: Spreads
): Amount[] {
  const homes = own.map(homesTaken);
  const parts = partsOf(floor, homes.includes(0) ? own.map(() => 1) : homes);
  return parts.map((value) => {
    const of = { source: 'roll', class: 'other', spreads, from: idsOfLots(lots) } as const;
    const part = amountFrom({ value, ...of });
    return { ...part, low: 0, high: Math.max(floor, part.high), mark: 'estimated' };
  });
}

/** What a demolition gets of a case's floor before the work: any part may be up to the whole. */
interface CasePart {
  byUse: UseFloor;
  whole: number;
  /** The ids of the figures. */
  from: string[];
}
/** The most homes that a demolition took; no end to them where it may have held some unsaid. */
const mostHomes = (s: ThingSummary, uses: Use[]): number =>
  figureOf(s, 'homesRemoved') ?? (uses.length === 0 || uses.includes('housing') ? Infinity : 0);
/**
 * Planning's floor before the work, parted among the demolitions of the case that no other source
 * sizes, less what the others of it are known to have had. Each use goes to those that name it, or
 * all to all where one would get nothing: by the homes taken where all state them, else evenly.
 * Only of a case with no other work on what stood there, and not of housing over what the homes of
 * all its demolitions have. A demolition of two cases has its part of the first, and those of the
 * second share what that leaves.
 */
function partsOfCases(
  from: DemolitionSources,
  byCase: Map<string, string[]>,
  sizes: ReadonlyMap<string, DemolitionRead>,
  usesOf: (key: string) => Use[],
  { housingPerHome }: Spreads
): Map<string, CasePart> {
  const { things } = from.history;
  const out = new Map<string, CasePart>();
  const kindOf = (key: string): string => things.get(key)!.thing.values.kind;
  const isFirst = (name: string, key: string): boolean => from.cases.get(key)![0] === name;
  const demolitions = [...byCase].map(([name, keys]) => {
    const taken = keys.filter((key) => kindOf(key) === 'demolition');
    return { name, keys, taken, isApart: taken.every((key) => isFirst(name, key)) };
  });
  // Those that share a demolition with another case come last, when its part there is known. Two
  // that share one with each other go in the order of the history: the first of them parts all of
  // its floor, with nothing taken off for a demolition that only the second gives a size.
  for (const { name, keys, taken } of [
    ...demolitions.filter((c) => c.isApart),
    ...demolitions.filter((c) => !c.isApart)
  ]) {
    if (taken.length < 2 || keys.some((k) => kindOf(k) !== 'building' && !taken.includes(k)))
      continue;
    const own = taken
      .filter((key) => !sizes.get(key)!.size.total && isFirst(name, key))
      .map((key) => ({ key, uses: usesOf(key), homes: homesTaken(things.get(key)!) }));
    if (own.length === 0) continue;
    const homes = own.map((d) => d.homes);
    const most =
      housingPerHome.high * sum(taken.map((key) => mostHomes(things.get(key)!, usesOf(key))));
    const gone = goneBy(things.get(name)!).gone.filter(
      ([use, n]) => use !== 'housing' || n <= most
    );
    const floorOfOne = (key: string): number =>
      sizes.get(key)!.size.total?.squareFeet ?? sum(Object.values(out.get(key)?.byUse ?? {}));
    const known = sum(taken.map(floorOfOne));
    const whole = sum(gone.map(([, n]) => n)) - known;
    if (gone.length === 0 || whole < LEAST_COLUMN * own.length) continue;
    const left = partsOf(
      whole,
      gone.map(([, n]) => n)
    );
    const partedOver = (of: typeof own) =>
      shareByUse(Object.fromEntries(gone.map(([use], i) => [use, left[i]])), of, (d) =>
        homes.includes(0) ? 1 : d.homes
      ).shares;
    const byUses = partedOver(own);
    const shares =
      byUses.size < own.length ? partedOver(own.map((d) => ({ ...d, uses: [] }))) : byUses;
    const uses = gone.map(([use]) => use);
    const ids = idsOfColumns(things.get(name)!, 'before', uses);
    for (const [{ key }, byUse] of shares) out.set(key, { byUse, whole, from: ids });
  }
  return out;
}

/**
 * A demolition's size, and what each source gave of it, in the order they are taken: of a garage,
 * what each gave of its parking.
 */
export interface DemolitionRead {
  size: ThingSize;
  looked: Looked[];
}
/** Every demolition of the history, sized by the building as it stood before the work. */
export const sizesOfDemolitions = (from: DemolitionSources, spreads: Spreads): ThingSize[] =>
  readDemolitions(from, spreads).map(({ size }) => size);

export function readDemolitions(from: DemolitionSources, spreads: Spreads): DemolitionRead[] {
  const { things } = from.history;
  const { byCase, byLot } = holdersOf(from);
  const isShared = lotSharing(from);

  const usesOf = (key: string): Use[] => {
    const { usesBefore } = things.get(key)!.thing.values;
    const listed = (usesBefore ?? '').split(',').filter(Boolean) as Use[];
    return usesByRooms(listed, from.roomsBefore.get(key) ?? 'not-said');
  };
  /** What its words state. All that stood before it is what a demolition takes. */
  const wordsOf = (s: ThingSummary) =>
    statedFigures(s)
      .map((f) => ({ ...f, side: from.role(f).side }))
      .flatMap((f) =>
        f.side === 'removed' || f.side === 'before' ? [{ ...f, side: 'removed' as const }] : []
      );
  /** Its uses that only an occupancy code names, and the others. */
  const splitUses = (key: string, s: ThingSummary): { own: Use[]; codeOnly: Use[] } => {
    const uses = usesOf(key);
    const { texts, codes } = from.wordsOf(key);
    const sized = [
      ...wordsOf(s).flatMap((f) => (f.use === 'unknown' ? [] : [f.use as Use])),
      ...(figureOf(s, 'homesRemoved') ? ['housing' as const] : [])
    ];
    const codeOnly = from.usesRead.has(key) ? [] : codeOnlyUses(uses, { codes, texts, sized });
    return { own: uses.filter((use) => !codeOnly.includes(use)), codeOnly };
  };
  /** The parts of a case's floor that a demolition's own lots could not hold. */
  const tooMuch = new Map<string, CasePart>();
  /** By demolition, its uses that more than an occupancy code names. */
  const ownUses = new Map<string, Use[]>();
  /**
   * Where no other source sizes it: `share` is its part of its case's floor, else `part` is that
   * of what was cleared off its lots.
   */
  const sizeOf = (
    key: string,
    s: ThingSummary,
    { share, part = null }: { share?: CasePart; part?: Amount | null } = {}
  ): DemolitionRead => {
    const lots = lotsOf(s);
    const isBeside = isShared(key);
    const flags: Flag[] = isBeside ? ['lot-shared'] : [];
    const rooms = from.roomsBefore.get(key) ?? 'not-said';
    const words = wordsOf(s);
    const byUse = words.filter((f) => f.use !== 'unknown');
    const { own, codeOnly } = splitUses(key, s);
    ownUses.set(key, own);
    const of = { class: classOf(own), spreads };

    const [filed, completed] = [filedOn(s, 'permit-filed'), completedOn(s)];
    const upTo = completed === null ? Infinity : yearIn(completed);
    const runs = runsBefore(rollsOfOld(from.rolls, lots, filed), lots, upTo);
    const floor = isBeside ? null : floorOf(runs);
    const roll =
      floor === null
        ? null
        : amountFrom({ value: floor, source: 'roll', from: idsOfLots(lots), ...of });

    const planned = plannedBefore(key, from, byCase);
    const told = onceEach(words, from.relation);
    /** Each source by whether it is the one used, gave nothing, or comes after that one. */
    const lookedWith = (used: LookedAt | null): Looked[] => {
      const why = (
        source: LookedAt,
        isGiven: boolean,
        nothing: Why
      ): Pick<Looked, 'why' | 'after'> =>
        source === used
          ? { why: 'used' }
          : isGiven && (used === 'planning' || used === 'roll' || used === 'words')
            ? { why: 'after', after: used }
            : { why: nothing };
      const shown = runs.length > 0 ? runs : runsBefore(from.rolls, lots, upTo);
      const isPlanned = typeof planned !== 'string';
      const over = tooMuch.get(key);
      const byUse = (share ?? over)?.byUse ?? (isPlanned ? planned.byUse : null);
      return [
        {
          ...{ source: 'planning', gives: byUse && { byUse } },
          ...why(
            'planning',
            byUse !== null && !over,
            over ? 'over-its-lots' : isPlanned ? 'used' : planned
          )
        },
        {
          ...{ source: 'roll', gives: shown.length > 0 ? { runs: shown } : null },
          ...why(
            'roll',
            roll !== null,
            isBeside ? 'lot-shared' : shown.length > 0 ? 'newer-on-roll' : 'no-roll-before'
          )
        },
        {
          ...{
            source: 'words',
            gives: told.length > 0 ? { squareFeet: sum(told.map((f) => f.squareFeet)) } : null
          },
          ...why('words', words.length > 0, 'none-stated')
        },
        ...(part
          ? [
              {
                source: 'cleared-lots' as const,
                gives: { squareFeet: part.squareFeet },
                why: 'part-of-cleared' as const
              }
            ]
          : [])
      ];
    };
    if (share) {
      const amount = (value: number): Amount => {
        const part = amountFrom({
          value,
          source: 'planning-share-stated',
          from: share.from,
          ...of
        });
        return { ...part, low: 0, high: Math.max(share.whole, part.high) };
      };
      const size: ThingSize = {
        ...{ thing: key, side: 'before', total: amount(sum(Object.values(share.byUse))) },
        byUse: Object.fromEntries(Object.entries(share.byUse).map(([use, n]) => [use, amount(n)])),
        ...{ parking: null, flags }
      };
      return { size, looked: lookedWith('planning') };
    }
    if (planned === 'several-works' || planned === 'floor-stays') flags.push('planning-set-aside');
    if (typeof planned !== 'string') {
      const amount = (value: number, ids: string[]): Amount =>
        amountFrom({ value, source: 'planning', from: ids, ...of });
      const columns = Object.entries(planned.byUse);
      const ids = idsOfColumns(
        planned.case,
        'before',
        columns.map(([use]) => use)
      );
      const { size: total, disagree } = reach(
        amount(sum(columns.map(([, n]) => n)), ids),
        roll ? [roll] : []
      );
      if (disagree) flags.push('disagree');
      const parking = parkingOf(planned.case, 'before');
      const size: ThingSize = {
        thing: key,
        side: 'before',
        total,
        byUse:
          columns.length === 1
            ? { [columns[0][0]]: total }
            : Object.fromEntries(columns.map(([use, n]) => [use, amount(n, ids)])),
        parking: parking.squareFeet > 0 ? amount(parking.squareFeet, parking.from) : null,
        flags: inOrder(flags)
      };
      return { size, looked: lookedWith('planning') };
    }
    const b: BuildingInputs = {
      thing: key,
      summary: s,
      state: 'delivered',
      ...{ class: of.class, uses: own, codeOnly, rooms, lots, lotShared: false, part: 0 },
      ...{ cases: [], beside: [], roll: floor, volume: null, footprintStories: null },
      ...{ drawnVolume: null },
      // It still stood when the shapes were flown, or nothing shows its ground floor.
      footprint: isFlown(completed)
        ? null
        : shapeOf(from.shapes, lots, LAST_BEFORE_FLIGHT).footprint,
      words: told,
      wordsByUse: onceEach(byUse, from.relation),
      office: null
    };
    const inWords = roll ? null : wordsTotal(b, spreads);
    if (inWords && leavesUseOut(b)) flags.push('use-without-column');
    const total = roll ?? inWords ?? part;
    const looked = lookedWith(roll ? 'roll' : inWords ? 'words' : null);
    if (!total) {
      const none = lots.length === 0 ? 'no-lot' : 'no-source';
      const nothing = { total: null, byUse: {} as ByUse, parking: null, none } as const;
      const size: ThingSize = { thing: key, side: 'before', ...nothing, flags: inOrder(flags) };
      return { size, looked };
    }
    const split = splitByUse(b, total, spreads);
    const size: ThingSize = {
      thing: key,
      side: 'before',
      total,
      byUse: split.byUse,
      parking: null,
      flags: inOrder([...flags, ...split.flags])
    };
    return { size, looked };
  };

  const sizes = new Map(
    [...things]
      .filter(([, s]) => s.thing.values.kind === 'demolition')
      .map(([key, s]) => [key, sizeOf(key, s)])
  );
  for (const [key, share] of partsOfCases(from, byCase, sizes, usesOf, spreads)) {
    const s = things.get(key)!;
    const most = mostOnLots(s, from, key, { class: classOf(usesOf(key)), spreads });
    const isHeld = most === null || sum(Object.values(share.byUse)) <= most;
    // What it cannot have had goes to none of the others: nothing says that they had it.
    if (!isHeld) tooMuch.set(key, share);
    sizes.set(key, sizeOf(key, s, isHeld ? { share } : {}));
  }
  for (const group of new Set(demolitionsTogether(from).values())) {
    const unsized = [...group].filter((key) => sizes.get(key)!.size.total === null);
    if (unsized.length === 0) continue;
    const cleared = clearedLots([...group], from, (lot) => byLot.get(lot) ?? []);
    if (!cleared) continue;
    // What the others of the group state for themselves is no part of theirs, nor is a rest too
    // small to be floor.
    const left =
      cleared.floor - sum([...group].map((k) => sizes.get(k)!.size.total?.squareFeet ?? 0));
    if (left < LEAST_COLUMN * unsized.length) continue;
    const own = unsized.map((key) => things.get(key)!);
    const parts = partsOfLots(own, { ...cleared, floor: left }, spreads);
    unsized.forEach((key, i) => sizes.set(key, sizeOf(key, own[i], { part: parts[i] })));
  }
  // Laid over the shares once all are given out, so that nothing beside a garage moves.
  const withGarage = ([key, read]: [string, DemolitionRead]): DemolitionRead => {
    const s = things.get(key)!;
    const formUses = from.formUsesOf(key, 'before');
    const { byUse } = read.size;
    const isOne = isGarage({
      ...{ formUses, uses: ownUses.get(key)!, byUse, homes: homesTaken(s) > 0 }
    });
    return isOne ? { ...read, size: asGarage(read.size) } : read;
  };
  return [...sizes].map(withGarage).sort((a, b) => cmp(a.size.thing, b.size.thing));
}
