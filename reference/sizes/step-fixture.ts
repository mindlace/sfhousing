/** For tests of the step and of what reads it: a made history as all of its sources. */
import type { AllSources } from './step';
import {
  alteration,
  building,
  buildingSources,
  OFFICES,
  piece,
  planning,
  run,
  type MadeThing
} from './sources-fixture';

export const BUILDING = 'permit:201301010001';
export const DEMOLITION = 'permit:201201010001';
export const BARE = 'permit:201301010009';
export const ENDED = 'permit:201301010008';
export const ADDITION = '201001010001';
export const CASE = 'case:2012.0001';

const demolition: [MadeThing, string] = [
  {
    key: DEMOLITION,
    values: { kind: 'demolition', state: 'delivered', lots: '0001001', usesBefore: 'office' },
    days: { 'permit-filed': '2012-01-01', 'permit-completed': '2012-06-01' }
  },
  'one'
];

/** The sources of the given things, as the step has them. */
export function allSources(
  members: Parameters<typeof buildingSources>[0],
  o: Parameters<typeof buildingSources>[1] = {}
): AllSources {
  const from = buildingSources(members, o);
  return {
    things: { ...from, roomsBefore: new Map() },
    jobs: {
      ...from,
      rooms: new Map(),
      pairs: [],
      same: () => 'yes',
      wholeBuilding: () => 'unsure'
    }
  };
}

/**
 * A finished building that Planning sizes, the one it replaced, one with no source, one given up
 * and a job of two permits.
 */
export const madeCity = (): AllSources =>
  allSources(
    [
      building(),
      planning(OFFICES),
      demolition,
      building({ id: '201301010009', lots: '0003001', stories: null, project: 'two' }),
      building({ id: '201301010008', lots: '0004001', state: 'ended', project: 'three' }),
      alteration(
        { id: ADDITION, words: [['added', 'office', 700]] },
        { usesBefore: 'office', usesAfter: 'office' }
      ),
      [alteration({ id: '201001010002' })[0], `job ${ADDITION}`]
    ],
    {
      rolls: [
        run('0001001', 5_000, { last: 2011, built: 1950, builtFirst: 1950 }),
        run('0001001', 11_000, { first: 2016 })
      ],
      shapes: [piece('0001001')]
    }
  );
