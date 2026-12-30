/** A size by use for each demolition of the history: the building before the work that takes it. */
import type { ThingSummary } from '../history/summary';
import { parseAreaFigure, type Use } from '../lib/uses';
import { readBuildingSources, type BuildingSources } from './buildings';
import { lotsOf } from './case-of-work';
import { filedOn } from './days';
import { eachOnce, rollAt } from './extract';
import { onceEach, statedFigures } from './figures';
import {
  FLAGS,
  type Amount,
  type ByUse,
  type Flag,
  type RollRun,
  type Spreads,
  type ThingSize
} from './form';
import type { BuildingInputs } from './planning';
import { amountFrom, reach } from './range';
import { roomsOf, usesByRooms, type Rooms } from './rooms';
import { readSizesTable } from './rules';
import { codeOnlyUses, splitByUse } from './split';
import {
  classOf,
  columnsOf,
  completedOn,
  figureOf,
  footprintOf,
  holdersOf,
  isFlown,
  LEAST_COLUMN,
  shapeOf,
  type SizeSources
} from './spreads';

/** What the sizes of demolitions are made from. */
export interface DemolitionSources extends BuildingSources {
  /** By thing, how the rooms were let before the work. */
  roomsBefore: Map<string, Rooms>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
export const yearIn = (day: string): number => Number(day.slice(0, 4));
const isEnded = (s: ThingSummary): boolean => s.thing.values.state === 'ended';
export const idsOfLots = (lots: string[]): string[] => lots.map((lot) => `lot:${lot}`);
/** The flags in the order of the form, each once. */
export const inOrder = (flags: Flag[]): Flag[] => FLAGS.filter((f) => flags.includes(f));

/** A day before the flight: a building that stood before a work is shown by what was flown over. */
export const STOOD_BEFORE_FLIGHT = '2022-12-31';

/** A column that is floor, or none of it: some of the small ones hold the count of homes. */
export const isFloor = (squareFeet: number): boolean =>
  squareFeet === 0 || squareFeet >= LEAST_COLUMN;

/** Planning's figure of the parking before or after a case's work; 0 where it gives none. */
export function parkingOf(planningCase: ThingSummary, side: 'before' | 'after') {
  const figure = planningCase.figures.find((f) => {
    const area = parseAreaFigure(f.values.figure);
    return area?.side === side && area.use === 'parking';
  });
  const squareFeet = figure?.figures.value ?? 0;
  return figure && squareFeet > 0 && isFloor(squareFeet)
    ? { squareFeet, from: [figure.id] }
    : { squareFeet: 0, from: [] };
}

/** The ids of Planning's figures of a case before or after its work, of these uses. */
export const idsOfColumns = (
  planningCase: ThingSummary,
  side: 'before' | 'after',
  uses: string[]
): string[] =>
  statedFigures(planningCase)
    .filter((f) => f.origin === 'planning' && f.side === side && uses.includes(f.use))
    .map((f) => f.id);

/**
 * What the last roll up to a year shows on the lots, of buildings put up before `builtBefore`. A
 * year whose floor is blank or 0 is passed over: it is never read as no building.
 */
export function runsBefore(
  rolls: SizeSources['rolls'],
  lots: string[],
  upTo: number,
  builtBefore = Infinity
): RollRun[] {
  const runs = lots.map((lot) => (rolls.get(lot) ?? []).filter((r) => r.built < builtBefore));
  const first = Math.min(Infinity, ...runs.flat().map((r) => r.first));
  const last = Math.max(0, ...runs.flat().map((r) => r.last));
  for (let year = Math.min(upTo, last); year >= first; year--) {
    const shown = runs.flatMap((of) => rollAt(of, year) ?? []);
    if (floorOf(shown) !== null) return shown;
  }
  return [];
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

/** Planning's floor before the work, by use, of a case whose floor is this demolition's alone. */
function plannedBefore(
  key: string,
  from: DemolitionSources,
  byCase: Map<string, string[]>
): { case: ThingSummary; byUse: Partial<Record<Use, number>> } | 'set-aside' | null {
  const { things } = from.history;
  const [name] = from.cases.get(key) ?? [];
  if (name === undefined) return null;
  const others = (byCase.get(name) ?? []).filter((k) => k !== key);
  // Of several works on what stood there, nothing says which floor is whose.
  if (others.some((k) => things.get(k)!.thing.values.kind !== 'building')) return 'set-aside';
  const planningCase = things.get(name)!;
  const after = columnsOf(planningCase, 'after');
  const stood = Object.entries(columnsOf(planningCase, 'before')).filter(([, n]) => n > 0);
  // A use with the very same floor after the work is of what stays there.
  const gone = stood.filter(([use, n]) => n >= LEAST_COLUMN && after[use as Use] !== n);
  if (gone.length === 0) return stood.length > 0 ? 'set-aside' : null;
  return { case: planningCase, byUse: Object.fromEntries(gone) };
}

/** Every demolition of the history, sized by the building as it stood before the work. */
export function sizesOfDemolitions(from: DemolitionSources, spreads: Spreads): ThingSize[] {
  const { things } = from.history;
  const { byCase } = holdersOf(from);
  const isShared = lotSharing(from);

  const sizeOf = (key: string, s: ThingSummary): ThingSize => {
    const lots = lotsOf(s);
    const flags: Flag[] = isShared(key) ? ['lot-shared'] : [];
    const listed = (s.thing.values.usesBefore ?? '').split(',').filter(Boolean) as Use[];
    const rooms = from.roomsBefore.get(key) ?? 'not-said';
    const uses = usesByRooms(listed, rooms);
    const words = statedFigures(s).filter((f) => f.side === 'removed');
    const byUse = words.filter((f) => f.use !== 'unknown');
    const { texts, codes } = from.wordsOf(key);
    const sized = [
      ...byUse.map((f) => f.use as Use),
      ...(figureOf(s, 'homesRemoved') ? ['housing' as const] : [])
    ];
    const codeOnly = from.usesRead.has(key) ? [] : codeOnlyUses(uses, { codes, texts, sized });
    const own = uses.filter((use) => !codeOnly.includes(use));
    const of = { class: classOf(own), spreads };

    const [filed, completed] = [filedOn(s, 'permit-filed'), completedOn(s)];
    // A new building is on the roll from the year before the filing on, as `rollAfter` has it.
    const builtBefore = filed === null ? undefined : yearIn(filed) - 1;
    const upTo = completed === null ? Infinity : yearIn(completed);
    const floor =
      flags.length > 0 ? null : floorOf(runsBefore(from.rolls, lots, upTo, builtBefore));
    const roll =
      floor === null
        ? null
        : amountFrom({ value: floor, source: 'roll', from: idsOfLots(lots), ...of });

    const planned = plannedBefore(key, from, byCase);
    if (planned === 'set-aside') flags.push('planning-set-aside');
    if (planned !== null && planned !== 'set-aside') {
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
      return {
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
    }
    if (!roll) {
      const none = lots.length === 0 ? 'no-lot' : 'no-source';
      const nothing = { total: null, byUse: {} as ByUse, parking: null, none } as const;
      return { thing: key, side: 'before', ...nothing, flags: inOrder(flags) };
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
        : shapeOf(from.shapes, lots, STOOD_BEFORE_FLIGHT).footprint,
      words: onceEach(words, from.relation),
      wordsByUse: onceEach(byUse, from.relation),
      office: null
    };
    const split = splitByUse(b, roll, spreads);
    return {
      thing: key,
      side: 'before',
      total: roll,
      byUse: split.byUse,
      parking: null,
      flags: inOrder([...flags, ...split.flags])
    };
  };

  return [...things]
    .filter(([, s]) => s.thing.values.kind === 'demolition')
    .map(([key, s]) => sizeOf(key, s))
    .sort((a, b) => cmp(a.thing, b.thing));
}

export function demolitionSizes(
  at: { dataDir: string; repoRoot: string },
  spreads: Spreads
): ThingSize[] {
  const rooms = roomsOf(at.dataDir, readSizesTable(at.repoRoot, 'rooms'));
  const roomsBefore = new Map([...rooms].map(([thing, { before }]) => [thing, before]));
  return sizesOfDemolitions({ ...readBuildingSources(at), roomsBefore }, spreads);
}
