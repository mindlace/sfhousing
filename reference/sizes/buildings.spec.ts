import { describe, expect, it } from 'vitest';
import { buildingInputs, repeatsOf, sizesOfBuildings, totalOf } from './buildings';
import { thingSizeSchema, type ThingSize } from './form';
import {
  building,
  buildingSources,
  byYear,
  made,
  OFFICES,
  piece,
  planning,
  run,
  spreads,
  type MadeBuilding
} from './sources-fixture';

const [A, B] = ['permit:201301010001', 'permit:201301010002'];
const CASE = 'case:2012.0001';
/** 8.1 m high: too low for 5 stories to be the shape's, but not for their floor. */
const LOW = piece('0001001', { volume: 4_050 });
type Options = NonNullable<Parameters<typeof buildingSources>[1]>;
type Members = Parameters<typeof buildingSources>[0];

/** The sizes of the buildings, each held to the form. */
function sizesOf(members: Members, o: Options = {}): Record<string, ThingSize> {
  const sizes = sizesOfBuildings(buildingSources(members, o), spreads);
  for (const s of sizes) expect(thingSizeSchema.safeParse(s).error, s.thing).toBeUndefined();
  return Object.fromEntries(sizes.map((s) => [s.thing, s]));
}
const sizeOf = (o: MadeBuilding, columns: Record<string, number> | null, more: Options = {}) =>
  sizesOf(columns ? [building(o), planning(columns)] : [building(o)], {
    ...(columns ? {} : { cases: {} }),
    ...more
  })[A];

