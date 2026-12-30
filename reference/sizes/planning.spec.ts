import { describe, expect, it } from 'vitest';
import { buildingInputs } from './buildings';
import { partsOf, planningFloor, planningOf, sharePlanning, type BuildingInputs } from './planning';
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
    // The second is too low for its 9 stories: 500 m2 x 9 x 10.7639 / 1.25; the first 4,000 m3 / 3.4.
    const two = several({ 'floorAreaAfter:housing': 400_000 }, [homes, { ...homes, stories: 9 }], {
      volumes: [4, 4]
    });
    const [first, second] = [(4_000 * 10.7639) / 3.4, (500 * 9 * 10.7639) / 1.25];
    expect(byUse(shared(two))).toMatchObject({
      [A]: { housing: Math.round((400_000 * first) / (first + second)) }
    });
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

  it('counts the homes of the whole project, also of a building the case is not of', () => {
    const two = several(
      { 'floorAreaAfter:housing': 400_000, homesAppliedFor: 300 },
      [
        { ...homes, homes: 150 },
        { ...homes, homes: 150 }
      ],
      { cases: { [A]: [CASE] } }
    );
    expect(byUse(shared(two))).toEqual({ [A]: { housing: 400_000 } });
    expect(planningOf(two[0], spreads)).toMatchObject({ isShare: false, isTotal: true });
  });

  it('shares nothing among buildings of which one is shown by no shape', () => {
    const columns = { 'floorAreaAfter:housing': 400_000, 'floorAreaAfter:office': 90_000 };
    const three = several(columns, [homes, homes, { uses: 'office' }], { volumes: [4, 0, 0] });
    three[1].part = 0;
    // The one building with offices still has them all.
    expect(byUse(shared(three))).toEqual({ [C]: { office: 90_000 } });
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
    expect(of(100_000)).toMatchObject({ isFar: false, isTotal: true, isShare: true });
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
