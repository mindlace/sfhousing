import { describe, expect, it } from 'vitest';
import { choiceCtxOf, choiceFeatures } from './choose';
import { choiceModel, heightTime, opt, table } from './test/model';

// One lot with 3 homes: k0 (2 homes) gains nothing, k1 (10) and k2 (20) gain.
const options = [opt('V', 'walkup', 3, 2), opt('V', 'walkup', 4, 10), opt('III', 'podium', 6, 20)];

function ctxAt(locationValue: number) {
  return choiceCtxOf(table([{ options, locationValue }]), choiceModel(0.1), heightTime);
}

const ctx = ctxAt(1.5);
const price = ctx.step(0).price;
const ratio = (j: number) => (price[3 * j] + price[3 * j + 2]) / price[3 * j + 1];

describe('valueOverCost', () => {
  it('is location value over the least (cost + carry) ÷ value among allowed gaining options', () => {
    const best = Math.min(ratio(1), ratio(2)); // k0 left out though it may be cheaper
    expect(choiceFeatures(ctx, 0, 0, 3, null, 3, 1).valueOverCost).toBeCloseTo(
      ctx.t.locationValue[0] / best,
      12
    );
  });
  it('reads only the allowed prefix', () => {
    expect(choiceFeatures(ctx, 0, 0, 2, null, 3, 1).valueOverCost).toBeCloseTo(
      ctx.t.locationValue[0] / ratio(1),
      12
    );
  });
  it('is 0 with no gaining option', () => {
    expect(choiceFeatures(ctx, 0, 0, 3, 3, 3, 1).valueOverCost).toBe(0); // cap at existing
    expect(choiceFeatures(ctx, 0, 0, 1, null, 3, 1).valueOverCost).toBe(0);
  });
  it('has no floor at break-even', () => {
    const best = Math.min(ratio(1), ratio(2));
    const half = ctxAt(best / 2);
    const v = choiceFeatures(half, 0, 0, 3, null, 3, 1).valueOverCost;
    expect(v).toBeCloseTo(0.5, 6);
  });
});