describe("a finished building's total", () => {
  it("takes Planning's figure before the roll and the shape", () => {
    expect(sizeOf({}, OFFICES)).toMatchObject({
      total: { squareFeet: 10_000, source: 'planning', mark: 'stated' },
      byUse: { office: { squareFeet: 9_000 }, retail: { squareFeet: 1_000 } },
      parking: null,
      flags: []
    });
  });

  it('takes the roll, then the shape, then footprint times stories, then none', () => {
    const of = (o: MadeBuilding, more: Options = {}) => sizeOf(o, null, more);
    expect(of({}).total).toMatchObject({
      squareFeet: 11_000,
      source: 'roll',
      mark: 'stated',
      from: ['lot:0001001']
    });
    // 4,000 m3 at 4 m a floor.
    expect(of({}, { rolls: [] }).total).toMatchObject({
      squareFeet: 10_764,
      source: 'shape',
      mark: 'estimated'
    });
    // Too low for 5 stories, so 500 m2 x 5, scaled by 1.25.
    expect(of({ stories: 5 }, { rolls: [], shapes: [LOW] }).total).toMatchObject({
      squareFeet: 21_528,
      source: 'footprint'
    });
    const none = { rolls: [], shapes: [] };
    expect(of({}, none)).toMatchObject({ total: null, none: 'no-source', byUse: {} });
    expect(of({ lots: '' })).toMatchObject({ total: null, none: 'no-lot' });
  });

  it('takes words for the whole of it where nothing else gives a size', () => {
    const words = { uses: 'office', words: [['after', 'office', 12_000]] } as MadeBuilding;
    const none = { rolls: [], shapes: [] };
    expect(sizeOf(words, null, none)).toMatchObject({
      total: { squareFeet: 12_000, source: 'words' },
      byUse: { office: { squareFeet: 12_000 } }
    });
    // A finished building is more often something else than what its form said.
    expect(sizeOf(words, null).total).toMatchObject({ squareFeet: 11_000, source: 'roll' });
    // The shops alone are not the building.
    expect(sizeOf({ ...words, uses: 'office,retail' }, null, none).total).toBeNull();
    const from = buildingSources([building(words)], { cases: {}, ...none });
    const b = buildingInputs(from, spreads, new Map()).get(A)!;
    expect(totalOf(b, spreads).looked.find((l) => l.source === 'words')!.why).toBe('used');
  });

  it('does not size apartments over shops by a case that gives the shops alone', () => {
    const size = sizeOf(
      { uses: 'housing,retail' },
      { 'floorAreaAfter:retail': 3_000 },
      { rolls: [run('0001001', 42_000)], shapes: [piece('0001001', { volume: 15_000 })] }
    );
    expect(size).toMatchObject({
      total: { squareFeet: 42_000, source: 'roll' },
      flags: ['use-without-column']
    });
    expect(size.byUse).toMatchObject({
      retail: { squareFeet: 3_000, source: 'planning', mark: 'stated' },
      housing: { squareFeet: 39_000, source: 'roll', mark: 'estimated' }
    });
  });

  it("keeps Planning's total when only the shops have no column", () => {
    const size = sizeOf({}, { 'floorAreaAfter:office': 9_000 });
    expect(size).toMatchObject({
      total: { squareFeet: 9_000, source: 'planning' },
      flags: ['use-without-column']
    });
    expect(Object.keys(size.byUse)).toEqual(['office']);
  });

  it('does not size a building finished in 2024 by the shape of the old one', () => {
    const late = { completed: '2024-05-01' };
    expect(sizeOf(late, null, { rolls: [] })).toMatchObject({ total: null, none: 'no-source' });
    const shapes = [piece('0001001', { afterFlight: true })];
    expect(sizeOf(late, null, { rolls: [], shapes }).total).toMatchObject({
      squareFeet: 8_611,
      source: 'footprint'
    });
  });

  it('passes over a roll whose year built is of the building before', () => {
    const roll = (built: number) =>
      sizeOf({}, null, { rolls: [run('0001001', 11_000, { built })], shapes: [] }).total;
    expect(roll(2012)).toMatchObject({ squareFeet: 11_000 });
    expect(roll(2011)).toBeNull();
  });

  it('sets aside a total five times the roll and the shape', () => {
    const times = (n: number) =>
      sizeOf({}, { 'floorAreaAfter:office': 9_900 * n, 'floorAreaAfter:retail': 1_100 * n });
    expect(times(5)).toMatchObject({
      total: { squareFeet: 11_000, source: 'roll' },
      // The columns still say how the uses compare.
      byUse: {
        office: { squareFeet: 9_900, source: 'planning', mark: 'estimated' },
        retail: { squareFeet: 1_100, source: 'planning', mark: 'estimated' }
      },
      flags: ['planning-set-aside']
    });
    expect(times(2)).toMatchObject({ total: { squareFeet: 22_000, source: 'planning' } });
  });

  it('widens the high to a roll far above Planning, and says they disagree', () => {
    const size = sizeOf(
      { uses: 'office' },
      { 'floorAreaAfter:office': 91_300 },
      { rolls: [run('0001001', 230_000)], shapes: [] }
    );
    const total = { squareFeet: 91_300, low: 70_679, high: 230_000, source: 'planning' };
    expect(size).toMatchObject({ total, byUse: { office: total }, flags: ['disagree'] });
  });

  it('holds no better source to footprint times stories, which goes by a shape not its own', () => {
    // 500 m2 x 40 stories is 172,222 square feet; 8 m is too low for them.
    const size = sizeOf({ uses: 'office', stories: 40 }, null);
    expect(size).toMatchObject({ total: { squareFeet: 11_000, high: 16_923 }, flags: [] });
  });

  it('passes over the roll of a lot with two buildings, and shares their shape by stories', () => {
    const two: Members = [
      building({ stories: 3, project: 'one' }),
      building({ id: '201301010002', stories: 1, project: 'two' })
    ];
    const sizes = sizesOf(two, { cases: {} });
    // 10,764 square feet by 3 and 1 stories; the spread of such a part is 0.8 to 1.25.
    expect(sizes[A]).toMatchObject({
      total: {
        squareFeet: 8_073,
        low: 6_458,
        high: 10_091,
        source: 'shape-share',
        mark: 'estimated'
      },
      flags: ['lot-shared']
    });
    expect(sizes[B].total).toMatchObject({ squareFeet: 2_691, source: 'shape-share' });
    // Its own, not a share's of a figure.
    const wide = { ...spreads, lotShare: { ...spreads.lotShare, low: 0.5, high: 2 } };
    const [first] = sizesOfBuildings(buildingSources(two, { cases: {} }), wide);
    expect(first.total).toMatchObject({ squareFeet: 8_073, low: 4_037, high: 16_146 });
  });

  it('shares a shape over the buildings that it shows, and no others', () => {
    const beside = (o: MadeBuilding) =>
      sizesOf([building(), building({ id: '201301010002', project: 'two', ...o })], { cases: {} })[
        A
      ];
    for (const other of [{ state: 'open' }, { completed: '2024-05-01' }] as MadeBuilding[])
      expect(beside(other)).toMatchObject({
        total: { squareFeet: 10_764, source: 'shape' },
        flags: []
      });
    expect(beside({ state: 'ended' }).total).toMatchObject({ source: 'roll' });
    // Reached over a lot that a third shares with each.
    const [first, second] = [
      building({ lots: '0001001' }),
      building({ id: '201301010002', lots: '0001002', project: 'two' })
    ];
    const third = building({ id: '201301010003', lots: '0001001,0001002', project: 'three' });
    const chain = sizesOf([first, second, third], {
      cases: {},
      shapes: [piece('0001001'), piece('0001002')]
    });
    expect(Object.values(chain).map((s) => s.total?.squareFeet)).toEqual([7_176, 7_176, 7_176]);
  });

  it('gives Planning and its share their own sources, and parking apart from the total', () => {
    const columns = { 'floorAreaAfter:office': 40_000, 'floorAreaAfter:parking': 8_000 };
    const alone = sizeOf({ uses: 'office' }, columns, { rolls: [] });
    expect(alone.parking).toMatchObject({ squareFeet: 8_000, source: 'planning' });
    expect(alone.total).toMatchObject({ squareFeet: 40_000, source: 'planning' });
    const two = sizesOf(
      [
        building({ uses: 'office' }),
        building({ id: '201301010002', uses: 'office', lots: '0001002' }),
        planning(columns)
      ],
      {
        cases: { [A]: [CASE], [B]: [CASE] },
        shapes: [piece('0001001'), piece('0001002', { volume: 12_000 })],
        rolls: []
      }
    );
    expect(two[A]).toMatchObject({
      total: { squareFeet: 10_000, source: 'planning-share', mark: 'estimated' },
      byUse: { office: { squareFeet: 10_000, source: 'planning-share' } },
      parking: { squareFeet: 2_000, source: 'planning-share' }
    });
    expect(two[B].total).toMatchObject({ squareFeet: 30_000 });
  });

  it('gives the offices of a project to the one building whose permit names them', () => {
    const sizes = sizesOf(
      [
        building({ uses: 'housing' }),
        building({ id: '201301010002', uses: 'office', lots: '0001002' }),
        planning({ 'floorAreaAfter:housing': 30_000, 'floorAreaAfter:office': 20_000 })
      ],
      { cases: { [A]: [CASE], [B]: [CASE] }, shapes: [], rolls: [] }
    );
    expect(sizes[A].byUse).toMatchObject({ housing: { squareFeet: 30_000 } });
    expect(sizes[B].byUse).toMatchObject({ office: { squareFeet: 20_000 } });
    expect(Object.keys({ ...sizes[A].byUse, ...sizes[B].byUse })).toEqual(['housing', 'office']);
  });

  it('says that a figure was not shared, and never that there is no source', () => {
    const open = { uses: 'housing', state: 'open', completed: null };
    const of = (homes: (number | null)[]) =>
      sizesOf(
        [
          building({ ...open, homes: homes[0] }),
          building({ ...open, homes: homes[1], id: '201301010002', lots: '0001002' }),
          planning({ 'floorAreaAfter:housing': 100_000 })
        ],
        { cases: { [A]: [CASE], [B]: [CASE] }, rolls: [], shapes: [] }
      );
    expect(of([20, null])[A]).toMatchObject({
      total: null,
      none: 'not-shared',
      flags: ['planning-not-shared']
    });
    // 25,000 with the range of a share by what is stated.
    expect(of([20, 60])[A]).toMatchObject({
      total: { squareFeet: 25_000, low: 12_500, high: 50_000, source: 'planning-share-stated' },
      flags: []
    });
  });

  it('takes a share by what is stated only after the roll and the shape of its own', () => {
    const homes = { uses: 'housing', homes: 20 };
    const open = { ...homes, id: '201301010002', state: 'open', completed: null, lots: '0001002' };
    const of = (o: MadeBuilding, more: Options) =>
      sizesOf(
        [
          building({ ...homes, ...o }),
          building(open),
          planning({ 'floorAreaAfter:housing': 50_000, 'floorAreaAfter:parking': 6_000 })
        ],
        { cases: { [A]: [CASE], [B]: [CASE] }, ...more }
      );
    const byRoll = of({}, { rolls: [run('0001001', 11_000)] });
    expect(byRoll[A]).toMatchObject({
      // 25,000 is no source, so it moves no range either.
      total: { squareFeet: 11_000, low: 7_333, high: 22_000, source: 'roll' },
      byUse: { housing: { squareFeet: 11_000, source: 'one-use', basis: 'roll' } },
      parking: null,
      flags: []
    });
    expect(of({}, { rolls: [] })[A].total).toMatchObject({ source: 'shape' });
    // The other's part is what it was.
    const half = { squareFeet: 25_000, source: 'planning-share-stated' };
    expect(byRoll[B]).toMatchObject({ total: half, parking: { squareFeet: 3_000 } });
    // Before footprint times stories, which goes by a shape too low for it.
    expect(of({ stories: 5 }, { rolls: [], shapes: [LOW] })[A].total).toMatchObject({
      source: 'planning-share-stated'
    });
  });

  it('sets aside footprint times stories where its volume is too low for that much floor', () => {
    // The shape's range ends at 0.5 of 4 m a floor. By the scaled size it is 2.03 m at 5 stories,
    // and 1.69 at 6.
    const of = (stories: number) =>
      sizeOf({ uses: 'office', stories }, null, { rolls: [], shapes: [LOW] });
    expect(of(5)).toMatchObject({ total: { source: 'footprint' }, flags: [] });
    expect(of(6)).toMatchObject({
      total: null,
      none: 'no-source',
      flags: ['footprint-set-aside']
    });
    // Built after the flight: the piece has a volume all the same.
    const late = (stories: number) =>
      sizeOf({ uses: 'office', stories, completed: '2024-05-01' }, null, {
        rolls: [],
        shapes: [{ ...LOW, afterFlight: true }]
      });
    expect(late(5).total).toMatchObject({ source: 'footprint' });
    expect(late(6)).toMatchObject({ total: null, flags: ['footprint-set-aside'] });
  });

  it('sets aside footprint times stories with too much or too little housing a home', () => {
    // Too low for its 5 stories, so 500 m2 x 5, scaled by 1.25: 21,528.
    const of = (homes: number, uses = 'housing') =>
      sizeOf({ uses, homes, stories: 5 }, null, { rolls: [], shapes: [LOW] });
    for (const homes of [10, 72])
      expect(of(homes), `${homes}`).toMatchObject({
        total: null,
        none: 'no-source',
        flags: ['footprint-set-aside']
      });
    for (const homes of [9, 11, 71])
      expect(of(homes), `${homes}`).toMatchObject({ total: { source: 'footprint' }, flags: [] });
    // Homes over shops: 1,884 square feet of shops are not theirs.
    expect(of(10, 'housing,retail')).toMatchObject({ total: { source: 'footprint' } });
  });

  it('gives a building the next source when another of its case is missing', () => {
    const homes = { uses: 'housing', homes: 120 };
    const columns = { 'floorAreaAfter:housing': 300_000, homesAppliedFor: 300 };
    const roll = { rolls: [run('0001001', 60_000)], shapes: [] };
    expect(sizeOf(homes, columns, roll)).toMatchObject({
      total: { squareFeet: 60_000, source: 'roll' },
      flags: ['planning-set-aside']
    });
    expect(sizeOf(homes, columns, { rolls: [], shapes: [] })).toMatchObject({
      total: null,
      none: 'buildings-missing'
    });
  });
});

