import { describe, expect, it } from 'vitest';
import { linesOfSize } from './show';
import { ADDITION, BARE, BUILDING, CASE, DEMOLITION, madeCity } from './step-fixture';
import { spreads } from './sources-fixture';
import { sizesFrom } from './step';

const city = madeCity();
const sizes = sizesFrom(city, spreads);
const show = (key: string): string[] | null => linesOfSize(key, sizes, city);

describe('sizes show', () => {
  it('shows a building with every source and why each was passed over', () => {
    const lines = show(BUILDING)!;
    expect(lines[0]).toBe(`${BUILDING}: building, delivered, after the work`);
    expect(lines[1]).toMatch(/^total: 10,000 \(.*\), stated, Planning's figure$/);
    const at = lines.indexOf('considered, in order:');
    expect(lines.slice(at + 1)).toEqual([
      '  Planning: office 9,000, retail 1,000 - used',
      '  words: nothing - none state its floor',
      "  the roll: 11,000 - it comes after Planning's figure",
      "  the shape: 10,764 - it comes after Planning's figure",
      '  footprint times stories: 10,764 - it goes by the shape where there is one'
    ]);
  });

  it('says why a building has none', () => {
    const lines = show(BARE)!;
    expect(lines).toContain('total: none: no source gives its floor');
    expect(lines).toContain('  Planning: nothing - no case of its work');
    expect(lines).toContain('  the roll: nothing - not alone on its lots, or no roll shows it');
  });

  it('shows a demolition by the roll before it', () => {
    const lines = show(DEMOLITION)!;
    expect(lines[0]).toBe(`${DEMOLITION}: demolition, delivered, before the work`);
    expect(lines.some((l) => /^ {2}the roll: 0001001 2007-2011: 5,000.* - used$/.test(l))).toBe(
      true
    );
  });

  it('shows a job by any of its permits', () => {
    const lines = show('permit:201001010002')!;
    expect(lines[0]).toBe(
      `permit:201001010002: a job of ${ADDITION} 201001010002, counted ${ADDITION}, delivered`
    );
    expect(lines.some((l) => l.startsWith('added: office 700'))).toBe(true);
    expect(lines).toContain('  words: added office 700; removed nothing; moved nothing - used');
    expect(lines).toContain('  added stories times the footprint: nothing - no stories are added');
  });

  it('has nothing of what is in no size', () => {
    expect(show(CASE)).toBeNull();
  });
});
