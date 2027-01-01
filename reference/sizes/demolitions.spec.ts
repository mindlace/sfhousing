import { describe, expect, it } from 'vitest';
import { readDemolitions, sizesOfDemolitions, type DemolitionSources } from './demolitions';
import type { Role } from './figures';
import { thingSizeSchema, type ThingSize } from './form';
import {
  alteration,
  building,
  buildingSources,
  byYear,
  piece,
  planning,
  run,
  spreads,
  type MadeThing
} from './sources-fixture';

const [A, OTHER] = ['permit:201201010001', 'permit:201201010002'];
const [CASE, LOT] = ['case:2012.0001', '0001001'];
type Members = Parameters<typeof buildingSources>[0];
type Options = NonNullable<Parameters<typeof buildingSources>[1]>;

/** A demolition of offices, filed in 2012 and done in 2014. */
const demolition = (
  o: {
    id?: string;
    lots?: string;
    uses?: string;
    state?: string;
  } & Partial<MadeThing> = {}
): Members[number] => [
  {
    key: `permit:${o.id ?? '201201010001'}`,
    values: {
      kind: 'demolition',
      state: o.state ?? 'delivered',
      lots: o.lots ?? LOT,
      usesBefore: o.uses ?? 'office'
    },
    days: o.days ?? { 'permit-filed': '2012-01-01', 'permit-completed': '2014-06-01' },
    figures: o.figures,
    words: o.words
  },
  'one'
];
const old = { built: 1950, builtFirst: 1950 };

/** The sizes of the demolitions, each held to the form. */
function sizesOf(
  members: Members,
  { roomsBefore = {}, ...o }: Options & { roomsBefore?: Record<string, 'night' | 'homes'> } = {}
): Record<string, ThingSize> {
  const from: DemolitionSources = {
    ...buildingSources(members, { cases: {}, rolls: [run(LOT, 8_000, old)], shapes: [], ...o }),
    roomsBefore: new Map(Object.entries(roomsBefore))
  };
  const sizes = sizesOfDemolitions(from, spreads);
  for (const s of sizes) expect(thingSizeSchema.safeParse(s).error, s.thing).toBeUndefined();
  return Object.fromEntries(sizes.map((s) => [s.thing, s]));
}
const before = (columns: Record<string, number>, after: Record<string, number> = {}) =>
  planning({
    ...Object.fromEntries(Object.entries(columns).map(([u, n]) => [`floorAreaBefore:${u}`, n])),
    ...Object.fromEntries(Object.entries(after).map(([u, n]) => [`floorAreaAfter:${u}`, n]))
  });
const uses = (s: ThingSize) =>
  Object.fromEntries(Object.entries(s.byUse).map(([use, a]) => [use, a.squareFeet]));

