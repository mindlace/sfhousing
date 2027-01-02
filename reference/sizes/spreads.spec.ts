import { describe, expect, it } from 'vitest';
import { closure } from '../lib/imports';
import { repoRoot } from '../test/fixture';
import type { EnergyFloor } from './energy';
import { spreadsSchema, type RollRun, type ShapePiece, type SizeClass, type Spread } from './form';
import { sum } from './job-work';
import { amountFrom } from './range';
import {
  alteration,
  both,
  building,
  byLot,
  byYear,
  made,
  OFFICES,
  piece,
  planning,
  run,
  sources,
  spread,
  type MadeBuilding,
  type MadeThing
} from './sources-fixture';
import {
  cleanBuildings,
  comparisonsOf,
  footprintOf,
  heightFits,
  holdersOf,
  isBuildingMissing,
  isFarFromBoth,
  isFlown,
  linesOf,
  isTooLow,
  measureSpreads,
  partOf,
  firstRollWith,
  rollOfFinished,
  rollChange,
  shapeAmong,
  shapeOf,
  shareSpread,
  spreadsCommand,
  type Clean,
  type Comparisons,
  type Held,
  type SizeSources
} from './spreads';

const FOOT = 10.7639;
/** Each source over what it is held against. */
const over = (held: Held[]): number[] => held.map((h) => h.source / h.truth);

describe('cleanBuildings', () => {
  it('gives a building with its class and what each source says of it', () => {
    const parking = { ...OFFICES, 'floorAreaAfter:parking': 5_000, 'floorAreaBefore:office': 700 };
    expect(cleanBuildings(sources([building(), planning(parking)]))).toEqual([
      {
        thing: 'permit:201301010001',
        class: 'other',
        planning: 10_000,
        roll: 11_000,
        volume: 4_000,
        footprintStories: 500 * FOOT * 2,
        drawnVolume: 4_000
      }
    ]);
    const homes = planning({ 'floorAreaAfter:housing': 10_000 });
    expect(cleanBuildings(sources([building({ uses: 'housing' }), homes]))[0].class).toBe(
      'homes-only'
    );
  });

  it('leaves out a building with homes and no housing column', () => {
    const mixed = building({ uses: 'housing,retail' });
    const shops = { 'floorAreaAfter:retail': 3_000 };
    expect(cleanBuildings(sources([mixed, planning(shops)]))).toEqual([]);
    const both = { ...shops, 'floorAreaAfter:housing': 30_000 };
    expect(cleanBuildings(sources([mixed, planning(both)]))).toHaveLength(1);
    // Under 300 it is no floor: some columns hold the count of homes.
    const counted = (homes: number) =>
      cleanBuildings(sources([mixed, planning({ ...shops, 'floorAreaAfter:housing': homes })]));
    expect(counted(299)).toEqual([]);
    expect(counted(300)).toHaveLength(1);
  });

  it.each<[string, MadeBuilding]>([
    ['one that is not finished', { state: 'open' }],
    ['one whose use no source gives', { uses: '' }],
    ['one on no lot', { lots: '' }]
  ])('leaves out %s', (_, o) => {
    expect(cleanBuildings(sources([building(o), planning(OFFICES)]))).toEqual([]);
  });

  it('leaves out a building of 1,000 square feet, and one with no case of its work', () => {
    const small = planning({ 'floorAreaAfter:office': 600, 'floorAreaAfter:retail': 400 });
    expect(cleanBuildings(sources([building(), small]))).toEqual([]);
    expect(cleanBuildings(sources([building(), planning(OFFICES)], { cases: {} }))).toEqual([]);
  });

  it('leaves out a building beside another in its project, on its lots or in its case', () => {
    const other = (o: MadeBuilding) => building({ id: '201301010002', lots: '0003001', ...o });
    const clean = (o: MadeBuilding, cases?: Record<string, string[]>) =>
      cleanBuildings(sources([building(), other(o), planning(OFFICES)], { cases })).map(
        (c) => c.thing
      );
    const own = ['permit:201301010001'];
    expect(clean({ project: 'two' })).toEqual(own);
    expect(clean({ project: 'one' })).toEqual([]);
    expect(clean({ project: 'one', state: 'ended' })).toEqual(own);
    expect(clean({ project: 'two', lots: '0001001,0003001', state: 'open' })).toEqual([]);
    expect(clean({ project: 'two', lots: '0001001', state: 'ended' })).toEqual(own);
    const shared = {
      'permit:201301010001': ['case:2012.0001'],
      'permit:201301010002': ['case:2012.0001']
    };
    expect(clean({ project: 'two' }, shared)).toEqual([]);
  });

  it('leaves out a building when Planning has over 1.25 times its homes', () => {
    const of = (homes: number) =>
      cleanBuildings(
        sources([
          building({ uses: 'housing', homes }),
          planning({ 'floorAreaAfter:housing': 10_000, homesAppliedFor: 10 })
        ])
      );
    expect(of(8)).toHaveLength(1);
    expect(of(7)).toEqual([]);
  });

  it('leaves out a building whose figure is far from its roll and its shape', () => {
    /** Three whose shapes give Planning's 10,000 at 4.3 m a floor, and one of `floor`. */
    const keptBeside = (floor: number) => {
      const ids = [1, 2, 3, 4];
      const lot = (i: number) => `000100${i}`;
      return cleanBuildings(
        sources(
          ids.flatMap((i) => [
            building({ id: `20130101000${i}`, lots: lot(i), project: `p${i}` }),
            planning(
              {
                'floorAreaAfter:office': (i === 4 ? floor : 10_000) - 1_000,
                'floorAreaAfter:retail': 1_000
              },
              { id: `2012.000${i}`, project: `p${i}` }
            )
          ]),
          {
            cases: Object.fromEntries(
              ids.map((i) => [`permit:20130101000${i}`, [`case:2012.000${i}`]])
            ),
            rolls: ids.map((i) => run(lot(i), 11_000)),
            shapes: ids.map((i) => piece(lot(i)))
          }
        )
      );
    };
    expect(keptBeside(33_000)).toHaveLength(4);
    expect(keptBeside(33_100)).toHaveLength(3);
    expect(keptBeside(3_400)).toHaveLength(4);
    expect(keptBeside(3_300)).toHaveLength(3);
  });

  it('leaves out a shape too low for its stories', () => {
    const of = (o: MadeBuilding) => cleanBuildings(sources([building(o), planning(OFFICES)]))[0];
    // 8 m on the mean: 1.7 m a story at 4 stories, less at 5.
    expect(of({ stories: 4 }).volume).toBe(4_000);
    expect(of({ stories: 5 })).toMatchObject({ volume: null, roll: 11_000 });
  });

  it('makes no size of a strip: neither the shape nor its footprint times the stories', () => {
    const of = (footprint: number) =>
      cleanBuildings(
        sources([building(), planning(OFFICES)], { shapes: [piece('0001001', { footprint })] })
      )[0];
    expect(of(20)).toMatchObject({ volume: 4_000, footprintStories: 20 * FOOT * 2 });
    expect(of(19.9)).toMatchObject({ volume: null, footprintStories: null, roll: 11_000 });
  });

  it('leaves out the shape of what stood there when the building came after 2022', () => {
    const late = building({ completed: '2024-05-01' });
    const rolls = [run('0001001', 11_000, { built: 2024 })];
    const of = (shapes: ShapePiece[]) =>
      cleanBuildings(sources([late, planning(OFFICES)], { rolls, shapes }))[0];
    expect(of([piece('0001001')])).toMatchObject({ volume: null, footprintStories: null });
    expect(of([piece('0001001', { afterFlight: true })])).toMatchObject({
      volume: null,
      footprintStories: 500 * FOOT * 2
    });
  });
});

