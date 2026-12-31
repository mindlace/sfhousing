/** A city of independent buildings, with the record's average number and sizes. */

import { WINDOW } from '../lib/days';
import type { CannotSay, ReplayedHistory, Thing } from '../lib/form';
import { pick, poisson, seeded } from '../lib/random';
import { yearsOf } from '../measures/ranges';
import type { ListedEngine } from './listed';
import { endedWith, movedThing, runYears, yearDrawn } from './moved-years';

/** What a history of buildings drawn one by one does not hold. */
const LEFT_OUT: CannotSay[] = [
  // The record dates work begun only from about 2015, so a building moved from earlier years
  // would read as one where work never began.
  'event:work-began',
  'kind:alteration',
  'kind:demolition',
  'kind:planning-case',
  'projects',
  'floor-jobs',
  'office-approvals'
];

const alone = (thing: Thing) => ({ id: thing.id, things: [thing] });

/**
 * Draws a Poisson number of buildings each year around the record's mean, and gives each the whole
 * life of a building drawn from the record, moved to that year. The years are those from the
 * start's day. A building of no year replayed stays where it is, counted from the start: as many
 * years before it as it is before 2005.
 */
export function independent(record: ReplayedHistory): ListedEngine {
  const years = yearsOf({ ...WINDOW, blocks: 0 });
  const replayed = new Set(years);
  const stay: Thing[] = [];
  const pool: { thing: Thing; year: number }[] = [];
  for (const project of record.projects)
    for (const thing of project.things) {
      if (thing.kind !== 'building') continue;
      const year = yearDrawn([thing]);
      if (year !== null && replayed.has(year)) pool.push({ thing, year });
      else stay.push(thing);
    }
  const cannotSay = [...record.cannotSay, ...LEFT_OUT];
  return {
    id: 'independent',
    reads: { start: 'day', market: null },
    run(start, _market, months, seed) {
      const run = runYears(start, months);
      const draw = seeded(seed);
      const projects = stay.map((thing) =>
        alone(run.shift === 0 ? thing : movedThing(thing, run.shift, record.until, 'stays'))
      );
      let drawn = 0;
      for (const year of run.years)
        for (let left = poisson(pool.length / years.length, draw); left > 0; left -= 1) {
          const from = pick(pool, draw);
          drawn += 1;
          projects.push(alone(movedThing(from.thing, year - from.year, record.until, drawn)));
        }
      return endedWith({ from: record.from, until: record.until, projects, cannotSay }, run);
    },
    notes: {
      concessions: [
        'draws its buildings from the record it is scored against',
        'a building drawn again stands on the same lot, so copies pile up on a lot and its block'
      ],
      setToMatchPace: ['the mean number of buildings a year'],
      eventsGiven: ['the events of each building drawn, moved by whole years']
    }
  };
}
