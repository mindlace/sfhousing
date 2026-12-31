import { describe, expect, it } from 'vitest';
import { wholeJobs, type WholeJob } from '../history/whole-jobs';
import type { FloorUse } from '../lib/uses';
import type { Role } from './figures';
import { jobSizeSchema, type Amount, type ByUse, type JobSize } from './form';
import type { JobSources, Said } from './job-work';
import { floorGroups, readJobs, type JobRead } from './jobs';
import { rangeOfSum } from './range';
import type { Rooms } from './rooms';
import {
  alteration,
  building,
  piece,
  planning,
  run,
  sources,
  spreads,
  type MadeThing
} from './sources-fixture';

const [A, B, C] = ['201001010001', '201101010002', '201101010003'];
const [CASE, LOT] = ['case:2012.0001', '0002001'];
type Members = Parameters<typeof sources>[0];
type Options = NonNullable<Parameters<typeof sources>[1]> & {
  /** What is said of two permits, `<a> <b>`; a pair that is not here may not be one floor. */
  same?: Record<string, Said>;
  rooms?: Record<string, { before: Rooms; after: Rooms }>;
  relation?: JobSources['relation'];
  /** What the question finds of a figure, by its square feet. */
  roles?: Record<number, Role>;
  /** Whether a job changes the use of its whole building; unsure where it is not here. */
  whole?: Record<string, Said>;
};

/** What each job changes, by its counted permit, held to the form, and what each source gave. */
function readsOf(
  members: Members,
  { same = {}, rooms = {}, relation, roles = {}, whole = {}, ...o }: Options = {}
): Record<string, JobRead> {
  const from = sources(members, { cases: {}, rolls: [], shapes: [], ...o });
  const pairs = Object.keys(same).map((pair) => {
    const [a, b] = pair.split(' ').map((id) => `permit:${id}`);
    return { a, b, kind: 'works' as const };
  });
  const jobs = readJobs(
    {
      ...from,
      relation: relation ?? from.relation,
      role: (f) => roles[f.squareFeet] ?? from.role(f),
      pairs,
      same: (a, b) =>
        same[`${a.slice(7)} ${b.slice(7)}`] ?? same[`${b.slice(7)} ${a.slice(7)}`] ?? 'no',
      rooms: new Map(Object.entries(rooms).map(([id, r]) => [`permit:${id}`, r])),
      wholeBuilding: (key) => whole[key.slice(7)] ?? 'unsure'
    },
    spreads
  );
  for (const { size } of jobs) expect(jobSizeSchema.safeParse(size).error, size.id).toBeUndefined();
  return Object.fromEntries(jobs.map((j) => [j.size.id, j]));
}
const jobsOf = (members: Members, o: Options = {}): Record<string, JobSize> =>
  Object.fromEntries(Object.entries(readsOf(members, o)).map(([id, { size }]) => [id, size]));
type Words = MadeThing['words'];
/** An alteration that adds floor to homes, unless it says otherwise. */
const work = (
  o: { id?: string; lots?: string; words?: Words; figures?: Record<string, number> } = {},
  values: Record<string, string> = {}
): Members[number] =>
  alteration({ id: A, ...o }, { usesBefore: 'housing', usesAfter: 'housing', ...values });
const NO_ADDITION = { addsFloorArea: 'no' };
const change = (before: string, after: string): Record<string, string> => ({
  ...NO_ADDITION,
  changesUse: 'yes',
  usesBefore: before,
  usesAfter: after
});
const garage = { ...NO_ADDITION, homesFromGarage: 'yes' };
/** One job of several permits. */
const oneJob = (...members: Members): Members => members.map(([t]) => [t, 'one job']);
const columns = (before: Record<string, number>, after: Record<string, number>): Members[number] =>
  planning({
    ...Object.fromEntries(Object.entries(before).map(([u, n]) => [`floorAreaBefore:${u}`, n])),
    ...Object.fromEntries(Object.entries(after).map(([u, n]) => [`floorAreaAfter:${u}`, n]))
  });
const ofCase = { cases: { [`permit:${A}`]: [CASE] } };

const sizes = (byUse: ByUse) =>
  Object.fromEntries(Object.entries(byUse).map(([use, a]) => [use, a.squareFeet]));
const moves = (j: JobSize) =>
  j.moved.map((m) => [m.from, m.to, m.amount?.squareFeet ?? m.none] as const);
const added = (use: FloorUse, squareFeet: number): NonNullable<Words>[number] => [
  'added',
  use,
  squareFeet
];

describe('floorGroups', () => {
  const job = (...permits: string[]): WholeJob => ({
    ...{ permits, projects: [], counted: permits[0], state: 'delivered', areas: [] }
  });
  const said =
    (all: Record<string, Said>) =>
    (a: string, b: string): Said => {
      expect([a, b].every((key) => key.startsWith('permit:'))).toBe(true);
      const [x, y] = [a.slice(7), b.slice(7)];
      return all[x + y] ?? all[y + x] ?? 'no';
    };

  it('parts a job of two floors and joins two jobs of one', () => {
    expect(floorGroups([job('a', 'b', 'c')], said({ ab: 'yes' }))).toEqual([['a', 'b'], ['c']]);
    const two = [job('a'), job('c', 'd'), job('b')];
    expect(floorGroups(two, said({ ab: 'yes', cd: 'yes' }))).toEqual([
      ['a', 'b'],
      ['c', 'd']
    ]);
  });

  it("keeps the history's own join where the answer is unsure, unless another says no", () => {
    expect(floorGroups([job('a', 'b')], said({ ab: 'unsure' }))).toEqual([['a', 'b']]);
    expect(floorGroups([job('a'), job('b')], said({ ab: 'unsure' }))).toEqual([['a'], ['b']]);
    expect(floorGroups([job('a', 'b', 'c')], said({ ab: 'yes', ac: 'unsure' }))).toEqual([
      ['a', 'b'],
      ['c']
    ]);
    // Of a permit of another job there was no question to ask.
    expect(floorGroups([job('a', 'b'), job('c')], said({ ab: 'unsure', ac: 'yes' }))).toEqual([
      ['a', 'b', 'c']
    ]);
  });

  it('asks only of the pairs that may be one floor, where they are given', () => {
    const same = said({ ab: 'yes', bc: 'yes' });
    expect(floorGroups([job('a'), job('b'), job('c')], same, [['a', 'b']])).toEqual([
      ['a', 'b'],
      ['c']
    ]);
  });
});