describe('what the rolls and shapes say of a building', () => {
  const rolls = byLot([
    run('0001001', 3_000, { last: 2016, built: 1920 }),
    run('0001001', 11_000, { first: 2017, built: 2014 }),
    run('0001002', 500, { first: 2017, built: 0 })
  ]);

  it('takes the first roll after the completion that shows the new building', () => {
    expect(firstRollWith(rolls, ['0001001'], 2015, 2013)?.own.floor).toBe(11_000);
    expect(firstRollWith(rolls, ['0001001', '0001002'], 2015, 2013)?.own.floor).toBe(11_500);
    // Built a year before the filing still fits; two years before is the old building.
    expect(firstRollWith(rolls, ['0001001'], 2015, 2015)?.own.floor).toBe(11_000);
    expect(firstRollWith(rolls, ['0001001'], 2015, 2016)).toBeNull();
    expect(firstRollWith(rolls, ['0009001'], 2015, 2013)).toBeNull();
  });

  it('counts of that roll what was built with the building, and what has no year', () => {
    const of = (floor: Record<number, number>, lot = '0001001') =>
      run(lot, sum(Object.values(floor)), {
        ...{ first: 2012, built: 2011, builtFirst: 1920, byYear: byYear(floor) }
      });
    const beside = of({ 1920: 5_000, 2011: 2_000 });
    const blank = of({ 0: 300, 1920: 5_000, 2011: 2_000 });
    expect(firstRollWith(byLot([beside]), ['0001001'], 2011, 2010)?.own.floor).toBe(2_000);
    expect(firstRollWith(byLot([blank]), ['0001001'], 2011, 2010)?.own.floor).toBe(2_300);
    // of several lots: one all of the older building's year, one that lists new floor too
    const lots = ['0001001', '0001002', '0001003'];
    const older = run('0001002', 900, { built: 1950, builtFirst: 1950 });
    const three = byLot([blank, older, of({ 1906: 50, 2009: 700 }, '0001003')]);
    expect(firstRollWith(three, lots, 2011, 2010)?.own.floor).toBe(3_000);
  });

  describe('of which some units are as of an old year', () => {
    const LOT = '0001001';
    /** Three units of a building of three homes, filed in 2005: one as of 2007, two of 1900. */
    const UNITS = run(LOT, 3_837, {
      ...{ first: 2008, built: 2007, builtFirst: 1900 },
      byYear: byYear({ 1900: 2_496, 2007: 1_341 }, { 1900: 2, 2007: 1 })
    });
    const rollOf = (o: MadeBuilding, more: { rolls?: RollRun[]; shapes?: ShapePiece[] } = {}) => {
      const days = { filed: '2005-04-05', completed: '2007-12-19' };
      const { rolls: runs = [UNITS], shapes = [piece(LOT)] } = more;
      const s = made(building({ uses: 'housing', ...days, ...o })[0]);
      return rollOfFinished({ rolls: byLot(runs), shapes: byLot(shapes) }, s);
    };

    it('takes the whole roll where its homes are just those of the permit', () => {
      expect(rollOf({ homes: 3 })).toBe(3_837);
      // over two lots, each with one year
      const lots = [
        run('0001002', 2_000, { built: 1900, homes: 2 }),
        run(LOT, 1_000, { built: 2007, homes: 1 })
      ];
      expect(rollOf({ homes: 3, lots: `${LOT},0001002` }, { rolls: lots })).toBe(3_000);
    });

    it('takes only what fits where the permit states no homes, or fewer or more', () => {
      expect([null, 0, 2, 4].map((homes) => rollOf({ homes }))).toEqual(Array(4).fill(1_341));
    });

    it('takes only what fits where that holds all the homes already', () => {
      const held = { byYear: byYear({ 1900: 2_496, 2007: 1_341 }, { 2007: 3 }) };
      expect(rollOf({ homes: 3 }, { rolls: [{ ...UNITS, ...held }] })).toBe(1_341);
    });

    it('takes only what fits where more or less than one building stands there', () => {
      const second = piece(LOT, { building: 'second', footprint: 20 });
      expect(rollOf({ homes: 3 }, { shapes: [piece(LOT), second] })).toBe(1_341);
      expect(rollOf({ homes: 3 }, { shapes: [] })).toBe(1_341);
      // a strip is no building, and one building is whole on both of its lots
      const strip = { ...second, footprint: 19.9 };
      expect(rollOf({ homes: 3 }, { shapes: [piece(LOT), strip] })).toBe(3_837);
      const both = [piece(LOT), piece('0001002', { building: `w-${LOT}`, sameAs: LOT })];
      expect(rollOf({ homes: 3, lots: `${LOT},0001002` }, { shapes: both })).toBe(3_837);
      // one finished after the flight is shown by what was built since
      const late = { homes: 3, filed: '2005-04-05', completed: '2023-05-01' };
      const since = piece(LOT, { building: 'since', afterFlight: true });
      expect(rollOf(late, { shapes: [piece(LOT)] })).toBe(1_341);
      expect(rollOf(late, { shapes: [piece(LOT), since] })).toBe(3_837);
    });
  });

  it('counts a building whose whole mesh is on several lots once, and cuts of one all', () => {
    const lots = ['0001001', '0001002'];
    const whole = [piece(lots[0]), piece(lots[1], { building: 'w-0001001', sameAs: lots[0] })];
    expect(shapeOf(byLot(whole), lots, '2015')).toEqual({
      volume: 4_000,
      footprint: 500,
      top: 8
    });
    expect(shapeOf(byLot(lots.map((lot) => piece(lot))), lots, '2015')).toEqual({
      volume: 8_000,
      footprint: 1_000,
      top: 8
    });
  });

  it('looks from the year after the completion', () => {
    // The roll of the year of completion may show the building half done.
    const half = byLot([
      run('0001001', 4_000, { last: 2015 }),
      run('0001001', 11_000, { first: 2016 })
    ]);
    expect(firstRollWith(half, ['0001001'], 2015, 2013)?.own.floor).toBe(11_000);
    expect(firstRollWith(half, ['0001001'], 2014, 2013)?.own.floor).toBe(4_000);
  });

  it('takes a building finished by 31 December 2022 as flown over', () => {
    const shapes = byLot([piece('0001001')]);
    expect(shapeOf(shapes, ['0001001'], '2022-12-31').volume).toBe(4_000);
    expect(shapeOf(shapes, ['0001001'], '2023-01-01').volume).toBeNull();
  });

  it('knows a building as flown over by the day or the year of its completion', () => {
    expect(['2022-12-31', '2022', '2023-01-01', '2023', null].map(isFlown)).toEqual([
      true,
      true,
      false,
      false,
      false
    ]);
  });

  it('leaves what was built after the flight out of a building finished before it', () => {
    const shapes = byLot([
      piece('0001001'),
      piece('0001001', { building: 'n', afterFlight: true })
    ]);
    expect(shapeOf(shapes, ['0001001'], '2015')).toEqual({ volume: 4_000, footprint: 500, top: 8 });
    const later = { volume: null, footprint: 500, top: null };
    expect(shapeOf(shapes, ['0001001'], '2024')).toEqual(later);
    expect(shapeOf(shapes, ['0001001'], null)).toEqual(later);
    expect(shapeOf(shapes, ['0009001'], '2015')).toEqual({ ...later, footprint: null });
  });

  it('holds a shape to 1.7 m a story', () => {
    expect(heightFits({ volume: 1_700, footprint: 100 }, 10)).toBe(true);
    expect(heightFits({ volume: 1_690, footprint: 100 }, 10)).toBe(false);
    expect(heightFits({ volume: 1_700, footprint: 100 }, null)).toBe(false);
  });

  it('holds a tower on a wide base to its highest point, 2.9 m a story', () => {
    // 5 m on the mean, where 10 stories need 17.
    const of = (top: number | null, stories: number | null, tallest?: number) =>
      heightFits({ volume: 500, footprint: 100, top }, stories, tallest);
    expect(of(29, 10)).toBe(true);
    expect(of(28.9, 10)).toBe(false);
    // As 355 1st Street: 28 stories, 82.3 m.
    expect(of(82.3, 28)).toBe(true);
    expect(of(null, 10)).toBe(false);
    // On a low building a peak or a tree's height says nothing of the rest.
    expect(of(40, 9)).toBe(false);
    expect(of(30, null)).toBe(false);
    // Of two on one lot, by the taller: 10 stories, though the two have 6 in the middle.
    expect(of(30, 6, 10)).toBe(true);
    const shapes = byLot([piece('0001001', { volume: 2_500, top: 31 })]);
    const [tower, low] = [10, 2].map((stories) => made(building({ stories })[0]));
    expect(shapeAmong({ shapes }, low, [tower, low]).volume).toBeCloseTo(2_500 / 6, 6);
  });

  it('takes no strip of a mesh under 20 square metres for a building', () => {
    expect([20, 19.9, 0, null].map(footprintOf)).toEqual([20, null, null, null]);
    const of = (...footprints: number[]) =>
      shapeOf(
        byLot(footprints.map((footprint, i) => piece('0001001', { building: `w${i}`, footprint }))),
        ['0001001'],
        '2015'
      ).footprint;
    expect(of(19.9)).toBeNull();
    // Two pieces of one building together.
    expect(of(12, 8)).toBe(20);
    expect(heightFits({ volume: 200, footprint: 20 }, 2)).toBe(true);
    expect(heightFits({ volume: 200, footprint: 19.9 }, 2)).toBe(false);
  });

  it('shares the shape of a lot over its buildings by their stories, and the footprint evenly', () => {
    const shapes = byLot([piece('0001001')]);
    const [one, two] = [made(building({ stories: 3 })[0]), made(building({ stories: 1 })[0])];
    expect(shapeAmong({ shapes }, one)).toEqual({
      volume: 4_000,
      footprint: 500,
      footprintStories: 500 * FOOT * 3,
      drawnVolume: 4_000
    });
    expect(shapeAmong({ shapes }, one, [one, two])).toEqual({
      volume: 3_000,
      footprint: 250,
      footprintStories: 250 * FOOT * 3,
      drawnVolume: 3_000
    });
    expect(shapeAmong({ shapes }, two, [one, two]).volume).toBe(1_000);
    // 8 m on the mean is too low for 9 stories and 1.
    const tall = made(building({ stories: 9 })[0]);
    const low = { volume: null, drawnVolume: 400 };
    expect(shapeAmong({ shapes }, two, [tall, two])).toMatchObject(low);
    const unknown = made(building({ stories: null })[0]);
    expect(shapeAmong({ shapes }, one, [one, unknown])).toMatchObject({
      volume: null,
      footprint: 250,
      drawnVolume: 2_000
    });
    // An even part under 20 square metres is no footprint.
    const strip = byLot([piece('0001001', { footprint: 39 })]);
    expect(shapeAmong({ shapes: strip }, one, [one, two]).footprint).toBeNull();
  });

  it('takes the change between the last roll before the work and the first after it', () => {
    expect(rollChange(rolls, ['0001001'], 2013, 2016)).toEqual({
      change: 8_000,
      before: 2013,
      after: 2017
    });
    expect(rollChange(rolls, ['0001001'], 2005, 2016)).toBeNull();
    expect(rollChange(rolls, ['0001001'], 2013, 2025)).toBeNull();
    // all the floor of both, whenever it was built
    const beside = byLot([
      run('0001001', 3_000, { last: 2016, built: 1920 }),
      run('0001001', 11_000, { first: 2017, byYear: byYear({ 1920: 3_000, 2014: 8_000 }) })
    ]);
    expect(rollChange(beside, ['0001001'], 2013, 2016)?.change).toBe(8_000);
  });
});

