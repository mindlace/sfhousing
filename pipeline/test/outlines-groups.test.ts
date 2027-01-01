import { describe, expect, it } from 'vitest';
import { buildingsOf, groupOutlines, type CityPiece } from '../lib/outlines/groups';

const oneOverture = [{ id: 'o', areaM2: 100 }];
const large = { id: 'large', areaM2: 90 };
const bothInside = [
  { overture: 'o', city: 'large', m2: 88 },
  { overture: 'o', city: 'shed', m2: 9.9 }
];

describe('groupOutlines', () => {
  it('joins at half of the smaller outline', () => {
    const kinds = (m2: number) =>
      groupOutlines(
        [{ id: 'o', areaM2: 100 }],
        [{ id: 'c', areaM2: 60 }],
        [{ overture: 'o', city: 'c', m2 }]
      ).map((g) => g.kind);
    expect(kinds(30)).toEqual(['one']);
    expect(kinds(29.9)).toEqual(['overture-only', 'city-only']);
  });

  it('does not call a group split for a piece under 10 m2, but keeps the piece', () => {
    const [g] = groupOutlines(oneOverture, [large, { id: 'shed', areaM2: 9.9 }], bothInside);
    expect([g.kind, g.city]).toEqual(['one', ['large', 'shed']]);
  });

  it('calls it split from 10 m2', () => {
    const [g] = groupOutlines(oneOverture, [large, { id: 'shed', areaM2: 10 }], bothInside);
    expect(g.kind).toBe('split');
  });

  it('is one with a single City piece under 10 m2, and never joins on no common ground', () => {
    const shed = [{ id: 'shed', areaM2: 9.9 }];
    expect(groupOutlines(oneOverture, shed, bothInside.slice(1))[0].kind).toBe('one');
    const line = groupOutlines(
      oneOverture,
      [{ id: 'line', areaM2: 0 }],
      [{ overture: 'o', city: 'line', m2: 0 }]
    );
    expect(line.map((g) => g.kind)).toEqual(['overture-only', 'city-only']);
  });

  it('gives the same groups whatever the order of the outlines', () => {
    const overture = ['d', 'b', 'a', 'e', 'f'].map((id) => ({ id, areaM2: 100 }));
    const city = ['4', '2', '1', '3', 'a'].map((id) => ({ id, areaM2: 100 }));
    const common = [
      { overture: 'b', city: '1', m2: 80 },
      { overture: 'a', city: '1', m2: 60 },
      { overture: 'e', city: '3', m2: 70 },
      { overture: 'd', city: '2', m2: 90 },
      { overture: 'e', city: '2', m2: 51 }
    ];
    const groups = groupOutlines(overture, city, common);
    expect(groups).toEqual([
      { id: 0, kind: 'shared', overture: ['a', 'b'], city: ['1'] },
      { id: 1, kind: 'several', overture: ['d', 'e'], city: ['2', '3'] },
      { id: 2, kind: 'overture-only', overture: ['f'], city: [] },
      { id: 3, kind: 'city-only', overture: [], city: ['4'] },
      { id: 4, kind: 'city-only', overture: [], city: ['a'] }
    ]);
    expect(groupOutlines(overture.toReversed(), city.toReversed(), common.toReversed())).toEqual(
      groups
    );
  });
});

it('refuses a pair of an outline that is not given', () => {
  const pair = [{ overture: 'o', city: 'gone', m2: 50 }];
  expect(() => groupOutlines(oneOverture, [large], pair)).toThrow('o, gone');
  const piece = { ...large, lot: '1', sharedM2: 88 };
  expect(() => buildingsOf([piece], [['large', 'gone']])).toThrow('large, gone');
});

describe('buildingsOf', () => {
  it('makes a corner building and the garage building beside it two', () => {
    const house = { id: 'a', areaM2: 200, lot: '1', sharedM2: 190 };
    const garage = { id: 'b', areaM2: 60, lot: '1', sharedM2: 55 };
    expect(buildingsOf([garage, house], [])).toEqual([['a'], ['b']]);
    expect(buildingsOf([garage, house], [['a', 'b']])).toEqual([['a', 'b']]);
    expect(buildingsOf([{ ...garage, lot: '2' }, house], [['a', 'b']])).toEqual([['a'], ['b']]);
    expect(buildingsOf([{ ...garage, lot: '2' }, house], [['a', 'b']], true)).toEqual([['a', 'b']]);
    expect(buildingsOf([garage, house], [], true)).toEqual([['a'], ['b']]);
    expect(buildingsOf([{ ...garage, areaM2: 9.9 }, house], [])).toEqual([['a']]);
  });

  const piece = (id: string, areaM2: number, sharedM2: number, lot: string | null = '1') =>
    ({ id, areaM2, lot, sharedM2 }) satisfies CityPiece;

  it('puts the building first whose pieces together share the most, then goes by id', () => {
    const pieces = [piece('a', 50, 50), piece('b', 40, 40), piece('c', 30, 30), piece('d', 30, 30)];
    expect(buildingsOf(pieces, [['c', 'b']])).toEqual([['b', 'c'], ['a'], ['d']]);
    expect(buildingsOf([pieces[3], pieces[2]], [])).toEqual([['c'], ['d']]);
  });

  it('counts the pieces of a building together, and keeps a first one that is small', () => {
    const small = [piece('a', 6, 5), piece('b', 6, 5), piece('c', 90, 80)];
    expect(buildingsOf(small, [['a', 'b']])).toEqual([['c'], ['a', 'b']]);
    expect(buildingsOf([small[0]], [])).toEqual([['a']]);
  });

  it('joins touching pieces that stand on no lot, as no lot line divides them', () => {
    const pieces = [piece('a', 50, 50, null), piece('b', 40, 40, null), piece('c', 30, 30)];
    expect(
      buildingsOf(pieces, [
        ['a', 'b'],
        ['b', 'c']
      ])
    ).toEqual([['a', 'b'], ['c']]);
  });
});
