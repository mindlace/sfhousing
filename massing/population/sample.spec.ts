import { describe, expect, it } from 'vitest';
import { drawSample, groupOf } from './sample';
import { ERAS, type BandIndex, type Era } from './types';

interface Drawn {
  id: string;
  band: BandIndex;
  era: Era;
}

function population(): Drawn[] {
  const all: Drawn[] = [];
  const add = (band: BandIndex, era: Era, count: number) => {
    for (let i = 0; i < count; i++) all.push({ id: `${band}-${era}-${i}`, band, era });
  };
  for (const era of ERAS) {
    add(0, era, 700);
    add(1, era, era === '1990-2022' ? 450 : 900);
    add(2, era, 40);
    add(3, era, 7);
  }
  return all;
}

const tally = (drawn: Drawn[]) => {
  const counts: Record<string, number> = {};
  for (const b of drawn) counts[`${b.band} ${b.era}`] = (counts[`${b.band} ${b.era}`] ?? 0) + 1;
  return counts;
};

describe('the sample', () => {
  it('takes 600 per era in the two smaller bands and every building in the larger two', () => {
    const drawn = drawSample(population());
    expect(tally(drawn)).toEqual({
      '0 1901-1945': 600,
      '0 1946-1989': 600,
      '0 1990-2022': 600,
      '1 1901-1945': 600,
      '1 1946-1989': 600,
      '1 1990-2022': 450, // fewer than 600: all of them
      '2 1901-1945': 40,
      '2 1946-1989': 40,
      '2 1990-2022': 40,
      '3 1901-1945': 7,
      '3 1946-1989': 7,
      '3 1990-2022': 7
    });
    expect(new Set(drawn.map((b) => b.id)).size).toBe(drawn.length);
  });

  it('draws the same buildings in the same order whatever the input order', () => {
    const all = population();
    const reversed = [...all].reverse();
    expect(drawSample(reversed).map((b) => b.id)).toEqual(drawSample(all).map((b) => b.id));
    expect(drawSample(all, 10).length).toBe(6 * 10 + 3 * 47);
  });

  it('puts every lot of a block in one group', () => {
    const lots = ['0026001', '0026002', '0026T001', '0027001', '3702A002', '3702A003'];
    const blockOf = (id: string) => /^[0-9]{4}[A-Z]?/.exec(id)![0];
    const groupsByBlock = new Map<string, Set<number>>();
    for (const id of lots) {
      const block = blockOf(id);
      const groups = groupsByBlock.get(block) ?? new Set<number>();
      groups.add(groupOf(block));
      groupsByBlock.set(block, groups);
    }
    expect([...groupsByBlock.values()].map((g) => g.size)).toEqual([1, 1, 1, 1]);
    // 0026 and 0026T are separate blocks
    expect([...groupsByBlock.keys()]).toEqual(['0026', '0026T', '0027', '3702A']);
    // over many blocks, all five groups are used, about evenly
    const counts = [0, 0, 0, 0, 0];
    for (let b = 0; b < 5000; b++) counts[groupOf(String(b).padStart(4, '0'))]++;
    for (const c of counts) expect(c).toBeGreaterThan(850);
  });
});
