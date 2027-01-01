import { describe, expect, it } from 'vitest';
import type { Use } from '../lib/uses';
import { buildingInputs } from './buildings';
import { thingSizeSchema, type Amount, type ByUse, type ThingSize } from './form';
import { amountFrom } from './range';
import {
  building,
  buildingSources,
  OFFICES,
  planning,
  spreads,
  type MadeBuilding
} from './sources-fixture';
import { asGarage, codeOnlyUses, isGarage, splitByUse } from './split';

const A = 'permit:201301010001';
type Options = NonNullable<Parameters<typeof buildingSources>[1]>;
const roll = (value: number): Amount =>
  amountFrom({ value, source: 'roll', class: 'other', spreads, from: ['lot:0001001'] });

/** A total by the roll, split; what comes out is held to the form. */
function split(
  o: MadeBuilding,
  {
    total = roll(42_000),
    columns,
    ...more
  }: Options & { total?: Amount; columns?: Record<string, number> } = {}
): { byUse: ByUse; flags: string[] } {
  const members = columns ? [building(o), planning(columns)] : [building(o)];
  const from = buildingSources(members, { ...(columns ? {} : { cases: {} }), ...more });
  const b = buildingInputs(from, spreads, new Map()).get(A)!;
  const out = splitByUse(b, total, spreads);
  const row = { thing: A, side: 'after', total, parking: null, ...out };
  expect(thingSizeSchema.safeParse(row).error).toBeUndefined();
  return out;
}
const sizes = (byUse: ByUse) =>
  Object.fromEntries(Object.entries(byUse).map(([use, a]) => [use, a.squareFeet]));

