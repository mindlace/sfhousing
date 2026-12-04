import { describe, expect, it } from 'vitest';
import { affordableBuilding } from '../affordable';
import { monthFirstDay } from '../months';
import { staticsOf } from '../statics';
import { benchInput } from '../test/cities.node';
import { holdSiteCall } from './city';
import { CALL, JULY, cityModel, cityWorld } from './test/city';
import { asOf } from './test/hand';
import { CITY_BOND, CITY_GR, RDAY, roundFinance } from './test/rounds';

// The site call on the 150k-lot bench city: the 255-site cap.

describe('holdSiteCall on the bench city', () => {
  it('a call that could buy more than 255 sites buys 255 and throws nothing', () => {
    const base = benchInput();
    // guard: the hand context's days are the bench city's
    expect(base.asOf).toBe(asOf);
    expect(monthFirstDay(base.asOf, CALL) <= JULY).toBe(true);
    const mini = cityModel();
    const model = cityModel({
      call: { minHomes: 1, maxHomes: 1_000_000, provenance: mini.call.provenance },
      gapPerHome: { dollars: 1, provenance: mini.gapPerHome.provenance }
    });
    const fin = roundFinance({
      arrivals: [
        { pool: CITY_GR, day: RDAY, dollars: 1e12 },
        { pool: CITY_BOND, day: RDAY, dollars: 1e12 }
      ]
    });
    const { ctx, bought } = cityWorld(fin, {
      base,
      statics: staticsOf(base),
      month: CALL,
      model
    });
    let admitted = 0;
    for (let lot = 0; lot < ctx.statics.parcelId.length && admitted <= 255; lot++) {
      // a lot that holds a home is not admitted (no lot row yet: none is demolished)
      if (ctx.frame.view.parcels.existingUnits[lot] > 0) continue;
      const b = affordableBuilding(ctx, lot);
      if (b && b.units >= 1 && b.units <= 1_000_000) admitted++;
    }
    expect(admitted).toBeGreaterThan(255); // guard
    expect(() => holdSiteCall(ctx)).not.toThrow();
    expect(bought.length).toBe(255);
  });
});
