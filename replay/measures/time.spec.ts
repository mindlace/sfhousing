import { describe, expect, it } from 'vitest';
import type { Thing } from '../lib/form';
import { building, cellOf, CONTEXT, historyOf } from '../test/make';
import { time } from './time';

const readings = (...things: Thing[]) => time.read(historyOf(things), CONTEXT);
const FILED = 'time/filed-to-issued';
const BEGUN = 'time/authorised-to-work-began';
const BUILT = 'time/work-began-to-certificate';

const filed = (events: Parameters<typeof building>[0]['events']) => building({ homes: 2, events });
const issued = (from: string, to: string) => filed({ 'permit-filed': from, issued: to });

describe('time', () => {
  it('has a cell for each of five waits on three lines', () => {
    expect(time.lines.map((l) => l.id)).toEqual([FILED, BEGUN, BUILT]);
    expect(time.lines.every((l) => !l.yearly && l.manyRecords && l.family === 'time')).toBe(true);
    expect(readings().map((r) => r.cell)).toEqual(
      time.lines.flatMap(() => ['6', '12', '24', '36', '60'])
    );
  });

  it('gives no value without a building', () => {
    expect(readings().every((r) => r.value === null && r.low === null && r.n === 0)).toBe(true);
  });

  it('reads the share of buildings that reached each step by each month', () => {
    const got = readings(
      issued('2010-01-01', '2010-04-01'),
      issued('2010-01-01', '2011-10-01'),
      filed({ authorised: '2015-01-01', 'work-began': '2015-10-01' }),
      filed({ 'work-began': '2016-01-01', certificate: '2018-06-01' })
    );
    expect(cellOf(got, FILED, '6')).toMatchObject({ value: 0.5, low: 0.5, high: 0.5, n: 2 });
    expect(cellOf(got, FILED, '24')).toMatchObject({ value: 1 });
    expect(cellOf(got, BEGUN, '6')).toMatchObject({ value: 0, n: 1 });
    expect(cellOf(got, BEGUN, '12')).toMatchObject({ value: 1 });
    // The building that began in 2015 is still waiting for its certificate.
    expect(cellOf(got, BUILT, '24')).toMatchObject({ value: 0, n: 2 });
    expect(cellOf(got, BUILT, '36')).toMatchObject({ value: 0.5 });
  });

  it('counts only buildings with homes', () => {
    const got = readings(
      building({ homes: 0, events: { 'permit-filed': '2010-01-01' } }),
      building({ events: { 'permit-filed': '2010-01-01' } }),
      building({ homes: 4, kind: 'alteration', events: { 'permit-filed': '2010-01-01' } })
    );
    expect(cellOf(got, FILED, '6')).toMatchObject({ value: null, n: 0 });
  });

  it('starts in the window, and from 2015 for the steps with work begun', () => {
    const got = readings(
      issued('2004-12-31', '2005-02-01'),
      filed({ authorised: '2014-12-31', 'work-began': '2014-12-31' }),
      filed({ 'work-began': '2014-12-31', certificate: '2015-02-01' })
    );
    expect(got.every((r) => r.n === 0)).toBe(true);
  });

  it('leaves out a day known only to its year and says so in n', () => {
    const got = readings(
      issued('2010-01-01', '2010-02-01'),
      issued('2010', '2012-01-01'),
      issued('2010-01-01', '2012'),
      filed({ 'permit-filed': '2010-01-01', withdrawn: '2012' })
    );
    expect(cellOf(got, FILED, '6')).toMatchObject({ value: 1, n: 1 });
  });

  it('leaves out a building that passed the step on no recorded day', () => {
    const got = readings(
      filed({ authorised: '2016-01-01', certificate: '2018-01-01' }),
      filed({ authorised: '2016-01-01', completed: '2018-01-01' }),
      filed({ 'permit-filed': '2010-01-01', authorised: '2010-02-01' }),
      filed({ 'work-began': '2016-01-01', completed: '2018-01-01' })
    );
    expect(got.every((r) => r.n === 0)).toBe(true);
  });

  it('leaves out a step dated before its start', () => {
    const got = readings(issued('2010-05-01', '2010-01-01'));
    expect(cellOf(got, FILED, '6')).toMatchObject({ value: null, n: 0 });
  });

  it('stops watching a thing on its seenUntil', () => {
    const waiting = (seenUntil?: string) =>
      building({ homes: 2, seenUntil, events: { 'permit-filed': '2010-01-01' } });
    const later = issued('2010-01-01', '2011-01-01');
    // Watched past month 12, the waiting building counts against the one that was issued.
    expect(cellOf(readings(waiting(), later), FILED, '12')).toMatchObject({ value: 0.5, n: 2 });
    expect(cellOf(readings(waiting('2010-03-01'), later), FILED, '12')).toMatchObject({
      value: 1,
      n: 2
    });
  });

  it('leaves out a wait whose step and ending are in one year, one of them a bare year', () => {
    const got = readings(
      filed({ 'work-began': '2016-01-01', certificate: '2017', ended: '2017-12-01' }),
      filed({ 'work-began': '2016-01-01', certificate: '2017-03-01', ended: '2017' })
    );
    expect(got.every((r) => r.n === 0)).toBe(true);
  });

  it('leaves out a building no longer watched when its wait starts', () => {
    const got = readings(
      building({ homes: 2, seenUntil: '2009-12-31', events: { 'permit-filed': '2010-01-01' } })
    );
    expect(cellOf(got, FILED, '6')).toMatchObject({ value: null, n: 0 });
  });

  it('counts an ending on a day before a step known only to a later year', () => {
    const got = readings(
      filed({ 'work-began': '2016-01-01', ended: '2016-03-01', certificate: '2017' })
    );
    expect(cellOf(got, BUILT, '6')).toMatchObject({ value: 0, n: 1 });
  });

  it('takes the first of a certificate and an ending', () => {
    const both = (certificate: string, ended: string) =>
      filed({ 'work-began': '2016-01-01', certificate, ended });
    expect(cellOf(readings(both('2017-01-01', '2016-03-01')), BUILT, '60')).toMatchObject({
      value: 0,
      n: 1
    });
    expect(cellOf(readings(both('2016-03-01', '2017-01-01')), BUILT, '60')).toMatchObject({
      value: 1,
      n: 1
    });
  });

  it('ranges each wait over its longest and shortest claimed length', () => {
    const got = readings(
      filed({
        'permit-filed': ['2010-03-01', '2010-01-01'],
        issued: ['2010-08-01', '2011-03-01', '2010-04-01']
      })
    );
    expect(cellOf(got, FILED, '6')).toMatchObject({ value: 1, low: 0, high: 1 });
    expect(cellOf(got, FILED, '12')).toMatchObject({ value: 1, low: 0, high: 1 });
    expect(cellOf(got, FILED, '24')).toMatchObject({ value: 1, low: 1, high: 1 });
  });
});
