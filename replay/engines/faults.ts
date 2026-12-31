/** Engines that are the record with one thing wrong in its work space: the score must tell each. */

import { WORK_USES, type FloorUse } from '../../reference/lib/uses';
import { yearOf } from '../lib/days';
import {
  endingOf,
  eventOf,
  type FloorIn,
  type FloorJob,
  type FloorSize,
  type ReplayedHistory,
  type Thing
} from '../lib/form';
import { isWithoutHomes } from '../measures/work/counted';
import type { ListedEngine } from './listed';

/** An engine that gives this history, the record's own but for what `fault` says. */
const faulty = (id: string, history: ReplayedHistory, fault: string): ListedEngine => ({
  id,
  sameEveryRun: true,
  ownYearsOnly: true,
  reads: { start: 'nothing', market: null },
  run: () => history,
  notes: {
    concessions: [`gives back the record it is scored against, but for one fault: ${fault}`],
    setToMatchPace: [],
    eventsGiven: ['every event of the record that the fault leaves']
  }
});

const withThings = (record: ReplayedHistory, change: (thing: Thing) => Thing): ReplayedHistory => ({
  ...record,
  projects: record.projects.map((p) => ({ ...p, things: p.things.map(change) }))
});

/** What the floor of a use is given as: offices get that of shops, and so on round. */
const GIVEN_AS: Partial<Record<FloorUse | 'parking', FloorUse>> = {
  retail: 'office',
  industrial: 'retail',
  office: 'industrial'
};
const givenAs = <T extends FloorUse | 'parking'>(use: T): T => (GIVEN_AS[use] as T) ?? use;

/** The same sizes, each under the use it is given as. */
const exchanged = (byUse: FloorIn['byUse']): FloorIn['byUse'] =>
  Object.fromEntries(Object.entries(byUse).map(([use, size]) => [givenAs(use as FloorUse), size]));

const exchangedJob = (job: FloorJob): FloorJob => ({
  ...job,
  uses: job.uses.map(givenAs),
  added: exchanged(job.added),
  moved: job.moved.map((m) => ({ ...m, from: givenAs(m.from), to: givenAs(m.to) }))
});

/** Offices as shops, shops as industrial and industrial as offices, everywhere. */
export function usesExchanged(record: ReplayedHistory): ListedEngine {
  const history = withThings(record, (thing) => {
    const { floor } = thing;
    if (!floor) return thing;
    const { uses, byUse } = floor;
    return { ...thing, floor: { ...floor, uses: uses.map(givenAs), byUse: exchanged(byUse) } };
  });
  const jobs = record.jobs?.map(exchangedJob);
  return faulty(
    'uses-exchanged',
    { ...history, ...(jobs && { jobs }) },
    'offices, shops and industrial space have the floor of one another'
  );
}

/** The work space of a building, of the uses that have a size. */
const workSpaceOf = ({ floor }: Thing): number =>
  WORK_USES.reduce((sum, use) => sum + (floor?.byUse[use]?.squareFeet ?? 0), 0);

const authorisedIn = (thing: Thing): number | null => {
  const event = thing.kind === 'building' ? eventOf(thing, 'authorised') : null;
  return event && yearOf(event.when);
};

const scaled = (size: FloorSize, by: number): FloorSize => ({
  ...size,
  squareFeet: size.squareFeet * by,
  low: size.low * by,
  high: size.high * by
});

/** The floor with its work space grown or shrunk to `to` square feet, and its total with it. */
function withWorkSpace(floor: FloorIn, own: number, to: number): FloorIn {
  const byUse = { ...floor.byUse };
  for (const use of WORK_USES) if (byUse[use]) byUse[use] = scaled(byUse[use], to / own);
  if (!floor.total?.squareFeet) return { ...floor, byUse };
  // The sizes of the uses may come to more than a total from another source.
  const { squareFeet } = floor.total;
  const total = scaled(floor.total, (Math.max(0, squareFeet - own) + to) / squareFeet);
  return { ...floor, byUse, total };
}

/**
 * Each building that holds work space has the mean of those authorised in its year. A year's square
 * feet stay as they are, and so do a building's uses and their shares of its work space. One with
 * no size keeps none.
 */
export function evenFloors(record: ReplayedHistory): ListedEngine {
  const byYear = new Map<number, { sum: number; count: number }>();
  for (const thing of record.projects.flatMap((p) => p.things)) {
    const year = authorisedIn(thing);
    const own = workSpaceOf(thing);
    if (year === null || own === 0) continue;
    const { sum, count } = byYear.get(year) ?? { sum: 0, count: 0 };
    byYear.set(year, { sum: sum + own, count: count + 1 });
  }
  const history = withThings(record, (thing) => {
    const year = authorisedIn(thing);
    const own = workSpaceOf(thing);
    if (year === null || own === 0) return thing;
    const { sum, count } = byYear.get(year)!;
    return { ...thing, floor: withWorkSpace(thing.floor!, own, sum / count) };
  });
  return faulty('even-floors', history, 'the buildings of a year all have the same work space');
}

/**
 * No building without homes ends and no approval is given back. What the record has as given up
 * stands open for as long as it was watched; nothing is finished that the record does not finish.
 */
export function allFinished(record: ReplayedHistory): ListedEngine {
  const history = withThings(record, (thing) =>
    thing.kind === 'building' && isWithoutHomes(thing) && endingOf(thing)
      ? {
          ...thing,
          events: thing.events.filter(({ name }) => name !== 'ended' && name !== 'withdrawn')
        }
      : thing
  );
  const officeApprovals = record.officeApprovals?.map((approval) => ({
    ...approval,
    givenBack: null,
    becameHomes: false
  }));
  return faulty(
    'all-finished',
    { ...history, ...(officeApprovals && { officeApprovals }) },
    'no building without homes ends, and no approval of offices is given back'
  );
}