describe('what a job adds', () => {
  const rolls = [
    run(LOT, 2_000, { last: 2010 }),
    run(LOT, 0, { first: 2011, last: 2012 }),
    run(LOT, 3_700, { first: 2013 })
  ];
  it('counts a total with its parts once', () => {
    const words = [added('housing', 2_800), added('housing', 1_380), added('housing', 1_420)];
    const relation: JobSources['relation'] = (a, b) =>
      a.squareFeet === 2_800 || b.squareFeet === 2_800 ? 'part-of' : 'apart';
    const job = jobsOf([work({ words })], { relation })[A];
    expect(job).toEqual({
      id: A,
      permits: [A],
      projects: [`job ${A}`],
      state: 'delivered',
      added: {
        housing: {
          ...{ squareFeet: 2_800, low: 1_400, high: 5_600, mark: 'stated', source: 'words' },
          from: [`figure#permit:${A}:floorAreaAdded:housing:2800`]
        }
      },
      removed: {},
      moved: [],
      flags: []
    });
  });

  it('adds nothing for a revision of a tower under way that repeats its floor', () => {
    const tower = building({ lots: LOT, words: [['after', 'office', 90_000]] });
    const revision = work({ words: [added('office', 90_000)] });
    const said = (same: Said) =>
      jobsOf([tower, revision], { same: { [`${A} 201301010001`]: same } })[A];
    expect(said('yes')).toMatchObject({ added: {}, moved: [], notCounted: 'floor-of-a-building' });
    expect(said('no').added).toMatchObject({ office: { squareFeet: 90_000, low: 45_000 } });
    // It may be the tower's own floor.
    expect(said('unsure').added).toMatchObject({ office: { squareFeet: 90_000, low: 0 } });
  });

  it('parts a job whose permits make two floors, and adds both', () => {
    const two = oneJob(
      work({ words: [added('housing', 500)] }),
      work({ id: B, words: [added('housing', 900)] })
    );
    const jobs = jobsOf(two, { same: { [`${A} ${B}`]: 'no' } });
    expect(jobs).toMatchObject({
      [A]: { permits: [A], projects: ['one job'], added: { housing: { squareFeet: 500 } } },
      [B]: { permits: [B], projects: ['one job'], added: { housing: { squareFeet: 900 } } }
    });
  });

  it('joins two jobs of one floor and counts it once', () => {
    const two = [
      work({ words: [added('housing', 500)] }),
      work({ id: B, words: [added('housing', 900)] })
    ];
    const jobs = jobsOf(two, { same: { [`${A} ${B}`]: 'yes' } });
    expect(Object.keys(jobs)).toEqual([B]);
    expect(jobs[B]).toMatchObject({
      permits: [A, B],
      projects: [`job ${A}`, `job ${B}`],
      added: { housing: { squareFeet: 900, low: 450, high: 1_800 } }
    });
  });

  it('gives a job of unsure floor a low or high that reaches the other reading', () => {
    const permits = [
      work({ words: [added('housing', 500)] }),
      work({ id: B, words: [added('housing', 1_500)] })
    ];
    const same = { [`${A} ${B}`]: 'unsure' as const };
    // Counted as one floor, it may be two.
    const one = jobsOf(oneJob(...permits), { same });
    expect(Object.keys(one)).toEqual([B]);
    expect(one[B].added.housing).toMatchObject({ squareFeet: 1_500, low: 750, high: 3_000 });
    const near = jobsOf(
      oneJob(
        work({ words: [added('housing', 1_400)] }),
        work({ id: B, words: [added('housing', 1_800)] })
      ),
      { same: { [`${A} ${B}`]: 'unsure' }, relation: () => 'same' }
    );
    expect(near[B].added.housing).toMatchObject({ squareFeet: 1_800, high: 3_600 });
    const three = jobsOf(oneJob(...permits, work({ id: C, words: [added('housing', 1_490)] })), {
      same: { ...same, [`${A} ${C}`]: 'unsure', [`${B} ${C}`]: 'unsure' }
    });
    expect(three[B].added.housing).toMatchObject({ squareFeet: 1_500, high: 3_490 });
    // Counted as two, they may be one: the smaller is then a part of the larger.
    const two = jobsOf(permits, { same });
    expect(two[A].added.housing).toMatchObject({ squareFeet: 500, low: 0 });
    expect(two[B].added.housing).toMatchObject({ squareFeet: 1_500, low: 750 });
  });

  it("takes Planning's after less before first, and the words after it", () => {
    const members = [
      work({ words: [added('housing', 700)] }),
      columns({ housing: 2_000 }, { housing: 2_600 })
    ];
    expect(jobsOf(members, ofCase)[A]).toMatchObject({
      added: {
        housing: {
          ...{ squareFeet: 600, source: 'planning', mark: 'stated' },
          from: [
            `figure#${CASE}:floorAreaBefore:housing:2000`,
            `figure#${CASE}:floorAreaAfter:housing:2600`
          ]
        }
      },
      flags: []
    });
    expect(jobsOf(members)[A].added).toMatchObject({ housing: { squareFeet: 700 } });
  });

  it("reaches the words that Planning's figure disagrees with", () => {
    const members = [
      work({ words: [added('housing', 9_000)] }),
      columns({ housing: 2_000 }, { housing: 2_600 })
    ];
    expect(jobsOf(members, ofCase)[A]).toMatchObject({
      added: { housing: { squareFeet: 600, high: 9_000 } },
      flags: ['disagree']
    });
  });

  it('reaches a total that is far from another source, whatever its uses', () => {
    const uses = { usesAfter: 'housing,office' };
    const members = [
      work({ words: [added('unknown', 400)] }, uses),
      columns({ housing: 2_000 }, { housing: 8_000, office: 4_000 })
    ];
    const job = jobsOf(members, ofCase)[A];
    expect(sizes(job.added)).toEqual({ housing: 6_000, office: 4_000 });
    // 400 of 10,000, each in its proportion.
    expect(job).toMatchObject({
      added: { housing: { low: 240 }, office: { low: 160 } },
      flags: ['disagree']
    });
    const near = [work({ words: [added('unknown', 9_000)] }, uses), members[1]];
    expect(jobsOf(near, ofCase)[A].flags).toEqual([]);
  });

  it('uses no stories or rolls that the declared cost could not have built', () => {
    const shapes = [piece(LOT)];
    const stories = work({}, { storiesAdded: '2' });
    const costs = (cost: number) => ({ costs: { [`permit:${A}`]: cost } });
    // 4,784 square feet at a quarter of 100 dollars: 119,600.
    expect(jobsOf([stories], { shapes, ...costs(120_000) })[A].added).toMatchObject({
      housing: { squareFeet: 4_784 }
    });
    expect(jobsOf([stories], { shapes, ...costs(110_000) })[A]).toMatchObject({
      ...{ added: {}, flags: ['cost-too-low'] }
    });
    expect(jobsOf([stories], { shapes, ...costs(110_000) })[A].none).toBeUndefined();
    // With no shape there was no floor for the cost to be too low for.
    expect(jobsOf([stories], costs(110_000))[A]).toMatchObject({ none: 'no-source', flags: [] });
    // What it takes away has no size for another reason.
    const both = work({}, { storiesAdded: '2', removesFloorArea: 'yes' });
    expect(jobsOf([both], { shapes, ...costs(110_000) })[A]).toMatchObject({
      ...{ none: 'no-source', flags: ['cost-too-low'] }
    });
    const worded = work({ words: [added('housing', 900)] }, { storiesAdded: '2' });
    expect(jobsOf([worded], { shapes, ...costs(110_000) })[A].flags).toEqual([]);
    // Much work may be done beside a little floor: a high cost says nothing.
    expect(jobsOf([stories], { shapes, ...costs(1e9) })[A].added.housing).toBeDefined();
    expect(jobsOf([work()], { rolls, ...costs(20_000) })[A]).toMatchObject({ added: {} });
    expect(jobsOf([work()], { rolls, ...costs(30_000) })[A].added.housing).toBeDefined();
  });

  it("flags Planning's columns and words that the cost could not have built", () => {
    const apart = { added: { housing: { low: 0 } }, flags: ['cost-apart'] };
    const costs = { costs: { [`permit:${A}`]: 10_000 } };
    const words = work({ words: [added('housing', 700)] });
    expect(jobsOf([words], costs)[A]).toMatchObject(apart);
    const planned = [work(), columns({ housing: 2_000 }, { housing: 2_700 })];
    expect(jobsOf(planned, { ...ofCase, ...costs })[A]).toMatchObject(apart);
    expect(jobsOf([words])[A].flags).toEqual([]);
  });

  it('adds no floor over 10,000 square feet that no source and no cost bears out', () => {
    const costs = { costs: { [`permit:${A}`]: 100_000 } };
    const of = (grown: number, words: Words = []) =>
      readsOf([work({ words }), columns({ housing: 2_000 }, { housing: 2_000 + grown })], {
        ...ofCase,
        ...costs
      })[A];
    // As 202212087876: 921,371 square feet of a whole campus, at $10 each.
    const large = of(10_001);
    expect(large.size).toMatchObject({
      added: {},
      flags: ['planning-set-aside', 'cost-too-low']
    });
    expect(large.size.none).toBeUndefined();
    expect(large.looked[0]).toMatchObject({ source: 'planning', why: 'cost-too-low' });
    // A small job's stated cost is often low.
    expect(of(10_000).size).toMatchObject({
      added: { housing: { squareFeet: 10_000, low: 0 } },
      flags: ['cost-apart']
    });
    // Another that is as much too large is no better; one that is not gives the size.
    const both = of(30_000, [added('housing', 20_000)]);
    expect(both.size).toMatchObject({ added: {}, flags: ['planning-set-aside', 'cost-too-low'] });
    expect(both.looked[1]).toMatchObject({ source: 'words', why: 'cost-too-low' });
    expect(of(30_000, [added('housing', 900)]).size.added).toMatchObject({
      housing: { squareFeet: 900 }
    });
    // By all its uses together.
    const mixed = jobsOf([work(), columns({ housing: 2_000 }, { housing: 9_000, office: 7_000 })], {
      ...ofCase,
      ...costs
    })[A];
    expect(mixed).toMatchObject({ added: {} });
  });

  it('takes the next source that the cost could have built for one that it could not', () => {
    const costs = { costs: { [`permit:${A}`]: 10_000 } };
    const planned = (words: Words) =>
      readsOf([work({ words }), columns({ housing: 2_000 }, { housing: 9_000 })], {
        ...ofCase,
        ...costs
      })[A];
    // 7,000 square feet for $10,000, and 300 of them for $33 each.
    const job = planned([added('housing', 300)]);
    expect(job.size).toMatchObject({
      added: { housing: { squareFeet: 300, low: 150, high: 600, source: 'words' } },
      flags: ['planning-set-aside']
    });
    expect(job.looked.slice(0, 2).map(({ source, why }) => [source, why])).toEqual([
      ['planning', 'cost-too-low'],
      ['words', 'used']
    ]);
    // Neither: the first stays, with a low of 0.
    expect(planned([added('housing', 5_000)]).size).toMatchObject({
      added: { housing: { squareFeet: 7_000, low: 0, source: 'planning' } },
      flags: ['cost-apart']
    });
    // The added story after words.
    const story = work({ words: [added('housing', 9_000)] }, { storiesAdded: '1' });
    const shapes = [piece(LOT, { footprint: 60 })];
    expect(jobsOf([story], { shapes, ...costs })[A]).toMatchObject({
      added: { housing: { squareFeet: 287, source: 'stories' } },
      flags: []
    });
  });

  it("sets aside Planning's columns that do not say what the job adds", () => {
    const of = (before: Record<string, number>, after: Record<string, number>, more?: Members) =>
      jobsOf([work({ words: [added('housing', 700)] }), columns(before, after), ...(more ?? [])], {
        cases: {
          ...ofCase.cases,
          ...Object.fromEntries((more ?? []).map(([t]) => [t.key, [CASE]]))
        }
      })[A];
    const byWords = {
      added: { housing: { squareFeet: 700, source: 'words' } },
      flags: ['planning-set-aside']
    };
    // No floor before the work, of a building that stood.
    expect(of({ housing: 0 }, { housing: 2_600 })).toMatchObject(byWords);
    // A count of homes.
    expect(of({ housing: 1 }, { housing: 2 })).toMatchObject(byWords);
    // The addition alone as the floor after it.
    expect(of({ housing: 2_600 }, { housing: 700 })).toMatchObject(byWords);
    // Of another job too, or of a new building beside it.
    const same = [{ housing: 2_000 }, { housing: 2_600 }] as const;
    expect(of(...same, [work({ id: B, lots: '0002009' })])).toMatchObject(byWords);
    expect(of(...same, [building()])).toMatchObject(byWords);
  });

  it('scales added stories by the measured middle', () => {
    const o = { shapes: [piece(LOT)] };
    // 2 stories of 500 square metres are 10,764 square feet; the middle is 2.25 times high.
    expect(jobsOf([work({}, { storiesAdded: '2' })], o)[A].added).toEqual({
      housing: {
        ...{ squareFeet: 4_784, low: 897, high: 10_764, mark: 'estimated', source: 'stories' },
        from: [`lot:${LOT}`]
      }
    });
    const mixed = { storiesAdded: '2', usesAfter: 'housing,retail' };
    expect(sizes(jobsOf([work({}, mixed)], o)[A].added)).toEqual({ unknown: 4_784 });
    // The shape is of the new building that went up beside it.
    const beside = building({ lots: LOT, filed: '2011-01-01' });
    expect(jobsOf([work({}, { storiesAdded: '2' }), beside], o)[A]).toMatchObject({
      added: {},
      none: 'no-source'
    });
  });

  it('takes the change between the rolls where the floor grew', () => {
    expect(jobsOf([work()], { rolls })[A].added).toMatchObject({
      housing: { squareFeet: 1_000, source: 'roll-change', mark: 'estimated' }
    });
    const fell = [run(LOT, 3_700, { last: 2010 }), run(LOT, 2_000, { first: 2011 })];
    expect(jobsOf([work()], { rolls: fell })[A]).toMatchObject({ added: {}, none: 'no-source' });
  });

  it('does not use the rolls when a second job finished between them', () => {
    const second = work({ id: B, words: [added('housing', 100)] });
    expect(jobsOf([work(), second], { rolls })[A]).toMatchObject({ added: {}, none: 'no-source' });
    const later = work({ id: B });
    later[0].days = { 'permit-filed': '2018-01-01', 'permit-completed': '2020-01-01' };
    expect(sizes(jobsOf([work(), later], { rolls })[A].added)).toEqual({ housing: 1_000 });
  });

  it('counts an addition that no source sizes, with why', () => {
    expect(jobsOf([work()])[A]).toMatchObject({ added: {}, none: 'no-source' });
    expect(jobsOf([work({ lots: '' })])[A]).toMatchObject({ added: {}, none: 'no-lot' });
  });
});

