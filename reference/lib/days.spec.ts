import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readDay, readDayRules, type DayRules } from './days';

const repoRoot = resolve(__dirname, '../..');
const rules: DayRules = {
  version: 1,
  earliest: '1900-01-01',
  placeholders: [
    { source: 's', field: 'F', day: '2023-02-01', match: { ID: 'A' }, reason: 'r', evidence: 'e' }
  ]
};
const ctx = (row = {}) => ({ source: 's', field: 'F', row, retrievedDay: '2026-12-04' });

describe('readDay', () => {
  it('reads a day with a time part and keeps the raw text', () => {
    expect(readDay('2019-10-07T15:23:39.000', ctx(), rules)).toEqual({
      when: { day: '2019-10-07' },
      rawWhen: '2019-10-07T15:23:39.000',
      implausible: null
    });
    expect(readDay(' 2019-10-07 ', ctx(), rules)).toEqual({
      when: { day: '2019-10-07' },
      rawWhen: ' 2019-10-07 ',
      implausible: null
    });
  });

  it('makes no claim for an empty column', () => {
    expect(readDay('', ctx(), rules)).toBeNull();
    expect(readDay('  ', ctx(), rules)).toBeNull();
    expect(readDay(undefined, ctx(), rules)).toBeNull();
    expect(readDay(20191007, ctx(), rules)).toBeNull();
  });

  it('marks what it cannot read and never guesses', () => {
    for (const t of ['2023-02-30', '10/07/2019']) {
      const d = readDay(t, ctx(), rules);
      expect(d?.when).toBeNull();
      expect(d?.rawWhen).toBe(t);
      expect(d?.implausible?.rule).toBe('days/v1/unparseable');
    }
  });

  it('reads a real day before year 100 and marks it before the earliest', () => {
    expect(readDay('0001-01-01', ctx(), rules)).toMatchObject({
      when: { day: '0001-01-01' },
      implausible: { rule: 'days/v1/before-earliest' }
    });
    expect(readDay('0000-02-30', ctx(), rules)?.implausible?.rule).toBe('days/v1/unparseable');
  });

  it('keeps a day out of range and marks it', () => {
    expect(readDay('1899-12-31', ctx(), rules)).toMatchObject({
      when: { day: '1899-12-31' },
      implausible: { rule: 'days/v1/before-earliest' }
    });
    expect(readDay('2026-12-05', ctx(), rules)?.implausible?.rule).toBe('days/v1/after-retrieved');
    expect(readDay('2026-12-04', ctx(), rules)?.implausible).toBeNull();
  });

  it('marks no day after retrieval for a source with no retrieval day', () => {
    const c = { ...ctx(), retrievedDay: null };
    expect(readDay('2099-01-01', c, rules)?.implausible).toBeNull();
  });

  it('marks a listed placeholder only on the row it names', () => {
    expect(readDay('2023-02-01', ctx({ ID: 'A' }), rules)?.implausible).toEqual({
      rule: 'days/v1/placeholder',
      reason: 'r'
    });
    expect(readDay('2023-02-01', ctx({ ID: ' A ' }), rules)?.implausible?.rule).toBe(
      'days/v1/placeholder'
    );
    expect(readDay('2023-02-01', ctx({ ID: 'B' }), rules)?.implausible).toBeNull();
  });
});

describe('readDayRules', () => {
  it('loads the committed rule table', () => {
    expect(readDayRules(repoRoot).earliest).toBe('1900-01-01');
  });

  it('throws naming the file when it is missing', () => {
    expect(() => readDayRules('/nonexistent-root')).toThrow(/reference\/rules\/days\.json/);
  });
});
