/** A size by use for each building of the history after its work, or why there is none. */
import type { DerivedItem } from '../lib/claim';
import type { Use } from '../lib/uses';
import { OFFICE_FIGURE } from '../history/rules';
import { formOf, readHandReadSpace } from '../history/space';
import type { ThingSummary } from '../history/summary';
import { lotsOf } from './case-of-work';
import { filedOn } from './days';
import { onceEach, statedFigures } from './figures';
import { FLAGS, type Amount, type Flag, type NoSize, type Spreads, type ThingSize } from './form';
import { readRecords } from './inputs';
import { floorSum, planningOf, type BuildingInputs } from './planning';
import { amountFrom, reach, squareFeetOf } from './range';
import { roomsOf, usesByRooms, type Rooms } from './rooms';
import { readSizesTable } from './rules';
import { floorPairs, sameFloor } from './same-floor';
import { codeOnlyUses, splitByUse } from './split';
import {
  classOf,
  columnsOf,
  completedOn,
  figureOf,
  holdersOf,
  isFlown,
  partOf,
  readSources,
  rollAfter,
  shapeAmong,
  type SizeSources
} from './spreads';

/** What the sizes of buildings are made from. */
export interface BuildingSources extends SizeSources {
  /** By thing, how the rooms are let after the work. */
  rooms: Map<string, Rooms>;
  /** Pairs of building permits of one floor. */
  repeated: [string, string][];
  /** The words and the occupancy codes that a thing's form and descriptions give. */
  wordsOf: (key: string) => { texts: string[]; codes: string[] };
  /** The buildings whose uses were read by hand: a code alone names none of those. */
  usesRead: ReadonlySet<string>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
const yearIn = (day: string | null): number | null =>
  day === null ? null : Number(day.slice(0, 4));
const stateOf = (s: ThingSummary) => s.thing.values.state as BuildingInputs['state'];

/**
 * The permits that repeat another's building, each with the one that keeps the size: the delivered
 * one of a floor, else the one filed last.
 */
export function repeatsOf(
  things: ReadonlyMap<string, ThingSummary>,
  repeated: [string, string][]
): Map<string, string> {
  const groups = new Map<string, Set<string>>();
  for (const [a, b] of repeated) {
    const joined = new Set([...(groups.get(a) ?? [a]), ...(groups.get(b) ?? [b])]);
    for (const key of joined) groups.set(key, joined);
  }
  const standing = (key: string): string => {
    const s = things.get(key)!;
    return `${stateOf(s) === 'delivered' ? 1 : 0} ${filedOn(s, 'permit-filed') ?? ''}`;
  };
  const out = new Map<string, string>();
  for (const group of new Set(groups.values())) {
    const [kept, ...others] = [...group].sort((a, b) => cmp(standing(b), standing(a)) || cmp(b, a));
    for (const key of others) out.set(key, kept);
  }
  return out;
}

/** The one approval of offices that the City's list has of a project, with its figure. */
function approvalOf(
  project: DerivedItem | undefined,
  things: ReadonlyMap<string, ThingSummary>
): BuildingInputs['office'] {
  const entries = JSON.parse(project?.values.officeAllocated ?? '[]') as {
    case: string;
    event: string;
    squareFeet: number;
  }[];
  // As it was measured: an approval changed later says no more what was built.
  if (entries.length !== 1 || entries[0].event !== 'office-approved') return null;
  const [{ case: id, squareFeet }] = entries;
  const figures = things.get(`case:${id}`)?.figures ?? [];
  const from = figures.filter((f) => f.values.figure === OFFICE_FIGURE).map((f) => f.id);
  return from.length > 0 ? { squareFeet, from } : null;
}

const NO_SHAPE = { volume: null, footprint: null, footprintStories: null };

/** What the sources say of every building that repeats no other. */
export function buildingInputs(
  from: BuildingSources,
  spreads: Spreads,
  repeats: ReadonlyMap<string, string>
): Map<string, BuildingInputs> {
  const { things, projects, projectOf } = from.history;
  const { byLot } = holdersOf(from, repeats);
  /** A case may be tied only to a permit that repeats the building. */
  const casesOf = new Map(from.cases);
  for (const [key, kept] of repeats) {
    const list = from.cases.get(key);
    if (list && !casesOf.has(kept)) casesOf.set(kept, list);
  }

  /** The finished buildings that the shape of a building's lots shows, over the lots they share. */
  const shownWith = (key: string): ThingSummary[] => {
    const flown = isFlown(completedOn(things.get(key)!));
    const isShown = (other: string): boolean => {
      const s = things.get(other)!;
      return stateOf(s) === 'delivered' && isFlown(completedOn(s)) === flown;
    };
    const reached = new Set([key]);
    for (const at of reached)
      for (const lot of lotsOf(things.get(at)!))
        for (const other of byLot.get(lot) ?? []) if (isShown(other)) reached.add(other);
    return [...reached].map((k) => things.get(k)!);
  };

  const usesOf = (key: string, s: ThingSummary): Pick<BuildingInputs, 'uses' | 'codeOnly'> => {
    const listed = (s.thing.values.usesAfter ?? '').split(',').filter(Boolean) as Use[];
    const uses = usesByRooms(listed, from.rooms.get(key) ?? 'not-said');
    if (from.usesRead.has(key)) return { uses, codeOnly: [] };
    const cases = casesOf.get(key) ?? [];
    const sized = [
      ...statedFigures(s).map((f) => f.use as Use),
      ...cases.flatMap((c) => Object.keys(columnsOf(things.get(c)!, 'after')) as Use[]),
      ...(figureOf(s, 'homesPermitted') ? ['housing' as const] : [])
    ];
    const { codes } = from.wordsOf(key);
    const texts = [key, ...cases].flatMap((k) => from.wordsOf(k).texts);
    const codeOnly = codeOnlyUses(uses, { codes, texts, sized });
    return { uses: uses.filter((u) => !codeOnly.includes(u)), codeOnly };
  };

  const rollOf = (s: ThingSummary, lots: string[]): number | null => {
    if (lots.length === 0 || lots.some((lot) => byLot.get(lot)!.length > 1)) return null;
    const [filed, completed] = [yearIn(filedOn(s, 'permit-filed')), yearIn(completedOn(s))];
    if (filed === null) return null;
    // It has to show an open one standing: a year built no earlier than the filing itself.
    if (stateOf(s) === 'open') return rollAfter(from.rolls, lots, filed, filed + 1);
    return completed === null ? null : rollAfter(from.rolls, lots, completed, filed);
  };

  const out = new Map<string, BuildingInputs>();
  for (const [key, s] of things) {
    if (s.thing.values.kind !== 'building' || repeats.has(key)) continue;
    const { uses, codeOnly } = usesOf(key, s);
    const [state, lots, of] = [stateOf(s), lotsOf(s), classOf(uses)];
    // What stands on the lots of an ended one is another building.
    const isEnded = state === 'ended';
    const shown = isEnded ? [] : shownWith(key);
    const shape = isEnded ? NO_SHAPE : shapeAmong(from, s, shown);
    const words = statedFigures(s).filter(
      (f) => f.origin !== 'planning' && from.role(f).side === 'after'
    );
    const byUse = words.filter((f) => f.use !== 'unknown');
    out.set(key, {
      thing: key,
      summary: s,
      state,
      class: of,
      uses,
      codeOnly,
      rooms: from.rooms.get(key) ?? 'not-said',
      lots,
      cases: (casesOf.get(key) ?? []).map((c) => things.get(c)!),
      beside: [],
      roll: isEnded ? null : rollOf(s, lots),
      ...shape,
      lotShared: shown.length > 1,
      part: partOf({ class: of, ...shape }, spreads),
      words: onceEach(words, from.relation),
      wordsByUse: onceEach(byUse, from.relation),
      office: null
    });
  }

  /** The ended buildings of a project or a case apart: others were put up in their place. */
  const groups = new Map<string, BuildingInputs[]>();
  const groupsOf = (b: BuildingInputs): string[] =>
    [projectOf.get(b.thing) ?? b.thing, ...(casesOf.get(b.thing) ?? [])].map(
      (id, i) => `${i === 0 ? 'project ' : ''}${id}${b.state === 'ended' ? ' ended' : ''}`
    );
  for (const b of out.values())
    for (const name of groupsOf(b)) {
      const held = groups.get(name);
      if (held) held.push(b);
      else groups.set(name, [b]);
    }
  const projectById = new Map(projects.map((p) => [p.about.id, p]));
  for (const b of out.values()) {
    const [ofProject, ofCase = []] = groupsOf(b).map((name) => groups.get(name)!);
    b.beside = [...new Set([...ofProject, ...ofCase])];
    const withOffices = ofProject.filter((o) => o.uses.includes('office'));
    if (withOffices.length === 1 && withOffices[0] === b)
      b.office = approvalOf(projectById.get(projectOf.get(b.thing) ?? ''), things);
  }
  return out;
}

const idsOfLots = (b: BuildingInputs): string[] => b.lots.map((lot) => `lot:${lot}`);

/** What a building's words give of it whole; null where they leave one of its uses out. */
function wordsTotal(b: BuildingInputs, spreads: Spreads): Amount | null {
  const named = new Set(b.wordsByUse.map((f) => f.use));
  const isWhole = b.words.some((f) => f.use === 'unknown') || b.uses.every((use) => named.has(use));
  if (b.words.length === 0 || !isWhole) return null;
  return amountFrom({
    value: sum(b.words.map((f) => f.squareFeet)),
    source: 'words',
    class: b.class,
    spreads,
    from: b.words.map((f) => f.id)
  });
}

/** The shape's size, or footprint times stories where no shape is the building's. */
function shapeTotal(b: BuildingInputs, spreads: Spreads): Amount | null {
  const source = b.volume !== null ? 'shape' : 'footprint';
  const value = b.volume ?? b.footprintStories;
  if (value === null) return null;
  const of = { class: b.class, spreads, from: idsOfLots(b) };
  if (!b.lotShared) return amountFrom({ value, source, ...of });
  // Its part of what stands on its lots is no surer than any share.
  const part = Math.max(1, Math.round(squareFeetOf(value, source, b.class, spreads)));
  return { ...amountFrom({ value: part, source: 'planning-share', ...of }), source };
}

/** The flags in the order of the form, each once. */
const inOrder = (flags: Flag[]): Flag[] => FLAGS.filter((f) => flags.includes(f));

/**
 * The building's total from the first source that gives one, its range moved to any other that
 * disagrees. Of a finished one: Planning or its share, the roll, the shape, footprint times
 * stories. Of an open one: Planning, its words, the roll that shows it standing. Of an ended one:
 * Planning, its words.
 */
export function totalOf(
  b: BuildingInputs,
  spreads: Spreads
): { total: Amount | null; none?: NoSize; flags: Flag[] } {
  const { floor, isShare, isTotal, isMissing, flags } = planningOf(b, spreads);
  const amount = (value: number, source: 'planning' | 'planning-share' | 'roll', from: string[]) =>
    amountFrom({ value, source, class: b.class, spreads, from });
  const isFinished = b.state === 'delivered';
  const [first, ...others] = [
    floor && isTotal
      ? amount(floorSum(floor), isShare ? 'planning-share' : 'planning', floor.from)
      : null,
    isFinished ? null : wordsTotal(b, spreads),
    b.roll === null ? null : amount(b.roll, 'roll', idsOfLots(b)),
    isFinished ? shapeTotal(b, spreads) : null
  ].filter((a) => a !== null);
  if (!first) {
    const none = isMissing ? 'buildings-missing' : b.lots.length === 0 ? 'no-lot' : 'no-source';
    return { total: null, none, flags };
  }
  // Footprint times stories stands in where the shape is not the building's: held against a better
  // source it would tell of what else is there.
  const { size, disagree } = reach(
    first,
    others.filter((o) => o.source !== 'footprint')
  );
  if (disagree) flags.push('disagree');
  if (b.lotShared && (first.source === 'shape' || first.source === 'footprint'))
    flags.push('lot-shared');
  return { total: size, flags: inOrder(flags) };
}

/** The parking of a building that Planning sizes. */
function parkingOf(b: BuildingInputs, spreads: Spreads): Amount | null {
  const { floor, isShare, isTotal } = planningOf(b, spreads);
  if (!floor || !isTotal || floor.parking === 0) return null;
  const source = isShare ? 'planning-share' : 'planning';
  return amountFrom({ value: floor.parking, source, class: b.class, spreads, from: floor.from });
}

/** Every building of the history, sized; a permit that repeats another's building names it. */
export function sizesOfBuildings(from: BuildingSources, spreads: Spreads): ThingSize[] {
  const repeats = repeatsOf(from.history.things, from.repeated);
  const none = { side: 'after' as const, total: null, byUse: {}, parking: null };
  const out: ThingSize[] = [...repeats].map(([thing, sameAs]) => ({
    thing,
    ...none,
    flags: [],
    sameAs
  }));
  for (const [thing, b] of buildingInputs(from, spreads, repeats)) {
    const { total, none: why, flags } = totalOf(b, spreads);
    if (!total) {
      out.push({ thing, ...none, none: why, flags });
      continue;
    }
    const split = splitByUse(b, total, spreads);
    out.push({
      thing,
      side: 'after',
      total,
      byUse: split.byUse,
      parking: parkingOf(b, spreads),
      flags: inOrder([...flags, ...split.flags])
    });
  }
  return out.sort((a, b) => cmp(a.thing, b.thing));
}

/** What the committed data give of the buildings; the evidence is the slow part. */
export function readBuildingSources(at: { dataDir: string; repoRoot: string }): BuildingSources {
  const same = sameFloor(at.dataDir, readSizesTable(at.repoRoot, 'same-floor'));
  const rooms = roomsOf(at.dataDir, readSizesTable(at.repoRoot, 'rooms'));
  const { things } = readRecords(at.dataDir);
  const given = (texts: (string | null | undefined)[]): string[] =>
    texts.filter((t) => t !== null && t !== undefined);
  return {
    ...readSources(at),
    rooms: new Map([...rooms].map(([thing, { after }]) => [thing, after])),
    repeated: floorPairs(at.dataDir)
      .filter(({ a, b, kind }) => kind === 'buildings' && same(a, b) === 'yes')
      .map(({ a, b }) => [a, b]),
    wordsOf: (key) => {
      const claims = things.get(key)!;
      const form = formOf(claims);
      return {
        texts: given([...form.map((f) => f.use[1]), ...claims.claims.map((c) => c.description)]),
        codes: given(form.map((f) => f.occupancy[1])).flatMap((codes) => codes.split(','))
      };
    },
    usesRead: new Set(
      readHandReadSpace(at.repoRoot)
        .filter((c) => c.usesAfter !== null)
        .map((c) => c.thing)
    )
  };
}

export const buildingSizes = (
  at: { dataDir: string; repoRoot: string },
  spreads: Spreads
): ThingSize[] => sizesOfBuildings(readBuildingSources(at), spreads);
