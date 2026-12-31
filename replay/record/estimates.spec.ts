import { describe, expect, it } from 'vitest';
import { garageEstimate, homesEstimate } from './estimates';

/** 21 values around `middle`, a hundredth of it apart. */
const around = (middle: number): number[] =>
  Array.from({ length: 21 }, (_, i) => middle * (1 + (i - 10) / 100));

const buildings = (homes: number, perHome: number) =>
  around(perHome).map((each) => ({ homes, housing: each * homes }));
const garages = (homes: number, squareFeet: number) =>
  around(squareFeet).map((each) => ({ homes, squareFeet: each }));

describe('the estimate of homes', () => {
  const estimate = homesEstimate([
    ...[1, 2, 7, 30, 80, 300].flatMap((homes, i) => buildings(homes, 2000 - 200 * i))
  ]);

  it('estimates 10 homes at ten times the middle of its group, marked', () => {
    expect(estimate(10)).toEqual({
      squareFeet: 16_000,
      low: 14_720,
      high: 17_280,
      mark: 'estimated',
      source: 'roll-change',
      from: ['estimate:homes']
    });
  });

  it('groups homes at 1, 2 to 4, 5 to 19, 20 to 49, 50 to 99, and 100 and more', () => {
    const perHome = (homes: number) => estimate(homes).squareFeet / homes;
    expect([1, 2, 4, 5, 19, 20, 49, 50, 99, 100, 900].map(perHome)).toEqual([
      2000, 1800, 1800, 1600, 1600, 1400, 1400, 1200, 1200, 1000, 1000
    ]);
  });

  it('throws where under 15 of a group have a size, and only for that group', () => {
    const few = homesEstimate([...buildings(1, 2000), ...buildings(3, 1500).slice(0, 14)]);
    expect(few(1).squareFeet).toBe(2000);
    expect(() => few(2)).toThrow('a building of 2: 14 of about as many homes have a size');
  });

  it('keeps a low under it and a high over it where all are of one size', () => {
    const same = homesEstimate(Array.from({ length: 15 }, () => ({ homes: 1, housing: 900 })));
    expect(same(1)).toMatchObject({ squareFeet: 900, low: 899, high: 901 });
  });
});

describe('the estimate of a garage', () => {
  const estimate = garageEstimate([...garages(0, 500), ...garages(2, 1200), ...garages(5, 2000)]);

  it('estimates a garage by the job and not by the home', () => {
    expect(estimate(0)).toEqual({
      squareFeet: 500,
      low: 460,
      high: 540,
      mark: 'estimated',
      source: 'roll-change',
      from: ['estimate:garage']
    });
    expect([1, 2, 3, 40].map((homes) => estimate(homes).squareFeet)).toEqual([
      500, 1200, 2000, 2000
    ]);
  });

  it('throws where under 15 of a group have a size', () => {
    expect(() => garageEstimate(garages(0, 500))(2)).toThrow('a garage made into homes of 2');
  });
});
