import { describe, expect, it } from 'vitest';
import { sizesOfDemolitions, type DemolitionSources } from './demolitions';
import { thingSizeSchema, type ThingSize } from './form';
import {
  alteration,
  building,
  buildingSources,
  piece,
  planning,
  run,
  spreads,
  type MadeThing
} from './sources-fixture';

const [A, CASE, LOT] = ['permit:201201010001', 'case:2012.0001', '0001001'];
type Members = Parameters<typeof buildingSources>[0];
type Options = NonNullable<Parameters<typeof buildingSources>[1]>;

/** A demolition of offices, filed in 2012 and done in 2014. */
const demolition = (
  o: { id?: string; lots?: string; uses?: string; state?: string } & Partial<MadeThing> = {}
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

it('gives every demolition a size or a reason, a given up one too, and no other thing', () => {
  const ended = demolition({ id: '201201010009', state: 'ended', lots: '0001009' });
  const sizes = sizesOf([demolition(), ended, building(), alteration({ id: '201001010001' })]);
  expect(Object.keys(sizes)).toEqual([A, 'permit:201201010009']);
  // A given up demolition is no other building on the lot of the one done.
  const same = demolition({ id: '201201010009', state: 'ended' });
  expect(sizesOf([demolition(), same])[A].flags).toEqual([]);
});
