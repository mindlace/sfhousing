import { describe, expect, it } from 'vitest';
import { FRONT_TYPES } from '../fronts-config';
import type { House } from '../lib/fronts/houses';
import type { Reading } from '../lib/fronts/readings';
import type { FrontType } from '../lib/fronts/record';
import {
  barsMissed,
  guessNumbers,
  reportLines,
  reportOf,
  type FrontsReport
} from '../lib/fronts/report';

type Read = FrontType | 'OT';
const NONE = { no_side: 3, not_residential: 2, tower: 1 };

const chances = (p: Partial<Record<Read, number>>): Float64Array =>
  Float64Array.from([...FRONT_TYPES, 'OT'] as const, (t) => p[t] ?? 0);

/** A house built in 1910 on a lot of its own, read as `type` or not at all. */
function house(k: number, type: Read | null, o: Partial<House> = {}): House {
  const reading = type && ({ type, note: '', roof: 'cornice', floors: 3 } as Reading);
  return {
    bid: `b${k}`,
    lot: `lot ${k}`,
    year: 1910,
    streetRoofM: 9,
    reading,
    ...o
  } as House;
}

/**
 * The report of houses in runs, each given the likelihoods the model would with its block hidden.
 */
function report(runs: House[][], of: (h: House) => Partial<Record<Read, number>>): FrontsReport {
  const read = runs.flat().filter((h) => h.reading);
  const heldOut = new Map(read.map((h) => [h.bid, chances(of(h))]));
  // The second try found house 3, and a building with no record.
  const numbers = guessNumbers({ runs, heldOut });
  return reportOf({ houses: runs.flat(), numbers, second: new Set(['b3', 'shop']), none: NONE });
}

describe('reportOf', () => {
  it('counts the houses, the read and the guessed ones, and the buildings with none', () => {
    const got = report([[house(1, 'FCB'), house(2, null)], [house(3, null)]], () => ({ FCB: 1 }));
    expect(got).toMatchObject({ houses: 3, read: 1, guessed: 2, secondTry: 1, none: NONE });
  });

  it('holds the likeliest type against the type read, OT and Craftsman among them', () => {
    const craftsman = house(4, 'GB');
    craftsman.reading!.note = 'craftsman';
    const runs = [house(1, 'FCB'), house(2, 'MR'), house(3, 'OT'), craftsman].map((h) => [h]);
    // Right for the first, the OT and the Craftsman house; the year does not come into it.
    const guess: Partial<Record<Read, number>>[] = [
      { FCB: 0.6, MR: 0.4 },
      { FCB: 0.6, MR: 0.4 },
      { OT: 0.5, FCB: 0.3 },
      { CR: 0.5, GB: 0.4 }
    ];
    expect(report(runs, (h) => guess[Number(h.bid.slice(1)) - 1]).heldOutTypePct).toBe(75);
  });

  it('compares the mix the rules draw with the readings hidden, OT left out of both', () => {
    const runs = Array.from({ length: 4000 }, (_, k) => [
      house(k, k % 10 === 0 ? 'OT' : k % 2 ? 'FCB' : 'GB')
    ]);
    const got = report(runs, (h) => (h.reading!.type === 'OT' ? { DH: 1 } : { FCB: 0.6, GB: 0.4 }));
    // 2,000 of 3,600 were read as FCB.
    expect(got.mix.FCB.readPct).toBe(55.56);
    expect(Math.abs(got.mix.FCB.guessedPct - 60)).toBeLessThan(3);
    expect(got.mix.DH).toEqual({ readPct: 0, guessedPct: 0 });
    expect(got.worstMixPoints).toBeCloseTo(Math.abs(got.mix.FCB.guessedPct - 55.56), 2);
    expect(Object.keys(got.mix)).toEqual(FRONT_TYPES);
  });

  it('hides the readings of a run from each other, and runs the row and year rules', () => {
    // Every run is read half FCB and half MB. Seen, each house would keep its type.
    const runs = Array.from({ length: 500 }, (_, k) => [
      house(2 * k, 'FCB'),
      house(2 * k + 1, 'MB')
    ]);
    const { mix, worstMixPoints } = report(runs, () => ({ MB: 0.9, FCB: 0.1 }));
    expect(mix.MB).toEqual({ readPct: 50, guessedPct: 0 }); // not built in 1910
    expect(mix.FCB).toEqual({ readPct: 50, guessedPct: 100 });
    expect(worstMixPoints).toBe(50);
  });

  it('draws a run once for the houses read in it, the unread ones left out', () => {
    // The unread house has no held-out likelihoods, and is not asked for any.
    const runs = Array.from({ length: 1000 }, (_, k) => [
      house(3 * k, 'FCB'),
      house(3 * k + 1, null),
      house(3 * k + 2, 'GB')
    ]);
    const { mix } = report(runs, () => ({ FCB: 0.5, GB: 0.5 }));
    expect(mix.FCB.guessedPct + mix.GB.guessedPct).toBeCloseTo(100, 6);
    // One draw for each run of two: always a whole run.
    expect((mix.FCB.guessedPct * 10) % 1).toBeCloseTo(0, 6);
  });

  it('takes the numbers of a model fitted earlier as they are, and names its day', () => {
    const runs = [[house(1, 'FCB'), house(2, null)]];
    const fitted = report(runs, () => ({ FCB: 1 }));
    const { heldOutTypePct, mix, worstMixPoints } = fitted;
    const numbers = { heldOutTypePct, mix, worstMixPoints };
    const at = { houses: runs[0], numbers, second: new Set<string>(), none: NONE };
    expect(reportOf(at)).toEqual({ ...fitted, secondTry: 0 });
    expect(reportLines(reportOf(at), []).join()).not.toContain('model_fitted');
    const got = reportOf({ ...at, fittedOn: '2026-12-25' });
    expect(got).toMatchObject({ fittedOn: '2026-12-25', heldOutTypePct: 100 });
    expect(reportLines(got, [])).toContain('fronts.model_fitted 2026-12-25');
  });

  it('is whole with no readings', () => {
    const got = report([[house(1, null)]], () => ({}));
    expect(got).toMatchObject({ read: 0, heldOutTypePct: 0, worstMixPoints: 0 });
    expect(got.mix.AP).toEqual({ readPct: 0, guessedPct: 0 });
  });
});

describe('barsMissed', () => {
  const of = (heldOutTypePct: number, worstMixPoints: number) =>
    barsMissed({ heldOutTypePct, worstMixPoints } as FrontsReport);

  it('wants 55% of held-out types and every share within 5 points', () => {
    expect(of(55, 5)).toEqual([]);
    expect(of(54.99, 5)).toEqual([expect.stringMatching(/54\.99%.*55%/)]);
    expect(of(55, 5.01)).toEqual([expect.stringMatching(/5\.01 points.*5/)]);
    expect(of(0, 50)).toHaveLength(2);
  });
});
