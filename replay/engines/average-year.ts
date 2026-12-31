/** Every year the same: the record's mean number of buildings, each of the mean size. */

import { WINDOW, yearOf } from '../lib/days';
import type { CannotSay, EventName, Project, ReplayedHistory } from '../lib/form';
import { stepItems, type Step } from '../measures/pace';
import { yearsOf } from '../measures/ranges';
import type { ListedEngine } from './listed';
import { madeByRun } from './moved-years';

/** The steps of a new building that the record dates, and the first year it does. */
const STEPS: { step: Step; event: EventName; since?: number }[] = [
  { step: 'filed', event: 'permit-filed' },
  { step: 'authorised', event: 'authorised' },
  { step: 'work-began', event: 'work-began', since: 2015 },
  { step: 'completed', event: 'completed' }
];

/**
 * What a history of average years does not hold. Each building has one step only, so nothing is
 * said of what becomes of one.
 */
const LEFT_OUT: CannotSay[] = [
  'kind:alteration',
  'kind:demolition',
  'kind:planning-case',
  'projects',
  'building-lives',
  'buildings-without-homes',
  'stories',
  'lots',
  'site:combined',
  'site:earlier-use',
  'site:lot-area',
  'floor-area',
  'floor-jobs',
  'office-approvals'
];

/**
 * For each step a year holds the record's mean number of buildings with homes that took it, and
 * their mean homes, the homes shared out as evenly as whole numbers allow. Every building is dated
 * the middle of its year. Nothing is drawn. The means are the record's; the years that hold them
 * are those from the start's day.
 */
export function averageYear(record: ReplayedHistory): ListedEngine {
  const years = yearsOf({ ...WINDOW, blocks: 0 });
  const things = record.projects.flatMap((p) => p.things);
  const projectsOf = (run: number[], shift: number) =>
    STEPS.flatMap(({ step, event, since = 0 }): Project[] => {
      const held = years.filter((year) => year >= since);
      const within = new Set(held);
      const items = stepItems(things, step).homes.filter((i) => within.has(yearOf(i.event.when)));
      const count = Math.round(items.length / held.length);
      if (count === 0) return [];
      const total = Math.round(items.reduce((sum, i) => sum + i.amount, 0) / held.length);
      return run
        .filter((year) => year - shift >= since)
        .flatMap((year) =>
          Array.from({ length: count }, (_, i): Project => {
            const id = `${step}-${year}-${i}`;
            const homes = Math.floor(total / count) + (i < total % count ? 1 : 0);
            const when = `${year}-07-01`;
            return {
              id,
              things: [
                {
                  id,
                  kind: 'building',
                  lots: [],
                  site: null,
                  events: [{ name: event, when, also: [] }],
                  figures: [{ name: 'homes', value: homes, when }]
                }
              ]
            };
          })
        );
    });
  const cannotSay = [...record.cannotSay, ...LEFT_OUT];
  return {
    id: 'average-year',
    sameEveryRun: true,
    reads: { start: 'day', market: null },
    run: madeByRun((run) => ({
      from: run.from,
      until: run.until,
      projects: projectsOf(run.years, run.shift),
      cannotSay
    })),
    notes: {
      concessions: ["is given the record's own means"],
      setToMatchPace: ['the mean number and size of buildings a year, at each step'],
      eventsGiven: []
    }
  };
}