describe('a building that is not finished', () => {
  const open = { state: 'open', completed: null };

  it('sizes an open building by a roll that shows it standing', () => {
    const toniStone = { ...open, uses: 'office', filed: '2019-10-07' };
    const roll = (built: number, first = 2024) =>
      sizeOf(toniStone, null, { rolls: [run('0001001', 319_000, { first, built })] });
    expect(roll(2023)).toMatchObject({
      total: { squareFeet: 319_000, source: 'roll' },
      byUse: { office: { squareFeet: 319_000, source: 'one-use', basis: 'roll' } }
    });
    expect(roll(2019).total).not.toBeNull();
    // A year before the filing is the building before, and the shape may be of that one too.
    expect(roll(2018)).toMatchObject({ total: null, none: 'no-source' });
  });

  it('sizes none by a roll that also lists an older building there', () => {
    const of = (floor: Record<number, number>) =>
      sizeOf({ ...open, uses: 'office', filed: '2019-10-07' }, null, {
        rolls: [run('0001001', 319_000, { first: 2021, built: 2021, byYear: byYear(floor) })]
      });
    const beside = { 1906: 104_000, 2021: 215_000 };
    expect(of(beside)).toMatchObject({ total: null, none: 'no-source' });
    expect(of({ 0: 300, 2021: 318_700 }).total).toMatchObject({ squareFeet: 319_000 });
    // the older building on a lot of its own
    const lots = { ...open, uses: 'office', filed: '2019-10-07', lots: '0001001,0001002' };
    const two = (built: number) =>
      sizeOf(lots, null, {
        rolls: [
          run('0001001', 9_000, { built: 2021 }),
          run('0001002', 4_000, { built, builtFirst: built })
        ]
      }).total;
    expect(two(1906)).toBeNull();
    expect(two(2021)).toMatchObject({ squareFeet: 13_000, source: 'roll' });
  });

  it('sizes it by the first roll that lists the older building no more', () => {
    const both = { last: 2021, byYear: byYear({ 1959: 1_146, 2021: 6_340 }, { 1959: 1, 2021: 2 }) };
    const rolls = [
      run('0001001', 7_486, { first: 2021, built: 2021, ...both }),
      run('0001001', 6_340, { first: 2022, last: 2023, built: 2021 }),
      run('0001001', 9_000, { first: 2024, built: 2021 })
    ];
    const of = (homes: number | null) =>
      sizeOf({ ...open, uses: 'housing', filed: '2019-10-07', homes }, null, { rolls }).total;
    // whatever its homes: only a finished one takes the older parcels too
    for (const homes of [null, 3])
      expect(of(homes)).toMatchObject({ squareFeet: 6_340, source: 'roll' });
  });

  it('sizes none by that later roll where other new floor has come with it', () => {
    const both = { last: 2020, byYear: byYear({ 1906: 104_176, 2020: 63_000 }) };
    const tower = { first: 2021, built: 2021, byYear: byYear({ 2020: 63_000, 2021: 428_113 }) };
    const rolls = [
      run('0001001', 167_176, { first: 2020, built: 2020, ...both }),
      run('0001001', 491_113, tower)
    ];
    const of = { ...open, uses: 'office', filed: '2018-10-07' };
    expect(sizeOf(of, null, { rolls })).toMatchObject({ total: null, none: 'no-source' });
  });

  it('takes Planning, then its words, before the roll', () => {
    const words = { ...open, uses: 'office', words: [['after', 'office', 12_000]] } as MadeBuilding;
    expect(sizeOf(words, { 'floorAreaAfter:office': 9_000 }).total).toMatchObject({
      squareFeet: 9_000,
      source: 'planning'
    });
    expect(sizeOf(words, null).total).toMatchObject({ squareFeet: 12_000, source: 'words' });
    // Words of the shops alone are not of the building.
    const shops = { ...words, uses: 'office,retail', words: [['after', 'retail', 900]] };
    expect(sizeOf(shops as MadeBuilding, null, { rolls: [] }).total).toBeNull();
    const whole = { ...shops, words: [...shops.words, ['after', 'unknown', 12_000]] };
    expect(sizeOf(whole as MadeBuilding, null, { rolls: [] })).toMatchObject({
      total: { squareFeet: 12_000, source: 'words' },
      byUse: { retail: { squareFeet: 900 }, office: { squareFeet: 11_100 } }
    });
  });

  it('reads only words that are of the building after its work', () => {
    const words = { ...open, uses: 'office', words: [['after', 'office', 12_000]] } as MadeBuilding;
    const role = () => ({ side: 'added' as const, before: null });
    expect(sizeOf(words, null, { rolls: [], role }).total).toBeNull();
  });

  it('tells two uses of its words apart by the side that each is of', () => {
    const words: MadeBuilding['words'] = [
      ['added', 'office', 9_000],
      ['after', 'retail', 2_000]
    ];
    const size = sizeOf({ ...open, words }, null, {
      rolls: [],
      role: () => ({ side: 'after', before: null })
    });
    expect(size).toMatchObject({
      total: { squareFeet: 11_000, source: 'words' },
      byUse: { office: { squareFeet: 9_000 }, retail: { squareFeet: 2_000 } }
    });
  });

  it('takes no words for the whole of a building with no uses', () => {
    const from = buildingSources([building({ ...open, uses: 'office' })], { cases: {}, rolls: [] });
    const b = buildingInputs(from, spreads, new Map()).get(A)!;
    const figure = { permit: A, side: 'after', squareFeet: 5_000, origin: 'words' } as const;
    const office = { ...figure, id: 'figure#1', use: 'office' } as const;
    const of = (uses: typeof b.uses) =>
      totalOf({ ...b, uses, words: [office], wordsByUse: [office] }, spreads).total;
    expect(of(['office'])).toMatchObject({ squareFeet: 5_000 });
    expect(of([])).toBeNull();
  });

  it('gives an ended building with no Planning figure no size, with a reason', () => {
    const ended = { state: 'ended', completed: null };
    expect(sizeOf(ended, null)).toMatchObject({ total: null, none: 'no-source', byUse: {} });
    expect(sizeOf(ended, OFFICES).total).toMatchObject({ squareFeet: 10_000, source: 'planning' });
    const words: MadeBuilding = { ...ended, uses: 'office', words: [['after', 'office', 7_000]] };
    expect(sizeOf(words, null).total).toMatchObject({ squareFeet: 7_000, source: 'words' });
  });

  it('shares no figure between an ended building and the one put up in its place', () => {
    const sizes = sizesOf(
      [building({ state: 'ended' }), building({ id: '201301010002' }), planning(OFFICES)],
      { cases: { [A]: [CASE], [B]: [CASE] } }
    );
    expect(sizes[A].total).toMatchObject({ squareFeet: 10_000, source: 'planning' });
    expect(sizes[B].total).toMatchObject({ squareFeet: 10_000, source: 'planning' });
  });
});

