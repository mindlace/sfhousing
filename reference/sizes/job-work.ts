/** The permits that make one floor, read together, and the floor that a source gives of them. */
import { countedAmong } from '../history/space-jobs';
import type { ThingSummary } from '../history/summary';
import type { FloorUse, Use } from '../lib/uses';
import { lotsOf } from './case-of-work';
import { statedFigures, type Role, type Stated } from './figures';
import type { SizeClass } from './form';
import { usesByRooms, type Rooms } from './rooms';
import type { FloorPair } from './same-floor';
import { classOf, type SizeSources } from './spreads';

export type Said = 'yes' | 'no' | 'unsure';

/** What the sizes of jobs are made from. */
export interface JobSources extends SizeSources {
  /** By thing, how the rooms are let before the work and after it. */
  rooms: Map<string, { before: Rooms; after: Rooms }>;
  /** The permits that may make one floor, and whether they do: by thing key. */
  pairs: FloorPair[];
  same: (a: string, b: string) => Said;
  /** Whether a job changes the use of its whole building, by the thing key of any of its permits. */
  wholeBuilding: (job: string) => Said;
}

export const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
export const sum = (of: number[]): number => of.reduce((n, x) => n + x, 0);
export const keyOf = (id: string): string => `permit:${id}`;
export const idOf = (key: string): string => key.slice('permit:'.length);
export const each = <T>(of: Iterable<T>): T[] => [...new Set(of)];

export type StatedRole = Stated & { role: Role };
export type Place = FloorUse | 'parking';

/** The permits that make one floor, read together. */
export interface Work {
  /** Thing keys, the counted one first. */
  keys: string[];
  members: ThingSummary[];
  counted: ThingSummary;
  lots: string[];
  adds: boolean;
  /** Whether each of its permits surely adds no floor. */
  addsNone: boolean;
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
/** Between these two nothing changes where the rooms are let as they were. */
export const LET: readonly Place[] = ['hotel', 'housing'];

export function workOf(ids: string[], from: JobSources): Work {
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
    addsNone: members.every((s) => s.thing.values.addsFloorArea === 'no'),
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
export interface Part {
  squareFeet: number;
  source: 'planning' | 'words';
  from: string[];
  /** Not as its source states it, but its share of a figure: the least and most it may be. */
  share?: { low: number; high: number };
  /** Whether the floor may be none of the job's, or told a second time. */
  isDoubtful?: boolean;
}
export interface Moved extends Part {
  before: Place;
  after: Place;
}
export type Parts = Map<FloorUse, Part>;

/** What one source says of a job. */
export interface Told {
  added: Parts;
  removed: Parts;
  moved: Moved[];
}

export const only = <T>(list: T[]): T | null => (list.length === 1 ? list[0] : null);
/** The use that is no longer there after the work, or new with it, where there is one alone. */
export const usesLeft = (w: Work): Use[] => w.before.filter((use) => !w.after.includes(use));
export const usesCome = (w: Work): Use[] => w.after.filter((use) => !w.before.includes(use));
export const placeLeft = (w: Work): Place => {
  const left = only(usesLeft(w));
  if (!w.garage) return left ?? 'unknown';
  return w.changes ? 'unknown' : 'parking';
};
export const placeCome = (w: Work): FloorUse =>
  only(usesCome(w)) ?? (w.garage && !w.changes ? 'housing' : (only(w.after) ?? 'unknown'));

/** The figures by use, each use added up; a figure of no known use is of the one there is. */
export function byUseOf(figures: Stated[], uses: Use[]): Parts {
  const out: Parts = new Map();
  for (const f of figures) {
    const use = f.use === 'unknown' ? (only(uses) ?? 'unknown') : f.use;
    const held = out.get(use) ?? { squareFeet: 0, from: [] };
    const squareFeet = held.squareFeet + f.squareFeet;
    out.set(use, { squareFeet, source: 'words', from: [...held.from, f.id] });
  }
  return out;
}
