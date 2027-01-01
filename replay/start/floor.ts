import { FLOOR_USES, type FloorUse } from '../../reference/lib/uses';
import type { LotShape, SizeSource, Spreads } from '../../reference/sizes/form';
import { amountFrom, type MeasuredSource } from '../../reference/sizes/range';
import { lastDayOf, yearOf } from '../lib/days';
import {
  endingOf,
  eventOf,
  finishedOf,
  type DatedEvent,
  type EventName,
  type FloorIn,
  type FloorMove,
  type FloorSize,
  type FloorSpan,
  type IsoDay,
  type JobUnderWay,
  type Project,
  type ReplayedHistory,
  type Sourced,
  type SpanByUse,
  type StartFloor,
  type StartJob,
  type StartLot,
  type Thing,
  type When
} from '../lib/form';
import { cmp } from '../lib/order';
import { isEstimate } from '../record/estimates';
import { floorOfPlan, type DatedFloor, type PermitTold, type PlanFigure } from '../record/floor';
import type { RollRow } from '../lots/facts';
import type { Standing } from './standing';
import { finishedSince } from './undo';

/**
 * Floor on the day: of each lot, of the buildings and jobs under way, and of the plans.
 *
 * Nothing here may tell how the work of the day ended. So a building, a plan or a job has a floor
 * only when Planning or the permits' own words had stated it by the day; every other has none,
 * alike, whatever later sources have of it. A floor known only later is counted and not given, for
 * most work with one was finished. Nor is a size's source given, or its figures' ids and days.
 */

/** The roll's use codes. Mixed commercial, miscellaneous and an empty code name no one use. */
const USE_OF_CODE: Partial<Record<string, FloorUse>> = {
  COMO: 'office',
  COMR: 'retail',
  COMH: 'hotel',
  IND: 'industrial',
  GOVT: 'institutional',
  SRES: 'housing',
  MRES: 'housing',
  COMM: 'unknown',
  MISC: 'unknown',
  '': 'unknown'
};

/** Null for a code the roll does not have. */
export function useOfCode(code: string): FloorUse | null {
  return USE_OF_CODE[code] ?? null;
}

/** The lots of the day that a lot id of the record stands for. */
export type LotsThen = (lot: string) => string[];

/** The events that end work without finishing it. */
const OVER: EventName[] = ['withdrawn', 'ended'];

const isBy = (day: IsoDay, when: When | null | undefined): boolean =>
  !!when && lastDayOf(when) <= day;

const spanOf = ({ squareFeet, low, high }: FloorSpan): FloorSpan => ({ squareFeet, low, high });

/** The sources of a size that were there when the figure was stated: shares divide by shapes. */
const STATED: SizeSource[] = ['planning', 'words'];

const spanBy = (o: Omit<Parameters<typeof amountFrom>[0], 'from'>): FloorSpan =>
  spanOf(amountFrom({ ...o, from: [] }));

/** What the hand file says of a lot (standing.ts). */
export type StoodByHand = Pick<Standing, 'lot' | 'stood' | 'squareFeet'>;

/** Work on a lot since the day: what finished, and when. */
interface Since {
  thing: Thing;
  finished: When;
  /** How many of the day's lots it is on. */
  lots: number;
}

/** What the floor of the day's lots is read from. */
export interface LotFloorSources {
  day: IsoDay;
  lots: StartLot[];
  record: ReplayedHistory;
  shapes: Map<string, LotShape>;
  /** The roll's use codes, without those of a building that was not there on the day (undo.ts). */
  codes: Map<string, string>;
  lotsThen: LotsThen;
  spreads: Spreads;
  /** A roll later than that of the lots. */
  laterRoll: RollRow[];
  standing: StoodByHand[];
}

/**
 * The low and high of floor that is carried back, over what is known of it: the 10th and 90th
 * centile, as of every source of a size, over shapes, demolitions and estimates together, each kind
 * by how many lots have it (range.ts). One range for all, so that none says which it is: it holds
 * nine in ten of the shapes and half of the estimates.
 */
export const CARRIED_BACK = { low: 0.6144, high: 1.802 };

/**
 * The finer use and the floor of each lot, and how many have the floor of a shape and an estimate.
 * A lot's floor is what is found of it (`foundFloor`), else the usual floor of such a lot
 * (`usualFloor`).
 *
 * All but the roll's have one mark and one range (`CARRIED_BACK`). Every lot in use has one of
 * them, and every vacant one with a year built: only later work takes a shape away, so that a lot
 * with none would be known for one that was built on. Of a lot the roll says nothing of, with no
 * use, or vacant with no year, neither a demolition nor a shape gives the floor, and none has any,
 * but for what is known by hand to have stood.
 */
