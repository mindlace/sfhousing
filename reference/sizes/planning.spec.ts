import { describe, expect, it } from 'vitest';
import { buildingInputs } from './buildings';
import { planningFloor, planningOf, sharePlanning, type BuildingInputs } from './planning';
import { partsOf } from './shares';
import {
  building,
  buildingSources,
  piece,
  planning,
  run,
  spreads,
  type MadeBuilding
} from './sources-fixture';

const [A, B, C] = ['permit:201301010001', 'permit:201301010002', 'permit:201301010003'];
const CASE = 'case:2012.0001';

type Options = NonNullable<Parameters<typeof buildingSources>[1]>;
type Members = Parameters<typeof buildingSources>[0];
/** One building and its case. */
function one(
  columns: Record<string, number>,
  o: MadeBuilding = {},
  made: Options = {}
): BuildingInputs {
  const from = buildingSources([building(o), planning(columns)], made);
  return buildingInputs(from, spreads, new Map()).get(A)!;
}
/** Buildings of one project and one case, on a lot each, their shapes as many thousand m3. */
function several(
  columns: Record<string, number>,
  buildings: MadeBuilding[],
  { volumes = [4, 12, 4], ...made }: Options & { volumes?: number[] } = {}
): BuildingInputs[] {
  const ids = buildings.map((_, i) => `20130101000${i + 1}`);
  const from = buildingSources(
    [
      ...buildings.map((b, i) => building({ id: ids[i], lots: `000100${i + 1}`, ...b })),
      planning(columns)
    ],
    {
      cases: Object.fromEntries(ids.map((id) => [`permit:${id}`, [CASE]])),
      rolls: [],
      shapes: ids.map((_, i) => piece(`000100${i + 1}`, { volume: 1_000 * volumes[i] })),
      ...made
    }
  );
  return [...buildingInputs(from, spreads, new Map()).values()];
}
function shared(buildings: BuildingInputs[]): ReturnType<typeof sharePlanning> {
  const found = planningFloor(buildings[0]);
  if ('setAside' in found) throw new Error(found.setAside);
  return sharePlanning(found.floor, buildings);
}
/** By building, what it gets of each use. */
const byUse = (shares: ReturnType<typeof sharePlanning>) =>
  shares === 'buildings-missing'
    ? shares
    : Object.fromEntries([...shares].map(([thing, floor]) => [thing, floor.byUse]));

