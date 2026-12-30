import { describe, expect, it } from 'vitest';
import type { LargeJobReading } from '../history/large-jobs';
import { repoRoot } from '../test/fixture';
import {
  buildingKnown,
  heldOut,
  jobKnown,
  linesOfKnown,
  planKnown,
  readLargeBuildings,
  type LargeBuilding
} from './known-sizes';
import { ADDITION, BUILDING, madeCity } from './step-fixture';
import { spreads } from './sources-fixture';
import { sizesFrom } from './step';

const city = madeCity();
const shown = sizesFrom(city, spreads);
const { things } = city.things.history;

const read = (thing: string, more: Partial<LargeBuilding> = {}): LargeBuilding => ({
  ...{ thing, usesAfter: ['office', 'retail'] },
  sizes: [{ use: 'whole', squareFeet: 10_500, measure: 'gross', document: 'a' }],
  ...more
});

describe('a large building', () => {
  it('is held to the uses and to each size of the whole that its documents give', () => {
    expect(buildingKnown(read(BUILDING), shown)).toMatchObject({
      ...{ usesRight: true, inside: true, known: [10_500], source: ['planning'] },
      made: { squareFeet: 10_000 }
    });
    const sizes = [{ use: 'whole', squareFeet: 90_000, measure: 'gross', document: 'a' }];
    const far = buildingKnown(read(BUILDING, { usesAfter: ['office'], sizes }), shown);
    expect(far).toMatchObject({ usesRight: false, inside: false });
  });

  it('is an alteration held to its net new floor and to uses that stand after it', () => {
    const sizes = [
      { use: 'whole', squareFeet: 90_000, measure: 'gross', document: 'a' },
      { use: 'whole', squareFeet: 720, measure: 'net new', document: 'a' }
    ];
    expect(buildingKnown(read(`permit:${ADDITION}`, { sizes }), shown)).toMatchObject({
      ...{ usesRight: true, uses: ['office'], known: [720], inside: true }
    });
  });

  it('has its size left out where none is made', () => {
    expect(buildingKnown(read('permit:201301010009'), shown)).toMatchObject({
      ...{ made: null, usesRight: false, inside: false }
    });
  });

  it('is one of the 15 that were read, each with a size of the whole', () => {
    const all = readLargeBuildings(repoRoot);
    expect(all).toHaveLength(15);
    for (const b of all)
      expect(
        b.sizes.some((s) => s.use === 'whole'),
        b.thing
      ).toBe(true);
  });
});

describe('a job that was read', () => {
  const job = (more: Partial<LargeJobReading>): LargeJobReading =>
    ({
      ...{ list: 'by-square-feet', rank: 1, counted: ADDITION, squareFeet: 'no' },
      ...{ squareFeetRight: null, ...more }
    }) as LargeJobReading;

  it('is right within a tenth of the square feet that the reading gives', () => {
    expect(jobKnown(job({ squareFeetRight: 750 }), 0, shown)).toMatchObject({
      ...{ read: 750, right: true, inside: true },
      made: { squareFeet: 700 }
    });
    expect(jobKnown(job({ squareFeetRight: 1_000 }), 0, shown)).toMatchObject({
      ...{ right: false, inside: true }
    });
    expect(jobKnown(job({ squareFeetRight: 9_000 }), 0, shown)).toMatchObject({
      ...{ right: false, inside: false }
    });
  });

  it('takes what the history states where that was read to be right', () => {
    expect(jobKnown(job({ squareFeet: 'yes' }), 700, shown).right).toBe(true);
    expect(jobKnown(job({ squareFeet: 'yes' }), 5_000, shown).right).toBe(false);
  });

  it('asks for no stated size where none being stated was read to be right', () => {
    const known = jobKnown(job({ squareFeet: 'yes' }), 0, shown);
    const [own] = shown.jobs;
    const isStated = Object.values(own.added).some((a) => a.mark === 'stated');
    expect(known).toMatchObject({ read: 0, right: !isStated });
  });

  it('settles nothing where the reading was unsure', () => {
    expect(jobKnown(job({ squareFeet: 'unsure' as never }), 700, shown).read).toBeNull();
  });
});

describe('the held-out check', () => {
  it("holds Planning's figures to the low and high of the next source, by class and source", () => {
    const hidden = sizesFrom(city, spreads, { hide: 'planning' });
    const { rows, unsized } = heldOut(shown, hidden, things, new Set());
    expect(rows).toEqual([
      { class: 'other', source: 'roll', n: 1, inside: 1, apart: 1, apartInside: 1 }
    ]);
    expect(unsized).toEqual({ 'homes-only': 0, other: 0 });
    expect(heldOut(shown, hidden, things, new Set([BUILDING])).rows[0].apart).toBe(0);
  });
});

describe('the outside lists', () => {
  const row = {
    ...{ name: 'A tower', year: 2015, squareFeet: 9_500, stated: 9_000 },
    ...{ approved: null, within: true, why: null },
    things: [{ thing: BUILDING, held: '', stated: 9_000, basis: '' }]
  };
  const plan = planKnown(row as unknown as Parameters<typeof planKnown>[0], shown);

  it("holds a building's offices to the Downtown Plan's", () => {
    expect(plan).toMatchObject({ plan: 9_500, history: 9_000, made: { squareFeet: 9_000 } });
  });

  it('says where the history has what was approved, not what was built', () => {
    const known = { rows: [], unsized: { 'homes-only': 0, other: 0 } };
    const lines = linesOfKnown({
      ...{ buildings: [], jobs: [], heldOut: known, energy: [] },
      plan: [{ ...plan, made: null, approved: true }]
    });
    expect(lines).toContain(
      '  2015 A tower: plan 9,500; sizes none, off -; history 9,000 as approved, off 5.3%'
    );
  });

  it('is printed with the misses named', () => {
    const lines = linesOfKnown({
      buildings: [buildingKnown(read(BUILDING), shown)],
      jobs: [],
      heldOut: { rows: [], unsized: { 'homes-only': 0, other: 0 } },
      plan: [plan],
      energy: [{ thing: BUILDING, made: 10_000, reports: [60_000], far: true }]
    });
    expect(lines).toContain(
      'large buildings 1: uses right 1, a known size inside the low and high 1'
    );
    expect(lines).toContain('buildings with an energy report 1: far from it 1');
    expect(lines).toContain(`  ${BUILDING}: 10,000, reports 60,000`);
    expect(lines.some((l) => l.includes('A tower: plan 9,500; sizes 9,000'))).toBe(true);
  });
});