describe('the roll before the work', () => {
  it('takes the last roll before the work for a building taken down', () => {
    const rolls = [
      run(LOT, 5_000, { ...old, first: 2007, last: 2009 }),
      run(LOT, 8_000, { ...old, first: 2010, last: 2012 }),
      run(LOT, 60_000, { first: 2015, last: 2025 })
    ];
    expect(sizesOf([demolition()], { rolls })[A]).toEqual({
      thing: A,
      side: 'before',
      total: {
        ...{ squareFeet: 8_000, low: 6_400, high: 12_308, mark: 'stated', source: 'roll' },
        from: [`lot:${LOT}`]
      },
      byUse: { office: expect.objectContaining({ squareFeet: 8_000, source: 'one-use' }) },
      parking: null,
      flags: []
    });
  });

  it('counts all the floor of that roll, whenever it was built', () => {
    const rolls = [
      run(LOT, 8_000, {
        built: 1950,
        builtFirst: 1906,
        byYear: byYear({ 1906: 3_000, 1950: 5_000 })
      })
    ];
    expect(sizesOf([demolition()], { rolls })[A].total).toMatchObject({ squareFeet: 8_000 });
  });

  it('passes over a year whose floor is blank, and never reads the new building', () => {
    const rolls = [
      run(LOT, 8_000, { ...old, last: 2011 }),
      run(LOT, 0, { ...old, first: 2012, last: 2013 }),
      run(LOT, 60_000, { first: 2014, last: 2025, built: 2014 })
    ];
    expect(sizesOf([demolition()], { rolls })[A].total).toMatchObject({ squareFeet: 8_000 });
    // Not taken down yet, though the new building is on the roll.
    const open = demolition({ state: 'open', days: { 'permit-filed': '2012-01-01' } });
    expect(sizesOf([open], { rolls })[A].total).toMatchObject({ squareFeet: 8_000 });
    expect(sizesOf([demolition()], { rolls: rolls.slice(1) })[A]).toMatchObject({
      total: null,
      none: 'no-source'
    });
    expect(sizesOf([demolition({ lots: '' })])[A]).toMatchObject({ total: null, none: 'no-lot' });
  });

  it('is not used where another building stood on the lot too', () => {
    const shared = { total: null, none: 'no-source', flags: ['lot-shared'] };
    const other = demolition({ id: '201201010002' });
    expect(sizesOf([demolition(), other])).toMatchObject({ [A]: shared });
    const standing = building({ filed: '1995-01-01', completed: '1997-01-01' });
    expect(sizesOf([demolition(), standing])).toMatchObject({ [A]: shared });
    // Taken down before the flight, which still shows a building that nothing put up since.
    expect(sizesOf([demolition()], { shapes: [piece(LOT)] })).toMatchObject({ [A]: shared });
    const put = building({ filed: '2012-01-01' });
    expect(sizesOf([demolition(), put], { shapes: [piece(LOT)] })[A].flags).toEqual([]);
    // Standing at the flight: itself, or itself and one more.
    const late = demolition({ days: { 'permit-filed': '2022-01-01', 'permit-completed': '2024' } });
    const two = [piece(LOT), piece(LOT, { building: 'another' })];
    expect(sizesOf([late], { shapes: two.slice(1) })[A].flags).toEqual([]);
    expect(sizesOf([late], { shapes: two })).toMatchObject({ [A]: shared });
  });

  it('takes the floor of a lot that was cleared for its demolitions together', () => {
    const cleared = [run(LOT, 9_001, { ...old, last: 2012 }), run(LOT, 60_000, { first: 2016 })];
    const other = demolition({ id: '201201010002' });
    const part = { mark: 'estimated', source: 'roll', from: [`lot:${LOT}`], low: 0 };
    const two = sizesOf([demolition(), other], { rolls: cleared });
    expect(two).toMatchObject({
      [A]: { total: { ...part, squareFeet: 4_501, high: 9_001 }, flags: ['lot-shared'] },
      [OTHER]: { total: { ...part, squareFeet: 4_500, high: 9_001 }, flags: ['lot-shared'] }
    });
    expect(uses(two[A])).toEqual({ office: 4_501 });
    // By the homes that both state.
    const homes = (n: number) => ({ figures: { homesRemoved: n } });
    const byHomes = sizesOf(
      [demolition(homes(2)), demolition({ id: '201201010002', ...homes(1) })],
      {
        rolls: cleared
      }
    );
    expect([A, OTHER].map((key) => byHomes[key].total!.squareFeet)).toEqual([6_001, 3_000]);
    // One alone on a lot where the flight shows what no permit of the history put up.
    const one = sizesOf([demolition()], { rolls: cleared, shapes: [piece(LOT)] })[A];
    expect(one).toMatchObject({ total: { squareFeet: 9_001, low: 0 }, flags: ['lot-shared'] });
  });

  it('takes no such floor where something older may still stand', () => {
    const cleared = [run(LOT, 9_000, { ...old, last: 2012 }), run(LOT, 60_000, { first: 2016 })];
    const other = demolition({ id: '201201010002' });
    const of = (members: Members, rolls = cleared) => sizesOf(members, { rolls })[A];
    const shared = { total: null, none: 'no-source', flags: ['lot-shared'] };
    // The last roll still shows a building of 1950.
    expect(of([demolition(), other], [run(LOT, 9_000, old)])).toMatchObject(shared);
    // One of the two is not done.
    const open = demolition({ id: '201201010002', days: { 'permit-filed': '2012-01-01' } });
    expect(of([demolition(), open])).toMatchObject(shared);
    // A building of the history was there before them.
    const standing = building({ filed: '1995-01-01', completed: '1997-01-01' });
    expect(of([demolition(), other, standing])).toMatchObject(shared);
    // No roll is later than the work.
    const done = { 'permit-filed': '2012-01-01', 'permit-completed': '2025-06-01' };
    expect(of([demolition(), demolition({ id: '201201010002', days: done })])).toMatchObject(
      shared
    );
  });

  it('is split as a building is: by its words, else unknown, and by how rooms were let', () => {
    const of = (uses: string, o: Partial<MadeThing> = {}, more = {}) =>
      sizesOf([demolition({ uses, ...o })], more)[A];
    expect(uses(of('office,retail'))).toEqual({ unknown: 8_000 });
    expect(uses(of('office,retail', { words: [['removed', 'office', 6_000]] }))).toEqual({
      office: 6_000,
      retail: 2_000
    });
    expect(uses(of('housing,hotel', {}, { roomsBefore: { [A]: 'night' } }))).toEqual({
      hotel: 8_000
    });
    const coded = { codes: { [A]: ['S-2'] }, texts: { [A]: ['demolish offices'] } };
    expect(of('office,industrial', {}, coded)).toMatchObject({
      byUse: { office: { squareFeet: 8_000 } },
      flags: ['code-only-use']
    });
  });
});