describe('one building under two permits', () => {
  it('counts a building filed again under a second permit once', () => {
    const members: Members = [
      building({ state: 'open', completed: null, filed: '2015-01-01' }),
      building({ id: '201301010002' }),
      planning(OFFICES)
    ];
    // Only the first permit is in the case's reach.
    const sizes = sizesOf(members, { repeated: [[A, B]] });
    expect(sizes[A]).toEqual({
      thing: A,
      side: 'after',
      total: null,
      byUse: {},
      parking: null,
      flags: [],
      sameAs: B
    });
    expect(sizes[B].total).toMatchObject({ squareFeet: 10_000, source: 'planning' });
    // And it is alone on its lot.
    expect(sizesOf(members, { repeated: [[A, B]], cases: {} })[B].total).toMatchObject({
      source: 'roll'
    });
  });

  it('keeps the delivered permit, else the later', () => {
    const of = (...list: MadeBuilding[]) => {
      const things = new Map(
        list.map((o, i) => [`permit:${i}`, made(building({ id: `${i}`, ...o })[0])])
      );
      const pairs = list
        .slice(1)
        .map((_, i): [string, string] => [`permit:${i}`, `permit:${i + 1}`]);
      return Object.fromEntries(repeatsOf(things, pairs));
    };
    const open = (filed: string): MadeBuilding => ({ state: 'open', filed });
    expect(of(open('2013'), open('2015'))).toEqual({ 'permit:0': 'permit:1' });
    expect(of({ filed: '2013' }, open('2015'))).toEqual({ 'permit:1': 'permit:0' });
    // Three in a row are one building.
    expect(of(open('2013'), open('2016'), open('2015'))).toEqual({
      'permit:0': 'permit:1',
      'permit:2': 'permit:1'
    });
  });
});