describe('partOf', () => {
  const spreads = {
    heightPerFloor: { 'homes-only': 3, other: 4 },
    footprint: both(spread(0.8, 1.25, 2)),
    shape: both(spread(0.5, 1, 1.6))
  };
  const of = (drawnVolume: number | null) =>
    ({ class: 'other', volume: null, footprintStories: 10_000, drawnVolume }) as const;

  it('goes by footprint times stories even where that is no source: the proportion counts', () => {
    // 8,000 square feet at 2 m a floor are 1,486.5 m3.
    const all = [1_487, 1_486, null].map(of);
    expect(all.map((b) => isTooLow(b, spreads))).toEqual([false, true, false]);
    expect(all.map((b) => partOf(b, spreads))).toEqual([8_000, 8_000, 8_000]);
  });
});

describe('holdersOf', () => {
  it('leaves out the permits that repeat another, so that the other is alone', () => {
    const [A, B] = ['permit:201301010001', 'permit:201301010002'];
    const from = sources([building(), building({ id: '201301010002' }), planning(OFFICES)], {
      cases: { [A]: ['case:2012.0001'], [B]: ['case:2012.0001'] }
    });
    const all = holdersOf(from);
    expect([all.byProject.get('one'), all.byLot.get('0001001')]).toEqual([
      [A, B],
      [A, B]
    ]);
    expect(all.alone(B)).toBe(false);
    const { byProject, byLot: onLot, byCase, alone } = holdersOf(from, new Set([A]));
    expect([byProject.get('one'), onLot.get('0001001'), byCase.get('case:2012.0001')]).toEqual([
      [B],
      [B],
      [B]
    ]);
    expect(alone(B)).toBe(true);
  });
});

describe('isBuildingMissing', () => {
  const planned = made(planning({ homesAppliedFor: 300 })[0]);
  const withHomes = (homes: number) => made(building({ homes })[0]);

  it("holds Planning's homes to those of all the buildings together", () => {
    expect(isBuildingMissing(planned, [withHomes(120)])).toBe(true);
    expect(isBuildingMissing(planned, [withHomes(120), withHomes(120)])).toBe(false);
    expect(isBuildingMissing(planned, [withHomes(120), withHomes(119)])).toBe(true);
    expect(isBuildingMissing(planned, [withHomes(0)])).toBe(true);
  });

  it('says nothing where Planning or a building states no homes', () => {
    const [unstated] = building();
    delete unstated.figures!.homesPermitted;
    for (const uses of ['housing', 'housing,retail', '']) {
      unstated.values.usesAfter = uses;
      expect(isBuildingMissing(planned, [withHomes(120), made(unstated)]), uses).toBe(false);
    }
    expect(isBuildingMissing(made(planning(OFFICES)[0]), [withHomes(0)])).toBe(false);
  });

  it('takes a building whose uses hold no housing as one of no homes', () => {
    const [office] = building({ uses: 'office' });
    delete office.figures!.homesPermitted;
    expect(isBuildingMissing(planned, [made(office)])).toBe(true);
    expect(isBuildingMissing(planned, [withHomes(300), made(office)])).toBe(false);
    office.figures!.homesPermitted = 300;
    expect(isBuildingMissing(planned, [made(office)])).toBe(false);
  });
});