describe('what a job moves', () => {
  it('reads "change of use of an existing 9,000 sf building" as 9,000 moved', () => {
    const of = (side: 'converted' | 'before', use: FloorUse, roles = {}) =>
      jobsOf([work({ words: [[side, use, 9_000]] }, change('industrial', 'office'))], {
        roles,
        whole: { [A]: 'yes' }
      })[A];
    expect(moves(of('converted', 'office'))).toEqual([['industrial', 'office', 9_000]]);
    expect(of('before', 'industrial')).toMatchObject({
      added: {},
      moved: [{ amount: { squareFeet: 9_000, source: 'whole-building', basis: 'words' } }]
    });
    // Read as added in the history, and found to be floor that changes its use.
    const roles = { 9_000: { side: 'converted', before: 'retail' } };
    const job = jobsOf(
      [work({ words: [added('office', 9_000)] }, change('industrial', 'office'))],
      {
        roles: roles as Options['roles']
      }
    )[A];
    expect(job).toMatchObject({ added: {} });
    expect(moves(job)).toEqual([['retail', 'office', 9_000]]);
  });

  it('counts one floor told by its use after and its use before once', () => {
    const words: Words = [
      ['converted', 'housing', 7_000],
      ['converted-from', 'office', 7_050]
    ];
    const job = jobsOf([work({ words }, change('office,retail', 'housing'))])[A];
    expect(moves(job)).toEqual([['office', 'housing', 7_050]]);
  });

  it('takes the use before from a figure of the same floor, never from a part of it', () => {
    const of = (from: number, relation?: JobSources['relation']) =>
      moves(
        jobsOf(
          [
            work(
              {
                words: [
                  ['converted', 'housing', 9_000],
                  ['converted-from', 'retail', from]
                ]
              },
              change('office,retail', 'housing')
            )
          ],
          { relation }
        )[A]
      );
    expect(of(2_000)).toEqual([['unknown', 'housing', 9_000]]);
    expect(of(9_100)[0].slice(0, 2)).toEqual(['retail', 'housing']);
    expect(of(8_000, () => 'same')).toEqual([['retail', 'housing', 9_000]]);
  });

  it('counts no change for a shop made into a shop', () => {
    const roles = { 5_000: { side: 'converted' as const, before: 'retail' as const } };
    const words: Words = [['converted', 'retail', 5_000]];
    const uses = change('retail,office', 'retail,office');
    expect(jobsOf([work({ words }, uses)], { roles })[A]).toMatchObject({
      moved: [],
      notCounted: 'no-change'
    });
    // It adds floor too.
    const adds = { ...uses, addsFloorArea: 'yes' };
    expect(jobsOf([work({ words }, adds)], { roles })[A].notCounted).toBeUndefined();
  });

  it('counts no change for a hotel whose rooms are let as before', () => {
    const uses = change('hotel', 'housing,hotel');
    const of = (before: Rooms, after: Rooms, values = uses) =>
      jobsOf([work({}, values)], {
        rooms: { [A]: { before, after } },
        rolls: [run(LOT, 20_000, { built: 1910 })]
      })[A];
    expect(of('night', 'night')).toMatchObject({ moved: [], notCounted: 'same-rooms' });
    expect(of('homes', 'homes').notCounted).toBe('same-rooms');
    expect(of('not-said', 'not-said').notCounted).toBeUndefined();
    expect(moves(of('night', 'homes'))).toEqual([['hotel', 'housing', 20_000]]);
    // Something else changes too.
    const shops = change('hotel,office', 'housing,retail');
    expect(moves(of('night', 'night', shops))).toEqual([
      ['office', 'retail', 'part-of-building-not-said']
    ]);
  });

  it('moves the whole building where the question finds that every part of it changes', () => {
    const rolls = [run(LOT, 12_000, { built: 1910 })];
    const office = work({}, change('office', 'housing'));
    const of = (said: Said, members: Members = [office], o: Options = {}) =>
      jobsOf(members, { rolls, whole: { [A]: said }, ...o })[A];
    const all = { squareFeet: 12_000, source: 'whole-building', basis: 'roll' };
    expect(of('yes').moved).toEqual([
      {
        from: 'office',
        to: 'housing',
        amount: expect.objectContaining({ ...all, low: 9_600, from: [`lot:${LOT}`] })
      }
    ]);
    expect(of('unsure').moved[0].amount).toMatchObject({ ...all, low: 0 });
    const mixed = work({}, change('office,retail', 'housing'));
    expect(moves(of('yes', [mixed]))).toEqual([['unknown', 'housing', 12_000]]);
    // Planning gives the floor after the work alone, and this work adds none.
    const after = [office, columns({ office: 0 }, { housing: 11_000 })];
    expect(of('yes', after, ofCase).moved[0].amount).toMatchObject({
      ...{ squareFeet: 11_000, source: 'whole-building', basis: 'planning' }
    });
    expect(of('unsure', after, ofCase).moved[0].amount).toMatchObject({ low: 0 });
    // Two jobs that make one floor, with another answer each.
    const joined = (first: Said) => {
      const jobs = jobsOf([office, work({ id: B }, change('office', 'housing'))], {
        ...{ rolls, whole: { [A]: first, [B]: 'yes' }, same: { [`${A} ${B}`]: 'yes' } }
      });
      return Object.values(jobs).map((j) => j.moved[0].amount);
    };
    expect(joined('unsure')).toMatchObject([{ ...all, low: 9_600 }]);
    expect(joined('no')).toMatchObject([{ ...all, low: 0 }]);
    // The lot holds another building, and the roll is of both.
    const two = [piece(LOT), piece(LOT, { building: 'another' })];
    expect(of('yes', [office], { shapes: two })).toMatchObject({
      moved: [{ amount: null, none: 'part-of-building-not-said' }],
      flags: ['lot-shared']
    });
  });

  it('moves the building once for permits of one job that are parted', () => {
    type Values = Record<string, string>;
    const of = (first: Values, second: Values, words: Words = []) => {
      const members = [work({}, first), work({ id: B, words }, second)];
      const jobs = jobsOf(oneJob(...members), {
        ...{ rolls: [run(LOT, 12_000, { built: 1910 })], same: { [`${A} ${B}`]: 'no' } },
        whole: { [A]: 'yes', [B]: 'yes' }
      });
      return [A, B].map((id) => moves(jobs[id])[0]?.[2]);
    };
    const part = 'part-of-building-not-said';
    const office = change('office', 'housing');
    // The answer is of the counted permit's change: the first, or the one that states floor.
    expect(of(office, change('office', 'hotel'))).toEqual([12_000, part]);
    expect(of(office, office)).toEqual([12_000, part]);
    const larger = { ...change('office', 'hotel'), addsFloorArea: 'yes' };
    expect(of(office, larger, [added('hotel', 900)])).toEqual([part, 12_000]);
    // The counted permit changes no use, or a part of them.
    expect(of({}, office)).toEqual([undefined, 12_000]);
    expect(of(change('office,retail', 'office,hotel'), office)).toEqual([part, 12_000]);
  });

  it('moves no whole building where the question finds that a part of it changes', () => {
    const part = [['office', 'housing', 'part-of-building-not-said']];
    const of = (words: Words, more: Members = [], o: Options = {}) =>
      moves(
        jobsOf([work({ words }, change('office', 'housing')), ...more], {
          rolls: [run(LOT, 12_000, { built: 1910 })],
          whole: { [A]: 'no' },
          ...o
        })[A]
      );
    expect(of([])).toEqual(part);
    // Neither the building's size in words, nor Planning's floor after the work.
    expect(of([['before', 'office', 12_000]])).toEqual(part);
    expect(of([], [columns({ office: 0 }, { housing: 11_000 })], ofCase)).toEqual(part);
    // Floor that the words say changes is what it is.
    expect(of([['converted', 'housing', 900]])).toEqual([['office', 'housing', 900]]);
  });

  it("lowers a move by Planning's columns that is the whole building where a part changes", () => {
    const of = (said: Said, before: number) =>
      jobsOf(
        [
          work({}, change('office', 'housing')),
          columns({ office: before, housing: 0 }, { office: 0, housing: before })
        ],
        { ...ofCase, rolls: [run(LOT, 12_000, { built: 1910 })], whole: { [A]: said } }
      )[A].moved[0].amount;
    expect(of('no', 11_000)).toMatchObject({ squareFeet: 11_000, source: 'planning', low: 0 });
    expect(of('yes', 11_000)!.low).toBeGreaterThan(6_000);
    // Far less than the building: the case is of the part.
    expect(of('no', 2_000)!.low).toBeGreaterThan(1_000);
  });

  it('moves no whole building where the roll or a second job shows a part of it', () => {
    const office = change('office', 'retail');
    const of = (o: Partial<ReturnType<typeof run>> = {}, more: Members = [], whole = {}) =>
      moves(
        jobsOf([work({}, office), ...more], {
          rolls: [run(LOT, 90_000, { built: 1910, ...o })],
          whole: { [A]: 'yes', ...whole }
        })[A]
      )[0][2];
    const part = 'part-of-building-not-said';
    expect(of({ useCodes: { COMO: 90_000 } })).toBe(90_000);
    // The roll shows homes, or a use that the job does not change.
    expect(of({ useCodes: { COMH: 90_000 } })).toBe(part);
    expect(of({ useCodes: { COMO: 60_000, IND: 30_000 } })).toBe(part);
    expect(of({ homes: 12 })).toBe(part);
    expect(of({ homes: 1 })).toBe(90_000);
    expect(of({ useCodes: { COMM: 90_000, IND: 0 } })).toBe(90_000);
    // Two jobs make the same change on the lot: each in a part, unless one is of the whole.
    const second = [work({ id: B }, office)];
    expect(of({}, second, { [B]: 'yes' })).toBe(part);
    expect(of({}, second, { [A]: 'unsure' })).toBe(part);
    expect(of({}, second, { [B]: 'no' })).toBe(90_000);
    expect(of({}, [work({ id: B }, change('retail', 'office'))], { [B]: 'yes' })).toBe(90_000);
  });

  it('gives no size when part of a building changes and nothing says how much', () => {
    const rolls = [run(LOT, 12_000, { built: 1910 })];
    const job = jobsOf([work({}, change('office,retail', 'office,medical'))], { rolls })[A];
    expect(job.moved).toEqual([
      { from: 'retail', to: 'medical', amount: null, none: 'part-of-building-not-said' }
    ]);
    expect(job.none).toBeUndefined();
  });

  const both = { homesFromGarage: 'yes' };
  it('moves a garage made into a home from parking, and adds nothing', () => {
    const of = (words: Words, more: Members = [], values = garage) =>
      jobsOf([work({ words }, values), ...more], more.length > 0 ? ofCase : {})[A];
    expect(of([['converted', 'housing', 600]])).toMatchObject({ added: {} });
    expect(moves(of([['converted', 'housing', 600]]))).toEqual([['parking', 'housing', 600]]);
    // The words say added, the job adds none.
    expect(of([added('housing', 600)])).toMatchObject({ added: {} });
    expect(moves(of([added('housing', 600)]))).toEqual([['parking', 'housing', 600]]);
    // Planning's homes grow by the garage.
    const grown = [columns({ housing: 2_000 }, { housing: 2_500 })];
    expect(of([], grown)).toMatchObject({ added: {} });
    expect(moves(of([], grown))).toEqual([['parking', 'housing', 500]]);
    expect(moves(of([]))).toEqual([['parking', 'housing', 'part-of-building-not-said']]);
  });

  it('takes the growth between the rolls for a garage of no stated size', () => {
    const of = (values = {}, o: Options = {}, words: Words = [], others: Members = []) =>
      jobsOf([work({ words }, { ...garage, ...values }), ...others], {
        rolls: [run(LOT, 2_000, { last: 2010 }), run(LOT, 2_840, { first: 2013 })],
        ...o
      })[A];
    // By what garages have been off by, and not additions: the middle is 1.05.
    expect(of().moved).toEqual([
      {
        ...{ from: 'parking', to: 'housing' },
        amount: {
          ...{ squareFeet: 800, low: 336, high: 2_100, mark: 'estimated', source: 'roll-change' },
          from: [`lot:${LOT}`]
        }
      }
    ]);
    expect(of()).toMatchObject({ added: {} });
    const unsaid = [['parking', 'housing', 'part-of-building-not-said']];
    // The words' own figure goes first, and a job that may add floor too says no part of either.
    expect(moves(of({}, {}, [['converted', 'housing', 600]]))).toEqual([
      ['parking', 'housing', 600]
    ]);
    expect(moves(of({ addsFloorArea: 'yes' }))).toEqual(unsaid);
    expect(moves(of({ addsFloorArea: 'unsure' }))).toEqual(unsaid);
    // Nor by a roll that other work or a cost speaks against.
    const second = work({ id: B, words: [added('housing', 100)] });
    expect(moves(of({}, {}, [], [second]))).toEqual(unsaid);
    expect(moves(of({}, { costs: { [`permit:${A}`]: 9_000 } }))).toEqual(unsaid);
    expect(moves(of({}, { costs: { [`permit:${A}`]: 90_000 } }))).toEqual([
      ['parking', 'housing', 800]
    ]);
  });

  it('takes no growth for a garage where any permit of the job may add floor', () => {
    const second = { id: B, days: { 'permit-filed': '2010-02-01' } };
    const of = (addsFloorArea: string) =>
      readsOf(oneJob(work({}, garage), work(second, { ...garage, addsFloorArea })), {
        rolls: [run(LOT, 2_000, { last: 2010 }), run(LOT, 2_840, { first: 2013 })],
        same: { [`${A} ${B}`]: 'yes' }
      });
    const [none] = Object.values(of('no'));
    expect(moves(none.size)).toEqual([['parking', 'housing', 800]]);
    const [unsure] = Object.values(of('unsure'));
    expect(moves(unsure.size)).toEqual([['parking', 'housing', 'part-of-building-not-said']]);
    expect(unsure.looked).toContainEqual({
      ...{ source: 'roll-change', gives: null, why: 'may-add-floor' }
    });
  });

  it('counts one floor once where the job has another move of it', () => {
    // As 201409247183: a studio of 416 made of a garage and storage; the roll grew by 407 more.
    const job = readsOf([work({ words: [['converted', 'housing', 416]] }, garage)], {
      rolls: [run(LOT, 2_000, { last: 2010 }), run(LOT, 2_427, { first: 2013 })],
      roles: { 416: { side: 'converted', before: 'industrial' } }
    })[A];
    expect(moves(job.size)).toEqual([
      ['industrial', 'housing', 416],
      ['parking', 'housing', 'part-of-building-not-said']
    ]);
    expect(job.looked).toContainEqual({
      ...{ source: 'roll-change', gives: null, why: 'told-as-moved' }
    });
  });

  it('parts a garage made into a home from what the same job adds', () => {
    const of = (words: Words, before = {}, after = {}) =>
      jobsOf(
        [
          work({ words }, both),
          columns({ housing: 2_000, ...before }, { housing: 3_000, ...after })
        ],
        ofCase
      )[A];
    const byParking = of([], { parking: 700 }, { parking: 300 });
    expect(sizes(byParking.added)).toEqual({ housing: 600 });
    expect(moves(byParking)).toEqual([['parking', 'housing', 400]]);
    const byWords = of([['converted', 'housing', 350]]);
    expect(sizes(byWords.added)).toEqual({ housing: 650 });
    expect(moves(byWords)).toEqual([['parking', 'housing', 350]]);
    // Nothing says how much of the 1,000 was the garage.
    const open = of([]);
    expect(open.added.housing).toMatchObject({ squareFeet: 1_000, low: 0 });
    expect(moves(open)).toEqual([['parking', 'housing', 'part-of-building-not-said']]);
  });

  it('counts no floor as added by the rolls that Planning has as made from a garage', () => {
    const of = (after: number, change: number) =>
      jobsOf([work({}, both), columns({ housing: 2_000, parking: 700 }, { housing: after })], {
        ...ofCase,
        rolls: [run(LOT, 2_000, { last: 2010 }), run(LOT, 2_000 + change, { first: 2013 })]
      })[A];
    // The rolls' growth is 1.7 times high in the middle: 1,000 and 300 of floor.
    const more = of(2_700, 1_700);
    expect(moves(more)).toEqual([['parking', 'housing', 700]]);
    expect(more.added.housing).toMatchObject({ squareFeet: 300, low: 0, source: 'roll-change' });
    const alone = of(2_700, 510);
    expect(alone).toMatchObject({ added: {}, moved: [{ amount: { squareFeet: 700 } }] });
    expect(alone).toMatchObject({ flags: ['told-as-moved'] });
    expect(alone.none).toBeUndefined();
    // A court that the words have as made into rooms, of a job that changes no use.
    const court = work({ words: [['converted', 'housing', 400]] });
    const grown = [run(LOT, 2_000, { last: 2010 }), run(LOT, 3_700, { first: 2013 })];
    expect(jobsOf([court], { rolls: grown })[A].added.housing).toMatchObject({
      squareFeet: 600,
      low: 0
    });
  });

  it('leaves an added story in doubt that may be the attic made into a home', () => {
    const of = (converted: number) =>
      jobsOf(
        [work({ words: [['converted', 'housing', converted]] }, { ...both, storiesAdded: '2' })],
        { shapes: [piece(LOT)] }
      )[A].added.housing;
    expect(of(4_000)).toMatchObject({ squareFeet: 4_784, source: 'stories', low: 0 });
    expect(of(400)).toMatchObject({ squareFeet: 4_784, low: 897 });
  });

  it("counts words of added floor that repeat Planning's moves once", () => {
    const of = (words: Words, before: Record<string, number>, after: Record<string, number>) =>
      jobsOf(
        [
          work(
            { words },
            { changesUse: 'yes', usesBefore: 'office,retail', usesAfter: 'housing,hotel' }
          ),
          columns(before, after)
        ],
        ofCase
      )[A];
    const two = { office: 600, retail: 400 };
    // A total against two moves.
    const total = of([added('unknown', 1_000)], two, { housing: 1_000 });
    expect(total).toMatchObject({ added: {}, flags: ['told-as-moved'] });
    expect(total.none).toBeUndefined();
    expect(moves(total).map(([, , size]) => size)).toEqual([600, 400]);
    // Two units that are one move, by their sum; near to it, they may still be it.
    const units = (a: number, b: number) =>
      of([added('housing', a), added('hotel', b)], two, { housing: 600, hotel: 400 }).added;
    expect(units(600, 400)).toEqual({});
    expect(units(650, 800)).toMatchObject({
      housing: { squareFeet: 650, low: 0 },
      hotel: { squareFeet: 800, low: 400 }
    });
  });

  it('counts a total of added floor that holds what Planning moves and adds once', () => {
    const garage = columns({ housing: 2_000, parking: 600 }, { housing: 3_000 });
    for (const total of [1_000, 1_300]) {
      const job = jobsOf([work({ words: [added('housing', total)] }, both), garage], ofCase)[A];
      expect(sizes(job.added)).toEqual({ housing: 400 });
      expect(moves(job)).toEqual([['parking', 'housing', 600]]);
      expect(job.added.housing!.high).toBeLessThan(1_000);
      expect(job.flags).toEqual([]);
    }
  });

  it('leaves stories in doubt that take the place of added floor told as moved', () => {
    const job = jobsOf(
      [
        work(
          { words: [added('housing', 1_000)] },
          { changesUse: 'yes', usesBefore: 'office', usesAfter: 'housing', storiesAdded: '2' }
        ),
        columns({ office: 1_000, housing: 0 }, { office: 0, housing: 1_000 })
      ],
      { ...ofCase, shapes: [piece(LOT)] }
    )[A];
    expect(moves(job)).toEqual([['office', 'housing', 1_000]]);
    expect(job.added.housing).toMatchObject({ squareFeet: 4_784, low: 0, source: 'stories' });
    expect(job.flags).toEqual(['told-as-moved']);
  });

  it('moves no whole building in place of converted floor that Planning has as added', () => {
    const uses = { changesUse: 'yes', usesBefore: 'office', usesAfter: 'housing' };
    for (const said of ['yes', 'no', 'unsure'] as const)
      expect(
        jobsOf(
          [
            work({ words: [['converted', 'housing', 500]] }, uses),
            columns({ housing: 2_000 }, { housing: 2_500 })
          ],
          { ...ofCase, rolls: [run(LOT, 12_000, { built: 1910 })], whole: { [A]: said } }
        )[A]
      ).toMatchObject({ added: { housing: { squareFeet: 500 } }, moved: [] });
  });

  it('counts words of converted floor that Planning has as added once', () => {
    const of = (converted: number, values = {}) =>
      jobsOf(
        [
          work({ words: [['converted', 'housing', converted]] }, values),
          columns({ housing: 2_000 }, { housing: 2_500 })
        ],
        ofCase
      )[A];
    expect(of(500)).toMatchObject({ added: { housing: { squareFeet: 500 } }, moved: [] });
    expect(of(600)).toMatchObject({
      added: { housing: { squareFeet: 500 } },
      moved: [{ amount: { squareFeet: 600, low: 0 } }]
    });
    // Of a garage made into a home it is the garage.
    expect(of(500, both)).toMatchObject({ added: {}, moved: [{ amount: { squareFeet: 500 } }] });
  });

  it('splits offices 100 to 20 and hotel 0 to 90 into 80 moved and 10 added', () => {
    const uses = { changesUse: 'yes', usesBefore: 'office', usesAfter: 'office,hotel' };
    const of = (values: Record<string, string>) =>
      jobsOf(
        [
          work({}, values),
          columns({ office: 100_000, hotel: 0 }, { office: 20_000, hotel: 90_000 })
        ],
        ofCase
      )[A];
    expect(moves(of(uses))).toEqual([['office', 'hotel', 80_000]]);
    expect(sizes(of(uses).added)).toEqual({ hotel: 10_000 });
    expect(of(uses).flags).toEqual([]);
    // One that the history says adds nothing.
    expect(of({ ...uses, ...NO_ADDITION })).toMatchObject({
      added: {},
      flags: ['planning-set-aside']
    });
  });

  it('shares what falls among the uses that grow, and takes the rest away', () => {
    const values = { ...change('office,retail', 'housing,hotel'), removesFloorArea: 'yes' };
    const job = jobsOf(
      [
        work({}, values),
        columns({ office: 60_000, retail: 40_000 }, { housing: 20_000, hotel: 30_000 })
      ],
      ofCase
    )[A];
    expect(moves(job)).toEqual([
      ['office', 'housing', 12_000],
      ['office', 'hotel', 18_000],
      ['retail', 'housing', 8_000],
      ['retail', 'hotel', 12_000]
    ]);
    expect(sizes(job.removed)).toEqual({ office: 30_000, retail: 20_000 });
    expect(job.removed.office!.mark).toBe('estimated');
    // All of the housing may be of the shops, or none; no more than half of the offices went.
    expect(job.moved[0].amount).toMatchObject({ low: 0, high: 20_000 });
    expect(job.moved[1].amount).toMatchObject({ low: 0, high: 30_000 });
    expect(job.removed.office).toMatchObject({ low: 10_000, high: 50_000 });
    expect(job.removed.retail).toMatchObject({ low: 0, high: 40_000 });
  });

  it('takes what one use lost to two for figures and no shares, so that doubt of them is told', () => {
    // As in 201312305291: each use that grew says how much, and all of it is the whole building.
    const members = [
      work({}, change('industrial', 'institutional,retail')),
      columns({ industrial: 24_000 }, { industrial: 0, institutional: 22_900, retail: 1_100 })
    ];
    const rolls = [run(LOT, 24_000, { built: 1910 })];
    const job = jobsOf(members, { ...ofCase, rolls, whole: { [A]: 'no' } })[A];
    const amounts = job.moved.flatMap((m) => m.amount ?? []);
    expect(amounts).toMatchObject([
      { squareFeet: 22_900, low: 0, mark: 'stated' },
      { squareFeet: 1_100, low: 0, mark: 'stated' }
    ]);
    const sure: Amount = {
      ...{ squareFeet: 9_000, low: 8_000, high: 10_000 },
      ...{ mark: 'stated', source: 'planning', from: ['a'] }
    };
    // None of the doubted floor is in the low.
    expect(rangeOfSum([amounts, sure], spreads).low).toBeLessThan(sure.squareFeet);
  });

  it("reaches the words that Planning's moves are far from", () => {
    const words: Words = [['converted', 'housing', 5_000]];
    const job = jobsOf(
      [
        work({ words }, change('office', 'housing')),
        columns({ office: 40_000, housing: 0 }, { office: 0, housing: 40_000 })
      ],
      ofCase
    )[A];
    expect(job).toMatchObject({
      moved: [{ amount: { squareFeet: 40_000, source: 'planning', low: 5_000 } }],
      flags: ['disagree']
    });
  });

  it('keeps what a job adds and what it moves, each from its own figures', () => {
    const words: Words = [added('housing', 500), ['converted', 'housing', 9_000]];
    const values = { changesUse: 'yes', usesBefore: 'office', usesAfter: 'housing' };
    const job = jobsOf([work({ words }, values)])[A];
    expect(sizes(job.added)).toEqual({ housing: 500 });
    expect(moves(job)).toEqual([['office', 'housing', 9_000]]);
  });
});

