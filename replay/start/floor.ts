import type { FloorUse } from '../../reference/lib/uses';
import type { LotShape, Spreads } from '../../reference/sizes/form';
import { amountFrom, rangeOfSum } from '../../reference/sizes/range';
import { lastDayOf } from '../lib/days';
import {
  eventOf,
  finishedOf,
  type DatedEvent,
  type EventName,
  type FloorIn,
  type FloorJob,
  type FloorSize,
  type FloorSpan,
  type From,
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
import { floorOfPlan, type DatedFloor, type PermitTold } from '../record/floor';
import { finishedSince } from './undo';

/**
 * Floor on the day: of each lot, of the buildings and jobs under way, and of the plans.
 *
 * A size is 'recorded' only when every figure it rests on is dated by the day; any other is
 * 'carried-back'. It is given with its low and high and with nothing of where it came from, since
 * the ids and days of its figures would tell of later. An estimate (record/estimates.ts) is not
 * given: nothing here could say that it is one.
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

/** The sizes that a source gives, by use. */
const spansOf = (byUse: FloorIn['byUse']): SpanByUse =>
  Object.fromEntries(
    Object.entries(byUse).flatMap(([use, size]) => (isEstimate(size) ? [] : [[use, spanOf(size)]]))
  );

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
 * - The shape of what stood there in 2023, when no building and no demolition was finished on it
 *   since the day, nor does the roll date its building later.
 */
export function startFloor(o: {
  day: IsoDay;
  lots: StartLot[];
  record: ReplayedHistory;
  shapes: Map<string, LotShape>;
  codes: Map<string, string>;
  lotsThen: LotsThen;
  spreads: Spreads;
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

  const ofRoll = ({ value, from }: Sourced<number>, use: FloorUse | null): Sourced<FloorSpan> => {
    const size = amountFrom({
      ...{ value, source: 'roll', from: [], spreads: o.spreads },
      class: use === 'housing' ? 'homes-only' : 'other'
    });
    return { value: spanOf(size), from };
  };
  const takenDown = (work: Since[]): Sourced<FloorSpan> | null => {
    const built = work.filter((w) => w.thing.kind === 'building');
    const sizes = work.flatMap(({ thing, finished, lots }): (FloorSize | null)[] => {
      if (thing.kind !== 'demolition' || thing.floor?.sameAs !== undefined) return [];
      const filed = eventOf(thing, 'permit-filed')?.when ?? finished;
      if (built.some((b) => b.finished < filed)) return [];
      const total = thing.floor?.total;
      if (!total) return [null];
      const share = (squareFeet: number) => squareFeet / lots;
      const [squareFeet, low, high] = [total.squareFeet, total.low, total.high].map(share);
      return [{ ...total, squareFeet, low, high }];
    });
    const known = sizes.filter((size) => size !== null);
    if (known.length === 0 || known.length < sizes.length) return null;
    const { value, low, high } = rangeOfSum(known, o.spreads);
    return { value: { squareFeet: value, low, high }, from: 'carried-back' };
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
      const shape = isLater ? undefined : o.shapes.get(lot.lot);
      floor = shape ? { value: spanOf(shape), from: 'carried-back' } : null;
      if (shape) byShape += 1;
    }
    // A shape on a vacant lot that was built on since is not read, nor said to be there.
    const isEmpty = lot.use === null || (lot.use.value === 'vacant-or-parking' && floor === null);
    const floorUse = isEmpty || use === null ? null : { value: use, from: lot.use!.from };
    return { lot: lot.lot, floorUse, floor };
  });
  return { lots, byShape };
}

/** The floor of a building under way, or of a plan, as known by the day; null with no size. */
export function floorKnownBy(
  floor: FloorIn | null | undefined,
  day: IsoDay
): Sourced<StartFloor> | null {
  if (!floor) return null;
  const byUse = spansOf(floor.byUse);
  if (Object.keys(byUse).length === 0) return null;
  const from: From = isBy(day, floor.known) ? 'recorded' : 'carried-back';
  return { value: { uses: floor.uses, byUse }, from };
}

