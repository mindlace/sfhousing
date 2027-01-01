import { describe, expect, it } from 'vitest';
import { rollAt } from './extract';
import type { RollRun } from './form';
import { runsOf, type LotYears, type RollRow } from './roll-runs';

const unit = (over: Partial<RollRow> = {}): RollRow => ({
  floor: 1000,
  built: 1990,
  stories: 3,
  homes: 1,
  useCode: 'Z',
  ...over
});

/** The runs of a lot whose parcels in each year are those given, by id or by their place. */
function runs(years: Record<number, RollRow[] | Record<string, RollRow>>): RollRun[] {
  const lot: LotYears = new Map(
    Object.entries(years).map(([year, rows]) => [Number(year), new Map(Object.entries(rows))])
  );
  return runsOf('3708096', lot);
}
const spans = (r: RollRun[]) => r.map((x) => [x.first, x.last, x.floor]);

describe('the runs of a lot on the roll', () => {
  it('sums the units of a condominium onto the land lot', () => {
    expect(runs({ 2010: [unit(), unit(), unit({ stories: 4, useCode: 'O' })] })).toEqual([
      {
        lot: '3708096',
        first: 2010,
        last: 2010,
        floor: 3000,
        built: 1990,
        builtFirst: 1990,
        stories: 4,
        homes: 3,
        parcels: 3,
        useCodes: { Z: 2000, O: 1000 }
      }
    ]);
  });

  it('keeps one run for years that are the same, and a new run when the floor changes', () => {
    const grown = [unit({ floor: 1500 })];
    expect(spans(runs({ 2010: [unit()], 2011: [unit()], 2012: grown, 2013: grown }))).toEqual([
      [2010, 2011, 1000],
      [2012, 2013, 1500]
    ]);
  });

  it('starts a new run when a floor goes to another use', () => {
    const r = runs({ 2010: [unit()], 2011: [unit({ useCode: 'O' })] });
    expect(r.map((x) => x.useCodes)).toEqual([{ Z: 1000 }, { O: 1000 }]);
  });

  it('marks a year with fewer parcels than the years on both sides as the same run', () => {
    const all = [unit(), unit(), unit(), unit()];
    expect(spans(runs({ 2010: all, 2011: all.slice(2), 2012: all }))).toEqual([[2010, 2012, 4000]]);
    expect(spans(runs({ 2010: all, 2011: all.slice(2) }))).toHaveLength(2);
  });

  it('does not take the empty year between an old building and a new one for a short list', () => {
    const old = [unit({ built: 1920 }), unit({ built: 1920 })];
    const bare = [unit({ floor: 0, built: 0 })];
    const now = [unit({ built: 2012 }), unit({ built: 2012 }), unit({ built: 2012 })];
    expect(spans(runs({ 2010: old, 2011: bare, 2012: now }))).toEqual([
      [2010, 2010, 2000],
      [2011, 2011, 0],
      [2012, 2012, 3000]
    ]);
  });

  it('leaves out the old parcel in the year its units are first on the roll', () => {
    const old = { land: unit({ floor: 7300, homes: 2 }) };
    const units = { a: unit({ floor: 3650 }), b: unit({ floor: 3650 }) };
    const r = runs({ 2010: old, 2011: { ...old, ...units }, 2012: units });
    expect(r.map((x) => [x.first, x.last, x.floor, x.parcels])).toEqual([
      [2010, 2010, 7300, 1],
      [2011, 2012, 7300, 2]
    ]);
  });

  it('leaves out the units of a split while they list less floor than the old parcel', () => {
    const old = { land: unit({ floor: 60_600 }) };
    const some = { a: unit({ floor: 9768 }), b: unit({ floor: 0 }) };
    const units = { a: unit({ floor: 9768 }), b: unit({ floor: 30_373 }) };
    expect(spans(runs({ 2010: old, 2011: { ...old, ...some }, 2012: units }))).toEqual([
      [2010, 2011, 60_600],
      [2012, 2012, 40_141]
    ]);
    const bare = { a: unit({ floor: 0, built: 0 }), b: unit({ floor: 0, built: 0 }) };
    expect(spans(runs({ 2010: old, 2011: { ...old, ...bare }, 2012: units }))).toEqual([
      [2010, 2011, 60_600],
      [2012, 2012, 40_141]
    ]);
  });

  it('keeps a parcel with no floor that goes with none new in its place', () => {
    const stays = { house: unit() };
    const r = runs({
      2010: { ...stays, yard: unit({ floor: 0 }) },
      2011: { ...stays, yard: unit({ floor: 0 }) },
      2012: stays
    });
    expect(r.map((x) => [x.first, x.last, x.parcels])).toEqual([
      [2010, 2011, 2],
      [2012, 2012, 1]
    ]);
  });

  it('keeps an old building that stays beside the units of a new one', () => {
    const old = { old: unit({ floor: 5000, built: 1920 }) };
    const both = { ...old, a: unit({ built: 2011 }), b: unit({ built: 2011 }) };
    expect(spans(runs({ 2010: old, 2011: both, 2012: both }))).toEqual([
      [2010, 2010, 5000],
      [2011, 2012, 7000]
    ]);
  });

  it('joins a year with the floor left blank to the run before it', () => {
    const blank = [unit({ floor: 0 })];
    expect(spans(runs({ 2010: [unit()], 2011: blank, 2012: [unit()] }))).toEqual([
      [2010, 2012, 1000]
    ]);
    const other = [unit({ built: 2012 })];
    expect(spans(runs({ 2010: [unit()], 2011: blank, 2012: other }))).toHaveLength(3);
    expect(spans(runs({ 2010: [unit()], 2011: blank, 2012: blank, 2013: [unit()] }))).toHaveLength(
      3
    );
  });

  it('takes the year built from parcels with floor area only', () => {
    const [r] = runs({
      2010: [unit({ built: 1920 }), unit({ built: 1950 }), unit({ floor: 0, built: 2009 })]
    });
    expect([r.builtFirst, r.built]).toEqual([1920, 1950]);
  });

  it('gives the run of a year, and none for a year the roll does not list', () => {
    const r = runs({ 2010: [unit()], 2012: [unit({ floor: 2000 })] });
    expect(rollAt(r, 2010)?.floor).toBe(1000);
    expect(rollAt(r, 2011)).toBeNull();
    expect(rollAt(r, 2012)?.floor).toBe(2000);
    expect(rollAt(r, 2013)).toBeNull();
  });

  it('gives the run on both sides for a year the roll leaves out between two that are the same', () => {
    const r = runs({ 2010: [unit()], 2012: [unit()] });
    expect(spans(r)).toEqual([[2010, 2012, 1000]]);
    expect(rollAt(r, 2011)?.floor).toBe(1000);
  });
});
