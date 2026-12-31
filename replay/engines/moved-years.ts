/** The record with its projects moved between years; in the wrong order, an engine that fails. */

import { shiftYears, WINDOW, yearOf } from '../lib/days';
import {
  cut,
  eventOf,
  type DatedEvent,
  type Engine,
  type EngineState,
  type FloorJob,
  type IsoDay,
  type OfficeApproval,
  type Project,
  type ReplayedHistory,
  type Thing,
  type When
} from '../lib/form';
import { yearsOf } from '../measures/ranges';
import type { ListedEngine } from './listed';

/**
 * The years a run of `months` from a start covers, whole years counted from the start's day, and
 * how many years they are on from the record's.
 */
export function runYears({ day }: EngineState, months: number) {
  const first = yearOf(day);
  const years = Array.from({ length: months / 12 }, (_, i) => first + i);
  return {
    years,
    shift: first - yearOf(WINDOW.from),
    from: day,
    until: `${first + years.length - 1}-12-31`
  };
}

/**
 * The history of a run: from its start's day, and with no event and no watched day after its end.
 * Figures and `also` days of what is kept may be dated later (`cut`). `history` runs on as far as
 * what it was moved from was watched, and is left whole when the run goes as far.
 */
export function endedWith(
  history: ReplayedHistory,
  { from, until }: ReturnType<typeof runYears>
): ReplayedHistory {
  if (until >= history.until) return { ...history, from, until };
  const held = cut({ ...history, from }, until);
  const watched = <T extends { seenUntil?: IsoDay }>(item: T): T => {
    const { seenUntil, ...rest } = item;
    return seenUntil === undefined || seenUntil < until ? item : (rest as T);
  };
  const { projects, officeApprovals } = held;
  return {
    ...held,
    projects: projects.map((p) => ({ ...p, things: p.things.map(watched) })),
    ...(officeApprovals && { officeApprovals: officeApprovals.map(watched) })
  };
}

/** `make`'s history for each stretch of years a run is asked over, made once. */
export function madeByRun(
  make: (run: ReturnType<typeof runYears>) => ReplayedHistory
): Engine['run'] {
  const made = new Map<string, ReplayedHistory>();
  return (start, _market, months) => {
    const run = runYears(start, months);
    const key = `${run.from} ${run.until}`;
    if (!made.has(key)) made.set(key, make(run));
    return made.get(key)!;
  };
}

/** The year of the first of the events; null with none. */
const firstYear = (events: DatedEvent[]): number | null =>
  events.length > 0 ? Math.min(...events.map((e) => yearOf(e.when))) : null;

/** The year of the first building authorised, else of the first event; null with no event. */
export function yearDrawn(things: Thing[]): number | null {
  const authorised = things.flatMap((t) =>
    t.kind === 'building' ? (eventOf(t, 'authorised') ?? []) : []
  );
  return firstYear(authorised.length > 0 ? authorised : things.flatMap((t) => t.events));
}

/** The year a job was authorised, else that of its first event; null with no event. */
function jobYear(job: FloorJob): number | null {
  const authorised = eventOf(job, 'authorised');
  return firstYear(authorised ? [authorised] : job.events);
}

type Redate = (when: When) => When;

const redatedEvent = ({ name, when, also }: DatedEvent, by: Redate): DatedEvent => ({
  name,
  when: by(when),
  also: also.map(by)
});

/** A copy of the thing with every day and year on it as `when` gives it. */
export function redated(thing: Thing, when: Redate): Thing {
  const { floor } = thing;
  return {
    ...thing,
    events: thing.events.map((e) => redatedEvent(e, when)),
    figures: thing.figures.map((f) => ({ ...f, when: f.when === null ? null : when(f.when) })),
    ...(floor?.known && { floor: { ...floor, known: when(floor.known) } }),
    ...(thing.seenUntil !== undefined && { seenUntil: when(thing.seenUntil) })
  };
}

/**
 * A copy of the thing with all that is dated on it `years` later, under an id of its own, ending in
 * `tag`. Its watch ends as many years from where it did: `until`, when it has no earlier end.
 */
export function movedThing(
  thing: Thing,
  years: number,
  until: IsoDay,
  tag: string | number
): Thing {
  const shift = (when: When) => shiftYears(when, years);
  const { seenUntil = until, ...rest } = thing;
  const watched = shift(seenUntil);
  const moved = redated(rest, shift);
  const { floor } = moved;
  return {
    ...moved,
    id: `${thing.id}@${tag}`,
    ...(floor?.sameAs !== undefined && { floor: { ...floor, sameAs: `${floor.sameAs}@${tag}` } }),
    ...(watched < until && { seenUntil: watched })
  };
}

/** A copy of the job with all its days `years` later, under an id of its own. */
function movedJob(job: FloorJob, years: number, tag: string | number): FloorJob {
  const shift = (when: When) => shiftYears(when, years);
  return {
    ...job,
    id: `${job.id}@${tag}`,
    events: job.events.map((e) => redatedEvent(e, shift))
  };
}