/** What the cases plan together: of each use, the latest of their figures dated by the day. */
export function planKnownBy(
  cases: Thing[],
  day: IsoDay,
  { plans, spreads }: Pick<DatedFloor, 'plans' | 'spreads'>
): Sourced<StartFloor> | null {
  const stated = cases.flatMap((c) => plans.get(c.id) ?? []).filter(({ when }) => isBy(day, when));
  return floorKnownBy(floorOfPlan(stated, spreads), day);
}

/**
 * The jobs filed by the day and neither finished nor ended by it, in the order of their ids. Where
 * a permit of the job was filed later, only what the others tell is given, and it is named after
 * one of them. `underWay` are the projects under way, by the names they have in the start.
 */
export function jobsUnderWay(
  day: IsoDay,
  record: ReplayedHistory,
  o: {
    dated: Pick<DatedFloor, 'permits' | 'figureDays'>;
    lotsThen: LotsThen;
    underWay: Project[];
  }
): JobUnderWay[] {
  const nameOfThing = new Map(o.underWay.flatMap((p) => p.things.map((t) => [t.id, p.id])));
  const nameOf = new Map(
    record.projects.flatMap(({ id, things }) => {
      const name = things.map((t) => nameOfThing.get(t.id)).find((held) => held !== undefined);
      return name === undefined ? [] : [[id, name] as const];
    })
  );
  const isKnown = (size: FloorSize): boolean =>
    size.from.length > 0 && size.from.every((id) => isBy(day, o.dated.figureDays.get(id)));

  return (record.jobs ?? [])
    .flatMap((job): JobUnderWay[] => {
      const events = eventsBy(job.events, day);
      const filed = eventOf(job, 'permit-filed') ?? job.events[0];
      if (!isBy(day, filed.when)) return [];
      if (finishedOf({ events }) || events.some((e) => OVER.includes(e.name))) return [];
      const permits = o.dated.permits.get(job.id) ?? [];
      const told = toldBy(
        job,
        permits,
        permits.filter((p) => isBy(day, p.filed))
      );
      const sizes = [...Object.values(told.added), ...told.moved.flatMap((m) => m.size ?? [])];
      const given = sizes.filter((size) => !isEstimate(size));
      const known: StartJob = {
        ...{ ...told, events },
        project: job.project === null ? null : (nameOf.get(job.project) ?? null),
        lots: [...new Set(told.lots.flatMap(o.lotsThen))].sort(cmp),
        added: spansOf(told.added),
        moved: told.moved.map(({ from, to, size }) => ({
          ...{ from, to },
          size: size && !isEstimate(size) ? spanOf(size) : null
        }))
      };
      const floor = given.length === 0 ? null : given.every(isKnown) ? 'recorded' : 'carried-back';
      return [{ job: known, floor }];
    })
    .sort((a, b) => cmp(a.job.id, b.job.id));
}

const eventsBy = (events: DatedEvent[], day: IsoDay): DatedEvent[] =>
  events
    .filter((e) => isBy(day, e.when))
    .map((e) => ({ ...e, also: e.also.filter((other) => isBy(day, other)) }));

type Told = Pick<FloorJob, 'id' | 'lots' | 'uses' | 'adds' | 'changes' | 'added' | 'moved'>;

/** The job by those of its permits that were `filed` by the day: all of it when each was. */
function toldBy(job: FloorJob, permits: PermitTold[], filed: PermitTold[]): Told {
  if (filed.length === permits.length) {
    const { id, lots, uses, adds, changes, added, moved } = job;
    return { id, lots, uses, adds, changes, added, moved };
  }
  const ids = filed.map((p) => p.id).sort(cmp);
  const does = new Set(filed.flatMap((p) => p.does));
  const uses = new Set(filed.flatMap((p) => p.uses));
  return {
    id: ids.includes(job.id) ? job.id : ids[0],
    lots: filed.flatMap((p) => p.lots),
    uses: job.uses.filter((use) => uses.has(use)),
    adds: does.has('adds'),
    changes: does.has('changes'),
    added: does.has('adds') ? job.added : {},
    moved: job.moved.filter(({ from, to }) =>
      does.has(from === 'parking' && to === 'housing' ? 'fromParking' : 'changes')
    )
  };
}
