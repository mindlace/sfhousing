import { describe, expect, it } from 'vitest';
import type { OfficeApproval, Reading } from '../../lib/form';
import { cellOf, CONTEXT, historyOf } from '../../test/make';
import { approval } from '../../test/work';
import { measure } from '../index';
import { approvals } from './approvals';

const readings = (...given: OfficeApproval[]) =>
  approvals.read(historyOf([], { officeApprovals: given }), CONTEXT);
/** The shares built, given back and become homes of one cell. */
const three = (got: Reading[], cell: string) =>
  ['built', 'given-back', 'became-homes'].map(
    (how) => cellOf(got, `work/office-${how}`, cell)?.value
  );

describe('office approvals', () => {
  it('counts an approval taken back in the year it was given', () => {
    const got = readings(
      approval({ when: '2012-08-16', netSqft: 100_000, givenBack: '2020' }),
      approval({ when: '2012-03-15', netSqft: 40_000 })
    );
    const approved = got.filter((r) => r.line === 'work/office-approved');
    expect(approved).toHaveLength(21);
    expect(approved.filter((r) => r.value).map((r) => [r.cell, r.value, r.n])).toEqual([
      ['2012', 140_000, 2]
    ]);
  });

  it('gives an approval known by its period a range over two years', () => {
    const got = readings(approval({ when: ['2009', '2008'], netSqft: 60_000 }));
    const of = (year: string) => cellOf(got, 'work/office-approved', year);
    expect(of('2009')).toMatchObject({ value: 60_000, low: 0, high: 60_000 });
    expect(of('2008')).toMatchObject({ value: 0, low: 0, high: 60_000 });
    expect(of('2010')).toMatchObject({ value: 0, high: 0 });
  });

  it('shares by square feet, not by approvals', () => {
    const got = readings(
      approval({ when: '2006-03-01', netSqft: 300_000, built: '2009-03-01' }),
      approval({ when: '2006-03-01', netSqft: 100_000 })
    );
    expect(cellOf(got, 'work/office-built', '2005 to 2009 after 5')).toMatchObject({
      value: 0.75,
      low: 0.75,
      high: 0.75,
      n: 2
    });
  });

  it('counts an approval given back after 7 years as neither after 5 and given back after 10', () => {
    const got = readings(approval({ when: '2007-05-01', givenBack: '2014-05-01' }));
    expect(three(got, '2005 to 2009 after 5')).toEqual([0, 0, 0]);
    expect(three(got, '2005 to 2009 after 10')).toEqual([0, 1, 0]);
  });

  it('puts an approval that became homes among those given back', () => {
    const got = readings(
      approval({ when: '2010-03-01', givenBack: '2012-03-01', becameHomes: true }),
      approval({ when: '2010-03-01', givenBack: '2012-03-01' })
    );
    expect(three(got, '2010 to 2014 after 5')).toEqual([0, 1, 0.5]);
  });

  it('takes the first of a finish and a giving back', () => {
    const got = readings(
      approval({ when: '2010-03-01', built: '2012-03-01', givenBack: '2013-03-01' })
    );
    expect(three(got, '2010 to 2014 after 5')).toEqual([1, 0, 0]);
  });

  it('counts one of several buildings from its first, and not before its last in the low', () => {
    const built = (o: Pick<OfficeApproval, 'builtLast'>) => {
      const got = readings(
        approval({ when: '2006-03-01', netSqft: 300_000, built: '2009-03-01', ...o }),
        approval({ when: '2006-03-01', netSqft: 100_000 })
      );
      return ['2005 to 2009 after 5', '2005 to 2009 after 10'].map((cell) => {
        const { value, low, high } = cellOf(got, 'work/office-built', cell)!;
        return [value, low, high];
      });
    };
    const sure = [0.75, 0.75, 0.75];
    const unsure = [0.75, 0, 0.75];
    expect(built({})).toEqual([sure, sure]);
    expect(built({ builtLast: '2014-03-01' })).toEqual([unsure, sure]);
    expect(built({ builtLast: '2021' })).toEqual([unsure, unsure]);
    expect(built({ builtLast: null })).toEqual([unsure, unsure]);
  });

  it('has no share after 10 for approvals of 2016', () => {
    const got = readings(approval({ when: '2016-03-01', built: '2018-03-01' }));
    expect(cellOf(got, 'work/office-built', '2015 to 2019 after 5')).toMatchObject({ value: 1 });
    const cells = got.filter((r) => r.line === 'work/office-built').map((r) => r.cell);
    expect(cells).toEqual([
      '2005 to 2009 after 5',
      '2005 to 2009 after 10',
      '2010 to 2014 after 5',
      '2010 to 2014 after 10',
      '2015 to 2019 after 5'
    ]);
  });

  it('counts an approval only when its time is up by the last day', () => {
    const early = approval({ when: '2010-03-01', built: '2011-03-01' });
    const late = approval({ when: '2012-03-01', built: '2013-03-01' });
    const history = historyOf([], { officeApprovals: [early, late], until: '2015-12-31' });
    const got = approvals.read(history, CONTEXT);
    expect(cellOf(got, 'work/office-built', '2010 to 2014 after 5')).toMatchObject({
      value: 1,
      n: 1
    });
    expect(cellOf(got, 'work/office-built', '2010 to 2014 after 10')).toMatchObject({
      value: null,
      low: null,
      n: 0
    });
  });

  it('counts an approval for a wait only when it was watched that long', () => {
    const got = readings(
      approval({ when: '2006-03-01', built: '2008-03-01' }),
      approval({ when: '2006-03-01', seenUntil: '2013-02-28' }),
      approval({ when: '2006-03-01', seenUntil: '2011-02-28' })
    );
    const built = (cell: string) => cellOf(got, 'work/office-built', cell);
    expect(built('2005 to 2009 after 5')).toMatchObject({ value: 0.5, n: 2 });
    expect(built('2005 to 2009 after 10')).toMatchObject({ value: 1, n: 1 });
  });

  it('counts a year alone when its last day is within the time, and else ranges over both', () => {
    const built = (year: string) =>
      cellOf(
        readings(approval({ when: '2010-07-01', built: year })),
        'work/office-built',
        '2010 to 2014 after 5'
      );
    expect(built('2014')).toMatchObject({ value: 1, low: 1, high: 1 });
    expect(built('2015')).toMatchObject({ value: 0, low: 0, high: 1 });
    expect(built('2016')).toMatchObject({ value: 0, low: 0, high: 0 });
  });

  it('starts the time of an approval known by its period on any day of its two years', () => {
    const built = (day: string) =>
      cellOf(
        readings(approval({ when: ['2008', '2007'], built: day })),
        'work/office-built',
        '2005 to 2009 after 5'
      );
    expect(built('2011-12-31')).toMatchObject({ value: 1, low: 1, high: 1 });
    expect(built('2012-06-01')).toMatchObject({ value: 1, low: 0, high: 1 });
    expect(built('2013-06-01')).toMatchObject({ value: 0, low: 0, high: 1 });
    expect(built('2014-01-01')).toMatchObject({ value: 0, low: 0, high: 0 });
  });

  it('ranges both groups when its two years are in one each', () => {
    const got = readings(
      approval({ when: ['2015', '2014'] }),
      approval({ when: '2012-03-01', built: '2014-03-01' }),
      approval({ when: '2016-03-01', built: '2018-03-01' })
    );
    const built = (cell: string) => cellOf(got, 'work/office-built', cell);
    expect(built('2010 to 2014 after 5')).toMatchObject({ value: 1, low: 0.5, high: 1, n: 1 });
    expect(built('2015 to 2019 after 5')).toMatchObject({ value: 0.5, low: 0.5, high: 1, n: 2 });
  });

  it('reads an approval known by its period from late in its earlier year too', () => {
    const got = readings(
      approval({ when: ['2015', '2014'], built: '2019-06-01' }),
      approval({ when: '2012-03-01' })
    );
    expect(cellOf(got, 'work/office-built', '2010 to 2014 after 5')).toMatchObject({
      value: 0,
      low: 0,
      high: 0.5,
      n: 1
    });
  });

  it('has no value when the history cannot say approvals', () => {
    const history = historyOf([], { cannotSay: ['office-approvals'] });
    const ids = new Set(measure(history, CONTEXT).map((r) => r.line));
    expect(approvals.lines.filter((l) => ids.has(l.id))).toEqual([]);
    expect(approvals.lines.map((l) => [l.id, l.yearly, l.manyRecords, l.needs])).toEqual(
      ['approved', 'built', 'given-back', 'became-homes'].map((id) => [
        `work/office-${id}`,
        id === 'approved',
        id !== 'approved',
        ['floor-area', 'office-approvals']
      ])
    );
  });
});
