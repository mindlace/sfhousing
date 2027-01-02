/** A size by use for each building of the history after its work, or why there is none. */
import type { Use } from '../lib/uses';
import { OFFICE_FIGURE } from '../history/rules';
import { formOf, readHandReadSpace } from '../history/space';
import type { ThingSummary } from '../history/summary';
import { lotsOf } from './case-of-work';
import { cmp, inOrder, yearIn } from './common';
import { isCostFar } from './cost';
import { filedOn } from './days';
import { onceEach, statedFigures } from './figures';
import type { Amount, Flag, NoSize, Spreads, ThingSize } from './form';
import { readRecords } from './inputs';
import type { Looked, Why } from './looked';
import { floorSum, isOutsideBand, planningOf, type BuildingInputs } from './planning';
import { amountFrom, reach, squareFeetOf } from './range';
import { roomsOf, usesByRooms, type Rooms } from './rooms';
import { readSizesTable } from './rules';
import { floorPairs, sameFloor } from './same-floor';
import { asGarage, codeOnlyUses, isGarage, splitByUse } from './split';
import {
  approvalOf,
  classOf,
  columnsOf,
  figureOf,
  holdersOf,
  isAgreed,
  isTooLow,
  LEAST_COLUMN,
  partOf,
  readSources,
  rollOfFinished,
  rollsWith,
  shapeAmong,
  shownWith,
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
  /** The uses that its form states, before the work or after it. */
  formUsesOf: (key: string, side: ThingSize['side']) => (string | null)[];
  /** The buildings whose uses were read by hand: a code alone names none of those. */
  usesRead: ReadonlySet<string>;
}

const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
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

/** An approval as the office floor of a building, with the ids of its figures. */
function officeOf(
  approval: ReturnType<typeof approvalOf>,
  things: ReadonlyMap<string, ThingSummary>
): BuildingInputs['office'] {
  if (!approval) return null;
  const figures = things.get(`case:${approval.case}`)?.figures ?? [];
  const from = figures.filter((f) => f.values.figure === OFFICE_FIGURE).map((f) => f.id);
  return from.length > 0 ? { squareFeet: approval.squareFeet, from } : null;
}

const NO_SHAPE = { volume: null, footprint: null, footprintStories: null, drawnVolume: null };

