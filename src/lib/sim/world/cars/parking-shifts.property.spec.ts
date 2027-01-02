// Parking shifts laid over the bench city by hand: the skip shortcut holds under large shifts, and a
// run that reads every frame keeps state per zone. Apart from parking.property.spec.ts so that the two
// run side by side: each replans 150,000 lots many times.
import { describe, expect, it } from 'vitest';
import { PROTOTYPES } from '$lib/sim/finance';
import { seedHash } from '$lib/sim/world/rules/rng';
import { planDueWith } from '../due';
import { initDraw, ordinaryStart, skipBound, skipMemoSize } from '../rates';
import { benchInput } from '../test/cities.node';
import { Recorder, runWorld } from '../test/run';
import { expectEqual } from '../test/same.node';
import { carColumnsOf } from './columns';
import { SPACES_STEP, parkingRetained, parkingTimeline, type ParkingCosts } from './parking';
import { COSTS, carsOf, cityOf } from './test/parking-city';

const MONTHS = 480;

describe('the skip shortcut under large positive shifts (bench city)', () => {
  const input = benchInput();
  const c = cityOf('bench-skip', input, { zones: 60 });
  const big: ParkingCosts = { surface: 200_000, podium: 300_000, belowGrade: 400_000 };
  const { data, model } = carsOf(input, { zones: 60 }, big);
  // Every zone needs a whole space less from month 14, two from month 50: shifts of about +1 to +2.
  const cols = carColumnsOf(data, model);
  const Z = data.zones.length;
  cols.shiftN = 2 * Z;
  cols.shiftZone = Int32Array.from({ length: 2 * Z }, (_, i) => i % Z);
  cols.shiftMonth = Int32Array.from({ length: 2 * Z }, (_, i) => (i < Z ? 14 : 50));
  cols.shiftSpaces = Float64Array.from({ length: 2 * Z }, (_, i) =>
    i < Z ? -100 * SPACES_STEP : -200 * SPACES_STEP
  );
  const t = parkingTimeline(c.timeline, cols, data, model, c.statics);
  const THROUGH = 240;

  it('the shifts are large and positive', () => {
    const pk = t.frameAt(50).parking!;
    let max = 0;
    for (let lot = 0; lot < c.statics.parcelId.length; lot++) {
      const v = pk.shift(lot);
      expect(v).toBeGreaterThanOrEqual(0);
      max = Math.max(max, v);
    }
    expect(max).toBeGreaterThan(1);
    expect(t.changes()).toEqual([14, 50, 121]);
  });

  it('no lot above its bound starts by `through`', () => {
    const sh = seedHash(3);
    let wrong = 0;
    let skipped = 0;
    for (const month of [1, 14, 49, 50, 121, 200]) {
      const bound = skipBound(c.statics, t, month, THROUGH);
      for (let lot = 0; lot < c.statics.parcelId.length; lot++) {
        if (!(initDraw(c.statics, sh, lot, 0) > bound[lot])) continue;
        skipped++;
        const s = ordinaryStart(c.statics, t, month, sh, lot, c.statics.asOf, 0);
        if (s !== null && s.month <= THROUGH) wrong++;
      }
    }
    expect(skipped).toBeGreaterThan(0);
    expect(wrong).toBe(0);
  }, 300_000);

  it('the carried run (whole-city replan with the bound) equals plans without the shortcut', () => {
    for (const seed of [1, 3]) {
      const a = new Recorder();
      runWorld(c.statics, t, seed, THROUGH, a);
      const b = new Recorder();
      runWorld(c.statics, t, seed, THROUGH, b, {
        plan: (w, s, tl, sd, th) => planDueWith(w, s, tl, sd, th, { skip: false }),
        rebuildEvery: 12
      });
      expect(a.events.length).toBeGreaterThan(0);
      expectEqual(b.events, a.events, `seed ${seed}`);
    }
  }, 300_000);
});

describe('retained parking state is per zone (bench city, 40 refreshes)', () => {
  it('holds O(zones x refreshes) numbers after a 480-month run reads every frame', () => {
    const input = benchInput();
    const c = cityOf('bench-retained', input, { zones: 60 });
    const { data, model } = carsOf(input, { zones: 60 }, COSTS);
    const Z = data.zones.length;
    const N = c.statics.parcelId.length;
    // The worst case: every zone moves at each of 40 refreshes (months 14, 26, ..., 482).
    const R = 40;
    const cols = carColumnsOf(data, model);
    cols.shiftN = R * Z;
    cols.shiftZone = Int32Array.from({ length: R * Z }, (_, i) => i % Z);
    cols.shiftMonth = Int32Array.from({ length: R * Z }, (_, i) => 14 + 12 * Math.floor(i / Z));
    cols.shiftSpaces = Float64Array.from(
      { length: R * Z },
      (_, i) => (((i * 7) % 11) - 5 - Math.floor(i / Z)) * SPACES_STEP
    );
    const t = parkingTimeline(c.timeline, cols, data, model, c.statics);
    const rec = new Recorder();
    runWorld(c.statics, t, 2, MONTHS, rec, { rebuildEvery: 60 });
    expect(rec.events.length).toBeGreaterThan(0);
    const got = parkingRetained(t)!;
    expect(got.states).toBe(R);
    // Per state: the zones' steps, the zones changed, and one zones x prototypes table per slope
    // read (both base frames have one slope). No per-lot array per refresh.
    expect(N).toBeGreaterThan(Z * 7);
    expect(got.numbers).toBeLessThanOrEqual(R * Z * (2 + PROTOTYPES.length));
    for (let k = 14; k <= MONTHS; k += 12) {
      for (const v of Object.values(t.frameAt(k).parking!)) expect(typeof v).toBe('function');
    }
    // A funded world asks `skipBound` at every change: it keeps the latest bounds only.
    for (const m of t.changes()) if (m <= MONTHS) skipBound(c.statics, t, m, MONTHS);
    expect(t.changes().length).toBeGreaterThan(R);
    expect(skipMemoSize(t, c.statics)).toBeLessThanOrEqual(2);
  }, 300_000);
});