describe('planningFloor', () => {
  it("gives the columns of the building's case by use, parking apart", () => {
    const columns = {
      'floorAreaAfter:office': 9_000,
      'floorAreaAfter:retail': 1_000,
      'floorAreaAfter:parking': 5_000,
      'floorAreaBefore:industrial': 7_000
    };
    expect(planningFloor(one(columns))).toEqual({
      floor: {
        case: CASE,
        byUse: { office: 9_000, retail: 1_000 },
        parking: 5_000,
        from: [
          `figure#${CASE}:floorAreaAfter:office:9000`,
          `figure#${CASE}:floorAreaAfter:retail:1000`,
          `figure#${CASE}:floorAreaAfter:parking:5000`
        ]
      }
    });
  });

  it('reads the first case of its list, which is the latest approved', () => {
    const later = planning({ 'floorAreaAfter:office': 20_000 }, { id: '2014.0002' });
    const from = buildingSources(
      [building(), planning({ 'floorAreaAfter:office': 9_000 }), later],
      { cases: { [A]: ['case:2014.0002', CASE] } }
    );
    const b = buildingInputs(from, spreads, new Map()).get(A)!;
    expect(planningFloor(b)).toMatchObject({
      floor: { case: 'case:2014.0002', byUse: { office: 20_000 } }
    });
  });

  it('sets aside a column of 37 square feet', () => {
    const homes = { uses: 'housing,retail', homes: 37 };
    const columns = { 'floorAreaAfter:housing': 37, 'floorAreaAfter:retail': 3_000 };
    expect(planningFloor(one(columns, homes))).toEqual({ setAside: 'homes-without-column' });
    expect(planningOf(one(columns, homes), spreads).flags).toEqual([
      'planning-set-aside',
      'use-without-column'
    ]);
    expect(planningFloor(one({ 'floorAreaAfter:office': 299 }))).toEqual({ setAside: 'not-floor' });
    expect(planningFloor(one({ 'floorAreaAfter:office': 300 }))).toMatchObject({
      floor: { byUse: { office: 300 } }
    });
  });

  it('says why it has no figure', () => {
    expect(planningFloor(one({}, {}, { cases: {} }))).toEqual({ setAside: 'no-case' });
    expect(planningFloor(one({ 'floorAreaBefore:office': 9_000 }))).toEqual({
      setAside: 'not-floor'
    });
  });

  it('puts the one column of a hotel under what its rooms are', () => {
    const hotel = { uses: 'housing,hotel' };
    const of = (column: string, rooms?: 'night' | 'homes' | 'both') =>
      planningFloor(
        one({ [`floorAreaAfter:${column}`]: 9_000 }, hotel, rooms && { rooms: { [A]: rooms } })
      );
    expect(of('housing', 'night')).toMatchObject({ floor: { byUse: { hotel: 9_000 } } });
    expect(of('hotel', 'homes')).toMatchObject({ floor: { byUse: { housing: 9_000 } } });
    expect(of('hotel', 'both')).toEqual({ setAside: 'homes-without-column' });
    // Nothing says how they are let: the column does.
    expect(of('hotel')).toMatchObject({ floor: { byUse: { hotel: 9_000 } } });
    const withHomes = one({ 'floorAreaAfter:hotel': 9_000 }, { ...hotel, homes: 40 });
    expect(planningFloor(withHomes)).toEqual({ setAside: 'homes-without-column' });
  });
});