export function startFloor(o: LotFloorSources): {
  lots: Pick<StartLot, 'lot' | 'floorUse' | 'floor'>[];
  byShape: number;
  estimated: number;
} {
  const { useOf, of } = foundFloor(o);
  const found = o.lots.map(of);
  const usual = usualFloor(sizedLots(o.lots, found, useOf), o.lots);
  const counts = { byShape: 0, estimated: 0 };
  const lots = o.lots.map((lot, i): Pick<StartLot, 'lot' | 'floorUse' | 'floor'> => {
    const use = useOf(lot);
    let floor: StartLot['floor'] = null;
    if (found[i]?.by === 'roll') {
      const size = { value: found[i].squareFeet, source: 'roll' as const, spreads: o.spreads };
      const span = spanBy({ ...size, class: use === 'housing' ? 'homes-only' : 'other' });
      floor = { value: span, from: lot.floorAreaSqft!.from };
    } else if (found[i]) {
      if (found[i].by === 'shape') counts.byShape += 1;
      floor = { value: carriedBack(found[i].squareFeet), from: 'carried-back' };
    } else if (!isUnread(lot)) {
      const squareFeet = usual(lot, groupOf(lot, use));
      if (squareFeet !== null) {
        counts.estimated += 1;
        floor = { value: carriedBack(squareFeet), from: 'carried-back' };
      }
    }
    const isEmpty = lot.use === null || (isVacant(lot) && floor === null);
    const floorUse = isEmpty || use === null ? null : { value: use, from: lot.use!.from };
    return { lot: lot.lot, floorUse, floor };
  });
  return { lots, ...counts };
}

/** Whole square feet, at least one, and at least one either way. */
function carriedBack(value: number): FloorSpan {
  const squareFeet = Math.max(1, Math.round(value));
  return {
    squareFeet,
    low: Math.min(Math.round(squareFeet / CARRIED_BACK.high), squareFeet - 1),
    high: Math.max(Math.round(squareFeet / CARRIED_BACK.low), squareFeet + 1)
  };
}

export interface FoundFloor {
  squareFeet: number;
  by: 'roll' | 'demolition' | 'shape' | 'hand';
}

/**
 * What is known of a lot's floor, null where nothing is: in this order,
 * - the roll's, above 0;
 * - what the demolitions finished on it since the day took down (`demolished`), and where anything
 *   was finished on it since the day, that alone;
 * - the shape of what stood there in 2023, when that is what stood on the day (`isOfTheDay`), or
 *   the floor stated by hand of what a shape reads wrong.
 */
export function foundFloor(o: LotFloorSources): {
  useOf: (lot: StartLot) => FloorUse | null;
  of: (lot: StartLot) => FoundFloor | null;
  /**
   * What demolitions took down, each shared evenly over its lots, so that no floor is there twice;
   * null when one of them has no size. One whose permit was filed after a building was finished
   * there since the day is of that building, and is passed over.
   */
  demolished: (lot: StartLot) => number | null;
  /** The floor of the shape, null where it may be of later work. */
  shape: (lot: StartLot) => number | null;
} {
  const since = new Map<string, Since[]>();
  for (const thing of o.record.projects.flatMap((p) => p.things)) {
    if (thing.kind !== 'building' && thing.kind !== 'demolition') continue;
    const finished = finishedSince(thing, o.day);
    if (finished === null) continue;
    const lots = new Set(thing.lots.flatMap(o.lotsThen));
    for (const lot of lots) {
      const held = since.get(lot) ?? [];
      held.push({ thing, finished, lots: lots.size });
      since.set(lot, held);
    }
  }
  const isOfTheDay = shapesOfTheDay(o);
  const statedByHand = new Map(o.standing.map((row) => [row.lot, row.squareFeet]));

  const useOf = (lot: StartLot): FloorUse | null => {
    const code = o.codes.get(lot.lot);
    if (code !== undefined) return useOfCode(code);
    // The homes that a demolition gives back are the lot's use (undo.ts). With no finer use, it
    // would be known for one whose house was taken down.
    return lot.use?.value === 'housing' ? 'housing' : null;
  };
  const demolished = (lot: StartLot): number | null => {
    const work = since.get(lot.lot) ?? [];
    const built = work.filter((w) => w.thing.kind === 'building');
    const sizes = work.flatMap(({ thing, finished, lots }): (number | null)[] => {
      if (thing.kind !== 'demolition' || thing.floor?.sameAs !== undefined) return [];
      const filed = eventOf(thing, 'permit-filed')?.when ?? finished;
      if (built.some((b) => b.finished < filed)) return [];
      const total = thing.floor?.total;
      if (!total) return [null];
      return [total.squareFeet / lots];
    });
    const known = sizes.filter((size) => size !== null);
    if (known.length === 0 || known.length < sizes.length) return null;
    return known.reduce((sum, size) => sum + size, 0);
  };
  const shape = (lot: StartLot): number | null =>
    !since.has(lot.lot) && isOfTheDay(lot) ? (o.shapes.get(lot.lot)?.squareFeet ?? null) : null;

  const of = (lot: StartLot): FoundFloor | null => {
    if (lot.floorAreaSqft && lot.floorAreaSqft.value > 0)
      return { squareFeet: lot.floorAreaSqft.value, by: 'roll' };
    const found = (squareFeet: number | null, by: FoundFloor['by']) =>
      squareFeet ? { squareFeet, by } : null;
    if (since.has(lot.lot)) return isUnread(lot) ? null : found(demolished(lot), 'demolition');
    const drawn = shape(lot);
    const stated = statedByHand.get(lot.lot);
    return stated === undefined || !drawn ? found(drawn, 'shape') : found(stated, 'hand');
  };
  return { useOf, of, demolished, shape };
}