/** What the sources say of every building that repeats no other. */
export function buildingInputs(
  from: BuildingSources,
  spreads: Spreads,
  repeats: ReadonlyMap<string, string>
): Map<string, BuildingInputs> {
  const { things, projects, projectOf } = from.history;
  const { byLot, byCase, alone } = holdersOf(from, repeats);
  /** Where something is taken down: the lots, projects and cases of the live demolitions. */
  const cleared = new Set(
    [...things]
      .filter(([, s]) => s.thing.values.kind === 'demolition' && stateOf(s) !== 'ended')
      .flatMap(([key, s]) => [
        ...lotsOf(s).map((lot) => `lot:${lot}`),
        ...(from.cases.get(key) ?? []),
        projectOf.get(key) ?? key
      ])
  );
  /** A case may be tied only to a permit that repeats the building. */
  const casesOf = new Map(from.cases);
  for (const [key, kept] of repeats) {
    const list = from.cases.get(key);
    if (list && !casesOf.has(kept)) casesOf.set(kept, list);
  }

  const usesOf = (key: string, s: ThingSummary): Pick<BuildingInputs, 'uses' | 'codeOnly'> => {
    const listed = (s.thing.values.usesAfter ?? '').split(',').filter(Boolean) as Use[];
    const uses = usesByRooms(listed, from.rooms.get(key) ?? 'not-said');
    if (from.usesRead.has(key)) return { uses, codeOnly: [] };
    const cases = casesOf.get(key) ?? [];
    const sized = [
      ...statedFigures(s).map((f) => f.use as Use),
      ...cases.flatMap((c) =>
        Object.entries(columnsOf(things.get(c)!, 'after')).flatMap(([use, floor]) =>
          floor >= LEAST_COLUMN ? [use as Use] : []
        )
      ),
      ...(figureOf(s, 'homesPermitted') ? ['housing' as const] : [])
    ];
    const { codes } = from.wordsOf(key);
    const texts = [key, ...cases].flatMap((k) => from.wordsOf(k).texts);
    const codeOnly = codeOnlyUses(uses, { codes, texts, sized });
    return { uses: uses.filter((u) => !codeOnly.includes(u)), codeOnly };
  };

  const isBesideOld = (key: string, s: ThingSummary): boolean => {
    const [first] = casesOf.get(key) ?? [];
    const others = (byCase.get(first ?? '') ?? []).filter((k) => k !== key);
    const places = [first, projectOf.get(key), ...lotsOf(s).map((lot) => `lot:${lot}`)];
    return others.length === 0 && !places.some((at) => at !== undefined && cleared.has(at));
  };

  const rollOf = (key: string, s: ThingSummary): number | null => {
    if (!alone(key)) return null;
    if (stateOf(s) === 'delivered') return rollOfFinished(from, s);
    const day = filedOn(s, 'permit-filed');
    const filed = day === null ? null : yearIn(day);
    if (filed === null) return null;
    // It has to show an open one standing: a year built no earlier than the filing itself. While an
    // older building stands there too, nothing says that the newer floor is this permit's; nor does
    // the first roll without it, where that lists other new floor than the first with this one.
    const shown = [...rollsWith(from.rolls, lotsOf(s), filed, filed + 1)];
    const without = shown.find(({ older }) => older.floor === 0);
    return without && without.own.floor === shown[0].own.floor ? without.own.floor : null;
  };

  const out = new Map<string, BuildingInputs>();
  for (const [key, s] of things) {
    if (s.thing.values.kind !== 'building' || repeats.has(key)) continue;
    const { uses, codeOnly } = usesOf(key, s);
    const [state, lots, of] = [stateOf(s), lotsOf(s), classOf(uses)];
    // What stands on the lots of an ended one is another building.
    const isEnded = state === 'ended';
    const shown = isEnded ? [] : shownWith(things, byLot, key);
    const shape = isEnded ? NO_SHAPE : shapeAmong(from, s, shown);
    const words = statedFigures(s)
      .filter((f) => f.origin !== 'planning')
      .map((f) => ({ ...f, side: from.role(f).side }))
      .filter((f) => f.side === 'after');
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
      besideOld: isBesideOld(key, s),
      beside: [],
      roll: isEnded ? null : rollOf(key, s),
      ...shape,
      lotShared: shown.length > 1,
      cost: from.costs.get(key) ?? null,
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
      b.office = officeOf(approvalOf(projectById.get(projectOf.get(b.thing) ?? '')), things);
  }
  return out;
}

const idsOfLots = (b: BuildingInputs): string[] => b.lots.map((lot) => `lot:${lot}`);

/** What a building's words give of it whole; null where they leave one of its uses out. */
function wordsTotal(b: BuildingInputs, spreads: Spreads): Amount | null {
  const named = new Set(b.wordsByUse.map((f) => f.use));
  const isWhole =
    b.words.some((f) => f.use === 'unknown') ||
    (b.uses.length > 0 && b.uses.every((use) => named.has(use)));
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
  const part = Math.max(1, Math.round(squareFeetOf(value, source, b.class, spreads)));
  return amountFrom({ value: part, source: `${source}-share`, ...of });
}

/** What is read off a building's lots, and may be of something else there. */
const OFF_THE_LOT: ReadonlySet<string> = new Set([
  ...['roll', 'shape', 'shape-share', 'footprint', 'footprint-share']
]);

/** The flags in the order of the form, each once. */

/** Why a building has no total. */
function reasonFor(o: { isMissing: boolean; isUnshared: boolean; b: BuildingInputs }): NoSize {
  if (o.isMissing) return 'buildings-missing';
  if (o.isUnshared) return 'not-shared';
  return o.b.lots.length === 0 ? 'no-lot' : 'no-source';
}

/** A source as it is read for a total, before they are held to each other. */
interface ReadFor extends Pick<Looked, 'source' | 'gives'> {
  amount: Amount | null;
  /** Why it is not used, whatever the others give; null where its amount may be. */
  why: Why | null;
}