/**
 * A copy of the approval with all its days `years` later, under an id of its own. Its watch ends as
 * a moved thing's does.
 */
function movedApproval(
  approval: OfficeApproval,
  years: number,
  until: IsoDay,
  tag: string | number
): OfficeApproval {
  const shift = (when: When | null) => when && shiftYears(when, years);
  const { seenUntil = until, ...rest } = approval;
  const { when, built, builtLast, givenBack } = rest;
  const watched = shiftYears(seenUntil, years);
  return {
    ...rest,
    id: `${approval.id}@${tag}`,
    when: redatedEvent(when, (w) => shiftYears(w, years)),
    built: shift(built),
    ...(builtLast !== undefined && { builtLast: shift(builtLast) }),
    givenBack: shift(givenBack),
    ...(watched < until && { seenUntil: watched })
  };
}

/**
 * Projects by the year their first building was authorised, else of their first event, each moved
 * by whole years to every year that draws it: the year `sourceOf` gives for it. A project of no
 * year replayed stays where it is, being what was built or under way before the first day.
 *
 * A project's jobs go with it. A job of no project held goes by the year it was authorised, else
 * of its first event, and an office approval always by its own year. The permits the record is
 * unsure of are left out.
 */
export function movedYears(
  record: ReplayedHistory,
  sourceOf: (year: number) => number
): ReplayedHistory {
  const drawn = yearsOf({ ...WINDOW, blocks: 0 }).map((year) => ({ year, source: sourceOf(year) }));
  const replayed = new Set<number | null>(drawn.map(({ year }) => year));
  /** What stays, then the copies that `move` makes, by the year moved to. */
  function moved<T>(
    items: T[],
    yearFor: (item: T) => number | null,
    move: (item: T, years: number, to: number) => T
  ): T[] {
    const byYear = Map.groupBy(items, yearFor);
    return [
      ...items.filter((item) => !replayed.has(yearFor(item))),
      ...drawn.flatMap(({ year, source }) =>
        (byYear.get(source) ?? []).map((item) => move(item, year - source, year))
      )
    ];
  }
  const inProject = <T extends { project: string | null }>(item: T, year: number): T => ({
    ...item,
    project: item.project && `${item.project}@${year}`
  });

  const { projects, jobs, officeApprovals, unsure: _unsure, ...rest } = record;
  const projectYears = new Map(jobs ? projects.map((p) => [p.id, yearDrawn(p.things)]) : []);
  const yearOfJob = (job: FloorJob): number | null => {
    const year = job.project === null ? undefined : projectYears.get(job.project);
    return year === undefined ? jobYear(job) : year;
  };
  return {
    ...rest,
    projects: moved(
      projects,
      (p) => yearDrawn(p.things),
      ({ id, things }, years, to): Project => ({
        id: `${id}@${to}`,
        things: things.map((t) => movedThing(t, years, record.until, to))
      })
    ),
    ...(jobs && {
      jobs: moved(jobs, yearOfJob, (job, years, to) => inProject(movedJob(job, years, to), to))
    }),
    ...(officeApprovals && {
      officeApprovals: moved(
        officeApprovals,
        ({ when }) => yearOf(when.when),
        (approval, years, to) => inProject(movedApproval(approval, years, record.until, to), to)
      )
    })
  };
}

/** Each year replayed draws another, every one once, with little of the order kept. */
export function wrongOrder(year: number): number {
  return 2005 + ((10 * (year - 2005)) % 21);
}

export function shuffledYears(record: ReplayedHistory): ListedEngine {
  // The record dates work begun only from about 2015, so a building moved from earlier years
  // would read as one where work never began.
  const moved = movedYears(record, wrongOrder);
  const history: ReplayedHistory = {
    ...moved,
    cannotSay: [...moved.cannotSay, 'event:work-began']
  };
  return {
    id: 'shuffled-years',
    sameEveryRun: true,
    reads: { start: 'day', market: null },
    run: madeByRun((run) => {
      const { shift, until } = run;
      if (shift === 0 && until === record.until) return history;
      const { jobs, officeApprovals } = history;
      const projects = history.projects.map((project) => ({
        ...project,
        things: project.things.map((t) => movedThing(t, shift, record.until, 'on'))
      }));
      const later = {
        ...history,
        projects,
        ...(jobs && { jobs: jobs.map((j) => movedJob(j, shift, 'on')) }),
        ...(officeApprovals && {
          officeApprovals: officeApprovals.map((a) => movedApproval(a, shift, record.until, 'on'))
        })
      };
      return endedWith(later, run);
    }),
    notes: {
      concessions: ['gives the record its own projects, the years in the wrong order'],
      setToMatchPace: [],
      eventsGiven: ['every event of the record, moved by whole years']
    }
  };
}
