import { describe, expect, it } from 'vitest';
import type { Measure, When } from '../lib/claim';
import { AGREE_DAYS, supportOf, type Candidate } from './support';

let counter = 0;
const day = (d: string, measure: Measure): Candidate => ({
  id: `c${(counter += 1)}`,
  when: { day: d },
  measure
});
const year = (y: number, measure: Measure): Candidate => ({
  id: `c${(counter += 1)}`,
  when: { year: y } as When,
  measure
});

describe('supportOf', () => {
  it('states the agreement window as 31 days', () => {
    expect(AGREE_DAYS).toBe(31);
  });

  it('is single for one way of measuring', () => {
    expect(supportOf([day('2019-01-01', 'permit-desk')])).toBe('single');
    expect(supportOf([day('2019-01-01', 'permit-desk'), day('2019-01-20', 'permit-desk')])).toBe(
      'single'
    );
  });

  it('is corroborated for two ways of measuring within 31 days', () => {
    expect(supportOf([day('2019-01-01', 'permit-desk'), day('2019-01-31', 'planning-cases')])).toBe(
      'corroborated'
    );
    expect(supportOf([day('2019-01-01', 'permit-desk'), day('2019-02-01', 'planning-cases')])).toBe(
      'corroborated'
    );
  });

  it('is conflicting for two claims 32 days apart, whatever the ways of measuring', () => {
    expect(supportOf([day('2019-01-01', 'permit-desk'), day('2019-02-02', 'permit-desk')])).toBe(
      'conflicting'
    );
    expect(supportOf([day('2019-01-01', 'permit-desk'), day('2019-02-02', 'planning-cases')])).toBe(
      'conflicting'
    );
  });

  it('counts identical claims of one way of measuring once', () => {
    expect(
      supportOf([
        day('2019-01-01', 'permit-desk'),
        day('2019-01-01', 'permit-desk'),
        day('2019-01-01', 'permit-desk')
      ])
    ).toBe('single');
  });

  it('keeps a year-only pick as a year and corroborates a day in the same year from another way of measuring', () => {
    expect(supportOf([year(2019, 'frozen-report'), day('2019-06-01', 'permit-desk')])).toBe(
      'corroborated'
    );
    expect(supportOf([year(2018, 'frozen-report'), day('2019-06-01', 'permit-desk')])).toBe(
      'conflicting'
    );
    expect(supportOf([year(2018, 'frozen-report'), year(2019, 'permit-desk')])).toBe('conflicting');
    expect(supportOf([year(2019, 'frozen-report'), year(2019, 'permit-desk')])).toBe(
      'corroborated'
    );
  });

  it('is conflicting when a third claim is more than 31 days from two that agree', () => {
    expect(
      supportOf([
        day('2019-01-01', 'permit-desk'),
        day('2019-01-10', 'planning-cases'),
        day('2019-04-01', 'frozen-report')
      ])
    ).toBe('conflicting');
  });

  it('is single for no candidates', () => {
    expect(supportOf([])).toBe('single');
  });
});