describe('isFarFromBoth', () => {
  it('is outside a third to three times both the roll and the shape, where those two agree', () => {
    expect(isFarFromBoth(30_001, 10_000, 9_000)).toBe(true);
    expect(isFarFromBoth(30_000, 10_000, 9_000)).toBe(false);
    expect(isFarFromBoth(2_999, 9_000, 10_000)).toBe(true);
    expect(isFarFromBoth(3_100, 9_000, 10_000)).toBe(false);
  });

  it('is not told by a roll and a shape 1.5 times apart, or by one of them', () => {
    expect(isFarFromBoth(50_000, 10_000, 15_000)).toBe(true);
    expect(isFarFromBoth(50_000, 10_000, 15_001)).toBe(false);
    expect(isFarFromBoth(50_000, 15_001, 10_000)).toBe(false);
    expect(isFarFromBoth(50_000, null, 10_000)).toBe(false);
    expect(isFarFromBoth(50_000, 10_000, null)).toBe(false);
  });
});

describe('comparisonsOf', () => {
  const compare = (s: SizeSources): Comparisons => comparisonsOf(s, cleanBuildings(s));

  it('holds shops to the footprint, on buildings of homes over shops alone', () => {
    const columns = { 'floorAreaAfter:housing': 9_000, 'floorAreaAfter:retail': 500 * FOOT * 0.4 };
    const shops = (uses: string, o: Record<string, number> = {}) =>
      compare(sources([building({ uses }), planning({ ...columns, ...o })])).groundFloor;
    expect(shops('housing,retail')).toEqual([
      { source: 500 * FOOT, truth: columns['floorAreaAfter:retail'] }
    ]);
    expect(shops('housing,office,retail', { 'floorAreaAfter:office': 900 })).toEqual([]);
    const strip = { shapes: [piece('0001001', { footprint: 19.9 })] };
    const over = [building({ uses: 'housing,retail' }), planning(columns)];
    expect(compare(sources(over, strip)).groundFloor).toEqual([]);
  });

  it("gives the permit's cost a square foot of Planning's figure, with its decade", () => {
    const of = (costs: Record<string, number>) =>
      compare(sources([building(), planning(OFFICES)], { costs })).perFoot;
    expect(of({ 'permit:201301010001': 2_500_000 })).toEqual([{ decade: '2010', dollars: 250 }]);
    expect(of({})).toEqual([]);
  });

  it("holds a building's part of the shape on a lot of several to its own case", () => {
    const beside = (o: MadeBuilding) => building({ id: '201301010002', project: 'two', ...o });
    const of = (other: MadeBuilding, more: Parameters<typeof sources>[1] = {}) =>
      compare(sources([building({ stories: 3 }), beside(other), planning(OFFICES)], more))
        .lotShared;
    const [found, ...rest] = of({ stories: 1 }, { costs: { 'permit:201301010001': 90_000 } });
    expect(found).toMatchObject({
      ...{ thing: 'permit:201301010001', class: 'other', volume: 3_000, planning: 10_000 },
      // Its part by the stories of the lot's 11,000 square feet, and no homes to hold it to.
      ...{ cost: 90_000, roll: 8_250, perHome: null }
    });
    expect(rest).toEqual([]);
    expect(of({ stories: 1 }, { rolls: [] })[0].roll).toBeNull();
    // The shape is of all that stands there, so the roll it is held to is too.
    const older = run('0001001', 11_000, { byYear: byYear({ 1920: 4_000, 2015: 7_000 }) });
    expect(of({ stories: 1 }, { rolls: [older] })[0].roll).toBe(8_250);
    // Alone on its lot, beside one that the flight does not show, or in a project with it.
    expect(of({ lots: '0001002' })).toEqual([]);
    expect(of({ completed: '2024-05-01' })).toEqual([]);
    expect(of({ project: 'one' })).toEqual([]);
    // Its housing a home, of 10 homes or more, whatever the band says of it.
    const homes = (n: number) =>
      compare(
        sources([
          building({ uses: 'housing', homes: n, stories: 3 }),
          beside({ stories: 1 }),
          planning({ 'floorAreaAfter:housing': 9_000 })
        ])
      ).lotShared[0].perHome;
    expect([homes(10), homes(9)]).toEqual([900, null]);
  });

  it('measures no part of a shape on a case that is mostly of floor that stood before', () => {
    // As the Produce Market, whose two new halls are a part of 464,553 square feet.
    const of = (before: number) =>
      compare(
        sources([
          building({ stories: 3 }),
          building({ id: '201301010002', project: 'two', stories: 1 }),
          planning({ ...OFFICES, 'floorAreaBefore:office': before })
        ])
      ).lotShared.length;
    expect([of(5_000), of(5_001), of(12_000)]).toEqual([1, 0, 0]);
  });

  it("holds the City's office entry to Planning's offices, where there is one approval", () => {
    const approved = { event: 'office-approved', squareFeet: 8_100 };
    const of = (list: { event: string; squareFeet: number }[]) =>
      compare(sources([building(), planning(OFFICES)], { office: { one: list } })).allocation;
    expect(of([approved])).toEqual([{ source: 8_100, truth: 9_000 }]);
    expect(of([approved, { event: 'office-revoked', squareFeet: -8_100 }])).toEqual([]);
  });

  it('gives the housing floor a home of the buildings of 10 homes or more', () => {
    const of = (homes: number) =>
      compare(
        sources([
          building({ uses: 'housing,retail', homes }),
          planning({ 'floorAreaAfter:housing': 9_000, 'floorAreaAfter:retail': 1_000 })
        ])
      ).perHome;
    expect(of(10)).toEqual([900]);
    expect(of(9)).toEqual([]);
  });

  it('holds an energy report to the building it is of', () => {
    const report = (o: Partial<EnergyFloor> = {}): EnergyFloor => ({
      lot: '0001001',
      squareFeet: 12_000,
      yearBuilt: 2015,
      type: 'Office',
      ...o
    });
    const of = (energy: EnergyFloor[], lots = '0001001') =>
      compare(sources([building({ lots }), planning(OFFICES)], { energy })).energy;
    const held = [{ source: 12_000, truth: 10_000 }];
    expect(of([report()])).toEqual(held);
    expect(of([report({ yearBuilt: null })])).toEqual(held);
    // Filed in 2013: a year built of 2012 fits, one before it is of another building.
    expect(of([report({ yearBuilt: 2012 })])).toEqual(held);
    expect(of([report({ yearBuilt: 2011 })])).toEqual([]);
    expect(of([report(), report({ squareFeet: 4_000 })])).toEqual([]);
    expect(of([report(), report({ lot: '0001002' })], '0001001,0001002')).toEqual(held);
  });

  it("gives projects of several buildings with Planning's figure and each one's roll", () => {
    const two = (o: { homes?: number; lots?: string; state?: string; footprint?: number } = {}) =>
      compare(
        sources(
          [
            building({ uses: 'housing', homes: 10 }),
            building({
              id: '201301010002',
              uses: 'housing',
              homes: o.homes ?? 10,
              lots: o.lots ?? '0001002',
              state: o.state,
              stories: 3
            }),
            planning({ 'floorAreaAfter:housing': 40_000, homesAppliedFor: 20 })
          ],
          {
            cases: {
              'permit:201301010001': ['case:2012.0001'],
              'permit:201301010002': ['case:2012.0001']
            },
            rolls: [run('0001001', 11_000), run('0001002', 25_000)],
            shapes: [
              piece('0001001'),
              piece('0001002', { volume: 1_000, footprint: o.footprint ?? 500 })
            ]
          }
        )
      ).shared;
    expect(two()).toEqual([
      {
        planning: 40_000,
        // 10 homes each.
        stated: [20_000, 20_000],
        buildings: [
          {
            class: 'homes-only',
            volume: 4_000,
            footprintStories: 500 * FOOT * 2,
            drawnVolume: 4_000,
            roll: 11_000
          },
          {
            class: 'homes-only',
            volume: null,
            footprintStories: 500 * FOOT * 3,
            drawnVolume: 1_000,
            roll: 25_000
          }
        ]
      }
    ]);
    expect(two({ homes: 30 })[0].stated).toEqual([10_000, 30_000]);
    expect(two({ homes: 0 })).toEqual([]);
    // A third building is not in the history: 20 homes planned, 15 here.
    expect(two({ homes: 5 })).toEqual([]);
    expect(two({ lots: '0001001' })).toEqual([]);
    expect(two({ state: 'open' })).toEqual([]);
    // A strip gives the second no part to share by.
    expect(two({ footprint: 19.9 })).toEqual([]);
  });

  it("leaves housing that is of none of a project's buildings out of its figure", () => {
    const [A, B] = ['permit:201301010001', 'permit:201301010002'];
    const of = (homes: number) =>
      compare(
        sources(
          [
            building({ uses: 'office', homes }),
            building({ id: '201301010002', uses: 'office', lots: '0001002', stories: 3 }),
            planning({ 'floorAreaAfter:housing': 5_000, 'floorAreaAfter:office': 40_000 })
          ],
          {
            cases: { [A]: ['case:2012.0001'], [B]: ['case:2012.0001'] },
            rolls: [run('0001001', 15_000), run('0001002', 25_000)],
            shapes: [piece('0001001'), piece('0001002')]
          }
        )
      ).shared;
    // By the stories, 2 and 3.
    expect(of(0)).toMatchObject([{ planning: 40_000, stated: [16_000, 24_000] }]);
    expect(of(5)).toMatchObject([{ planning: 45_000, stated: [21_000, 24_000] }]);
  });

  it("leaves out a project whose figure is far from its buildings' rolls and shapes", () => {
    const shared = (floor: number) => {
      const clean = building({
        id: '201301010009',
        uses: 'housing',
        lots: '0009001',
        project: 'alone'
      });
      const each = ['0001001', '0001002'].map((lots, i) =>
        building({ id: `20130101000${i + 1}`, uses: 'housing', lots })
      );
      return compare(
        sources(
          [
            clean,
            planning({ 'floorAreaAfter:housing': 10_000 }, { id: '2012.0009', project: 'alone' }),
            ...each,
            planning({ 'floorAreaAfter:housing': floor })
          ],
          {
            cases: {
              'permit:201301010009': ['case:2012.0009'],
              'permit:201301010001': ['case:2012.0001'],
              'permit:201301010002': ['case:2012.0001']
            },
            rolls: ['0009001', '0001001', '0001002'].map((lot) => run(lot, 10_000)),
            shapes: ['0009001', '0001001', '0001002'].map((lot) => piece(lot))
          }
        )
      ).shared;
    };
    // The two are 20,000 by their rolls and by their shapes.
    expect(shared(7_000)).toHaveLength(1);
    expect(shared(6_600)).toEqual([]);
    expect(shared(59_000)).toHaveLength(1);
    expect(shared(61_000)).toEqual([]);
  });

  it("holds words to Planning's change, and stories and the rolls to words", () => {
    const words: MadeThing['words'] = [
      ['added', 'office', 2_000],
      ['added', 'retail', 500],
      ['before', 'office', 9_000]
    ];
    const job = alteration({ id: '201001010001', words }, { storiesAdded: '2' });
    const columns = planning(
      { 'floorAreaBefore:office': 5_000, 'floorAreaAfter:office': 7_000 },
      { project: 'job 201001010001' }
    );
    const more = (
      others: [MadeThing, string][] = [],
      cases = ['case:2012.0001'],
      otherCases: Record<string, string[]> = {},
      footprint = 500
    ) =>
      compare(
        sources([job, columns, ...others], {
          cases: { 'permit:201001010001': cases, ...otherCases },
          rolls: [
            run('0002001', 9_000, { last: 2011, built: 1920 }),
            run('0002001', 14_000, { first: 2012, built: 1920 })
          ],
          shapes: [piece('0002001', { footprint })]
        })
      );
    expect(more()).toMatchObject({
      words: [{ source: 2_500, truth: 2_000 }],
      stories: [{ source: 2 * 500 * FOOT, truth: 2_500 }],
      rollChange: [{ source: 5_000, truth: 2_500 }]
    });
    expect(more([], []).words).toEqual([]);
    expect(more([], undefined, {}, 19.9).stories).toEqual([]);
    // The case is of a demolition too: its change is not this work's alone.
    const demolition = building({ id: '201001010003', lots: '0003001', project: 'two' });
    demolition[0].values.kind = 'demolition';
    const shared = { 'permit:201001010003': ['case:2012.0001'] };
    expect(more([demolition], undefined, shared).words).toEqual([]);
    demolition[0].values.state = 'ended';
    expect(more([demolition], undefined, shared).words).toHaveLength(1);
    // Another job finished there between the two rolls.
    const second = alteration({ id: '201001010002' });
    expect(more([second]).rollChange).toEqual([]);
    expect(more([second]).words).toHaveLength(1);
    const elsewhere = alteration({ id: '201001010002', lots: '0003001' });
    expect(more([elsewhere]).rollChange).toHaveLength(1);
  });

  it("holds words to Planning's change in the uses they name, and in no other", () => {
    const from = (words: NonNullable<MadeThing['words']>): SizeSources =>
      sources(
        [
          alteration({ id: '201001010001', words }),
          planning(
            {
              'floorAreaBefore:office': 5_000,
              'floorAreaAfter:office': 7_000,
              'floorAreaAfter:housing': 400_000,
              'floorAreaBefore:retail': 9_000,
              'floorAreaAfter:retail': 1_000,
              'floorAreaAfter:hotel': 600
            },
            { project: 'job 201001010001' }
          )
        ],
        { cases: { 'permit:201001010001': ['case:2012.0001'] } }
      );
    const of = (...words: NonNullable<MadeThing['words']>) => compare(from(words)).words;
    expect(of(['added', 'office', 2_500])).toEqual([{ source: 2_500, truth: 2_000 }]);
    expect(of(['added', 'office', 2_500], ['added', 'hotel', 500])).toEqual([
      { source: 3_000, truth: 2_600 }
    ]);
    // Planning has less of that use after the work, or none on either side.
    expect(of(['added', 'retail', 5_000])).toEqual([]);
    expect(of(['added', 'medical', 5_000])).toEqual([]);
    // Nothing says which of Planning's uses these are of.
    expect(of(['added', 'unknown', 2_500])).toEqual([]);
    expect(of(['added', 'office', 2_500], ['added', 'unknown', 3_000])).toEqual([]);
    const two = from([
      ['added', 'office', 2_500],
      ['added', 'unknown', 500]
    ]);
    expect(compare({ ...two, relation: () => 'apart' }).words).toEqual([]);
    // Where nothing says that it is apart, a smaller one is not counted at all.
    expect(compare(two).words).toHaveLength(1);
  });

  describe('of the change between rolls', () => {
    const [ID, OTHER] = ['201001010001', '201001010002'];
    const LOT = '0002001';
    const words: MadeThing['words'] = [['added', 'office', 2_500]];
    /** Filed in 2010 and finished in 2012: the rolls of 2010 and 2013 are the ends. */
    const compared = (
      members: [MadeThing, string][],
      floors: [before: number, after: number] = [9_000, 14_000]
    ): Comparisons =>
      compare(
        sources(members, {
          rolls: [run(LOT, floors[0], { last: 2012 }), run(LOT, floors[1], { first: 2013 })],
          shapes: [piece(LOT)]
        })
      );
    const finishedIn = (year: number) =>
      alteration({
        id: OTHER,
        days: { 'permit-filed': '2005-01-01', 'permit-completed': `${year}-06-01` }
      });

    it('takes only delivered work where the floor grew', () => {
      expect(over(compared([alteration({ id: ID, words })]).rollChange)).toEqual([2]);
      expect(compared([alteration({ id: ID, words }, { state: 'open' })]).rollChange).toEqual([]);
      expect(compared([alteration({ id: ID, words })], [9_000, 9_000]).rollChange).toEqual([]);
      expect(compared([alteration({ id: ID, words })], [9_000, 8_000]).rollChange).toEqual([]);
    });

    it('holds a garage made into homes to its own floor, apart from what is added', () => {
      const HOMES = { usesBefore: 'housing', usesAfter: 'housing', homesFromGarage: 'yes' };
      const of = (values = {}, o: Pick<MadeThing, 'words'> = {}) =>
        compared([
          alteration(
            { words: [['converted', 'housing', 2_500]], ...o, id: ID },
            { ...HOMES, addsFloorArea: 'no', ...values }
          )
        ]);
      expect(of()).toMatchObject({ garage: [{ source: 5_000, truth: 2_500 }], rollChange: [] });
      expect(of({ addsFloorArea: 'yes' }).garage).toEqual([]);
      expect(of({ addsFloorArea: 'unsure' }).garage).toEqual([]);
      expect(of({ homesFromGarage: 'no' }).garage).toEqual([]);
      expect(of({ changesUse: 'yes' }).garage).toEqual([]);
      expect(of({}, { words: [] }).garage).toEqual([]);
      // With no words, by what Planning's homes grow, where the case is of this work alone.
      const planned = (...others: [MadeThing, string][]) =>
        compare(
          sources(
            [
              alteration({ id: ID }, { ...HOMES, addsFloorArea: 'no' }),
              planning({ 'floorAreaBefore:housing': 2_000, 'floorAreaAfter:housing': 2_800 }),
              ...others
            ],
            {
              cases: {
                [`permit:${ID}`]: ['case:2012.0001'],
                [`permit:${OTHER}`]: ['case:2012.0001']
              },
              rolls: [run(LOT, 9_000, { last: 2012 }), run(LOT, 10_000, { first: 2013 })]
            }
          )
        ).garage;
      expect(planned()).toEqual([{ source: 1_000, truth: 800 }]);
      expect(planned(alteration({ id: OTHER, lots: '0003001' }))).toEqual([]);
    });

    it('takes no work with another finished there from the one roll to the other', () => {
      const beside = (year: number) =>
        compared([alteration({ id: ID, words }), finishedIn(year)]).rollChange.length;
      expect([2009, 2010, 2013, 2014].map(beside)).toEqual([1, 0, 0, 1]);
    });

    it('takes only jobs of one permit', () => {
      const [first, project] = alteration({ id: ID, words }, { storiesAdded: '1' });
      const [second] = alteration({ id: OTHER, lots: '0003001' });
      const { rollChange: change, stories } = compared([
        [first, project],
        [second, project]
      ]);
      expect([change, stories]).toEqual([[], []]);
      const apart = compared([[first, project], alteration({ id: OTHER, lots: '0003001' })]);
      expect([apart.rollChange.length, apart.stories.length]).toEqual([1, 1]);
    });
  });
});

