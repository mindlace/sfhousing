/** The record with its projects moved between years; in the wrong order, an engine that fails. */

import { shiftYears, WINDOW, yearOf } from '../lib/days';
import {
  eventOf,
  type Engine,
  type EngineState,
  type IsoDay,
  type Project,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { yearsOf } from '../measures/ranges';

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

/** The year of the first building authorised, else of the first event; null with no event. */
export function yearDrawn(things: Thing[]): number | null {
  const authorised = things.flatMap((t) =>
    t.kind === 'building' ? (eventOf(t, 'authorised') ?? []) : []
  );
  const events = authorised.length > 0 ? authorised : things.flatMap((t) => t.events);
  return events.length > 0 ? Math.min(...events.map((e) => yearOf(e.when))) : null;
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
  const shift = (when: string) => shiftYears(when, years);
  const { seenUntil = until, ...rest } = thing;
  const watched = shift(seenUntil);
  return {
    ...rest,
    id: `${thing.id}@${tag}`,
    events: thing.events.map((e) => ({
      name: e.name,
      when: shift(e.when),
      also: e.also.map(shift)
    })),
    figures: thing.figures.map((f) => ({ ...f, when: f.when === null ? null : shift(f.when) })),
    ...(watched < until && { seenUntil: watched })
  };
}

/**
 * Projects by the year their first building was authorised, else of their first event, each moved
 * by whole years to every year that draws it: the year `sourceOf` gives for it. A project of no
 * year replayed stays where it is, being what was built or under way before the first day.
 */
export function movedYears(
  record: ReplayedHistory,
  sourceOf: (year: number) => number
): ReplayedHistory {
  const years = yearsOf({ ...WINDOW, blocks: 0 });
  const byYear = Map.groupBy(record.projects, (p) => yearDrawn(p.things));
  const replayed = new Set<number | null>(years);
  const stay = record.projects.filter((p) => !replayed.has(yearDrawn(p.things)));
  const moved = years.flatMap((year): Project[] => {
    const source = sourceOf(year);
    return (byYear.get(source) ?? []).map((project) => ({
      id: `${project.id}@${year}`,
      things: project.things.map((t) => movedThing(t, year - source, record.until, year))
    }));
  });
  return { ...record, projects: [...stay, ...moved] };
}

/** Each year replayed draws another, every one once, with little of the order kept. */
export function wrongOrder(year: number): number {
  return 2005 + ((10 * (year - 2005)) % 21);
}

export function shuffledYears(record: ReplayedHistory): Engine {
  // The record dates work begun only from about 2015, so a building moved from earlier years
  // would read as one where work never began.
  const moved = movedYears(record, wrongOrder);
  const history = { ...moved, cannotSay: [...moved.cannotSay, 'event:work-began'] };
  return {
    id: 'shuffled-years',
    sameEveryRun: true,
    run: madeByRun(({ shift, from, until }) => {
      if (shift === 0 && until === record.until) return history;
      const projects = history.projects.map((project) => ({
        ...project,
        things: project.things.map((t) => movedThing(t, shift, record.until, 'on'))
      }));
      return { ...history, from, until, projects };
    }),
    notes: {
      concessions: ['gives the record its own projects, the years in the wrong order'],
      setToMatchPace: [],
      eventsGiven: ['every event of the record, moved by whole years']
    }
  };
}
