// The panel at each year's prices (start-response plan, Task 3).
import { describe, expect, it } from 'vitest';
import { choiceCtxOf, choiceFeatures } from '../../../src/lib/sim/choice/choose';
import {
  choiceModel,
  heightTime,
  opt,
  shippedPrices,
  table
} from '../../../src/lib/sim/choice/test/model';
import type { PriceStep } from '../../../src/lib/sim/choice/types';
import { eraPrices } from '../../lib/fzp-cal/era-market';
import { INITIAL_EDGES } from '../../lib/fzp-cal/initiation';
import {
  aggregatePanel,
  PANEL_FEATURES,
  withChoiceFeatures,
  yearPricesContext,
  type PanelSource,
  type PanelYearRow
} from '../../lib/fzp-cal/panel';
import { binIndex } from '../../../src/lib/timelapse/model';
import { synthStartPanel } from './start-response-synth';

const SHIP_YEAR = 2025;

function setup(years: [number, number], lagYears: 0 | 1 | 2 = 2) {
  const s = synthStartPanel({ lots: 12, years, lagYears, seed: 7 });
  const span: number[] = [];
  for (let y = years[0] - lagYears; y <= years[1]; y++) span.push(y);
  const yp = yearPricesContext(
    s.panelOptions,
    s.choice,
    s.heightTime,
    s.pricesOfYear,
    SHIP_YEAR,
    span
  );
  return { ...s, ...yp };
}

describe('yearPricesContext', () => {
  it("a roll year's features at lag 12 equal the same row's at lag 0 one year earlier", async () => {
    const { panel, ctx, stepOfYear } = setup([2008, 2016]);
    const at = (lag: number) => withChoiceFeatures(panel, ctx, (y) => stepOfYear(y - lag / 12));
    const a = await at(12).read(2015);
    const b = await at(0).read(2014);
    const c = await at(0).read(2015);
    for (const f of ['valueOverCost', 'potentialRatio', 'storiesGap'] as const) {
      expect(a.map((r) => r.features[f])).toEqual(b.map((r) => r.features[f]));
    }
    // neighbouring years differ, so the equality above is not a constant
    expect(a.map((r) => r.features.valueOverCost)).not.toEqual(
      c.map((r) => r.features.valueOverCost)
    );
  });

  it("a year before the index holds the first year's prices", async () => {
    const { panel, ctx, stepOfYear, pricesOfYear } = setup([2005, 2010], 0);
    expect(pricesOfYear(2004)).toEqual(pricesOfYear(2005));
    const lag24 = withChoiceFeatures(panel, ctx, (y) => stepOfYear(y - 2));
    const lag0 = withChoiceFeatures(panel, ctx, (y) => stepOfYear(y));
    const a = await lag24.read(2006);
    const b = await lag0.read(2005);
    expect(a.map((r) => r.features.valueOverCost)).toEqual(b.map((r) => r.features.valueOverCost));
    expect(stepOfYear(2002)).toBe(stepOfYear(2003));
  });

  it("a roll year after the index's last year holds the last year's prices", () => {
    const { pricesOfYear, stepOfYear } = setup([2008, 2016]);
    expect(pricesOfYear(2027)).toEqual(pricesOfYear(2016));
    expect(stepOfYear(2020)).toBe(stepOfYear(2016));
  });

  it('puts the shipped year at step 0 and the years from step 1', () => {
    const { ctx, stepOfYear, pricesOfYear } = setup([2008, 2010], 0);
    expect(ctx.m.prices.map((p) => p.from)).toEqual([0, 1, 2, 3]);
    expect(ctx.m.prices[0].value).toEqual(pricesOfYear(SHIP_YEAR));
    expect(stepOfYear(2008)).toBe(1);
    expect(stepOfYear(2010)).toBe(3);
    expect(ctx.ht.steps).toHaveLength(1);
  });

  it('writes no index value into the choice model it was given', () => {
    const s = synthStartPanel({ lots: 4, years: [2008, 2010], lagYears: 0, seed: 1 });
    yearPricesContext(s.panelOptions, s.choice, s.heightTime, s.pricesOfYear, SHIP_YEAR, [2008]);
    expect(s.choice.prices).toHaveLength(1);
    expect(s.heightTime.steps).toHaveLength(1);
  });

  it('the feature through the fit: 1.25 times break-even lands in the bin holding 1.25', async () => {
    const baseYear = 2018;
    const dearYear = 2019;
    const options = [opt('V', 'walkup', 4, 16), opt('III', 'midrise', 7, 35)];
    const pricesOfYear = (y: number): PriceStep =>
      eraPrices(shippedPrices(), { value: 1, cost: y === dearYear ? 1.2 : 1 });
    const model = choiceModel(0.5);
    const unit = table([{ options, locationValue: 1 }]);
    const unitCtx = choiceCtxOf(unit, model, heightTime);
    const perUnit = choiceFeatures(unitCtx, 0, 0, 2, null, 2, 1).valueOverCost;
    const locationValue = (1.25 / perUnit) * (1 + 1e-6);
    const t = table([{ options, locationValue }]);
    const { ctx, stepOfYear } = yearPricesContext(t, model, heightTime, pricesOfYear, baseYear, [
      baseYear,
      dearYear
    ]);
    const row = {
      mapblklot: 'A',
      hostableBase: true,
      imputed: 0,
      features: Object.fromEntries(PANEL_FEATURES.map((f) => [f, 1])) as PanelYearRow['features'],
      choice: { optionRow: 0, baseStories: 12, baseCap: null, existingUnits: 2, existingStories: 1 }
    };
    const src: PanelSource = {
      years: [baseYear, dearYear],
      read: async () => [{ ...row, features: { ...row.features, choiceMargin: NaN } }]
    };
    const filled = withChoiceFeatures(src, ctx, stepOfYear);
    const res = await aggregatePanel(
      filled,
      { timeline: new Map(), eventsCovered: 0, placed: new Map() },
      INITIAL_EDGES
    );
    const at = PANEL_FEATURES.indexOf('valueOverCost');
    const binOfYear = (y: number): number => {
      const cell = [...res.cells.entries()].find(([k]) => k.startsWith(`${y}|`))![1];
      return cell.bins[at];
    };
    expect(binOfYear(baseYear)).toBe(binIndex(INITIAL_EDGES.valueOverCost, 1.25));
    expect(binOfYear(baseYear)).toBe(7);
    expect(binOfYear(dearYear)).toBeLessThan(7);
  });
});
