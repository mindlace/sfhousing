import { describe, expect, it } from 'vitest';
import type { Reading, Thing } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { endings } from './endings';

const readings = (...things: Thing[]) => endings.read(historyOf(things), CONTEXT);
const authorised = (events: Parameters<typeof building>[0]['events']) =>
  building({ homes: 2, events });

const of = (got: Reading[], start: string, how: string, cell: string) =>
  cellOf(got, `endings/${start}-${how}`, cell);
const three = (got: Reading[], cell: string) =>
  ['finished', 'ended', 'open'].map((how) => of(got, 'authorised', how, cell)?.value);

const GROUPS = ['2005 to 2009', '2010 to 2014', '2015 to 2019', '2020 to 2024'];

describe('endings', () => {
  it('has six lines, each with a cell a years group and horizon', () => {
    expect(endings.lines.map((l) => l.id)).toEqual(
      ['filed', 'authorised'].flatMap((start) =>
        ['finished', 'ended', 'open'].map((how) => `endings/${start}-${how}`)
      )
    );
    expect(endings.lines.every((l) => !l.yearly && l.manyRecords && l.family === 'endings')).toBe(
      true
    );
    const cells = GROUPS.flatMap((g) => [1, 2, 5, 10].map((years) => `${g} after ${years}`));
    expect(readings().map((r) => r.cell)).toEqual(endings.lines.flatMap(() => cells));
    expect(readings().every((r) => r.value === null && r.low === null && r.n === 0)).toBe(true);
  });

  it('has finished, ended and open add up to 1 in every cell with a value', () => {
    const got = readings(
      authorised({ authorised: '2006-01-01', certificate: '2007-06-01' }),
      authorised({ authorised: '2006-01-01', completed: '2014-01-01' }),
      authorised({ authorised: '2006-01-01', withdrawn: '2006-06-01' }),
      authorised({ authorised: '2016-01-01' }),
      authorised({ authorised: '2021-01-01', ended: '2022' })
    );
    for (const cell of new Set(got.map((r) => r.cell))) {
      const values = three(got, cell);
      if (values[0] === null) expect(values).toEqual([null, null, null]);
      else expect(values.reduce((a, b) => a! + b!)).toBeCloseTo(1, 10);
    }
    expect(three(got, '2005 to 2009 after 1')).toEqual([0, 1 / 3, 2 / 3]);
    expect(three(got, '2005 to 2009 after 2')).toEqual([1 / 3, 1 / 3, 1 / 3]);
    expect(three(got, '2005 to 2009 after 10')).toEqual([2 / 3, 1 / 3, 0]);
  });

  it('gives no value for a group nobody has watched for ten years', () => {
    const got = readings(authorised({ authorised: '2017-01-01', certificate: '2018-01-01' }));
    expect(of(got, 'authorised', 'finished', '2015 to 2019 after 10')).toMatchObject({
      value: null,
      low: null,
      high: null,
      n: 0
    });
    expect(of(got, 'authorised', 'finished', '2015 to 2019 after 5')).toMatchObject({ value: 1 });
  });

  it('counts a building only once it was watched for the whole horizon', () => {
    const got = readings(
      authorised({ authorised: '2024-01-01', certificate: '2024-06-01' }),
      building({
        homes: 2,
        seenUntil: '2011-12-31',
        events: { authorised: '2010-01-01', ended: '2010-06-01' }
      })
    );
    expect(of(got, 'authorised', 'finished', '2020 to 2024 after 1')).toMatchObject({ n: 1 });
    expect(of(got, 'authorised', 'finished', '2020 to 2024 after 2')).toMatchObject({ n: 0 });
    expect(of(got, 'authorised', 'ended', '2010 to 2014 after 1')).toMatchObject({ n: 1 });
    expect(of(got, 'authorised', 'ended', '2010 to 2014 after 2')).toMatchObject({ n: 0 });
  });

  it('leaves out a start known only to its year and a finish dated before its start', () => {
    const got = readings(
      authorised({ authorised: '2010' }),
      authorised({ authorised: '2010-05-01', certificate: '2010-01-01' })
    );
    expect(got.every((r) => r.n === 0)).toBe(true);
  });

  it('places an outcome known only to its year where the whole year falls on one side', () => {
    const got = readings(authorised({ authorised: '2010-07-01', certificate: '2012' }));
    expect(three(got, '2010 to 2014 after 1')).toEqual([0, 0, 1]);
    expect(of(got, 'authorised', 'finished', '2010 to 2014 after 2')).toMatchObject({
      value: null,
      n: 0
    });
    expect(three(got, '2010 to 2014 after 5')).toEqual([1, 0, 0]);
  });

  it('gives no order to a bare year and a day within it', () => {
    const got = readings(
      authorised({ authorised: '2010-07-01', certificate: '2012', ended: '2012-12-01' })
    );
    expect(three(got, '2010 to 2014 after 1')).toEqual([0, 0, 1]);
    for (const years of [2, 5, 10])
      expect(of(got, 'authorised', 'ended', `2010 to 2014 after ${years}`)).toMatchObject({ n: 0 });
  });

  it('takes the first of a certificate and an ending', () => {
    const got = readings(
      authorised({ authorised: '2010-01-01', certificate: '2012-01-01', ended: '2011-01-01' }),
      authorised({ authorised: '2016-01-01', certificate: '2017-01-01', ended: '2018-01-01' })
    );
    expect(three(got, '2010 to 2014 after 5')).toEqual([0, 1, 0]);
    expect(three(got, '2015 to 2019 after 5')).toEqual([1, 0, 0]);
  });

  it('reads permits filed by their own filing', () => {
    const got = readings(authorised({ 'permit-filed': '2008-01-01', authorised: '2010-01-01' }));
    expect(of(got, 'filed', 'open', '2005 to 2009 after 10')).toMatchObject({ value: 1, n: 1 });
    expect(of(got, 'authorised', 'open', '2010 to 2014 after 10')).toMatchObject({ value: 1 });
  });

  it('ranges a cell over the other claimed days', () => {
    const got = readings(
      authorised({ authorised: '2010-01-01', certificate: ['2011-06-01', '2010-06-01'] })
    );
    expect(of(got, 'authorised', 'finished', '2010 to 2014 after 1')).toMatchObject({
      value: 0,
      low: 0,
      high: 1
    });
    expect(of(got, 'authorised', 'open', '2010 to 2014 after 1')).toMatchObject({
      value: 1,
      low: 0,
      high: 1
    });
    expect(of(got, 'authorised', 'finished', '2010 to 2014 after 2')).toMatchObject({
      value: 1,
      low: 1,
      high: 1
    });
  });
});
