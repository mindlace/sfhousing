import { describe, expect, it } from 'vitest';
import { building } from '../test/make';
import { failureOf, firstOutcome, shareReached, type Spell } from './incidence';

describe('the share reached', () => {
  it('counts unfinished and ended spells apart', () => {
    const spells: Spell[] = [
      { months: 5, how: 'reached' },
      { months: 8, how: 'unfinished' },
      { months: 10, how: 'ended' },
      { months: 20, how: 'reached' }
    ];
    expect(shareReached(spells, [6, 12, 24])).toEqual([0.25, 0.25, 0.625]);
  });

  it('gives no value past the last spell while some are still waiting', () => {
    const waiting: Spell[] = [
      { months: 5, how: 'unfinished' },
      { months: 5, how: 'unfinished' }
    ];
    expect(shareReached(waiting, [5, 6])).toEqual([0, null]);
    const one: Spell[] = [
      { months: 5, how: 'reached' },
      { months: 8, how: 'unfinished' }
    ];
    expect(shareReached(one, [6, 8, 12])).toEqual([0.5, 0.5, null]);
  });

  it('keeps the share past the last spell once every one has closed', () => {
    const closed: Spell[] = [
      { months: 5, how: 'reached' },
      { months: 8, how: 'ended' }
    ];
    expect(shareReached(closed, [60])).toEqual([0.5]);
  });

  it('gives no value without a spell', () => {
    expect(shareReached([], [6])).toEqual([null]);
  });

  it('takes spells in any order, and those of one month together', () => {
    const spells: Spell[] = [
      { months: 12, how: 'ended' },
      { months: 12, how: 'reached' },
      { months: 12, how: 'unfinished' },
      { months: 12, how: 'reached' }
    ];
    expect(shareReached(spells, [11, 12, 60])).toEqual([0, 0.5, null]);
  });
});

describe('the first outcome', () => {
  it('takes the earlier, and the event on a shared day', () => {
    expect(firstOutcome('2012-05-01', '2012-04-01')).toEqual({ when: '2012-04-01', how: 'ended' });
    expect(firstOutcome('2012-05-01', '2012-05-01')).toMatchObject({ how: 'reached' });
    expect(firstOutcome('2012', '2013-01-01')).toMatchObject({ how: 'reached' });
  });

  it('gives no order to a bare year and a day within it', () => {
    const unknown = { when: '2012', how: 'unknown' };
    expect(firstOutcome('2012', '2012-12-01')).toEqual(unknown);
    expect(firstOutcome('2012-12-01', '2012')).toEqual(unknown);
  });
});

describe('a failure', () => {
  const failed = (events: Parameters<typeof building>[0]['events']) =>
    failureOf(building({ events }))?.when ?? null;

  it('is an ending that nothing finished first', () => {
    expect(failed({ ended: '2012-03-01' })).toBe('2012-03-01');
    expect(failed({ ended: '2012-03-01', certificate: '2014-01-01' })).toBe('2012-03-01');
    expect(failed({ certificate: '2010-01-01', ended: '2012-03-01' })).toBeNull();
    expect(failed({ completed: '2012-03-01', ended: '2012-03-01' })).toBeNull();
    expect(failed({ certificate: '2010-01-01' })).toBeNull();
  });

  it('is not told where the order cannot be', () => {
    expect(failed({ certificate: '2012', ended: '2012-03-01' })).toBeNull();
  });
});