describe('what a job takes away', () => {
  const removes = { ...NO_ADDITION, removesFloorArea: 'yes' };

  it('takes it from the words, else says that no source gives it', () => {
    expect(
      sizes(jobsOf([work({ words: [['removed', 'housing', 250]] }, removes)])[A].removed)
    ).toEqual({ housing: 250 });
    expect(jobsOf([work({}, removes)])[A]).toMatchObject({ removed: {}, none: 'no-source' });
  });

  it('keeps floor that the history says is not added or taken away, in doubt', () => {
    const addition = work({ words: [['removed', 'housing', 250]] });
    expect(jobsOf([addition])[A]).toMatchObject({
      removed: { housing: { squareFeet: 250, low: 0 } },
      flags: ['disagree']
    });
    expect(jobsOf([work({ words: [added('housing', 230)] }, removes)])[A]).toMatchObject({
      added: { housing: { squareFeet: 230, low: 0 } },
      flags: ['disagree']
    });
    // Of a change of use alone it is the floor that changes.
    const words: Words = [['removed', 'office', 800]];
    const job = jobsOf([work({ words }, change('office', 'retail'))])[A];
    expect(job).toMatchObject({ removed: {}, flags: [] });
    expect(moves(job)).toEqual([['office', 'retail', 800]]);
  });

  it("keeps the floor lost in the old building beside a new one, and never the new one's", () => {
    const members = [
      work({}, { ...removes, addsFloorArea: 'yes' }),
      building({ lots: LOT, uses: 'housing' }),
      columns({ office: 100_000, housing: 0 }, { office: 20_000, housing: 500_000 })
    ];
    const cases = { ...ofCase.cases, 'permit:201301010001': [CASE] };
    const job = jobsOf(members, { cases })[A];
    expect(sizes(job.removed)).toEqual({ office: 80_000 });
    expect(job).toMatchObject({ added: {}, moved: [] });
    // The job's own floor is the new building's: what was lost stays counted.
    const same = { [`${A} 201301010001`]: 'yes' as const };
    const revision = jobsOf(members, { cases, same })[A];
    expect(sizes(revision.removed)).toEqual({ office: 80_000 });
    expect(revision.notCounted).toBeUndefined();
  });
});

it('puts every permit of every whole job in one job size', () => {
  const members = [...oneJob(work(), work({ id: B })), work({ id: C })];
  const from = sources(members, { cases: {} });
  const jobs = jobsOf(members, { same: { [`${A} ${B}`]: 'yes' } });
  const permits = Object.values(jobs).flatMap((j) => j.permits);
  expect(permits.sort()).toEqual(
    wholeJobs(from.history.projects, from.history.things)
      .flatMap((j) => j.permits)
      .sort()
  );
});
