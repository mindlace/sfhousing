/** Jobs, office approvals and a small record of floor for tests. */

import { FLOOR_USES, type FloorUse } from '../../reference/lib/uses';
import { exactly, floorOf } from '../lib/floor';
import type {
  EarlierUse,
  FloorJob,
  OfficeApproval,
  Project,
  ReplayedHistory,
  Thing,
  ThingKind
} from '../lib/form';
import { building, eventAt, eventsAt, type Days, type NamedEvents } from './make';

let made = 0;

/**
 * A job for a test; it adds floor when `added` holds any, and changes a use when `moved` has a move
 * that is no garage made into homes.
 */
export function job(o: Partial<Omit<FloorJob, 'events'>> & { events: NamedEvents }): FloorJob {
  const { events, added = {}, moved = [], ...rest } = o;
  made += 1;
  return {
    id: `permit:job-${made}`,
    project: null,
    lots: [],
    adds: Object.keys(added).length > 0,
    changes: moved.some(({ from, to }) => from !== 'parking' || to !== 'housing'),
    uses: [],
    added,
    moved,
    ...rest,
    events: eventsAt(events)
  };
}

/** An approval for a test: 80,000 square feet, neither built nor given back, unless it is given. */
export function approval(
  o: Partial<Omit<OfficeApproval, 'when'>> & { when: Days }
): OfficeApproval {
  const { when, ...rest } = o;
  const netSqft = rest.netSqft ?? 80_000;
  made += 1;
  return {
    id: `case:office-${made}`,
    project: null,
    netSqft,
    part: netSqft < 50_000 ? 'small' : 'large',
    built: null,
    givenBack: null,
    becameHomes: false,
    ...rest,
    when: eventAt('entitled', when)
  };
}

const EARLIER_USES: EarlierUse[] = [
  'vacant-or-parking',
  'housing',
  'commercial',
  'industrial',
  'government',
  'other'
];

/**
 * A small record that says something of every use: a building, a demolition and a job that adds
 * floor and turns some into the next use; then a garage and an office made homes, homes over a shop,
 * buildings that ended or stand open, permits the record is unsure of, and approvals that were
 * built, given back and made homes, soon and late.
 */
export function workThings(): Partial<ReplayedHistory> & { things: Thing[] } {
  const thing = (
    kind: ThingKind,
    use: FloorUse,
    squareFeet: number,
    events: NamedEvents,
    more: Partial<Omit<Thing, 'events'>> = {}
  ): Thing => {
    const homes = use === 'housing' ? 4 : 0;
    const name = kind === 'demolition' ? 'homes-removed' : 'homes';
    return building({
      kind,
      events,
      figures: [{ name, value: homes, when: null }],
      floor: floorOf({ [use]: squareFeet }),
      ...more
    });
  };
  const things = FLOOR_USES.flatMap((use, i): Thing[] => [
    thing(
      'building',
      use,
      10_000 * (i + 1),
      {
        'permit-filed': '2015-02-01',
        issued: '2015-04-01',
        authorised: '2015-05-01',
        'work-began': '2015-09-01',
        certificate: '2016-02-01',
        completed: '2016-03-01'
      },
      {
        lots: [`200${i}001`],
        site: {
          combined: false,
          earlierUse: EARLIER_USES[i % EARLIER_USES.length],
          lotAreaSqft: 5000
        }
      }
    ),
    thing(
      'demolition',
      use,
      1000 * (i + 1),
      { 'permit-filed': '2014-02-01', completed: '2014-06-01' },
      { lots: [`200${i}001`] }
    )
  ]);
  const standing: Thing[] = [
    thing('building', 'office', 30_000, {
      'permit-filed': '2008-02-01',
      authorised: '2008-06-01',
      ended: '2010-02-01'
    }),
    thing('building', 'office', 60_000, {
      'permit-filed': '2009-02-01',
      authorised: '2009-06-01'
    }),
    building({
      homes: 12,
      events: { authorised: '2012-02-01', completed: '2013-02-01' },
      floor: floorOf({ housing: 11_000, retail: 1500 })
    })
  ];
  const done = { 'permit-filed': '2011-02-01', issued: '2011-05-01', completed: '2012-02-01' };
  const jobs = [
    ...FLOOR_USES.map((use, i) =>
      job({
        events: done,
        added: { [use]: exactly(500 * (i + 1)) },
        moved: [{ from: use, to: FLOOR_USES[(i + 1) % FLOOR_USES.length], size: exactly(2000) }]
      })
    ),
    job({ events: done, moved: [{ from: 'office', to: 'housing', size: exactly(8000) }] }),
    job({ events: done, moved: [{ from: 'parking', to: 'housing', size: exactly(600) }] })
  ];
  return {
    things: [...things, ...standing],
    jobs,
    unsure: [
      { what: 'adds', year: 2012, chance: 0.4 },
      { what: 'changes', year: 2012, chance: 0.4 },
      { what: 'fromParking', year: 2012, chance: 0.4 }
    ],
    officeApprovals: [
      approval({ when: '2006-03-01', built: '2009-03-01' }),
      approval({ when: '2006-05-01', netSqft: 30_000, givenBack: '2008-05-01', becameHomes: true }),
      approval({ when: '2007-03-01', built: '2015-03-01' }),
      approval({ when: '2007-05-01', givenBack: '2014-05-01' }),
      approval({ when: '2017-03-01' })
    ]
  };
}

/** A shop taken down in the project that puts up homes in its place. */
export function shopMadeHomes(): Project {
  return {
    id: 'shop-made-homes',
    things: [
      building({
        kind: 'demolition',
        events: { 'permit-filed': '2017-02-01', completed: '2018-02-01' },
        floor: floorOf({ retail: 3000 })
      }),
      building({
        homes: 20,
        events: { 'permit-filed': '2017-02-01', authorised: '2018-01-01' },
        floor: floorOf({ housing: 18_000 })
      })
    ]
  };
}