/** Ratios from `low` to `high`, evenly on a log scale: their middle is the root of low x high. */
const ratios = (low: number, high: number, n = 21): number[] =>
  Array.from({ length: n }, (_, i) => low * (high / low) ** (i / (n - 1)));
const held = (low: number, high: number): Held[] =>
  ratios(low, high).map((ratio) => ({ source: 1_000 * ratio, truth: 1_000 }));
const more: Comparisons = {
  perHome: Array.from({ length: 101 }, (_, i) => 500 + 10 * i),
  perFoot: Array.from({ length: 30 }, (_, i) => ({ decade: '2010', dollars: 100 + 10 * i })),
  shared: Array.from({ length: 10 }, (_, i) => ({
    planning: 30_000,
    stated: null,
    buildings: [
      {
        class: 'other' as const,
        volume: 1_000,
        footprintStories: null,
        drawnVolume: null,
        roll: 10_000 + 100 * i
      },
      {
        class: 'other' as const,
        volume: 2_000,
        footprintStories: null,
        drawnVolume: null,
        roll: 20_000 + 100 * i
      }
    ]
  })),
  lotShared: [],
  groundFloor: held(1, 10).map(({ source, truth }) => ({ source: 10 * truth, truth: source })),
  words: held(0.5, 2),
  stories: held(1, 9),
  rollChange: held(1, 4),
  garage: held(0.8, 1.25),
  allocation: held(0.8, 1.25),
  energy: held(1, 1.44)
};
const cleanOf = (
  each: (i: number) => { roll?: number | null; volume?: number | null; stories?: number }
): Clean[] =>
  (['homes-only', 'other'] as SizeClass[]).flatMap((of) =>
    ratios(0.8, 1.25).map((_, i) => {
      const { roll = 10_000, volume = 4_000, stories = 13_000 } = each(i);
      return {
        thing: `permit:${of}${i}`,
        class: of,
        planning: 10_000,
        roll,
        volume,
        footprintStories: stories,
        drawnVolume: null
      };
    })
  );
