import { describe, expect, it } from 'vitest';
import { WORK_USES, type FloorUse } from '../../../reference/lib/uses';
import { exactly, floorOf } from '../../lib/floor';
import type { FloorByUse, FloorIn } from '../../lib/form';
import { building, CONTEXT } from '../../test/make';
import { behind, holding, shareOf, shareOfFloor, sizeAt, withGain } from './shares';

const items = (floor: FloorIn, uses: readonly FloorUse[]) =>
  holding([building({ homes: 0, events: { authorised: '2010-05-01' }, floor })], uses);
const lacking = (uses: FloorUse[], byUse: FloorByUse, total: number | null = null): FloorIn => ({
  ...{ uses, byUse, known: null },
  total: total === null ? null : exactly(total)
});
const middles = new Map([
  ['office', 4000],
  ['retail', 1000]
] as const);

describe('what a building with no size may gain', () => {
  const gained = (floor: FloorIn, uses: readonly FloorUse[], most?: number) =>
    withGain(items(floor, uses), middles, most).map((i) => sizeAt(i, 'squareFeet'));

  it('is the middle of each use it lacks, on top of what is known', () => {
    expect(gained(lacking(['office', 'retail'], { office: exactly(500) }), WORK_USES)).toEqual([
      1500
    ]);
    expect(gained(lacking(['office', 'retail'], {}), WORK_USES)).toEqual([5000]);
  });

  it('is its floor of unknown use, on a line that does not count that use', () => {
    const unsaid = lacking(['office', 'unknown'], { unknown: exactly(3000) }, 3000);
    expect(gained(unsaid, WORK_USES)).toEqual([3000]);
  });

  it('is nothing on a line that counts its floor of unknown use already', () => {
    const unsaid = lacking(['office', 'unknown'], { unknown: exactly(3000) }, 3000);
    expect(gained(unsaid, [...WORK_USES, 'unknown'])).toEqual([3000]);
  });

  it('is held to the most that is given', () => {
    expect(gained(lacking(['office'], {}), WORK_USES, 1)).toEqual([1]);
  });

  it('is nothing for one that lacks no size, or whose floor another permit holds', () => {
    expect(gained(floorOf({ office: 700 }), WORK_USES)).toEqual([700]);
    expect(gained({ ...lacking(['office'], {}), sameAs: 'permit:1' }, WORK_USES)).toEqual([0]);
  });

  it('leaves no lack of a size behind', () => {
    const [item] = withGain(items(lacking(['office'], {}), WORK_USES), middles);
    expect(item).toMatchObject({ unsized: false, lacks: [], places: ['office'] });
    expect(item.sizes).toHaveLength(1);
  });
});

describe('a share', () => {
  const span = (squareFeet: number, low: number, high: number) =>
    items(lacking(['office'], { office: { ...exactly(squareFeet), low, high } }), WORK_USES);

  it('sets the low of a part against the high of the rest, and the reverse', () => {
    const [part, rest] = [span(20, 10, 30), span(20, 10, 40)];
    expect(shareOfFloor(part, rest, 'squareFeet', CONTEXT)).toBe(0.5);
    expect(shareOfFloor(part, rest, 'low', CONTEXT)).toBe(10 / 50);
    expect(shareOfFloor(part, rest, 'high', CONTEXT)).toBe(30 / 40);
  });

  it('is of nothing where there is nothing', () => {
    expect(shareOf(0, 0)).toBeNull();
    expect(shareOfFloor([], [], 'low', CONTEXT)).toBeNull();
  });

  it('counts what is behind it', () => {
    const estimate = { ...exactly(900), from: ['estimate:homes'] };
    const held = [
      ...items(lacking(['office'], { office: estimate }), WORK_USES),
      ...items(lacking(['office'], {}), WORK_USES)
    ];
    expect(behind(held)).toEqual({ n: 2, unsized: 1, estimated: 1 });
  });
});