/**
 * The building's total from the first source that gives one, its range moved to any other that
 * disagrees. Of a finished one: Planning or its share, the roll, the shape, footprint times
 * stories, and with none of them its words. Of an open one: Planning, its words, the roll that
 * shows it standing. Of an ended one: Planning, its words. A share by the homes or stories that are
 * stated comes after the roll and the shape: it is no source for a building that has either. A size
 * read off the lot that the permit's cost speaks against is of something else there, and no source;
 * another source is only flagged. A roll with too much or too little housing a home is no source
 * either, where the shape fits them. `looked` says of each source, in that order, what it gave and
 * why it was used or not.
 */
export function totalOf(
  b: BuildingInputs,
  spreads: Spreads
): { total: Amount | null; none?: NoSize; flags: Flag[]; looked: Looked[] } {
  const planning = planningOf(b, spreads);
  const { floor, source: planningSource, isTotal, isMissing, isUnshared, flags } = planning;
  const amount = (value: number, source: typeof planningSource | 'roll', from: string[]) =>
    amountFrom({ value, source, class: b.class, spreads, from });
  const isFinished = b.state === 'delivered';
  const shape = isFinished ? shapeTotal(b, spreads) : null;
  const isOutside = (a: Amount): boolean =>
    isOutsideBand(b, splitByUse(b, a, spreads).byUse.housing?.squareFeet, spreads);
  const ownShape = b.volume !== null ? shape : null;
  const footprint = b.volume === null ? shape : null;
  const noFootprint: Why | null =
    footprint && isTooLow(b, spreads)
      ? 'volume-too-low'
      : footprint && isOutside(footprint)
        ? 'outside-band'
        : null;
  const planned = floor && isTotal ? amount(floorSum(floor), planningSource, floor.from) : null;
  const isStated = planned?.source === 'planning-share-stated';
  const roll = b.roll === null ? null : amount(b.roll, 'roll', idsOfLots(b));
  const inForm = wordsTotal(b, spreads);
  const words = isFinished ? null : inForm;
  const inWords = sum(b.words.map((f) => f.squareFeet));
  const ofPlanning: ReadFor = {
    ...{ source: 'planning', amount: planned, why: planning.why },
    gives: floor && { byUse: floor.byUse }
  };
  const feetOf = (value: number | null, of: 'shape' | 'footprint'): Looked['gives'] =>
    value === null ? null : { squareFeet: squareFeetOf(value, of, b.class, spreads) };
  const read: ReadFor[] = [
    ...(isStated ? [] : [ofPlanning]),
    {
      ...{ source: 'words', amount: words, gives: inWords > 0 ? { squareFeet: inWords } : null },
      why:
        b.words.length === 0
          ? 'none-stated'
          : isFinished
            ? 'uses-alone'
            : words
              ? null
              : 'leaves-use-out'
    },
    {
      ...{ source: 'roll', amount: roll, gives: roll && { squareFeet: roll.squareFeet } },
      why: roll ? null : b.state === 'ended' ? 'not-its-own' : 'no-roll'
    },
    {
      ...{ source: 'shape', amount: ownShape, gives: feetOf(b.volume, 'shape') },
      why: ownShape ? null : isFinished ? 'no-shape' : 'not-finished'
    },
    ...(isStated ? [ofPlanning] : []),
    {
      ...{ source: 'footprint', amount: footprint, gives: feetOf(b.footprintStories, 'footprint') },
      why: !isFinished
        ? 'not-finished'
        : ownShape
          ? 'shape-instead'
          : footprint
            ? noFootprint
            : 'no-footprint-stories'
    }
  ];
  const ranked = read.flatMap(({ amount: a, why }) => (a && why === null ? [a] : []));
  const isCertain = roll && ownShape && isAgreed(roll.squareFeet, ownShape.squareFeet);
  const isApart = (a: Amount): boolean => isCostFar(b, a.squareFeet, spreads);
  const held = ranked.filter((a) => isCertain || !(OFF_THE_LOT.has(a.source) && isApart(a)));
  const givesWay =
    roll && ownShape && held.includes(ownShape) && isOutside(roll) && !isOutside(ownShape);
  // Words of a finished building say what was meant to stand, so they come after all the others.
  const [first = inForm, ...others] = held.filter((a) => !(givesWay && a === roll));
  const whyOf = (a: Amount): Why =>
    a === first
      ? 'used'
      : !held.includes(a)
        ? 'cost-far'
        : others.includes(a)
          ? 'after'
          : 'outside-band';
  const looked = read.map(({ source, gives, amount: a, why }): Looked => {
    const own = source === 'words' && first && first === inForm ? 'used' : (why ?? whyOf(a!));
    return { source, gives, why: own, ...(own === 'after' && { after: first!.source }) };
  });
  if (ranked.length > 0 && ranked[0] !== first) flags.push('lot-set-aside');
  if (!first) {
    if (noFootprint) flags.push('footprint-set-aside');
    const none = reasonFor({ isMissing, isUnshared, b });
    return { total: null, none, flags: inOrder(flags), looked };
  }
  // A share by what is stated is no check on a better source, and nor is footprint times stories.
  // Most often that is there because the shape is too low for the stories, and so of something else
  // on the lot; else because the building came after the flight or shares its lots, and there it has
  // been a twentieth to 1.35 times the better.
  const { size, disagree } = reach(
    first,
    others.filter((o) => o !== footprint && o.source !== 'planning-share-stated')
  );
  if (disagree) flags.push('disagree');
  if (isApart(first)) flags.push('cost-apart');
  if ((first === roll || first === ownShape) && isOutside(first)) flags.push('lot-outside-band');
  if (b.lotShared && first === shape) flags.push('lot-shared');
  return { total: size, flags: inOrder(flags), looked };
}