export const isVacant = ({ use }: StartLot): boolean => use?.value === 'vacant-or-parking';
/** The roll says nothing of a building on the lot: no use, or vacant with no year built. */
export const isUnread = (lot: StartLot): boolean =>
  lot.use === null || (isVacant(lot) && lot.yearBuilt === null);
/** The use by which a lot is held to others: the finer one, but for a vacant lot. */
export const groupOf = (lot: StartLot, use: FloorUse | null): string =>
  isVacant(lot) || use === null ? (lot.use?.value ?? '') : use;

/** A lot with its floor, for what is usual. */
interface Sized {
  lot: StartLot;
  use: string;
  squareFeet: number;
}

/** The lots that the roll sizes, and of the vacant ones, of which it sizes 19, those with a shape. */
export function sizedLots(
  lots: StartLot[],
  found: (FoundFloor | null)[],
  useOf: (lot: StartLot) => FloorUse | null
): Sized[] {
  return lots.flatMap((lot, i) => {
    const by = found[i]?.by;
    const isRead = by === 'roll' || (by === 'shape' && isVacant(lot));
    if (!isRead || isUnread(lot)) return [];
    return [{ lot, use: groupOf(lot, useOf(lot)), squareFeet: found[i]!.squareFeet }];
  });
}

/** The fewest lots of a use and a count of stories that are asked by themselves. */
const FEWEST_ALIKE = 20;
/** How many lots, the nearest in ground, the middle is taken of. */
const NEAREST = 21;

/** The lots of one group with their ground, on a log scale, from the smallest. */
type ByGround = { ground: number; sized: Sized }[];

/** A lot that is asked, and how far it is on the map (`awayFrom`). */
interface Near {
  sized: Sized;
  away: number;
}

/** The middle one, or the upper of two; none of none. */
const middleOf = (values: number[]): number | undefined =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * The usual floor of a lot of a use: the middle floor per square foot of ground
 * (`middleByNearness`) of the 21 lots nearest in ground, by the ratio of the two, times its own
 * ground. They are of the same use and stories, or of the use alone where these are under 20. A lot
 * is never asked of itself. Null where there is no other lot of the use.
 *
 * Of a lot whose ground is not known, the middle ground of the `lots` of its block stands for it,
 * or of all of them. The floor of another lot, given as it is, would be seen to be there twice.
 */
