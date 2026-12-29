import { describe, expect, it } from 'vitest';
import { dayOf } from './days';
import { miniCity } from './mini';
import { movedMoney } from './money';

const asOf = dayOf('2004-12-31');

describe("today's public money on the start's calendar", () => {
  it('moves every day by whole years and changes no amount', async () => {
    const money = (await miniCity()).today.finance!;
    const moved = movedMoney(money, -22, asOf);
    // Every number of a day's size is a day; the rest are amounts, shares and lengths.
    const DAYS = ['day', 'from', 'to', 'recorded'];
    const read = (from: unknown, days: boolean) => {
      const found: [string, unknown][] = [];
      const walk = (value: unknown, path: string, isDay: boolean) => {
        if (value !== null && typeof value === 'object')
          for (const [key, held] of Object.entries(value))
            walk(held, `${path}/${key}`, isDay || DAYS.includes(key));
        else if ((isDay && typeof value === 'number') === days) found.push([path, value]);
      };
      walk(from, '', false);
      return found;
    };
    const yearly = (list: [string, unknown][]) =>
      list.filter(([path]) => !path.includes('/yearly/'));
    expect(yearly(read(moved, false))).toEqual(yearly(read(money, false)));
    const [was, now] = [read(money, true), read(moved, true)].map(yearly);
    expect(now.map(([path]) => path)).toEqual(was.map(([path]) => path));
    expect(was.length).toBeGreaterThan(10);
    was.forEach(([path, day], i) => {
      const back = (day as number) - (now[i][1] as number);
      // 22 years hold 8,035 or 8,036 days; a balance held before the start is held on it.
      if (now[i][1] === asOf) expect(back).toBeLessThan(8035);
      else expect([path, back === 8035 || back === 8036]).toEqual([path, true]);
    });
    expect(moved.rounds!.programmes[0].yearly).toEqual(money.rounds!.programmes[0].yearly);
  });
});
