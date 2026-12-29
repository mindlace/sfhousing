import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lockedEntry } from '../lib/sources';
import { OFFICE_RULES, officeLawOf } from './office-rules';

const repoRoot = resolve(import.meta.dirname, '../..');

describe('the office limit as dated rules', () => {
  it('gives the law of a month, and not a later one', () => {
    expect(officeLawOf('2005-01')).toEqual({
      at: '2005-01',
      yearlySqft: 950_000,
      smallReserveSqft: 75_000,
      smallFromSqft: 25_000,
      largeFromSqft: 50_000,
      reductionSqft: 0,
      homesTest: null,
      lostSpaceFromSqft: null,
      demolishedSpaceComesOff: false,
      exemptPlaces: ['executive-park']
    });
    expect(officeLawOf('2016-11')!.exemptPlaces).toEqual(['executive-park']);
    expect(officeLawOf('2016-12')!.exemptPlaces).toEqual([
      'executive-park',
      'hunters-point-candlestick'
    ]);
    expect(officeLawOf('2020-09')!.homesTest).toBeNull();
    expect(officeLawOf('2020-10')!.homesTest).toEqual({ goalHomes: 10_210, years: 5 });
    expect(officeLawOf('2021-10')!.homesTest).toEqual({ goalHomes: 2_042, years: 1 });
    expect(officeLawOf('2024-10')).toMatchObject({
      homesTest: { goalHomes: 5_825, years: 1 },
      lostSpaceFromSqft: 10_000
    });
    expect(officeLawOf('1996-10')!.reductionSqft).toBe(475_000);
    expect(officeLawOf('1997-10')!.reductionSqft).toBe(37_582);
    expect(officeLawOf('1998-10')!.reductionSqft).toBe(0);
    expect(officeLawOf('1985-10')!.reductionSqft).toBe(475_000);
    expect(officeLawOf('1985-09')).toBeNull();
  });

  it('takes demolished office space off a new project from April 2024', () => {
    expect(officeLawOf('2024-03')!.demolishedSpaceComesOff).toBe(false);
    expect(officeLawOf('2024-04')!.demolishedSpaceComesOff).toBe(true);
    expect(officeLawOf('2024-04')!.lostSpaceFromSqft).toBeNull();
  });

  it("never hands out the rules' own arrays or objects", () => {
    const law = officeLawOf('2024-10')!;
    law.exemptPlaces.push('elsewhere');
    law.homesTest!.goalHomes = 0;
    expect(officeLawOf('2024-10')!.exemptPlaces).toEqual([
      'executive-park',
      'hunters-point-candlestick'
    ]);
    expect(officeLawOf('2024-10')!.homesTest).toEqual({ goalHomes: 5_825, years: 1 });
  });

  it('lists its rules in the order they came into force, each read in a locked file', () => {
    const days = OFFICE_RULES.map((rule) => rule.from);
    expect(days).toEqual([...days].sort());
    expect(new Set(OFFICE_RULES.map((rule) => rule.id)).size).toBe(OFFICE_RULES.length);
    const locked = lockedEntry(repoRoot, 'replay-office-law').files.map((file) => file.name);
    for (const rule of OFFICE_RULES) expect(locked).toContain(rule.file);
  });

  it('holds as text what officeLimit does not count', () => {
    const text = OFFICE_RULES.filter((rule) => !rule.counted);
    expect(text.map((rule) => rule.from)).toEqual(['2020-04-01']);
    expect(text[0].set).toEqual({});
  });

  it('holds no square feet the City really approved or lost', () => {
    const text = readFileSync(join(repoRoot, 'replay/law/office-rules.ts'), 'utf8');
    expect(text).not.toMatch(/2_?322_?387|3_?349_?885|239_?798/);
  });
});