export function usualFloor(
  sized: Sized[],
  lots: StartLot[]
): (lot: StartLot, use: string) => number | null {
  const byUse = Map.groupBy(sized, ({ use }) => use);
  const alikeOf = (use: string, lot: StartLot) => `${use}/${lot.stories?.value ?? ''}`;
  const byStories = Map.groupBy(sized, ({ use, lot }) => alikeOf(use, lot));
  const isSized = new Set(sized.map(({ lot }) => lot.lot));
  const areaOf = ({ lotAreaSqft }: StartLot): number => lotAreaSqft?.value ?? 0;
  const areasOf = (of: StartLot[]) => of.map(areaOf).filter((area) => area > 0);
  const blockOf = ({ lot }: StartLot) => lot.replace(/\d{3}[A-Z]?$/, '');
  const byBlock = Map.groupBy(lots, blockOf);
  const groundOf = (lot: StartLot): number | undefined =>
    areaOf(lot) || (middleOf(areasOf(byBlock.get(blockOf(lot)) ?? [])) ?? middleOf(areasOf(lots)));

  const byGround = new Map<Sized[], ByGround>();
  const sortedOf = (group: Sized[]): ByGround => {
    let sorted = byGround.get(group);
    if (!sorted) {
      sorted = group
        .filter(({ lot }) => areaOf(lot) > 0)
        .map((of) => ({ ground: Math.log(areaOf(of.lot)), sized: of }))
        .sort((a, b) => a.ground - b.ground);
      byGround.set(group, sorted);
    }
    return sorted;
  };
  return (lot, use) => {
    const ground = groundOf(lot);
    if (!ground) return null;
    const alike = byStories.get(alikeOf(use, lot)) ?? [];
    const others = alike.length - (isSized.has(lot.lot) ? 1 : 0);
    const group = sortedOf(others < FEWEST_ALIKE ? (byUse.get(use) ?? []) : alike);
    const each = middleByNearness(
      nearestIn(group, lot, ground).map(({ away, sized: { lot, squareFeet } }) => {
        return { value: squareFeet / areaOf(lot), away };
      })
    );
    return each === null ? null : each * ground;
  };
}

/**
 * The middle half of the values, as a mean of their logs, each by how near its lot is on the map.
 * The middle one alone would give the lots of one ground that stand side by side the same floor to
 * the foot, which no two buildings' shapes have. Null of none.
 */
function middleByNearness(values: { value: number; away: number }[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a.value - b.value);
  const left = Math.floor(sorted.length / 4);
  const half = sorted.slice(left, sorted.length - left);
  let [sum, weights] = [0, 0];
  for (const { value, away } of half) {
    const weight = 1 / (away + BESIDE);
    sum += Math.log(value) * weight;
    weights += weight;
  }
  return Math.exp(sum / weights);
}

/**
 * The 21 lots nearest in ground to a lot, itself left out. Of the lots as near as the last, for
 * hundreds are of 2,500 square feet, those nearest on the map: so lots of one ground are not all
 * given one floor.
 */
function nearestIn(sorted: ByGround, lot: StartLot, ground: number): Near[] {
  const at = Math.log(ground);
  let up = sorted.findIndex((of) => of.ground >= at);
  if (up === -1) up = sorted.length;
  let down = up - 1;
  const found: (Near & { apart: number })[] = [];
  let furthest = Infinity;
  for (;;) {
    const [below, above] = [sorted[down], sorted[up]];
    const isBelow = !!below && (!above || at - below.ground <= above.ground - at);
    const next = isBelow ? below : above;
    const apart = next ? Math.abs(next.ground - at) : Infinity;
    if (!next || apart > furthest) break;
    if (isBelow) down -= 1;
    else up += 1;
    const { sized } = next;
    if (sized.lot.lot === lot.lot) continue;
    found.push({ apart, away: awayFrom(lot, sized.lot), sized });
    if (found.length === NEAREST) furthest = apart;
  }
  const order = (a: Near & { apart: number }, b: Near & { apart: number }) =>
    a.apart - b.apart || a.away - b.away || cmp(a.sized.lot.lot, b.sized.lot.lot);
  return found.sort(order).slice(0, NEAREST);
}

/** Degrees of latitude: about 10 metres. */
const BESIDE = 0.0001;
/** Degrees of latitude: further than any two lots of the city are apart. */
const FAR = 1;

/** How far apart two lots are on the map, in degrees of latitude; far where one has no place. */
function awayFrom({ centre: a }: StartLot, { centre: b }: StartLot): number {
  if (!a || !b) return FAR;
  return Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]);
}

/**
 * Whether the shape of 2023 on a lot is of what stood there on the day. It is not said to be where:
 * - a building is authorised and has neither finished nor ended, for it may stand all the same;
 * - the later roll has a building of the day's year or after;
 * - a job that adds floor was finished since the day;
 * - the lots' own roll says nothing of a building there (`isUnread`), unless one was found by hand to
 *   have stood;
 * - it was found by hand not to have stood.
 */
