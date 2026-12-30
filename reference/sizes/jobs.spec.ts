import { describe, expect, it } from 'vitest';
import { wholeJobs, type WholeJob } from '../history/whole-jobs';
import type { FloorUse } from '../lib/uses';
import type { Role } from './figures';
import { jobSizeSchema, type ByUse, type JobSize } from './form';
import { floorGroups, sizesOfJobs, type JobSources } from './jobs';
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
type Said = 'yes' | 'no' | 'unsure';
type Members = Parameters<typeof sources>[0];
type Options = NonNullable<Parameters<typeof sources>[1]> & {
  /** What is said of two permits, `<a> <b>`; a pair that is not here may not be one floor. */
  same?: Record<string, Said>;
  rooms?: Record<string, { before: Rooms; after: Rooms }>;
  relation?: JobSources['relation'];
  /** What the question finds of a figure, by its square feet. */
  roles?: Record<number, Role>;
  /** The descriptions of a permit. */
  texts?: Record<string, string>;
};

/** What each job changes, by its counted permit, held to the form. */
function jobsOf(
  members: Members,
  { same = {}, rooms = {}, relation, roles = {}, texts = {}, ...o }: Options = {}
): Record<string, JobSize> {
  const from = sources(members, { cases: {}, rolls: [], shapes: [], ...o });
  const pairs = Object.keys(same).map((pair) => {
    const [a, b] = pair.split(' ').map((id) => `permit:${id}`);
    return { a, b, kind: 'works' as const };
  });
  const jobs = sizesOfJobs(
    {
      ...from,
      relation: relation ?? from.relation,
      role: (f) => roles[f.squareFeet] ?? from.role(f),
      pairs,
      same: (a, b) =>
        same[`${a.slice(7)} ${b.slice(7)}`] ?? same[`${b.slice(7)} ${a.slice(7)}`] ?? 'no',
      rooms: new Map(Object.entries(rooms).map(([id, r]) => [`permit:${id}`, r])),
      wordsOf: (key) => ({ texts: [texts[key.slice(7)] ?? ''], codes: [] })
    },
    spreads
  );
  for (const j of jobs) expect(jobSizeSchema.safeParse(j).error, j.id).toBeUndefined();
  return Object.fromEntries(jobs.map((j) => [j.id, j]));
}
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

  const rolls = [
    run(LOT, 2_000, { last: 2010 }),
    run(LOT, 0, { first: 2011, last: 2012 }),
    run(LOT, 3_700, { first: 2013 })
  ];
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
      jobsOf([work({ words: [[side, use, 9_000]] }, change('industrial', 'office'))], { roles })[A];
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

  it('moves the whole building when every use changes', () => {
    const rolls = [run(LOT, 12_000, { built: 1910 })];
    const office = work({}, change('office', 'housing'));
    const job = jobsOf([office], { rolls })[A];
    expect(job.moved).toEqual([
      {
        from: 'office',
        to: 'housing',
        amount: expect.objectContaining({
          // Nothing says that it is the whole building.
          ...{ squareFeet: 12_000, low: 0, source: 'whole-building', basis: 'roll' },
          from: [`lot:${LOT}`]
        })
      }
    ]);
    const mixed = work({}, change('office,retail', 'housing'));
    expect(moves(jobsOf([mixed], { rolls })[A])).toEqual([['unknown', 'housing', 12_000]]);
    // Planning gives the floor after the work alone, and this work adds none.
    const after = columns({ office: 0 }, { housing: 11_000 });
    expect(jobsOf([office, after], { ...ofCase, rolls })[A].moved[0].amount).toMatchObject({
      ...{ squareFeet: 11_000, source: 'whole-building', basis: 'planning' }
    });
    // The lot holds another building, and the roll is of both.
    const two = [piece(LOT), piece(LOT, { building: 'another' })];
    expect(jobsOf([office], { rolls, shapes: two })[A]).toMatchObject({
      moved: [{ amount: null, none: 'part-of-building-not-said' }],
      flags: ['lot-shared']
    });
  });

  it('moves no whole building where the roll or the words show that a part of it changes', () => {
    const office = change('office', 'retail');
    const of = (text: string, o: Partial<ReturnType<typeof run>> = {}, more: Members = []) =>
      moves(
        jobsOf([work({}, office), ...more], {
          rolls: [run(LOT, 90_000, { built: 1910, ...o })],
          texts: { [A]: text }
        })[A]
      )[0][2];
    const part = 'part-of-building-not-said';
    expect(of('change of use from office to bar', { useCodes: { COMO: 90_000 } })).toBe(90_000);
    // The roll shows homes, or a use that the job does not change.
    expect(of('', { useCodes: { COMH: 90_000 } })).toBe(part);
    expect(of('', { useCodes: { COMO: 60_000, IND: 30_000 } })).toBe(part);
    expect(of('', { homes: 12 })).toBe(part);
    expect(of('', { homes: 1 })).toBe(90_000);
    expect(of('', { useCodes: { COMM: 90_000, IND: 0 } })).toBe(90_000);
    for (const text of ['48th fl assembly', 'g/f: to retail', 'suite 533', 'vacant office space'])
      expect(of(text), text).toBe(part);
    expect(of('convert the entire building, new stair to 2nd floor')).toBe(90_000);
    // Two jobs make the same change on the lot, each in a part.
    expect(of('', {}, [work({ id: B }, office)])).toBe(part);
    expect(of('', {}, [work({ id: B }, change('retail', 'office'))])).toBe(90_000);
    // One of the two is of the whole building by its words.
    expect(of('all floors to retail', {}, [work({ id: B }, office)])).toBe(90_000);
  });

  it('gives no size when part of a building changes and nothing says how much', () => {
    const rolls = [run(LOT, 12_000, { built: 1910 })];
    const job = jobsOf([work({}, change('office,retail', 'office,medical'))], { rolls })[A];
    expect(job.moved).toEqual([
      { from: 'retail', to: 'medical', amount: null, none: 'part-of-building-not-said' }
    ]);
    expect(job.none).toBeUndefined();
  });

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

  it('parts a garage made into a home from what the same job adds', () => {
    const both = { homesFromGarage: 'yes' };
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

  it('splits offices 100 to 20 and hotel 0 to 90 into 80 moved and 10 added', () => {
    const both = { changesUse: 'yes', usesBefore: 'office', usesAfter: 'office,hotel' };
    const of = (values: Record<string, string>) =>
      jobsOf(
        [
          work({}, values),
          columns({ office: 100_000, hotel: 0 }, { office: 20_000, hotel: 90_000 })
        ],
        ofCase
      )[A];
    expect(moves(of(both))).toEqual([['office', 'hotel', 80_000]]);
    expect(sizes(of(both).added)).toEqual({ hotel: 10_000 });
    expect(of(both).flags).toEqual([]);
    // One that the history says adds nothing.
    expect(of({ ...both, ...NO_ADDITION })).toMatchObject({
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
