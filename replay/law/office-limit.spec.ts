import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Month } from '../lib/form';
import { monthAt } from '../lib/days';
import {
  officeLimit,
  openPeriod,
  type OfficeLimit,
  type OfficeOpening,
  type OfficeProject
} from './office-limit';
import { officeLawOf } from './office-rules';

// Read as a file, not through its reader: replay/ imports nothing of reference/readers.
const { rows } = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../reference/hand/office-allocations.json'), 'utf8')
) as { rows: { cap: string; period: string; squareFeet: number }[] };

/**
 * Net square feet that left a part in each period, from the one that opened in October 1985 to the
 * one of October 2026, from the City's list of approvals.
 */
const taken = (cap: 'small' | 'large'): number[] =>
  Array.from({ length: 2026 - 1985 + 1 }, (_, i) =>
    rows
      .filter((row) => row.cap === cap && row.period === `${1985 + i}-${1986 + i}`)
      .reduce((sum, row) => sum + row.squareFeet, 0)
  );
const LARGE = taken('large');
const SMALL = taken('small');
/** Affordable homes that give the City's printed shares, by the period's year. */
const HOMES: Record<number, number> = {
  2020: 4380,
  2021: 1141,
  2022: 807,
  2023: 982,
  2024: 1037,
  2025: 751,
  2026: 1450
};

const nothing = { smallSqft: 0, largeSqft: 0 };

describe('the balance as a period opens', () => {
  it("gives the City's own balances from 1985 to 2026", () => {
    let left = nothing;
    const seen: Record<number, typeof left> = {};
    for (let year = 1985; year <= 2026; year++) {
      left = openPeriod(left, {
        law: officeLawOf(`${year}-10`)!,
        affordableHomes: HOMES[year] ?? 0,
        lostSqft: year === 2024 ? 2_322_387 : 0
      });
      seen[year] = left;
      left = {
        smallSqft: left.smallSqft - SMALL[year - 1985],
        largeSqft: left.largeSqft - LARGE[year - 1985]
      };
    }
    expect(seen[1985].largeSqft).toBe(400_000);
    expect(seen[1997].largeSqft).toBe(4_064_554);
    expect(seen[2004]).toEqual({ smallSqft: 919_660, largeSqft: 2_409_164 });
    expect(seen[2020].largeSqft).toBe(400_324);
    expect(seen[2024]).toEqual({ smallSqft: 394_640, largeSqft: 2_505_445 });
    expect(seen[2026]).toEqual({ smallSqft: 642_152, largeSqft: 475_699 });
  });

  it('is not raised by more affordable homes than the goal', () => {
    const law = officeLawOf('2022-10')!;
    expect(openPeriod(nothing, { law, affordableHomes: 9_000, lostSqft: 0 }).largeSqft).toBe(
      875_000
    );
    expect(openPeriod(nothing, { law, affordableHomes: 0, lostSqft: 0 }).largeSqft).toBe(0);
  });
});

const opening: OfficeOpening = {
  day: '2005-01-01',
  smallSqft: 100_000,
  largeSqft: 200_000,
  lostSqft: 40_000,
  approved: []
};

/** Steps a count month by month from `from` through `to`. */
function step(
  limit: OfficeLimit,
  from: Month,
  to: Month,
  homes: (year: number) => number = () => 0
): void {
  for (let at = from; at <= to; at = monthAt(at, 1)) limit.month(officeLawOf(at)!, homes);
}

/** A count stepped from its opening through `to`. */
function countAt(to: Month): OfficeLimit {
  const limit = officeLimit(opening);
  step(limit, '2005-01', to);
  return limit;
}

const project = (netSqft: number, id = 'a', place?: string): OfficeProject => ({
  id,
  netSqft,
  place
});