describe('a figure in words or on a list', () => {
  it('comes after the roll', () => {
    const stated = demolition({ words: [['removed', 'office', 6_000]] });
    expect(sizesOf([stated])[A].total).toMatchObject({ squareFeet: 8_000, source: 'roll' });
    expect(sizesOf([stated], { rolls: [] })[A]).toMatchObject({
      total: { squareFeet: 6_000, source: 'words', low: 3_000, high: 12_000 },
      byUse: { office: { squareFeet: 6_000 } },
      flags: []
    });
    // A use that no figure names is not sized.
    const shops = demolition({ uses: 'office,retail', words: [['removed', 'office', 6_000]] });
    const some = sizesOf([shops], { rolls: [] })[A];
    expect(uses(some)).toEqual({ office: 6_000 });
    expect(some.flags).toEqual(['use-without-column']);
    // A figure of no known use may hold it, and the roll does.
    const all = demolition({ uses: 'office,retail', words: [['removed', 'unknown', 6_000]] });
    expect(sizesOf([all], { rolls: [] })[A].flags).toEqual([]);
    expect(sizesOf([shops])[A].flags).not.toContain('use-without-column');
    // Its own figure, whatever else stood on the lot.
    const other = demolition({ id: '201201010002' });
    expect(sizesOf([stated, other])).toMatchObject({
      [A]: { total: { squareFeet: 6_000 }, flags: ['lot-shared'] },
      [OTHER]: { total: null }
    });
  });

  it('is taken off what a cleared lot held for the others of it', () => {
    const cleared = [run(LOT, 9_000, { ...old, last: 2012 }), run(LOT, 60_000, { first: 2016 })];
    const stated = demolition({ words: [['removed', 'office', 6_000]] });
    const sizes = sizesOf([stated, demolition({ id: '201201010002' })], { rolls: cleared });
    expect(sizes).toMatchObject({
      [A]: { total: { squareFeet: 6_000, source: 'words' } },
      [OTHER]: { total: { squareFeet: 3_000, source: 'roll', low: 0 } }
    });
  });

  it('is of the side that the question finds, not the one that the history read', () => {
    const words = { words: [['after', 'office', 6_000]] as MadeThing['words'] };
    const of = (side: Role['side']) =>
      sizesOf([demolition(words)], { rolls: [], role: () => ({ side, before: null }) })[A].total;
    expect(of('removed')).toMatchObject({ squareFeet: 6_000 });
    expect(of('before')).toMatchObject({ squareFeet: 6_000 });
    expect(of('after')).toBeNull();
  });
});