/** The parking of a building whose total is Planning's. */
function parkingOf(b: BuildingInputs, total: Amount, spreads: Spreads): Amount | null {
  const { floor, source } = planningOf(b, spreads);
  if (!floor || total.source !== source || floor.parking === 0) return null;
  return amountFrom({ value: floor.parking, source, class: b.class, spreads, from: floor.from });
}

const NO_SIZE = { side: 'after' as const, total: null, byUse: {}, parking: null };
/** What the sources give of a building, by use, or why they give nothing. */
function sizeOf(b: BuildingInputs, spreads: Spreads): ThingSize {
  const { total, none, flags } = totalOf(b, spreads);
  if (!total) return { thing: b.thing, ...NO_SIZE, none, flags };
  const split = splitByUse(b, total, spreads);
  return {
    thing: b.thing,
    side: 'after',
    total,
    byUse: split.byUse,
    parking: parkingOf(b, total, spreads),
    flags: inOrder([...flags, ...split.flags])
  };
}

/**
 * Every building of the history, sized; a permit that repeats another's building names it. A garage
 * has no floor, laid over what the sources gave, so that nothing beside it moves.
 */
export function sizesOfBuildings(from: BuildingSources, spreads: Spreads): ThingSize[] {
  const repeats = repeatsOf(from.history.things, from.repeated);
  const out: ThingSize[] = [...repeats].map(([thing, sameAs]) => ({
    thing,
    ...NO_SIZE,
    flags: [],
    sameAs
  }));
  for (const [thing, b] of buildingInputs(from, spreads, repeats)) {
    const size = sizeOf(b, spreads);
    const { uses, summary } = b;
    const homes = (figureOf(summary, 'homesPermitted') ?? 0) > 0;
    const formUses = from.formUsesOf(thing, 'after');
    out.push(isGarage({ formUses, uses, byUse: size.byUse, homes }) ? asGarage(size) : size);
  }
  return out.sort((a, b) => cmp(a.thing, b.thing));
}

/** What the committed data give of the buildings; the evidence, the slow part, is in `sources`. */
export function readBuildingSources(
  at: { dataDir: string; repoRoot: string },
  sources: SizeSources = readSources(at)
): BuildingSources {
  const same = sameFloor(at.dataDir, readSizesTable(at.repoRoot, 'same-floor'));
  const rooms = roomsOf(at.dataDir, readSizesTable(at.repoRoot, 'rooms'));
  const { things } = readRecords(at.dataDir);
  const given = (texts: (string | null | undefined)[]): string[] =>
    texts.filter((t) => t !== null && t !== undefined);
  const FORM_SIDE = { before: 0, after: 1 } as const;
  return {
    ...sources,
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
    formUsesOf: (key, side) => formOf(things.get(key)!).map((f) => f.use[FORM_SIDE[side]]),
    usesRead: new Set(
      readHandReadSpace(at.repoRoot)
        .filter((c) => c.usesAfter !== null)
        .map((c) => c.thing)
    )
  };
}