const rolls = ratios(0.8, 1.25);
const shapes = ratios(0.5, 2);
/** The roll and the shape are off apart from each other: one goes up while the other turns. */
const apart = cleanOf((i) => ({ roll: 10_000 * rolls[i], volume: 3_000 * shapes[(i * 8) % 21] }));

const rounded = (n: number): number => Number(n.toPrecision(4));

describe('shareSpread', () => {
  const like = (low: number, high: number): Spread => ({
    n: 100,
    middle: 1,
    low,
    high,
    truthOverSizes: 1
  });
  /** Each class is the wider at one end. */
  const shape = { 'homes-only': like(0.6, 1.5), other: like(0.7, 1.6) };
  const on = (n: number, low = 1.05, high = 1.2) =>
    shareSpread(
      ratios(low, high, n).map((ratio) => ({ source: 1_000 * ratio, truth: 1_000 })),
      shape
    );

  it("takes the shape's on fewer than 10 buildings", () => {
    expect(on(9)).toEqual({ n: 9, middle: 1, low: 0.6, high: 1.6, truthOverSizes: 1 });
  });

  it('keeps its own middle from 10, and the wider low and high up to 29', () => {
    const middle = expect.closeTo((1.05 * 1.2) ** 0.5, 2);
    for (const n of [10, 29]) {
      expect(on(n), `${n}`).toMatchObject({ n, middle, low: 0.6, high: 1.6 });
      expect(on(n, 0.3, 1.2).low, `${n}`).toBeLessThan(0.4);
      expect(on(n, 0.3, 1.2).high, `${n}`).toBe(1.6);
      expect(on(n, 1.05, 3).high, `${n}`).toBeGreaterThan(2.5);
    }
  });

  it('goes by its own from 30', () => {
    expect(on(30)).toMatchObject({
      n: 30,
      low: expect.closeTo(1.05 * (1.2 / 1.05) ** 0.1, 3),
      high: expect.closeTo(1.05 * (1.2 / 1.05) ** 0.9, 3)
    });
  });
});