describe("Planning's floor before the work", () => {
  const cases = { [A]: [CASE] };

  it('goes before the roll, by use, with its parking apart', () => {
    const columns = { office: 7_000, retail: 2_000, housing: 0, parking: 900 };
    const s = sizesOf([demolition(), building(), before(columns, { housing: 40_000 })], {
      cases: { ...cases, 'permit:201301010001': [CASE] }
    })[A];
    expect(s).toMatchObject({
      total: { squareFeet: 9_000, source: 'planning' },
      parking: { squareFeet: 900 },
      flags: []
    });
    expect(uses(s)).toEqual({ office: 7_000, retail: 2_000 });
    expect(s.total!.from).toEqual([
      `figure#${CASE}:floorAreaBefore:office:7000`,
      `figure#${CASE}:floorAreaBefore:retail:2000`
    ]);
  });

  it('reaches the roll where the two disagree', () => {
    const s = sizesOf([demolition(), before({ office: 30_000 })], { cases })[A];
    expect(s.total).toMatchObject({ squareFeet: 30_000, low: 8_000 });
    expect(s.byUse.office).toEqual(s.total);
    expect(s.flags).toEqual(['disagree']);
  });

  it('is parted among the demolitions of the case that nothing else sizes', () => {
    const both = { [A]: [CASE], [OTHER]: [CASE] };
    const of = (
      [one, two]: [Parameters<typeof demolition>[0], Parameters<typeof demolition>[0]],
      columns: Record<string, number>,
      o: Options = {},
      ...more: Members
    ) =>
      sizesOf(
        [
          demolition(one),
          demolition({ id: '201201010002', lots: '0001002', ...two }),
          before(columns, { housing: 40_000 }),
          ...more
        ],
        { cases: both, rolls: [], ...o }
      );
    const ids = (...columns: string[]) => columns.map((c) => `figure#${CASE}:floorAreaBefore:${c}`);
    // Offices to the one that names them, evenly where two do; any part may be the whole.
    const offices = of([{}, { uses: 'office,industrial' }], { office: 8_000, industrial: 5_000 });
    const part = { mark: 'estimated', source: 'planning-share-stated', low: 0, high: 13_000 };
    expect(offices[A]).toMatchObject({
      total: { ...part, squareFeet: 4_000, from: ids('office:8000', 'industrial:5000') },
      flags: []
    });
    // The high of a part is its own where that is over the whole.
    expect(offices[OTHER].total).toMatchObject({ ...part, squareFeet: 9_000, high: 18_000 });
    expect(uses(offices[OTHER])).toEqual({ office: 4_000, industrial: 5_000 });
    // By the homes that both state.
    const homes = (homesRemoved: number) => ({ uses: 'housing', figures: { homesRemoved } });
    const flats = of([homes(3), homes(1)], { housing: 4_000, parking: 500 });
    expect([A, OTHER].map((key) => flats[key].total?.squareFeet)).toEqual([3_000, 1_000]);
    // All over both where the uses would leave one with nothing.
    const plain = of([{}, { uses: '' }], { office: 8_000 });
    expect([A, OTHER].map((key) => plain[key].total?.squareFeet)).toEqual([4_000, 4_000]);
    // Less what the roll shows of the other.
    const rolls = [run('0001002', 5_000, old)];
    const rest = of([{}, {}], { office: 8_000 }, { rolls });
    expect(rest[OTHER]).toMatchObject({ total: { squareFeet: 5_000, source: 'roll' } });
    expect(rest[A].total).toMatchObject({ squareFeet: 3_000, low: 0, high: 6_000 });
    // Too little is left to be floor; a use that stays; another work on what stood there.
    expect(of([{}, {}], { office: 5_200 }, { rolls })[A].total).toBeNull();
    expect(of([{}, {}], { housing: 40_000 })[A].total).toBeNull();
    const third = alteration({ id: '201001010001' });
    const cases = { ...both, [third[0].key]: [CASE] };
    expect(of([{}, {}], { office: 8_000 }, { cases }, third)[A].total).toBeNull();
    // Over 2,000 square feet a home: it is of more than these 4.
    expect(of([homes(3), homes(1)], { housing: 9_000 })[A].total).toBeNull();
    // One of shops took none. Of one that may have held homes and states no count, nothing is told.
    expect(of([homes(3), { uses: 'retail' }], { housing: 7_000 })[A].total).toBeNull();
    for (const uses of ['housing', ''])
      expect(of([homes(3), { uses }], { housing: 9_000 })[A].total?.squareFeet).toBe(4_500);
    // The homes of one that a roll sizes are in the figure too.
    const sized = of([homes(1), homes(3)], { housing: 7_500 }, { rolls });
    expect([A, OTHER].map((key) => sized[key].total?.squareFeet)).toEqual([2_500, 5_000]);
  });

  it('parts no more of a case than is left by what another case gives its demolitions', () => {
    // As 1999.603: the second demolition goes by a case of its own, and is of this one too.
    const [other, third] = ['case:2012.0002', 'permit:201201010003'];
    const s = sizesOf(
      [
        demolition(),
        demolition({ id: '201201010002', lots: '0001002' }),
        demolition({ id: '201201010003', lots: '0001003' }),
        planning({ 'floorAreaBefore:office': 100_000 }),
        planning({ 'floorAreaBefore:office': 20_000 }, { id: '2012.0002' })
      ],
      { cases: { [A]: [CASE], [OTHER]: [other, CASE], [third]: [other, CASE] }, rolls: [] }
    );
    expect([A, OTHER, third].map((key) => s[key].total?.squareFeet)).toEqual([
      80_000, 10_000, 10_000
    ]);
  });

  it('gives no part of a site that mostly stays to a lot that could not hold it', () => {
    // As the Produce Market: 336,774 square feet, of which two sheds are taken down.
    const [shed, hall] = [A, OTHER];
    const open = { state: 'open', days: { 'permit-filed': '2024-01-01' }, uses: 'industrial' };
    const from = (texts: Record<string, string[]>, o: Options = {}): DemolitionSources => ({
      ...buildingSources(
        [
          demolition(open),
          demolition({ id: '201201010002', lots: '0001002', ...open }),
          before({ industrial: 40_000 }, { industrial: 90_000 })
        ],
        {
          ...{ cases: { [shed]: [CASE], [hall]: [CASE] }, rolls: [], texts },
          // 5,382 and 21,528 square feet on the ground.
          shapes: [piece(LOT), piece('0001002', { footprint: 2_000, volume: 16_000 })],
          ...o
        }
      ),
      roomsBefore: new Map()
    });
    const of = (...args: Parameters<typeof from>) =>
      readDemolitions(from(...args), spreads).map(({ size, looked }) => ({
        ...{ total: size.total?.squareFeet ?? null, none: size.none, flags: size.flags },
        planning: looked[0]
      }));
    const stories = (one: string, two: string) => ({ [shed]: [one], [hall]: [two] });
    // The least the footprint times the stories has been is 0.8 of the floor: 6,727 and 26,910.
    const [aside, kept] = of(stories('demo (e) type vb 1 story market', 'demo one-story hall'));
    expect(aside).toEqual({
      ...{ total: null, none: 'no-source', flags: ['planning-set-aside'] },
      planning: {
        source: 'planning',
        gives: { byUse: { industrial: 20_000 } },
        why: 'over-its-lots'
      }
    });
    // The other has its own part and no more.
    expect(kept).toMatchObject({ total: 20_000, flags: [] });
    expect(of(stories('demo 2 stories', 'demo'))[0].total).toBeNull();
    expect(of(stories('demo 3 stories', 'demo'))[0].total).toBe(20_000);
    // By the volume where no stories are told: 10,764 square feet, at the most 21,528.
    expect(of({})[0].total).toBe(20_000);
    expect(of({}, { shapes: [piece(LOT, { volume: 3_000 })] })[0].total).toBeNull();
    // Nothing shows what stood there: no shape, a strip of a neighbour's, or a new building in its
    // place, as at 3776479.
    for (const shapes of [
      [],
      [piece(LOT, { footprint: 10, volume: 200 })],
      [piece(LOT), piece(LOT, { building: 'new', afterFlight: true })]
    ])
      expect(of({}, { shapes })[0].total).toBe(20_000);
  });

  it('is set aside where it is of more than the demolition', () => {
    const aside = { total: { squareFeet: 8_000, source: 'roll' }, flags: ['planning-set-aside'] };
    const two = demolition({ id: '201201010002', lots: '0001002' });
    const columns = before({ office: 30_000 });
    const of = (other: Members[number]) =>
      sizesOf([demolition(), other, columns], { cases: { ...cases, [other[0].key]: [CASE] } });
    expect(of(two)).toMatchObject({ [A]: aside });
    expect(of(alteration({ id: '201001010001' }))).toMatchObject({ [A]: aside });
    // The very same floor stands after the work: what is taken down is something else.
    const garage = before({ office: 30_000 }, { office: 30_000 });
    expect(sizesOf([demolition(), garage], { cases })).toMatchObject({ [A]: aside });
    // A count of homes, not floor.
    expect(sizesOf([demolition(), before({ housing: 2 })], { cases })).toMatchObject({
      [A]: aside
    });
  });
});

