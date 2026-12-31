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

/**
 * The finer use and the floor of each lot, and how many have the floor of a shape. `codes` leaves
 * out a lot whose building was not there on the day (undo.ts). A lot's floor is, in this order:
 * - The roll's, above 0.
 * - What the demolitions finished on it since the day took down, each shared evenly over its lots,
 *   so that no floor is there twice; nothing when one of them has no size. One whose permit was
 *   filed after a building was finished there since the day is of that building, and is passed over.
 * - The shape of what stood there in 2023, when that is what stood on the day (`isOfTheDay`), or
 *   the floor stated by hand of what a shape reads wrong.
 *
 * The last two have one range, that of a shape, so that neither says which it is.
 */
export function startFloor(o: {
  day: IsoDay;
  lots: StartLot[];
  record: ReplayedHistory;
  shapes: Map<string, LotShape>;
  codes: Map<string, string>;
  lotsThen: LotsThen;
  spreads: Spreads;
  /** The roll that the lots are read from, and a later one. */
  roll: RollRow[];
  laterRoll: RollRow[];
  standing: StoodByHand[];
}): { lots: Pick<StartLot, 'lot' | 'floorUse' | 'floor'>[]; byShape: number } {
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

  const ofRoll = ({ value, from }: Sourced<number>, use: FloorUse | null): Sourced<FloorSpan> => {
    const isHomes = use === 'housing';
    const size = { value, source: 'roll' as const, spreads: o.spreads };
    return { value: spanBy({ ...size, class: isHomes ? 'homes-only' : 'other' }), from };
  };
  const carriedBack = (squareFeet: number): Sourced<FloorSpan> => ({
    value: spanBy({
      ...{ value: Math.round(squareFeet), source: 'roll', class: 'other' },
      ...{ spreads: o.spreads, by: o.spreads.shape.other }
    }),
    from: 'carried-back'
  });
  const takenDown = (work: Since[]): Sourced<FloorSpan> | null => {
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
    return carriedBack(known.reduce((sum, size) => sum + size, 0));
  };

  let byShape = 0;
  const lots = o.lots.map((lot): Pick<StartLot, 'lot' | 'floorUse' | 'floor'> => {
    const code = o.codes.get(lot.lot);
    const use = code === undefined ? null : useOfCode(code);
    const work = since.get(lot.lot) ?? [];
    let floor: Sourced<FloorSpan> | null;
    if (lot.floorAreaSqft && lot.floorAreaSqft.value > 0) floor = ofRoll(lot.floorAreaSqft, use);
    else if (work.length > 0) floor = takenDown(work);
    else {
      const isLater = lot.onRoll && lot.use === null;
      const shape = isLater || !isOfTheDay(lot) ? undefined : o.shapes.get(lot.lot);
      const stated = statedByHand.get(lot.lot);
      const squareFeet = stated === undefined ? shape?.squareFeet : stated;
      floor = shape && squareFeet ? carriedBack(squareFeet) : null;
      if (floor && stated === undefined) byShape += 1;
    }
    // A shape on a vacant lot that was built on since is not read, nor said to be there.
    const isEmpty = lot.use === null || (lot.use.value === 'vacant-or-parking' && floor === null);
    const floorUse = isEmpty || use === null ? null : { value: use, from: lot.use!.from };
    return { lot: lot.lot, floorUse, floor };
  });
  return { lots, byShape };
}

/**
 * Whether the shape of 2023 on a lot is of what stood there on the day. It is not said to be where:
 * - a building is authorised and has neither finished nor ended, for it may stand all the same;
 * - the later roll has a building of the day's year or after;
 * - a job that adds floor was finished since the day;
 * - the lots' own roll calls the lot vacant with no year built, or does not hold it: it says
 *   nothing of a building there, unless one was found by hand to have stood;
 * - it was found by hand not to have stood.
 */
function shapesOfTheDay(
  o: Pick<Parameters<typeof startFloor>[0], 'day' | 'record' | 'lotsThen' | 'roll'> &
    Pick<Parameters<typeof startFloor>[0], 'laterRoll' | 'standing'>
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
  const unread = new Set(
    o.roll
      .filter((row) => row.use === 'vacant-or-parking' && row.yearBuilt === null)
      .map((row) => row.lot)
  );
  const byHand = new Map(o.standing.map(({ lot, stood }) => [lot, stood]));
  return ({ lot, onRoll }) => {
    const stood = byHand.get(lot);
    if (changed.has(lot) || stood === false) return false;
    return (onRoll && !unread.has(lot)) || stood === true;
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