describe("one run's count", () => {
  it('takes a project from the part of its size, and gives it back when revoked', () => {
    const limit = countAt('2005-01');
    expect(limit.partOf(project(49_999))).toBe('small');
    expect(limit.partOf(project(50_000))).toBe('large');
    limit.approve(project(49_999, 'a'));
    expect(limit.left()).toEqual({ smallSqft: 50_001, largeSqft: 200_000 });
    limit.approve(project(50_000, 'b'));
    expect(limit.left()).toEqual({ smallSqft: 50_001, largeSqft: 150_000 });
    limit.revoke('a');
    limit.revoke('b');
    expect(limit.left()).toEqual({ smallSqft: 100_000, largeSqft: 200_000 });
    expect(() => limit.revoke('a')).toThrow('not approved');
  });

  it('revokes into a later period, and a project whose place has since become exempt', () => {
    const limit = countAt('2016-11');
    const before = limit.left();
    limit.approve(project(60_000, 'shipyard', 'hunters-point-candlestick'));
    step(limit, '2016-12', '2016-12');
    limit.revoke('shipyard');
    expect(limit.left()).toEqual(before);

    limit.approve(project(70_000, 'tower'));
    step(limit, '2017-01', '2017-10');
    const opened = limit.left();
    limit.revoke('tower');
    expect(limit.left()).toEqual({ ...opened, largeSqft: opened.largeSqft + 70_000 });
  });

  it('gives back, once, what a project approved before the start held', () => {
    const limit = officeLimit({
      ...opening,
      approved: [
        { id: 'held-small', netSqft: 30_000, part: 'small', project: null },
        { id: 'held-large', netSqft: 80_000, part: 'large', project: 'case:held' }
      ]
    });
    step(limit, '2005-01', '2005-01');
    expect(limit.left()).toEqual({ smallSqft: 100_000, largeSqft: 200_000 });
    expect(() => limit.approve(project(30_000, 'held-small'))).toThrow('approved already');
    limit.revoke('held-small');
    limit.revoke('held-large');
    expect(limit.left()).toEqual({ smallSqft: 130_000, largeSqft: 280_000 });
    expect(() => limit.revoke('held-large')).toThrow('not approved');
  });

  it('refuses an opening that gives one project twice', () => {
    const held = { id: 'held', netSqft: 30_000, part: 'small' as const, project: null };
    const approved = [held, { ...held, netSqft: 80_000, part: 'large' as const }];
    expect(() => officeLimit({ ...opening, approved })).toThrow('held is approved already');
  });

  it('refuses an opening before the limit began', () => {
    expect(() => officeLimit({ ...opening, day: '1985-10-16' })).toThrow('1985-10-16');
    expect(() => officeLimit({ ...opening, day: '1985-10-17' })).not.toThrow();
  });

  it('counts no project under 25,000, nor one in an exempt place', () => {
    const limit = countAt('2005-01');
    const under = project(24_999, 'under');
    const exempt = project(900_000, 'exempt', 'executive-park');
    for (const one of [under, exempt]) {
      expect(limit.partOf(one)).toBe('exempt');
      expect(limit.hasRoom(one)).toBe(true);
      limit.approve(one);
    }
    expect(limit.left()).toEqual({ smallSqft: 100_000, largeSqft: 200_000 });
    expect(limit.partOf(project(25_000))).toBe('small');
    expect(limit.partOf(project(900_000, 'c', 'hunters-point-candlestick'))).toBe('large');
  });

  it('refuses a project there is no room for, and one approved twice', () => {
    const limit = countAt('2005-01');
    const tooBig = project(200_001, 'big');
    expect(limit.hasRoom(tooBig)).toBe(false);
    expect(() => limit.approve(tooBig)).toThrow('no room');
    expect(limit.left()).toEqual({ smallSqft: 100_000, largeSqft: 200_000 });
    expect(limit.hasRoom(project(200_000))).toBe(true);
    limit.approve(project(60_000, 'a'));
    expect(() => limit.approve(project(60_000, 'a'))).toThrow('approved already');
    expect(limit.left()).toEqual({ smallSqft: 100_000, largeSqft: 140_000 });
  });

  it('opens a period each October, once', () => {
    const limit = countAt('2005-09');
    expect(limit.left()).toEqual({ smallSqft: 100_000, largeSqft: 200_000 });
    step(limit, '2005-10', '2005-10');
    expect(limit.left()).toEqual({ smallSqft: 175_000, largeSqft: 1_075_000 });
    step(limit, '2005-11', '2006-09');
    expect(limit.left()).toEqual({ smallSqft: 175_000, largeSqft: 1_075_000 });
  });

  it('does not open again the period its opening balance already holds', () => {
    const limit = officeLimit({ ...opening, day: '2005-10-17' });
    step(limit, '2005-10', '2005-10');
    expect(limit.left()).toEqual({ smallSqft: 100_000, largeSqft: 200_000 });
  });

  it('brings lost space back only once the law does, all of it, then each year its own', () => {
    const limit = countAt('2010-05');
    limit.lose(30_000);
    step(limit, '2010-06', '2011-05');
    limit.lose(9_999);
    step(limit, '2011-06', '2023-10');
    const before = limit.left().largeSqft;
    // No affordable homes: from 2021 a period adds nothing to the large part but lost space.
    step(limit, '2023-11', '2024-09');
    expect(limit.left().largeSqft).toBe(before);
    step(limit, '2024-10', '2024-10');
    expect(limit.left().largeSqft).toBe(before + 70_000);
    step(limit, '2024-11', '2025-03');
    limit.lose(20_000);
    step(limit, '2025-04', '2025-10');
    expect(limit.left().largeSqft).toBe(before + 90_000);
  });

  it('refuses a month out of order', () => {
    const limit = countAt('2005-03');
    const month = (at: Month) => () => limit.month(officeLawOf(at)!, () => 0);
    expect(month('2005-03')).toThrow('out of order');
    expect(month('2005-05')).toThrow('out of order');
    expect(() => officeLimit(opening).month(officeLawOf('2005-02')!, () => 0)).toThrow(
      'out of order'
    );
  });

  it('reads homes of the five years before in 2020, and of the one year before in 2021', () => {
    const limit = countAt('2020-09');
    const asked: number[] = [];
    const homes = (year: number): number => {
      asked.push(year);
      return 0;
    };
    step(limit, '2020-10', '2020-10', homes);
    expect(asked).toEqual([2015, 2016, 2017, 2018, 2019]);
    asked.length = 0;
    step(limit, '2020-11', '2021-10', homes);
    expect(asked).toEqual([2020]);
  });
});