describe('a garage that is taken down', () => {
  const form = { formUses: { [A]: { before: ['prkng garage/private'], after: [null] } } };
  const total = { squareFeet: 0, low: 0, high: 0, source: 'form', from: [`form:${A}`] };

  it('is parking and no floor, by what its form says of the building before the work', () => {
    const garage = sizesOf([demolition({ uses: '' })], form)[A];
    expect(garage).toMatchObject({ total, parking: { squareFeet: 8_000, source: 'roll' } });
    expect(garage).toMatchObject({ byUse: {}, flags: [] });
    const bare = sizesOf([demolition({ uses: '' })], { ...form, rolls: [] })[A];
    expect(bare).toMatchObject({ total, parking: null });
    expect(bare).not.toHaveProperty('none');
    const homes = demolition({ uses: '', figures: { homesRemoved: 1 } });
    expect(sizesOf([homes], form)[A].total?.source).toBe('roll');
    // What the form says of the lot after the work is of no garage that stood.
    const after = { formUses: { [A]: { before: [null], after: ['prkng garage/private'] } } };
    expect(sizesOf([demolition({ uses: '' })], after)[A].total?.source).toBe('roll');
  });

  it('has its share of a cleared lot as parking, and leaves the other its own', () => {
    const rolls = [run(LOT, 9_000, { ...old, last: 2012 }), run(LOT, 60_000, { first: 2016 })];
    const two = [demolition({ uses: '' }), demolition({ id: '201201010002' })];
    const [without, sizes] = [sizesOf(two, { rolls }), sizesOf(two, { rolls, ...form })];
    expect(without[A].total?.squareFeet).toBe(4_500);
    expect(sizes[A]).toMatchObject({ total, byUse: {}, parking: without[A].total });
    expect(sizes[OTHER]).toEqual(without[OTHER]);
  });
});

it('gives every demolition a size or a reason, a given up one too, and no other thing', () => {
  const ended = demolition({ id: '201201010009', state: 'ended', lots: '0001009' });
  const sizes = sizesOf([demolition(), ended, building(), alteration({ id: '201001010001' })]);
  expect(Object.keys(sizes)).toEqual([A, 'permit:201201010009']);
  // A given up demolition is no other building on the lot of the one done.
  const same = demolition({ id: '201201010009', state: 'ended' });
  expect(sizesOf([demolition(), same])[A].flags).toEqual([]);
});