describe('totalOf', () => {
  it('is of the inputs alone, so that a job can ask it of a building', () => {
    const from = buildingSources([building({ uses: 'office' })], { cases: {} });
    const b = buildingInputs(from, spreads, new Map()).get(A)!;
    expect(totalOf({ ...b, roll: null, volume: 8_000 }, spreads)).toMatchObject({
      total: { squareFeet: 21_528, source: 'shape' },
      flags: []
    });
  });
});

describe("the permit's cost beside a size read off the lot", () => {
  // Filed in 2013: 25 to 1,600 dollars a square foot.
  const costing = (cost: number, more: Options = {}): Options => ({
    costs: { [A]: cost },
    ...more
  });

  it('sets a shape, its part and footprint times stories aside, with a flag', () => {
    const aside = { total: null, none: 'no-source', byUse: {}, flags: ['lot-set-aside'] };
    const shape = (cost: number, o: MadeBuilding = {}) =>
      sizeOf(o, null, costing(cost, { rolls: [] }));
    // 10,764 square feet.
    expect(shape(300_000)).toMatchObject({ total: { source: 'shape' }, flags: [] });
    expect(shape(200_000)).toMatchObject(aside);
    expect(shape(20_000_000)).toMatchObject(aside);
    expect(shape(200_000, { filed: '1988-08-31' }).total).toMatchObject({ source: 'shape' });
    expect(shape(100_000, { filed: '1988-08-31' })).toMatchObject(aside);
    const two = [building(), building({ id: '201301010002' })];
    const part = sizesOf(two, costing(100_000, { cases: {}, rolls: [] }));
    expect(part[A]).toMatchObject(aside);
    expect(part[B]).toMatchObject({ total: { source: 'shape-share' }, flags: ['lot-shared'] });
    const low = sizeOf({ stories: 5 }, null, costing(200_000, { rolls: [], shapes: [LOW] }));
    expect(low).toMatchObject(aside);
  });

  it('tries the next source after a roll that it speaks against', () => {
    const roll = { rolls: [run('0001001', 1_000)] };
    expect(sizeOf({}, null, costing(2_000_000, roll))).toMatchObject({
      // The roll is no source, so it moves no range either.
      total: { squareFeet: 10_764, low: 6_727, source: 'shape' },
      flags: ['lot-set-aside']
    });
    expect(sizeOf({}, null, costing(1_500_000, roll)).total).toMatchObject({ source: 'roll' });
  });

  it('takes the share by what is stated after a shape that it speaks against', () => {
    const homes = { uses: 'housing', homes: 20 };
    const open = { ...homes, id: '201301010002', state: 'open', completed: null, lots: '0001002' };
    const members: Members = [
      building(homes),
      building(open),
      planning({ 'floorAreaAfter:housing': 50_000 })
    ];
    const cases = { [A]: [CASE], [B]: [CASE] };
    // Too much for the 12,663 of the shape, not for 25,000.
    const of = (cost: number) => sizesOf(members, costing(cost, { cases, rolls: [] }))[A];
    expect(of(5_000_000).total).toMatchObject({ source: 'shape' });
    expect(of(30_000_000)).toMatchObject({
      total: { squareFeet: 25_000, source: 'planning-share-stated' },
      flags: ['lot-set-aside']
    });
  });

  it('sets nothing aside where the roll and the shape agree within 1.5', () => {
    const of = (floor: number) => sizeOf({}, null, costing(2, { rolls: [run('0001001', floor)] }));
    // The shape is 10,764.
    for (const floor of [7_176, 16_146])
      expect(of(floor), `${floor}`).toMatchObject({
        total: { source: 'roll' },
        flags: ['cost-apart']
      });
    for (const floor of [7_175, 16_147])
      expect(of(floor), `${floor}`).toMatchObject({ total: null, flags: ['lot-set-aside'] });
  });

  it("only flags Planning's figure and the words", () => {
    const planned = sizeOf({}, OFFICES, costing(2, { rolls: [] }));
    expect(planned).toMatchObject({
      total: { squareFeet: 10_000, source: 'planning' },
      flags: ['cost-apart']
    });
    // A shape that is no source moves no range of a better one.
    const far = { rolls: [], shapes: [piece('0001001', { volume: 40_000 })] };
    expect(sizeOf({}, OFFICES, far).flags).toEqual(['disagree']);
    expect(sizeOf({}, OFFICES, costing(2_000_000, far)).flags).toEqual([]);
    const words: MadeBuilding = {
      uses: 'office',
      state: 'open',
      completed: null,
      words: [['after', 'office', 10_000]]
    };
    expect(sizeOf(words, null, costing(2, { rolls: [], shapes: [] }))).toMatchObject({
      total: { source: 'words' },
      flags: ['cost-apart']
    });
  });
});

