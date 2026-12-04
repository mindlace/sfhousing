import { describe, expect, it } from 'vitest';
import { affordableBuilding } from '../affordable';
import { monthFirstDay } from '../months';
import { staticsOf } from '../statics';
import { benchInput } from '../test/cities.node';
import { callHomes, fundedPerYear } from '../rules/city';
import type { StepCtx } from '../types';
import { holdSiteCall } from './city';
import { CALL, JULY, cityModel, cityWorld } from './test/city';
import { asOf } from './test/hand';
import { CITY_BOND, CITY_GR, RDAY, roundFinance } from './test/rounds';

// The site call on the 150k-lot bench city: no cap of sites a call, 255 draws a site.

describe('holdSiteCall on the bench city', () => {
  const base = benchInput();
  const mini = cityModel();
  const fin = roundFinance({
    arrivals: [
      { pool: CITY_GR, day: RDAY, dollars: 1e12 },
      { pool: CITY_BOND, day: RDAY, dollars: 1e12 }
    ]
  });
  /** A call of 1 to 1,000,000 homes at `gap` dollars a home, drawing its sizes from `homes`. */
  const modelOf = (gap: number, homes?: number[]) =>
    cityModel({
      call: { minHomes: 1, maxHomes: 1_000_000, homes, provenance: mini.call.provenance },
      gapPerHome: { dollars: gap, provenance: mini.gapPerHome.provenance }
    });
  /** The lots that hold no home whose affordable building is of 1 to 1,000,000 homes. */
  function admitted(ctx: StepCtx): number {
    let n = 0;
    for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
      // a lot that holds a home is not admitted (no lot row yet: none is demolished)
      if (ctx.frame.view.parcels.existingUnits[lot] > 0) continue;
      const b = affordableBuilding(ctx, lot);
      if (b && b.units >= 1 && b.units <= 1_000_000) n++;
    }
    return n;
  }

  it('a call whose need is beyond 255 sites buys every admitted lot and throws nothing', () => {
    // guard: the hand context's days are the bench city's
    expect(base.asOf).toBe(asOf);
    expect(monthFirstDay(base.asOf, CALL) <= JULY).toBe(true);
    const { ctx, bought } = cityWorld(fin, {
      base,
      statics: staticsOf(base),
      month: CALL,
      model: modelOf(1)
    });
    const lots = admitted(ctx);
    expect(lots).toBeGreaterThan(255); // guard
    expect(() => holdSiteCall(ctx)).not.toThrow();
    expect(bought.length).toBe(lots);
  });

  it('with call.homes a call buys past 255 sites, each with its own draws, until its need', () => {
    const years = mini.yearsToConstruction.years;
    // the gap per home at which the call needs 60,000 homes
    const gap = (fundedPerYear(fin, JULY, 1, years) * years) / 60_000;
    const model = modelOf(gap, [10, 50, 100, 200]);
    const { ctx, bought } = cityWorld(fin, {
      base,
      statics: staticsOf(base),
      month: CALL,
      model
    });
    const need = callHomes(0, fundedPerYear(fin, JULY, gap, years), years);
    expect(need).toBe(60_000); // guard
    expect(() => holdSiteCall(ctx)).not.toThrow();
    const homes = bought.reduce((s, b) => s + b.start.units, 0);
    expect(bought.length).toBeGreaterThan(255);
    expect(homes).toBeGreaterThanOrEqual(need);
    expect(homes - bought.at(-1)!.start.units).toBeLessThan(need);
  });
});