function shapesOfTheDay(
  o: Pick<LotFloorSources, 'day' | 'record' | 'lotsThen' | 'laterRoll' | 'standing'>
): (lot: StartLot) => boolean {
  const lotsOf = (works: { lots: string[] }[]): string[] =>
    works.flatMap((work) => work.lots).flatMap(o.lotsThen);
  const things = o.record.projects.flatMap((p) => p.things);
  const changed = new Set([
    ...lotsOf(
      things.filter(
        (t) => t.kind === 'building' && eventOf(t, 'authorised') && !finishedOf(t) && !endingOf(t)
      )
    ),
    ...o.laterRoll
      .filter((row) => row.yearBuilt !== null && row.yearBuilt >= yearOf(o.day))
      .flatMap((row) => o.lotsThen(row.lot)),
    ...lotsOf((o.record.jobs ?? []).filter((job) => job.adds && finishedSince(job, o.day)))
  ]);
  const byHand = new Map(o.standing.map(({ lot, stood }) => [lot, stood]));
  return (lot) => {
    const stood = byHand.get(lot.lot);
    if (changed.has(lot.lot) || stood === false) return false;
    return !isUnread(lot) || stood === true;
  };
}

/** Whether any source, of whatever day, has a size of it; an estimate from its homes is none. */
export const hasSize = (sizes: (FloorSize | null | undefined)[]): boolean =>
  sizes.some((size) => size && !isEstimate(size));

/**
 * The floor of a building under way, or of a plan, when Planning or the words had stated it by the
 * day, with the range of the source itself: the record's may have been moved by a later one.
 */
export function floorKnownBy(
  floor: FloorIn | null | undefined,
  day: IsoDay,
  spreads: Spreads
): Sourced<StartFloor> | null {
  if (!floor || !isBy(day, floor.known)) return null;
  const sizes = Object.entries(floor.byUse);
  const isHomesAlone = floor.uses.every((use) => use === 'housing');
  const spans = sizes.flatMap(([use, size]) => {
    const source = (size.basis ?? size.source) as MeasuredSource;
    if (isEstimate(size) || !STATED.includes(source)) return [];
    const of = { value: size.squareFeet, source, spreads };
    return [[use, spanBy({ ...of, class: isHomesAlone ? 'homes-only' : 'other' })]];
  });
  if (spans.length === 0 || spans.length < sizes.length) return null;
  return { value: { uses: floor.uses, byUse: Object.fromEntries(spans) }, from: 'recorded' };
}

/** What the cases plan together: of each use, the latest of their figures dated by the day. */
export function planKnownBy(
  cases: Thing[],
  day: IsoDay,
  { plans, spreads }: Pick<DatedFloor, 'plans' | 'spreads'>
): Sourced<StartFloor> | null {
  const stated = cases.flatMap((c) => plans.get(c.id) ?? []).filter(({ when }) => isBy(day, when));
  return floorKnownBy(floorOfPlan(stated, spreads), day, spreads);
}

/**
 * The jobs filed by the day and neither finished nor ended by it, in the order of their ids, with
 * those given up since, of which the record counts none. Each is told by one rule, from what its
 * permits filed by the day say, for what the record made of a job came from how it ended: hence no
 * job here has the record's own sizes, moves and flags. One with no such permit judged to add
 * floor, change a use or make homes of a garage is not given. It is named after one of them.
 *
 * `underWay` are the projects under way, by the names they have in the start. `heldBack` counts the
 * jobs that have a size in the record and none here.
 */