describe('the band of floor a home beside a roll and a shape', () => {
  // 300 to 2,000 square feet a home; the shape is 12,663, and the roll's own figure is its size.
  const of = (homes: number, roll: number | null, more: Options = {}) =>
    sizeOf({ uses: 'housing', homes }, null, {
      rolls: roll === null ? [] : [run('0001001', roll)],
      ...more
    });

  it('takes the shape inside it for a roll outside, with a flag', () => {
    const { total } = of(20, null);
    // The roll moves no range either.
    expect(of(20, 5_900)).toMatchObject({ total, flags: ['lot-set-aside'] });
    expect(of(20, 40_100)).toMatchObject({ total, flags: ['lot-set-aside'] });
    expect(of(20, 6_000).total).toMatchObject({ source: 'roll' });
  });

  it('leaves any other outside it in its place, with a flag', () => {
    expect(of(50, 14_900)).toMatchObject({
      total: { source: 'roll' },
      flags: ['lot-outside-band']
    });
    expect(of(50, null)).toMatchObject({
      total: { source: 'shape' },
      flags: ['lot-outside-band']
    });
    // With no shape, and with one that the cost speaks against: 12,663 at 10 dollars.
    const apart = { flags: expect.arrayContaining(['lot-outside-band']) };
    expect(of(20, 5_900, { shapes: [] })).toMatchObject({ total: { source: 'roll' }, ...apart });
    expect(of(20, 4_500, { costs: { [A]: 126_630 } })).toMatchObject({
      total: { source: 'roll' },
      ...apart
    });
  });

  it('asks nothing of fewer than 10 homes, or of a figure of Planning', () => {
    expect(of(9, 1_000)).toMatchObject({ total: { source: 'roll' }, flags: ['disagree'] });
    const planned = sizeOf(
      { uses: 'housing', homes: 20 },
      { 'floorAreaAfter:housing': 12_000 },
      {
        rolls: [run('0001001', 5_900)]
      }
    );
    expect(planned.total).toMatchObject({ source: 'planning' });
    expect(planned.flags).not.toContain('lot-outside-band');
  });
});

