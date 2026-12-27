import { describe, expect, it } from 'vitest';
import { shareReached, type Spell } from './incidence';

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