describe('splitByUse', () => {
  it('gives a building of one use the whole total, with what sized it', () => {
    expect(split({ uses: 'office' }).byUse).toEqual({
      office: { ...roll(42_000), source: 'one-use', basis: 'roll' }
    });
  });

  it('puts a hotel let by the night under hotel, though its form lists housing', () => {
    const hotel = { uses: 'housing,hotel' };
    expect(sizes(split(hotel, { rooms: { [A]: 'night' } }).byUse)).toEqual({ hotel: 42_000 });
    expect(sizes(split(hotel, { rooms: { [A]: 'homes' } }).byUse)).toEqual({ housing: 42_000 });
    expect(sizes(split(hotel, { rooms: { [A]: 'not-said' } }).byUse)).toEqual({ unknown: 42_000 });
  });

  it('gives no floor to industrial that only code S-2 names', () => {
    const o = {
      codes: { [A]: ['R-2', 'S-2'] },
      texts: { [A]: ['apartments', 'erect 5 stories, 20 dwelling units'] }
    };
    const { byUse, flags } = split({ uses: 'housing,industrial' }, o);
    expect(sizes(byUse)).toEqual({ housing: 42_000 });
    expect(byUse.housing).toMatchObject({ source: 'one-use' });
    expect(flags).toEqual(['code-only-use']);
    const named = { ...o, texts: { [A]: ['apartments', 'units over a warehouse'] } };
    expect(split({ uses: 'housing,industrial' }, named).flags).toEqual([]);
    // Read by hand from its documents.
    expect(split({ uses: 'housing,industrial' }, { ...o, usesRead: [A] }).flags).toEqual([]);
  });

  it("takes a use for named where Planning, the building's words or its case name it", () => {
    const codes = { [A]: ['R-2', 'M', 'S-2'] };
    const texts = { [A]: ['apartments'], 'case:2012.0001': ['homes with a store below'] };
    const of = (columns: Record<string, number>) =>
      split({ uses: 'housing,retail,industrial' }, { codes, texts, columns }).flags;
    expect(of({ 'floorAreaBefore:office': 900 })).toEqual(['code-only-use']);
    expect(of({ 'floorAreaAfter:industrial': 900 })).toEqual([]);
  });

  it('takes no use for named by a column that is no floor', () => {
    const of = (office: number) =>
      split(
        { uses: 'housing,office' },
        {
          codes: { [A]: ['R-2', 'B'] },
          texts: { [A]: ['apartments'] },
          columns: { 'floorAreaAfter:housing': 30_000, 'floorAreaAfter:office': office }
        }
      ).flags;
    expect(of(0)).toEqual(['code-only-use']);
    expect(of(299)).toEqual(['code-only-use']);
    expect(of(300)).toEqual([]);
  });

  it('gives shops 0.35 of the footprint, estimated, with the measured low and high', () => {
    // 500 m2, or 5,382 square feet.
    const { byUse } = split({ uses: 'housing,retail' });
    expect(byUse.retail).toEqual({
      squareFeet: 1_884,
      low: 484,
      high: 5_597,
      mark: 'estimated',
      source: 'ground-floor',
      from: ['lot:0001001']
    });
    expect(byUse.housing).toMatchObject({
      squareFeet: 40_116,
      source: 'roll',
      mark: 'estimated'
    });
    // No surer than the roll and the shops are together.
    expect(byUse.housing!.low).toBe(Math.round(40_116 - Math.hypot(8_400, 5_597 - 1_884)));
  });

  it('makes the total the high of shops whose own is above it, and never the size', () => {
    const { byUse } = split({ uses: 'housing,retail' }, { total: roll(4_000) });
    expect(byUse.retail).toMatchObject({ squareFeet: 1_884, high: 4_000 });
    const small = split({ uses: 'housing,retail' }, { total: roll(1_000) }).byUse;
    expect(small).toEqual({
      retail: expect.objectContaining({ squareFeet: 1_000, low: 800, high: 1_538 })
    });
  });

  it('leaves a mixed building with no split under unknown', () => {
    for (const uses of ['office,retail', 'housing,office,retail', ''])
      expect(split({ uses }).byUse, uses).toEqual({ unknown: roll(42_000) });
    // Homes over shops with no footprint to go by.
    expect(sizes(split({ uses: 'housing,retail' }, { shapes: [] }).byUse)).toEqual({
      unknown: 42_000
    });
  });

  it("splits a total by the roll in the proportions of Planning's columns", () => {
    const { byUse } = split({}, { columns: OFFICES });
    expect(byUse).toMatchObject({
      office: { squareFeet: 37_800, source: 'planning', mark: 'estimated' },
      retail: { squareFeet: 4_200, source: 'planning', mark: 'estimated' }
    });
    // The wider of Planning's own range and the total's, 33,600 to 64,615 of 42,000.
    expect(byUse.office).toMatchObject({ low: 29_261, high: 58_154 });
  });

  it("takes the City's approval of the one building with offices, and gives the rest to homes", () => {
    const approved = { case: '2012.0001', event: 'office-approved', squareFeet: 30_000 };
    const office = { one: [approved] };
    const columns = { officeAllocated: 30_000 };
    const of = (more: Options, uses = 'housing,office') =>
      split({ uses }, { columns, ...more }).byUse;
    expect(of({ office })).toMatchObject({
      office: { squareFeet: 30_000, source: 'office-allocation', mark: 'stated' },
      housing: { squareFeet: 12_000, source: 'roll', mark: 'estimated' }
    });
    expect(sizes(of({ office }, 'housing,office,retail'))).toEqual({
      office: 30_000,
      unknown: 12_000
    });
    const revoked = { one: [approved, { event: 'office-revoked', squareFeet: -30_000 }] };
    expect(sizes(of({ office: revoked }))).toEqual({ unknown: 42_000 });
  });

  it('takes a figure in words, cut to the total where it is above it', () => {
    const shops = (squareFeet: number): MadeBuilding => ({
      uses: 'housing,retail',
      words: [['after', 'retail', squareFeet]]
    });
    expect(split(shops(5_000)).byUse).toMatchObject({
      retail: { squareFeet: 5_000, low: 2_500, high: 10_000, source: 'words', mark: 'stated' },
      housing: { squareFeet: 37_000 }
    });
    const { low, high } = roll(42_000);
    expect(split(shops(50_000)).byUse).toEqual({
      retail: expect.objectContaining({ squareFeet: 42_000, low, high, mark: 'estimated' })
    });
  });

  it('puts words of several uses above the total in proportion, whatever their order', () => {
    const of = (words: MadeBuilding['words']) =>
      split({ uses: 'housing,office,retail', words }, { total: roll(11_000) }).byUse;
    const words: NonNullable<MadeBuilding['words']> = [
      ['after', 'office', 15_000],
      ['after', 'retail', 5_000]
    ];
    for (const list of [words, [...words].reverse()])
      expect(of(list)).toMatchObject({
        office: { squareFeet: 8_250, mark: 'estimated' },
        retail: { squareFeet: 2_750, mark: 'estimated' }
      });
  });

  it('makes words of every use add up to the total', () => {
    const words: MadeBuilding = {
      uses: 'housing,retail',
      words: [
        ['after', 'housing', 30_000],
        ['after', 'retail', 10_000]
      ]
    };
    expect(sizes(split(words).byUse)).toEqual({ housing: 31_500, retail: 10_500 });
  });
});