describe('planningOf', () => {
  it('sets aside a figure whose housing floor a home is outside the band, from 10 homes on', () => {
    // 300 to 2,000 square feet a home.
    const of = (housing: number, homes: number) =>
      planningOf(
        one({ 'floorAreaAfter:housing': housing }, { uses: 'housing', homes }, { rolls: [] }),
        spreads
      );
    for (const [housing, homes] of [
      [2_990, 10],
      [20_010, 10]
    ])
      expect(of(housing, homes), `${housing}`).toMatchObject({
        floor: null,
        isTotal: false,
        flags: ['planning-set-aside']
      });
    for (const [housing, homes] of [
      [3_000, 10],
      [20_000, 10],
      [36_000, 9]
    ])
      expect(of(housing, homes), `${housing}`).toMatchObject({ isTotal: true, flags: [] });
  });

  it('keeps a figure above the band where Planning has the homes of its buildings', () => {
    const of = (housing: number, homes: number, planned?: number) =>
      planningOf(
        one(
          {
            'floorAreaAfter:housing': housing,
            ...(planned === undefined ? {} : { homesAppliedFor: planned })
          },
          { uses: 'housing', homes },
          { rolls: [] }
        ),
        spreads
      );
    const kept = { isTotal: true, flags: ['planning-over-band'] };
    expect(of(300_000, 100, 100)).toMatchObject(kept);
    // Within 2%.
    expect(of(300_000, 100, 98)).toMatchObject(kept);
    expect(of(300_000, 98, 100)).toMatchObject(kept);
    const aside = { floor: null, flags: ['planning-set-aside'] };
    expect(of(300_000, 100, 97)).toMatchObject(aside);
    expect(of(300_000, 100, 103)).toMatchObject(aside);
    expect(of(300_000, 100)).toMatchObject(aside);
    expect(of(300_000, 100, 0)).toMatchObject(aside);
    // Under the band the homes do not help.
    expect(of(20_000, 100, 100)).toMatchObject(aside);
    expect(of(150_000, 100, 100)).toMatchObject({ isTotal: true, flags: [] });
  });

  it('holds the homes of all that share a figure to it, not of one', () => {
    const two = several({ 'floorAreaAfter:housing': 600_000, homesAppliedFor: 200 }, [
      { uses: 'housing', homes: 100 },
      { uses: 'housing', homes: 100 }
    ]);
    // 150,000 and 450,000: the one is in the band, the other is over it.
    expect(two.map((b) => planningOf(b, spreads).flags)).toEqual([[], ['planning-over-band']]);
  });

  it('flags a figure for more homes than its buildings have, where the project has them', () => {
    const own = 'case:2012.0002';
    const of = (planned: number) => {
      const from = buildingSources(
        [
          building({ uses: 'housing', homes: 4 }),
          building({ id: '201301010002', uses: 'housing', homes: 8, lots: '0001002' }),
          planning({ 'floorAreaAfter:housing': 6_000, homesAppliedFor: planned }),
          planning({ 'floorAreaAfter:housing': 9_000 }, { id: '2012.0002' })
        ],
        { cases: { [A]: [CASE], [B]: [own] }, rolls: [], shapes: [] }
      );
      return planningOf(buildingInputs(from, spreads, new Map()).get(A)!, spreads);
    };
    expect(of(6)).toMatchObject({ isTotal: true, flags: ['planning-more-homes'] });
    // Within 1.25 times.
    expect(of(5)).toMatchObject({ isTotal: true, flags: [] });
  });

  it('gives no share under what counts as floor', () => {
    const two = (retail: number) =>
      several(
        { 'floorAreaAfter:office': 90_000, 'floorAreaAfter:retail': retail },
        [{ uses: 'office,retail' }, { uses: 'retail', stories: 1 }],
        { volumes: [9, 1] }
      );
    // A tenth of the shops.
    const [large, small] = two(2_990);
    expect(planningOf(small, spreads)).toMatchObject({
      floor: null,
      isUnshared: true,
      flags: ['planning-not-shared']
    });
    expect(planningOf(large, spreads)).toMatchObject({
      floor: { byUse: { office: 90_000, retail: 2_691 } },
      isTotal: true,
      flags: []
    });
    expect(planningOf(two(3_000)[1], spreads)).toMatchObject({
      floor: { byUse: { retail: 300 } },
      flags: []
    });
  });

  it('takes a use that Planning states as 0 for answered, but not homes', () => {
    const of = (uses: string, columns: Record<string, number>) =>
      planningOf(one(columns, { uses }), spreads);
    expect(
      of('office,retail', { 'floorAreaAfter:office': 9_000, 'floorAreaAfter:retail': 0 })
    ).toMatchObject({ unsized: [], isTotal: true, flags: [] });
    expect(
      of('housing,retail', { 'floorAreaAfter:housing': 0, 'floorAreaAfter:retail': 3_000 })
    ).toMatchObject({ unsized: ['housing'], isTotal: false, flags: ['use-without-column'] });
  });

  it('takes the parking from its own columns alone', () => {
    const [thing, project] = planning({ 'floorAreaAfter:office': 9_000 });
    thing.words = [['after', 'parking', 5_000]];
    const from = buildingSources([building(), [thing, project]]);
    const b = buildingInputs(from, spreads, new Map()).get(A)!;
    expect(planningOf(b, spreads).floor).toMatchObject({ parking: 0 });
  });
});