export function jobsUnderWay(
  day: IsoDay,
  record: ReplayedHistory,
  o: { dated: Pick<DatedFloor, 'works' | 'spreads'>; lotsThen: LotsThen; underWay: Project[] }
): { jobs: JobUnderWay[]; heldBack: number } {
  const nameOfThing = new Map(o.underWay.flatMap((p) => p.things.map((t) => [t.id, p.id])));
  const nameOf = new Map(
    record.projects.flatMap(({ id, things }) => {
      const name = things.map((t) => nameOfThing.get(t.id)).find((held) => held !== undefined);
      return name === undefined ? [] : [[id, name] as const];
    })
  );
  const sized = new Set(
    (record.jobs ?? [])
      .filter((job) => hasSize([...Object.values(job.added), ...job.moved.map((m) => m.size)]))
      .map((job) => job.id)
  );

  let heldBack = 0;
  const jobs = o.dated.works.flatMap((work): JobUnderWay[] => {
    const filed = eventOf(work, 'permit-filed') ?? work.events[0];
    if (!filed || !isBy(day, filed.when)) return [];
    const events = eventsBy(work.events, day);
    if (finishedOf({ events }) || events.some((e) => OVER.includes(e.name))) return [];
    const permits = work.permits.filter((p) => isBy(day, p.filed));
    if (permits.every((p) => p.does.length === 0)) return [];
    const ids = permits.map((p) => p.id).sort(cmp);
    const does = new Set(permits.flatMap((p) => p.does));
    const uses = new Set(permits.flatMap((p) => p.uses));
    const job: StartJob = {
      id: ids.includes(work.id) ? work.id : ids[0],
      project: work.project === null ? null : (nameOf.get(work.project) ?? null),
      lots: [...new Set(permits.flatMap((p) => p.lots).flatMap(o.lotsThen))].sort(cmp),
      events,
      adds: does.has('adds'),
      changes: does.has('changes'),
      uses: FLOOR_USES.filter((use) => uses.has(use)),
      added: addedBy(permits, day, o.dated.spreads),
      moved: movedBy(permits, day, o.dated.spreads)
    };
    const hasFloor = Object.keys(job.added).length > 0 || job.moved.some((m) => m.size !== null);
    if (!hasFloor && sized.has(work.id)) heldBack += 1;
    return [{ job, floor: hasFloor ? 'recorded' : null }];
  });
  return { jobs: jobs.sort((a, b) => cmp(a.job.id, b.job.id)), heldBack };
}

const eventsBy = (events: DatedEvent[], day: IsoDay): DatedEvent[] =>
  events
    .filter((e) => isBy(day, e.when))
    .map((e) => ({ ...e, also: e.also.filter((other) => isBy(day, other)) }));

const wordsSpan = (squareFeet: number, spreads: Spreads): FloorSpan =>
  spanBy({ value: squareFeet, source: 'words', class: 'other', spreads });

/**
 * The floor that the permits' words had stated by the day to be added, by use. The figures of one
 * permit are parts of its work; of several permits, which may tell of the same floor, the most.
 * Floor of no said use is of the one use after the work, where there is one.
 */
function addedBy(permits: PermitTold[], day: IsoDay, spreads: Spreads): SpanByUse {
  const most = new Map<FloorUse, number>();
  for (const { does, uses, added } of permits) {
    if (!does.includes('adds')) continue;
    const stated = added.filter((figure) => figure.value > 0 && isBy(day, figure.when));
    const byUse = Map.groupBy(stated, ({ use }) =>
      use === 'unknown' && uses.length === 1 ? uses[0] : use
    );
    for (const [use, figures] of byUse) most.set(use, Math.max(most.get(use) ?? 0, sumOf(figures)));
  }
  return Object.fromEntries([...most].map(([use, sum]) => [use, wordsSpan(sum, spreads)]));
}

/** The moves that the permits' uses before and after tell, each once; 'unknown' for not one use. */
function movedBy(permits: PermitTold[], day: IsoDay, spreads: Spreads): StartJob['moved'] {
  const moves = new Map<string, { move: Pick<FloorMove, 'from' | 'to'>; squareFeet: number }>();
  const add = (move: Pick<FloorMove, 'from' | 'to'>, squareFeet: number): void => {
    const key = `${move.from}>${move.to}`;
    const held = moves.get(key)?.squareFeet ?? 0;
    moves.set(key, { move, squareFeet: Math.max(held, squareFeet) });
  };
  const onlyOne = (uses: FloorUse[]): FloorUse => (uses.length === 1 ? uses[0] : 'unknown');
  for (const { does, uses, before, converted } of permits) {
    if (does.includes('changes')) {
      const from = onlyOne(before.filter((use) => !uses.includes(use)));
      const to = onlyOne(uses.filter((use) => !before.includes(use)));
      add({ from, to }, sumOf(converted.filter((figure) => isBy(day, figure.when))));
    }
    if (does.includes('fromParking')) add({ from: 'parking', to: 'housing' }, 0);
  }
  return [...moves.values()].map(({ move, squareFeet }) => ({
    ...move,
    size: squareFeet > 0 ? wordsSpan(squareFeet, spreads) : null
  }));
}

const sumOf = (figures: PlanFigure[]): number => figures.reduce((sum, { value }) => sum + value, 0);