describe('a garage', () => {
  const S2 = { codes: { [A]: ['S-2'] }, texts: { [A]: ['prkng garage/public'] } };
  const form = { formUses: { [A]: { before: ['retail sales'], after: ['prkng garage/public'] } } };
  const total = { squareFeet: 0, low: 0, high: 0, source: 'form', from: [`form:${A}`] };

  it('is parking and no floor, by what its form says of the building after the work', () => {
    const o = { uses: 'industrial' };
    expect(sizeOf(o, null, S2)).toMatchObject({
      byUse: { unknown: { squareFeet: 11_000 } },
      flags: ['code-only-use']
    });
    const garage = sizeOf(o, null, { ...S2, ...form });
    expect(garage).toMatchObject({ total, parking: { squareFeet: 11_000, source: 'roll' } });
    expect(garage).toMatchObject({ byUse: {}, flags: [] });
    const bare = sizeOf(o, null, { ...S2, ...form, rolls: [], shapes: [] });
    expect(bare).toMatchObject({ total, parking: null });
    expect(bare).not.toHaveProperty('none');
  });

  it('is none with homes, or with floor of a use by Planning', () => {
    expect(sizeOf({ uses: '', homes: 2 }, null, form).total?.source).toBe('roll');
    const shops = sizeOf({ uses: '' }, { 'floorAreaAfter:retail': 5_000 }, form);
    expect(shops).toMatchObject({ total: { squareFeet: 5_000 }, parking: null });
  });

  it('that repeats another permit still names that one alone', () => {
    const sizes = sizesOf([building({ uses: '' }), building({ id: '201301010002', uses: '' })], {
      cases: {},
      repeated: [[A, B]],
      formUses: { [A]: form.formUses[A], [B]: form.formUses[A] }
    });
    expect(sizes[A]).toEqual({
      ...{ thing: A, side: 'after', total: null, byUse: {}, parking: null, flags: [] },
      sameAs: B
    });
    expect(sizes[B].total?.source).toBe('form');
  });

  it('leaves the building beside it the share of their case that it had', () => {
    const both = [
      building({ uses: '' }),
      building({ id: '201301010002', lots: '0001002', uses: 'office' }),
      planning({ 'floorAreaAfter:office': 30_000 })
    ];
    const o: Options = {
      cases: { [A]: [CASE], [B]: [CASE] },
      rolls: [],
      shapes: [piece('0001001'), piece('0001002')]
    };
    expect(sizesOf(both, { ...o, ...form })[B]).toEqual(sizesOf(both, o)[B]);
  });
});