describe('codeOnlyUses', () => {
  const only = (uses: Use[], codes: string[], texts: string[], sized: Use[] = []) =>
    codeOnlyUses(uses, { codes, texts, sized });

  it('takes a use for named by its short forms', () => {
    const mixed: Use[] = ['housing', 'retail'];
    for (const text of [
      '8 unit residential bldg with coml',
      '3 apts/coml',
      '2 d.u. & comm’l store'
    ])
      expect(only(mixed, ['R-1', 'M'], [text]), text).toEqual([]);
    expect(only(mixed, ['R-1', 'M'], ['erect 5-story apartments'])).toEqual(['retail']);
    expect(only(['office', 'industrial'], ['B', 'F-1'], ['office, whse.'])).toEqual([]);
  });

  it('leaves a use that no code of the form stands for, since something else gave it', () => {
    expect(only(['housing', 'retail'], ['R-2'], ['apartments'])).toEqual([]);
    expect(only(['housing', 'retail'], [], ['apartments'])).toEqual([]);
  });

  it('takes the storage or a repair of a home for no industry', () => {
    const of = (uses: Use[], text: string) =>
      codeOnlyUses(uses, { codes: ['R-3', 'S-2'], texts: [text], sized: [] });
    for (const text of ['2 family dwg/ parking / storage', 'dwelling, repair of garage']) {
      expect(of(['housing', 'industrial'], text), text).toEqual(['industrial']);
    }
    expect(of(['housing', 'industrial'], 'dwelling over warehouse')).toEqual([]);
    expect(of(['industrial'], 'parking / storage')).toEqual([]);
  });

  it('leaves a use that a figure sizes', () => {
    expect(only(['housing', 'office'], ['R-2', 'B'], [], ['housing'])).toEqual(['office']);
  });
});

describe('isGarage', () => {
  const GARAGE = 'prkng garage/public';
  const is = (o: Partial<Parameters<typeof isGarage>[0]>): boolean =>
    isGarage({ formUses: [GARAGE], uses: [], byUse: {}, homes: false, ...o });

  it('is a thing whose form states a garage and nothing else', () => {
    expect(is({})).toBe(true);
    expect(is({ byUse: { unknown: roll(9_000) } })).toBe(true);
    expect(is({ formUses: [GARAGE, null, 'prkng garage/private'] })).toBe(true);
    expect(is({ formUses: [GARAGE, 'retail sales'] })).toBe(false);
    expect(is({ formUses: ['warehouse,no frnitur'] })).toBe(false);
    expect(is({ formUses: [] })).toBe(false);
    expect(is({ formUses: [null] })).toBe(false);
  });

  it('is one that only the code S-2 made industrial', () => {
    const listed: Use[] = ['industrial'];
    const codeOnly = codeOnlyUses(listed, { codes: ['S-2'], texts: [GARAGE], sized: [] });
    expect(is({ uses: listed.filter((use) => !codeOnly.includes(use)) })).toBe(true);
    expect(is({ uses: listed })).toBe(false);
  });

  it('is none that holds a use or homes, by its form, a count or a figure', () => {
    expect(is({ uses: ['retail'] })).toBe(false);
    expect(is({ homes: true })).toBe(false);
    expect(is({ byUse: { housing: roll(9_000) } })).toBe(false);
    expect(is({ byUse: { housing: roll(9_000), unknown: roll(1_000) } })).toBe(false);
  });
});

describe('asGarage', () => {
  const garage = (o: Partial<ThingSize>): ThingSize => {
    const none = { total: null, byUse: {}, parking: null, flags: [] };
    const size = asGarage({ thing: A, side: 'after', ...none, ...o });
    expect(thingSizeSchema.safeParse(size).error).toBeUndefined();
    return size;
  };
  const none = { squareFeet: 0, low: 0, high: 0, mark: 'stated', source: 'form' };
  const own = { ...{ thing: A, side: 'after' }, total: { ...none, from: [`form:${A}`] } };

  it('makes the total the parking, with its own range, source and ids', () => {
    const total = roll(252_167);
    const size = garage({ total, byUse: { unknown: total }, flags: ['code-only-use'] });
    expect(size).toEqual({ ...own, byUse: {}, parking: total, flags: [] });
    expect(size.parking).toMatchObject({ squareFeet: 252_167, from: ['lot:0001001'] });
  });

  it('gives one with no size a total of 0, and keeps what parking it had', () => {
    const bare = garage({ none: 'no-source', flags: ['lot-shared'] });
    expect(bare).toEqual({ ...own, byUse: {}, parking: null, flags: [] });
    expect(garage({ none: 'no-source', parking: roll(9_000) }).parking).toEqual(roll(9_000));
  });
});