describe('sharePlanning', () => {
  const homes = { uses: 'housing' };

  it('shares 400,000 over two buildings by their shapes, adding up to 400,000', () => {
    const two = several({ 'floorAreaAfter:housing': 400_000 }, [homes, homes]);
    expect(byUse(shared(two))).toEqual({ [A]: { housing: 100_000 }, [B]: { housing: 300_000 } });
    const three = several({ 'floorAreaAfter:housing': 400_000 }, [homes, homes, homes], {
      volumes: [3, 3, 3]
    });
    const parts = Object.values(byUse(shared(three))).map(
      (p) => (p as { housing: number }).housing
    );
    expect(parts).toEqual([133_333, 133_334, 133_333]);
  });

  it('goes by footprint times stories where a building has no shape, scaled to compare', () => {
    // The second is too low for its 5 stories: 500 m2 x 5 x 10.7639 / 1.25; the first 4,000 m3 / 3.4.
    const two = several({ 'floorAreaAfter:housing': 400_000 }, [homes, { ...homes, stories: 5 }], {
      volumes: [4, 4]
    });
    const [first, second] = [(4_000 * 10.7639) / 3.4, (500 * 5 * 10.7639) / 1.25];
    expect(byUse(shared(two))).toMatchObject({
      [A]: { housing: Math.round((400_000 * first) / (first + second)) }
    });
  });

  it('sizes a new home beside a house that stays by the growth of the floor', () => {
    const site = { 'floorAreaBefore:housing': 2_000, 'floorAreaAfter:housing': 5_700 };
    const of = (columns: Record<string, number>, ...more: Members) => {
      const from = buildingSources(
        [
          building({ uses: 'housing', homes: 1 }),
          planning({ ...site, homesAppliedFor: 2, ...columns }),
          ...more
        ],
        { cases: Object.fromEntries([[A, [CASE]], ...more.map(([t]) => [t.key, [CASE]])]) }
      );
      return planningOf(buildingInputs(from, spreads, new Map()).get(A)!, spreads);
    };
    expect(of({})).toMatchObject({
      floor: {
        byUse: { housing: 3_700 },
        from: [
          `figure#${CASE}:floorAreaAfter:housing:5700`,
          `figure#${CASE}:floorAreaBefore:housing:2000`
        ]
      },
      ...{ source: 'planning', isTotal: true, isMissing: false, flags: [], why: null }
    });
    // The shape of the lot is of both, 4,000 m3: 12,663 square feet, at the most twice that.
    expect([25_000, 26_000].map((n) => of({ 'floorAreaAfter:housing': 2_000 + n }).flags)).toEqual([
      [],
      ['over-lot-shape']
    ]);
    const missing = { floor: null, isMissing: true, why: 'buildings-missing' };
    // Nothing stood there; some of it goes; what is new is no floor.
    expect(of({ 'floorAreaBefore:housing': 0 })).toMatchObject(missing);
    expect(of({ 'floorAreaBefore:retail': 900, 'floorAreaAfter:retail': 0 })).toMatchObject(
      missing
    );
    expect(of({ 'floorAreaAfter:housing': 2_250 })).toMatchObject(missing);
    // The case is of other work too, or something is taken down for it.
    const beside = (kind: string): Members[number] => [
      {
        key: 'permit:201201010009',
        values: { kind, state: 'delivered', lots: '0001001', addsFloorArea: 'yes' }
      },
      'one'
    ];
    expect(of({}, beside('alteration'))).toMatchObject(missing);
    expect(of({}, beside('demolition'))).toMatchObject(missing);
  });

  it('gives a use to the buildings whose permits name it, or to all when none does', () => {
    const two = several(
      {
        'floorAreaAfter:housing': 200_000,
        'floorAreaAfter:office': 50_000,
        'floorAreaAfter:institutional': 4_000
      },
      [{ uses: 'housing' }, { uses: 'housing,office' }]
    );
    expect(byUse(shared(two))).toEqual({
      [A]: { housing: expect.any(Number), institutional: expect.any(Number) },
      [B]: { housing: expect.any(Number), office: 50_000, institutional: expect.any(Number) }
    });
  });

  it('does not share when Planning has 300 homes and the buildings 120', () => {
    const of = (each: number) =>
      several({ 'floorAreaAfter:housing': 400_000, homesAppliedFor: 300 }, [
        { ...homes, homes: each },
        { ...homes, homes: each }
      ]);
    expect(shared(of(60))).toBe('buildings-missing');
    expect(shared(of(119))).toBe('buildings-missing');
    expect(byUse(shared(of(120)))).toHaveProperty([A]);
    expect(planningOf(of(60)[0], spreads)).toMatchObject({
      floor: null,
      isMissing: true,
      flags: ['planning-set-aside']
    });
  });

  it("shares a figure for more homes than its buildings' over those with no case too", () => {
    const of = (each: number[], cases: Record<string, string[]>) =>
      several(
        { 'floorAreaAfter:housing': 400_000, homesAppliedFor: 300 },
        each.map((n) => ({ ...homes, homes: n })),
        { cases }
      );
    const two = of([150, 150], { [A]: [CASE] });
    expect(byUse(shared(two))).toEqual({ [A]: { housing: 100_000 }, [B]: { housing: 300_000 } });
    for (const b of two)
      expect(planningOf(b, spreads)).toMatchObject({ source: 'planning-share', isTotal: true });
    // Its own building has nearly all the homes: the other has no part in the figure.
    const [first, second] = of([240, 60], { [A]: [CASE] });
    expect(planningOf(first, spreads)).toMatchObject({
      source: 'planning',
      floor: { byUse: { housing: 400_000 } }
    });
    expect(planningOf(second, spreads)).toMatchObject({ floor: null, flags: [] });
  });

  it('gives a figure for the homes of one of several to that one alone', () => {
    const of = (planned: number, each: number[]) =>
      several(
        { 'floorAreaAfter:housing': 98_000, homesAppliedFor: planned },
        each.map((n) => ({ ...homes, homes: n })),
        { volumes: [4, 4] }
      ).map((b) => planningOf(b, spreads));
    const [first, second] = of(148, [148, 94]);
    expect(first).toMatchObject({ source: 'planning', floor: { byUse: { housing: 98_000 } } });
    expect(second).toMatchObject({ floor: null, flags: [], why: 'no-floor-of-it' });
    // Of two alike nothing says which, and one a little apart may be another.
    for (const each of [
      [148, 148],
      [146, 94]
    ])
      expect(of(148, each).map((p) => p.source)).toEqual(['planning-share', 'planning-share']);
    // Within 1.25 times it is of both: the small one is a cottage behind.
    expect(of(40, [40, 6]).map((p) => p.source)).toEqual(['planning-share', 'planning-share']);
  });

  it('shares only among the buildings of which it is the first case', () => {
    const other = planning({ 'floorAreaAfter:housing': 90_000 }, { id: '2014.0002' });
    const from = buildingSources(
      [
        building({ ...homes, homes: 200 }),
        building({ ...homes, homes: 60, id: '201301010002', lots: '0001002' }),
        planning({ 'floorAreaAfter:housing': 300_000, homesAppliedFor: 250 }),
        other
      ],
      {
        cases: { [A]: [CASE], [B]: ['case:2014.0002', CASE] },
        shapes: [piece('0001001'), piece('0001002')],
        rolls: []
      }
    );
    const [first, second] = buildingInputs(from, spreads, new Map()).values();
    expect(planningOf(first, spreads)).toMatchObject({
      source: 'planning',
      floor: { byUse: { housing: 300_000 } }
    });
    expect(planningOf(second, spreads).floor?.byUse).toEqual({ housing: 90_000 });
  });

  describe('where a shape or footprint is missing', () => {
    const open = { ...homes, state: 'open', completed: null };
    const columns = { 'floorAreaAfter:housing': 400_000, 'floorAreaAfter:parking': 40_000 };

    it('shares homes by the homes, for all the buildings alike', () => {
      const two = several(columns, [
        { ...homes, homes: 100 },
        { ...open, homes: 300 }
      ]);
      expect(two.map((b) => b.part > 0)).toEqual([true, false]);
      expect(byUse(shared(two))).toEqual({ [A]: { housing: 100_000 }, [B]: { housing: 300_000 } });
      expect(planningOf(two[0], spreads)).toMatchObject({
        source: 'planning-share-stated',
        // 2 stories each.
        floor: { parking: 20_000 }
      });
    });

    it('shares another use by the stories', () => {
      const offices = { ...open, uses: 'office' };
      const two = several({ 'floorAreaAfter:office': 90_000 }, [
        { ...offices, stories: 1 },
        { ...offices, stories: 8 }
      ]);
      expect(byUse(shared(two))).toEqual({ [A]: { office: 10_000 }, [B]: { office: 80_000 } });
    });

    it('gives no housing to a building that states 0 homes, and does not miss it', () => {
      const both = { ...open, uses: 'housing,office' };
      const of = (homes: number[]) =>
        several({ ...columns, 'floorAreaAfter:office': 90_000 }, [
          { ...both, homes: homes[0], stories: 27 },
          { ...both, homes: homes[1], stories: 63 }
        ]);
      const two = of([0, 400]);
      expect(byUse(shared(two))).toEqual({
        [A]: { office: 27_000 },
        [B]: { housing: 400_000, office: 63_000 }
      });
      expect(planningOf(two[0], spreads)).toMatchObject({ unsized: [], isTotal: true, flags: [] });
      // The homes are in none of them: nothing says how they are shared.
      expect(planningOf(of([0, 0])[0], spreads)).toMatchObject({ isUnshared: true });
    });

    it('leaves a use unshared that not all state, and says so', () => {
      const three = several({ ...columns, 'floorAreaAfter:office': 90_000 }, [
        { ...open, homes: 100 },
        { ...open, homes: null },
        { ...open, uses: 'office' }
      ]);
      // The one building with offices still has them all.
      expect(byUse(shared(three))).toEqual({ [C]: { office: 90_000 } });
      for (const b of three.slice(0, 2))
        expect(planningOf(b, spreads)).toMatchObject({
          floor: null,
          isUnshared: true,
          flags: ['planning-not-shared']
        });
      expect(planningOf(three[2], spreads)).toMatchObject({ isUnshared: false, flags: [] });
    });
  });

  describe('housing in a case of buildings with no homes', () => {
    const columns = {
      'floorAreaAfter:housing': 80_000,
      'floorAreaAfter:office': 90_000,
      'floorAreaAfter:retail': 3_000,
      'floorAreaAfter:parking': 30_000
    };
    const partsBy = (buildings: BuildingInputs[]) =>
      buildings.map((b) => planningOf(b, spreads)).map((p) => [p.source, p.floor?.byUse, p.flags]);
    const flags = ['planning-set-aside'];

    it('goes to none of them by what they state, and the rest is shared as it was', () => {
      const open = { state: 'open', completed: null, uses: 'office' };
      const of = (homes: number | null) =>
        several(columns, [
          { ...open, homes, stories: 6 },
          { ...open, homes, stories: 3, uses: 'office,retail' }
        ]);
      const source = 'planning-share-stated';
      for (const homes of [null, 0])
        expect(partsBy(of(homes))).toEqual([
          [source, { office: 60_000 }, flags],
          [source, { office: 30_000, retail: 3_000 }, flags]
        ]);
      expect(planningOf(of(0)[0], spreads)).toMatchObject({
        ...{ isTotal: true, isUnshared: false, why: null },
        floor: {
          parking: 20_000,
          from: ['office:90000', 'retail:3000', 'parking:30000'].map(
            (column) => `figure#${CASE}:floorAreaAfter:${column}`
          )
        }
      });
    });

    it('goes to none of them by their shapes either', () => {
      const two = several(columns, [{ uses: 'office' }, { uses: 'office,retail' }]);
      expect(partsBy(two)).toEqual([
        ['planning-share', { office: 22_500 }, flags],
        ['planning-share', { office: 67_500, retail: 3_000 }, flags]
      ]);
    });

    it('leaves the other columns to a building that names no use', () => {
      const none = { uses: '', homes: null };
      const two = several(columns, [none, none], { volumes: [4, 8] });
      expect(two.map((b) => planningOf(b, spreads).floor?.byUse)).toEqual([
        { office: 30_000, retail: 1_000 },
        { office: 60_000, retail: 2_000 }
      ]);
    });

    it('says that a case of nothing else has no floor of them', () => {
      const homes = { 'floorAreaAfter:housing': 80_000 };
      const shed = { uses: 'industrial', homes: null };
      for (const volumes of [
        [4, 4],
        [4, 0]
      ])
        for (const b of several(homes, [shed, { ...shed, stories: null }], { volumes }))
          expect(planningOf(b, spreads)).toMatchObject({
            ...{ floor: null, isUnshared: false, flags, why: 'no-floor-of-it' }
          });
    });

    it('makes no total of a hotel that it may be of, where hotels have no column', () => {
      const [hotel, shops] = [{ uses: 'hotel,retail' }, { uses: 'retail' }];
      const of = (given: Record<string, number>) =>
        several(given, [hotel, shops]).map((b) => planningOf(b, spreads));
      const homes = { 'floorAreaAfter:housing': 80_000 };
      for (const part of of(homes))
        expect(part).toMatchObject({ floor: null, isTotal: false, flags, why: 'no-floor-of-it' });
      const withShops = { ...homes, 'floorAreaAfter:retail': 8_000 };
      const [first, second] = of(withShops);
      expect(first).toMatchObject({
        ...{ floor: { byUse: { retail: 2_000 } }, isTotal: false, why: 'no-hotel-column' },
        flags: ['planning-set-aside', 'use-without-column']
      });
      expect(second).toMatchObject({ floor: { byUse: { retail: 6_000 } }, isTotal: true });
      // With a column of their own the housing is not in doubt.
      const [whole] = of({ ...withShops, 'floorAreaAfter:hotel': 50_000 });
      expect(whole).toMatchObject({
        ...{ floor: { byUse: { hotel: 50_000, retail: 2_000 } }, isTotal: true, why: null }
      });
    });

    it('is shared where one names housing or states a home, and is that of a building alone', () => {
      const offices = { uses: 'office' };
      const housing = (buildings: MadeBuilding[]) =>
        several(columns, buildings).map((b) => planningOf(b, spreads).floor?.byUse.housing);
      expect(housing([offices, { uses: 'housing' }])).toEqual([undefined, 80_000]);
      expect(housing([offices, { ...offices, homes: 30 }])).toEqual([20_000, 60_000]);
      expect(housing([offices])).toEqual([80_000]);
    });
  });

  it('shares the parking over all the buildings, apart from the uses', () => {
    const two = several({ 'floorAreaAfter:housing': 400_000, 'floorAreaAfter:parking': 40_000 }, [
      homes,
      homes
    ]);
    const shares = shared(two) as Map<string, { parking: number }>;
    expect([...shares.values()].map((f) => f.parking)).toEqual([10_000, 30_000]);
  });

  it('sets aside a figure for two far from their rolls and their shapes together', () => {
    const rolls = [run('0001001', 11_000), run('0001002', 32_000)];
    const of = (housing: number) =>
      planningOf(
        several({ 'floorAreaAfter:housing': housing }, [homes, homes], { rolls })[0],
        spreads
      );
    expect(of(100_000)).toMatchObject({ isFar: false, isTotal: true, source: 'planning-share' });
    expect(of(400_000)).toMatchObject({ isFar: true, isTotal: false });
  });
});

describe('partsOf', () => {
  it('gives whole square feet that add up to the whole', () => {
    expect(partsOf(100, [1, 1, 1])).toEqual([33, 34, 33]);
    expect(partsOf(10.5, [1, 1])).toEqual([5, 5.5]);
    expect(partsOf(100, [0, 1])).toEqual([0, 100]);
  });
});
