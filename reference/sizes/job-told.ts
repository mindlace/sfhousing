/** What Planning's columns say of a job, and what its words and the City's lists do. */
import type { AreaSide, FloorUse, Use } from '../lib/uses';
import { idsOfColumns, isFloor, parkingOf } from './demolitions';
import { onceEach, type Stated } from './figures';
import {
  byUseOf,
  each,
  placeCome,
  placeLeft,
  sum,
  type JobSources,
  type Moved,
  type Part,
  type Parts,
  type Place,
  type StatedRole,
  type Told,
  type Work
} from './job-work';
import { columnsOf, isAgreed } from './spreads';

/** Two sizes this share apart are of one floor. */
const NEAR = 0.02;
export const isOne = (a: number, b: number): boolean => Math.abs(a - b) <= NEAR * Math.max(a, b);

/** Whether two figures are of one floor: by the answer, or of one size where there is none. */
const isSameFloor = (a: Stated, b: Stated, relation: JobSources['relation']): boolean =>
  (relation(a, b) ?? (isOne(a.squareFeet, b.squareFeet) ? 'same' : 'apart')) === 'same';

/** The side of the work that a figure is of, by what the job does. */
function sideOf({ role: { side } }: StatedRole, w: Work): AreaSide {
  // No floor is added by a job that adds none, nor taken away by one that takes none: where it
  // changes a use, a figure called so is the floor put to another.
  if (side === 'added' && !w.adds && (w.changes || w.garage)) return 'converted';
  if (side === 'removed' && !w.removes && !w.adds && w.changes) return 'converted-from';
  return side;
}

/** What the words and the City's lists give, each floor once, and whether some floor kept its use. */
export function wordsOf(w: Work, from: JobSources): Told & { keepsUse: boolean } {
  const sided = w.figures.map((f): StatedRole => ({ ...f, side: sideOf(f, w) }));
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
    const known = [f, ...told.filter((g) => g !== f && isSameFloor(f, g, from.relation))];
    const useBefore = (g: StatedRole): Place | null =>
      g.side === 'converted-from' && g.use !== 'unknown' ? g.use : g.role.before;
    const before = known.map(useBefore).find(Boolean) ?? placeLeft(w);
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
  const inDoubt = (parts: Parts, isDoubtful: boolean): Parts =>
    new Map([...parts].map(([use, p]) => [use, isDoubtful ? { ...p, isDoubtful } : p]));
  return {
    // Of a job that the history has adding or taking none, a figure that says so stays in doubt.
    added: inDoubt(byUseOf(once(['added']), w.after), !w.adds),
    removed: inDoubt(byUseOf(once(['removed']), w.before), !w.removes),
    moved,
    keepsUse
  };
}

/**
 * The floor of one source less what another source has too, as added where this has it moved or the
 * other way round: told twice, it is still made once. They are held to each other by the use made
 * and as a whole. `also` is what the other source has beside it, which a total in words may hold.
 * What is near to the other's, and not equal, stays in doubt.
 */
export function notToldTwice<T extends { squareFeet: number }>(
  own: [FloorUse, T][],
  other: [FloorUse, { squareFeet: number }][],
  also = 0
): [FloorUse, T & { isDoubtful?: boolean }][] {
  const sizeOf = (list: [FloorUse, { squareFeet: number }][]): number =>
    sum(list.map(([, p]) => p.squareFeet));
  const [mine, theirs] = [sizeOf(own), sizeOf(other)];
  if (mine === 0 || theirs === 0) return own;
  if (isOne(mine, theirs) || (also > 0 && isAgreed(mine, theirs + also))) return [];
  return own.flatMap(([use, p]): [FloorUse, T & { isDoubtful?: boolean }][] => {
    const alike = (of: FloorUse): boolean => [of, use].includes('unknown') || of === use;
    const ofUse = sizeOf(own.filter(([of]) => of === use));
    const told = sizeOf(other.filter(([of]) => alike(of)));
    if (told === 0) return [[use, p]];
    if (isOne(ofUse, told)) return [];
    return [[use, isAgreed(ofUse, told) ? { ...p, isDoubtful: true } : p]];
  });
}

/** A move by the use that it makes. */
export const byAfter = (m: Moved): [FloorUse, Moved] => [
  m.after === 'parking' ? 'unknown' : m.after,
  m
];

/** A share in whole square feet, a stated figure to the hundredth: what is added up loses a bit. */
const settled = (squareFeet: number, isShare: boolean): number =>
  isShare ? Math.round(squareFeet) : Math.round(squareFeet * 100) / 100;

/**
 * What Planning's columns say of the job: of a use that falls and one that grows the smaller is
 * moved, and only the rest is added or taken away. `isAside` where columns are passed over, for
 * they are of more than the job, are no floor, or say what the history says the job does not do.
 */
export function planningOf(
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
  /** Of a share whose least and most are one, as where one use grew, the columns say how much. */
  const part = (squareFeet: number, ends: Part['share'], ...of: Use[]): Part => {
    const share = ends && ends.high - ends.low >= 1 ? ends : undefined;
    return {
      squareFeet: settled(squareFeet, share !== undefined),
      source: 'planning',
      from: of.flatMap((use) =>
        (['before', 'after'] as const).flatMap((side) => idsOfColumns(planningCase, side, [use]))
      ),
      ...(share && { share })
    };
  };
  /** `whole` of the uses that changed the one way, in proportion; nothing says how it is shared. */
  const sharedOut = (whole: number, among: typeof falls, isShare: boolean): Parts => {
    const all = sum(among.map((x) => x.by));
    const ends = (by: number) => ({
      low: Math.max(0, by - (all - whole)),
      high: Math.min(by, whole)
    });
    return new Map(
      whole > 0
        ? among.map((x) => [
            x.use,
            part((whole * x.by) / all, isShare ? ends(x.by) : undefined, x.use)
          ])
        : []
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
      ...part(
        (f.by * g.by) / most,
        isShared ? { low: Math.max(0, f.by + g.by - most), high: Math.min(f.by, g.by) } : undefined,
        f.use,
        g.use
      ),
      ...{ before: f.use, after: g.use }
    }))
  );
  let grown = made - least;
  if (grown > 0 && (w.garage || w.changes)) {
    const [stood, stays] = [parkingOf(planningCase, 'before'), parkingOf(planningCase, 'after')];
    const byColumns = Math.max(0, stood.squareFeet - stays.squareFeet);
    // Of floor that no use lost, and that the words have as changed, nothing is added.
    const movedFrom = (place: Place) => words.moved.filter((m) => m.before === place).map(byAfter);
    const inWords = [
      ...movedFrom('parking'),
      ...notToldTwice(movedFrom('unknown'), moved.map(byAfter))
    ].map(([, m]) => m);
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