describe('measureSpreads', () => {
  it("finds the height that brings the middle building to Planning's figure", () => {
    const s = measureSpreads(apart, more);
    expect(s.heightPerFloor.other).toBeCloseTo((3_000 * FOOT) / 10_000, 2);
    expect(s.shape.other.middle).toBeCloseTo(1, 3);
    expect(s.shape.other.low).toBeCloseTo(0.5 * 4 ** 0.1, 2);
    expect(s.shape.other.high).toBeCloseTo(0.5 * 4 ** 0.9, 2);
    expect(spreadsSchema.safeParse(s).error).toBeUndefined();
  });

  it('gives each source its middle and its 10th and 90th centile, by class', () => {
    const wide = apart.map((c) => (c.class === 'other' ? c : { ...c, roll: c.roll! * 2 }));
    const { roll, footprint, groundFloor } = measureSpreads(wide, more);
    expect(roll.other.n).toBe(21);
    expect(roll.other.middle).toBeCloseTo(1, 3);
    expect(roll['homes-only'].middle).toBeCloseTo(2, 3);
    expect(footprint.other.middle).toBeCloseTo(1.3, 3);
    expect(groundFloor.middle).toBeCloseTo(0.1 ** 0.5, 3);
  });

  it("takes Planning's own error from the three differences", () => {
    // Planning is off by a third part each way, the roll by nothing and the shape by a tenth.
    const off = ratios(0.75, 4 / 3);
    const [up, down] = [1.1, 1 / 1.1];
    const buildings = off.map((o, i) => ({ planning: o, shape: i % 2 ? up : down }));
    const s = measureSpreads(
      buildings.flatMap(({ planning, shape }, i) =>
        (['homes-only', 'other'] as SizeClass[]).map((of) => ({
          thing: `permit:${of}${i}`,
          class: of,
          planning: 10_000 * planning,
          roll: 10_000,
          volume: 4_000 * shape,
          footprintStories: 13_000,
          drawnVolume: null
        }))
      ),
      more
    );
    const toRoll = (0.8 * Math.log(16 / 9)) / 2.56;
    const between = (2 * Math.log(1.1)) / 2.56;
    // Of the shape over Planning, in order: 21 values, so the 10th and 90th centile are the 3rd and 19th.
    const toShape = buildings.map((b) => Math.log(b.shape / b.planning)).sort((a, b) => a - b);
    const ofShape = (toShape[18] - toShape[2]) / 2.56;
    const own = Math.sqrt((toRoll ** 2 + ofShape ** 2 - between ** 2) / 2);
    expect(own).toBeGreaterThan(Math.min(toRoll, ofShape, between) / Math.SQRT2);
    expect(s.planning.other.ownError).toBeCloseTo(own, 4);
  });

  it('measures the growth of the rolls by a garage apart from that by an addition', () => {
    const s = measureSpreads(apart, { ...more, garage: held(0.4, 2.5) });
    expect(s.moved.rollChange).toMatchObject({
      n: 21,
      middle: expect.closeTo(1, 3),
      low: expect.closeTo(0.4 * 6.25 ** 0.1, 3)
    });
    expect(s.added.rollChange.middle).toBeCloseTo(2, 3);
    expect(linesOf(s).join()).toContain('change between rolls by a garage made into homes: n 21');
  });

  it('gives the truth over the sizes, both added up, as the sizes are used', () => {
    const pairs = [...Array(9).fill({ source: 200, truth: 100 }), { source: 2_000, truth: 500 }];
    const s = measureSpreads(apart, { ...more, words: pairs, stories: pairs });
    // Words are used as they stand; stories are divided by their middle of 2.
    expect(s.added.words).toMatchObject({ middle: 2, truthOverSizes: rounded(1_400 / 3_800) });
    expect(s.added.stories.truthOverSizes).toBe(rounded(1_400 / 1_900));
    const shops = pairs.map(({ source, truth }) => ({ source: truth, truth: source }));
    // Shops are the footprint times the middle share of 2.
    const { groundFloor } = measureSpreads(apart, { ...more, groundFloor: shops });
    expect(groundFloor).toMatchObject({ middle: 2, truthOverSizes: rounded(3_800 / 2_800) });
    const large = apart.map((c, i) => (i === 41 ? { ...c, planning: 1e6, roll: 2e6 } : c));
    const own = large.filter((c) => c.class === 'other');
    expect(measureSpreads(large, more).roll.other.truthOverSizes).toBe(
      rounded(sum(own.map((c) => c.planning)) / sum(own.map((c) => c.roll!)))
    );
  });

  it('never gives Planning less than the smallest difference over the root of 2', () => {
    const turned = ratios(0.8, 1.25);
    // The roll and the shape turn against each other round Planning: the formula alone gives 0.
    const s = measureSpreads(
      cleanOf((i) => ({ roll: 10_000 * turned[i], volume: 4_000 * turned[20 - i] })),
      more
    );
    const smallest = (0.8 * Math.log(1.25 / 0.8)) / 2.56;
    expect(s.planning.other.ownError).toBeCloseTo(smallest / Math.SQRT2, 3);
  });

  it('gives no source a width of 0, whatever the three-way comparison finds', () => {
    const cases: [string, Clean[]][] = [
      [
        'the roll and the shape are equal',
        cleanOf((i) => ({ roll: 10_000 * rolls[i], volume: 4_000 * rolls[i] }))
      ],
      ['Planning and the roll are equal', cleanOf((i) => ({ volume: 4_000 * rolls[i] }))],
      ['all are equal', cleanOf(() => ({}))]
    ];
    for (const [name, clean] of cases) {
      const spreads = measureSpreads(clean, more);
      expect(spreadsSchema.safeParse(spreads).error, name).toBeUndefined();
      for (const source of ['planning', 'roll', 'shape', 'footprint'] as const) {
        const a = amountFrom({ value: 1e6, source, class: 'other', spreads, from: ['lot:1'] });
        expect(a.low, `${name}: ${source}`).toBeLessThan(0.99 * a.squareFeet);
        expect(a.high, `${name}: ${source}`).toBeGreaterThan(1.01 * a.squareFeet);
      }
    }
  });

  it("holds a building's share, by the shapes, to its roll", () => {
    // Shares of 10,000 and 20,000 against rolls of up to 900 more.
    const twice = (shared: typeof more.shared) => ({ ...more, shared: [...shared, ...shared] });
    const { share } = measureSpreads(apart, twice(more.shared));
    expect(share.n).toBe(40);
    expect(share.high).toBeLessThanOrEqual(1);
    expect(share.middle).toBeGreaterThan(0.95);
    // One with no shape goes by its footprint times stories, turned to square feet as well.
    const byFootprint = more.shared.map((p) => ({
      ...p,
      buildings: [
        p.buildings[0],
        // 2,000 m3 at the measured 3.23 m, or 6,667 square feet, times the middle of 1.3
        { ...p.buildings[1], volume: null, footprintStories: (2_000 / 3_000) * 10_000 * 1.3 }
      ]
    }));
    const other = measureSpreads(apart, twice(byFootprint)).share;
    expect(other.middle).toBeCloseTo(share.middle, 3);
  });

  it('gives a share on few buildings no narrower a range than the shape has', () => {
    const [low, high] = [0.5 * 4 ** 0.1, 0.5 * 4 ** 0.9];
    const some = measureSpreads(apart, more);
    expect(some.share).toMatchObject({
      n: 20,
      low: expect.closeTo(low, 2),
      high: expect.closeTo(high, 2)
    });
    const few = measureSpreads(apart, { ...more, shared: more.shared.slice(0, 4) });
    expect(few.share).toMatchObject({
      n: 8,
      middle: 1,
      low: some.share.low,
      high: some.share.high
    });
    const none = measureSpreads(apart, { ...more, shared: [] });
    expect(none.share).toEqual({ ...few.share, n: 0 });
    expect(spreadsSchema.safeParse(none).error).toBeUndefined();
  });

  it("measures a part of a lot's shape apart from a share, where the cost could build it", () => {
    const summary = made(building()[0]);
    // 10,000 square feet by Planning; at 3.23 m a floor the parts are 0.2 to 2 of it.
    const { heightPerFloor } = measureSpreads(apart, more);
    const whole = (10_000 * heightPerFloor.other) / FOOT;
    const parts = (n: number, cost: number | null) =>
      ratios(0.2, 2, n).map((r) => ({
        ...{ thing: 'permit:1', class: 'other' as const, volume: whole * r, planning: 10_000 },
        ...{ cost, summary, roll: null, perHome: null }
      }));
    const of = (lotShared: Comparisons['lotShared']) =>
      measureSpreads(apart, { ...more, lotShared }).lotShare;
    const own = of(parts(30, null));
    expect(own).toMatchObject({ n: 30, middle: expect.closeTo(0.632, 2) });
    expect(own.low).toBeCloseTo(0.2 * 10 ** 0.1, 1);
    expect(linesOf(measureSpreads(apart, { ...more, lotShared: parts(30, null) }))).toContainEqual(
      expect.stringMatching(/^a part of the shape on a lot of several: n 30 /)
    );
    // $100 a square foot at the least, over 4: $10,000 builds none of them.
    expect(of([...parts(30, null), ...parts(9, 10_000)]).n).toBe(30);
    // Nor on a figure that the roll and the shape speak against, or of too much housing a home.
    const partAt = (r: number) => ({ ...parts(2, null)[0], volume: whole * r });
    const n = (o: Partial<Comparisons['lotShared'][number]>, r = 0.2): number =>
      of([...parts(30, null), { ...partAt(r), ...o }]).n;
    expect([n({ roll: 2_500 }), n({ roll: 3_400 }), n({ roll: 2_500 }, 2)]).toEqual([30, 31, 31]);
    const { housingPerHome } = measureSpreads(apart, more);
    const { low, high } = housingPerHome;
    expect([low - 1, low, high, high + 1].map((perHome) => n({ perHome }))).toEqual([
      30, 31, 31, 30
    ]);
    // On few it is a share's: the shape's own.
    expect(of([])).toMatchObject({ n: 0, middle: 1 });
  });

  it('gives the band of housing a home that holds the middle 98%', () => {
    // 500 to 1,500 in steps of 10.
    const s = measureSpreads(apart, more);
    expect(s.housingPerHome).toEqual({ n: 101, holds: 0.98, low: 510, high: 1_490 });
    expect(linesOf(s)).toContain(
      'housing floor a home, of 10 homes or more: n 101 low 510 high 1490 (the middle 98%)'
    );
    const few = { ...more, perHome: [1_000] };
    expect(() => measureSpreads(apart, few)).toThrow('the housing floor a home: 1 to measure on');
  });

  it('gives the dollars a square foot by decade, from 20 clean buildings on, and of all years', () => {
    const of = (decade: string | null, n: number, first: number) =>
      Array.from({ length: n }, (_, i) => ({ decade, dollars: first + i }));
    const perFoot = [...of('1990', 19, 1), ...of('2000', 20, 101), ...of('2010', 61, 201)];
    const s = measureSpreads(apart, { ...more, perFoot });
    expect(s.costPerFoot).toEqual({
      decades: {
        '2000': { n: 20, holds: 0.98, low: 101.2, high: 119.8 },
        '2010': { n: 61, holds: 0.98, low: 201.6, high: 260.4 }
      },
      all: { n: 100, holds: 0.98, low: 1.99, high: 260 }
    });
    expect(linesOf(s)).toEqual(
      expect.arrayContaining([
        'dollars a square foot, filed in the 2000s: n 20 low 101.2 high 119.8 (the middle 98%)',
        'dollars a square foot, of all years: n 100 low 1.99 high 260 (the middle 98%)'
      ])
    );
    const few = { ...more, perFoot: of('2010', 9, 1) };
    expect(() => measureSpreads(apart, few)).toThrow('the dollars a square foot: 9 to measure on');
  });

  it("measures a share by what is stated against the rolls, never narrower than the shapes'", () => {
    const by = (stated: [number, number] | null, times = 2) =>
      measureSpreads(apart, {
        ...more,
        shared: Array.from({ length: 10 * times }, (_, i) => ({ ...more.shared[i % 10], stated }))
      });
    // 10,000 and 20,000 by the rolls: half and half is up to 1.5 times over, or a quarter under.
    const wide = by([15_000, 15_000]);
    expect(wide.statedShare).toMatchObject({
      n: 40,
      low: expect.closeTo(0.72, 1),
      high: expect.closeTo(1.48, 1)
    });
    expect(wide.statedShare.high).toBeGreaterThan(wide.share.high);
    const exact = by([10_000, 20_000]);
    expect(exact.statedShare).toMatchObject({ low: exact.share.low, high: exact.share.high });
    // None states it: a share's own.
    const none = by(null);
    expect(none.statedShare.n).toBe(0);
    expect(none.statedShare.low).toBeLessThanOrEqual(none.share.low);
    expect(spreadsSchema.safeParse(none).error).toBeUndefined();
  });

  it('says in its line what the range of a share is of', () => {
    const lineOf = (projects: number) =>
      linesOf(
        measureSpreads(apart, {
          ...more,
          shared: Array.from({ length: projects }, (_, i) => more.shared[i % 10])
        })
      ).find((line) => line.startsWith("a building's share of its project"));
    expect(lineOf(4)).toMatch(
      /: n 8 .* \(on fewer than 10 buildings: the shape's middle and range\)$/
    );
    expect(lineOf(5)).toMatch(/ \(on fewer than 30 buildings: no narrower than the shape\)$/);
    expect(lineOf(14)).toMatch(/ \(on fewer than 30 buildings: no narrower than the shape\)$/);
    expect(lineOf(15)).toMatch(/: n 30 .* truth over sizes [\d.]+$/);
  });

  it('refuses to measure a source on fewer than 10', () => {
    const few = { ...more, allocation: more.allocation.slice(0, 3) };
    expect(() => measureSpreads(apart, few)).toThrow('the office allocation: 3 to measure on');
    expect(() => measureSpreads([], more)).toThrow('0 to measure on');
  });

  it('takes no arguments on the command line', async () => {
    const run = spreadsCommand(['--force'], { repoRoot, dataDir: 'nowhere' });
    await expect(run).rejects.toThrow('usage: npx tsx reference/cli.ts sizes spreads');
  });

  it('never reads the sizes read by hand', () => {
    const read = closure(repoRoot, ['reference/sizes/spreads.ts', 'reference/sizes/range.ts']);
    expect(read).toContain('reference/sizes/case-of-work.ts');
    expect(read.filter((f) => f.includes('by-hand') || f.startsWith('reference/hand/'))).toEqual(
      []
    );
  });
});
