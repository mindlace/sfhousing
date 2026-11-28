import { describe, expect, it } from 'vitest';
import { P } from '$lib/sim/world/rules/rng';
import type { Provenance } from '$lib/timelapse/types';
import { allowedCount, choiceCtxOf, choiceRow } from './choose';
import {
  bonusEnvelope,
  bonusRow,
  pickBonus,
  priceStepOf,
  roomPrototype,
  takesBonus,
  type BonusEnvelope
} from './bonus';
import { choiceModel, heightTime, opt, shippedPrices, table } from './test/model';
import type { BonusModel, Option } from './types';

const PROV: Provenance = { tier: 4, label: 'invented', sources: [], method: 'test' };
const ROOM = { A: 1 / 3, B: 1 / 3, C: 1 / 3, D: 1 / 3, E: 0.5 };
const prices = shippedPrices();

function model(share: number, upTo = [999999], shares = [share]): BonusModel {
  return {
    room: { market: ROOM, affordable: ROOM },
    storyRoom: { A: 0.4, B: 0.375, C: 0.384615, D: 0.333333, E: 0.5 },
    takeUp: { market: { upTo, share: shares }, affordable: { upTo, share: shares } },
    localProgramStacks: false,
    provenance: { room: PROV, storyRoom: PROV, takeUp: PROV, localProgramStacks: PROV }
  };
}

const t = table([
  { options: [opt('V', 'walkup', 5, 45), opt('III', 'midrise', 7, 70)], locationValue: 1e6 },
  { options: [opt('V', 'plex', 3, 13), opt('V', 'walkup', 6, 24)], locationValue: 1e6 },
  { options: [opt('V', 'walkup', 5, 45), opt('III', 'midrise', 7, 40)], locationValue: 1e6 }
]);

describe('bonusEnvelope', () => {
  it('base 45 as prototype A gives cap 60', () =>
    expect(bonusEnvelope(t, 0, 5, null, 2, ROOM, prices)).toEqual({
      stories: 7,
      cap: 60,
      base: 45
    }));
  it('base 13 as E gives cap 20', () =>
    expect(bonusEnvelope(t, 1, 4, null, 0, ROOM, prices)).toEqual({
      stories: 6,
      cap: 20,
      base: 13
    }));
  it('is null when the base does not exceed the existing homes', () =>
    expect(bonusEnvelope(t, 0, 5, null, 45, ROOM, prices)).toBeNull());
  it('is null on a lot whose limit is its physical maximum', () =>
    expect(bonusEnvelope(t, 0, 7, null, 2, ROOM, prices)).toBeNull());
  it('a cap of 30 on a lot whose largest in-limit option holds 45 gives base 30', () =>
    expect(bonusEnvelope(t, 0, 5, 30, 2, ROOM, prices)).toEqual({ stories: 7, cap: 40, base: 30 }));
  it('is null when no option above the limit gains after the envelope cap', () =>
    expect(bonusEnvelope(t, 2, 5, null, 40, ROOM, prices)).toBeNull());
  it('is null when the limit is below every option', () =>
    expect(bonusEnvelope(t, 0, 2, null, 0, ROOM, prices)).toBeNull());
});

describe('takesBonus', () => {
  it('0.2 against a share of 0.3 takes it, 0.3 does not', () => {
    expect(takesBonus(model(0.3), 'market', 45, 0.2)).toBe(true);
    expect(takesBonus(model(0.3), 'market', 45, 0.3)).toBe(false);
  });
  it('reads the band holding the base', () => {
    const m = model(0, [20, 999999], [0, 1]);
    expect(takesBonus(m, 'market', 20, 0.99)).toBe(false);
    expect(takesBonus(m, 'market', 21, 0.99)).toBe(true);
    expect(takesBonus(m, 'affordable', 5000000, 0.99)).toBe(true);
  });
});

describe('roomPrototype', () => {
  const C = prices.anchors.C.stories;
  const o = (type: Option['type'], stories: number, homes: number) => ({ type, stories, homes });
  it('maps type, homes and stories to a prototype', () => {
    expect(roomPrototype(o('V', 3, 24), prices)).toBe('E');
    expect(roomPrototype(o('V', 3, 25), prices)).toBe('A');
    expect(roomPrototype(o('III', 6, 80), prices)).toBe('B');
    expect(roomPrototype(o('I', C, 100), prices)).toBe('C');
    expect(roomPrototype(o('I', C + 1, 100), prices)).toBe('D');
  });
});

describe('bonusRow', () => {
  const ctx = choiceCtxOf(t, choiceModel(0.5), heightTime);
  const out = new Float32Array(200);

  it('equals choiceRow when the limit is below the first option', () => {
    const env: BonusEnvelope = { stories: 7, cap: 60, base: 45 };
    const mine = new Float32Array(2);
    const theirs = new Float32Array(2);
    expect(bonusRow(ctx, 0, 0, 1, env, 2, 'market', mine)).toBe(true);
    expect(choiceRow(ctx, 0, 0, 2, env.cap, 2, 'market', theirs)).toBe(true);
    expect([...mine]).toEqual([...theirs]);
  });

  it('is 0 in limit and 1 from the last gaining option', () => {
    const env = bonusEnvelope(t, 0, 5, null, 2, ROOM, prices)!;
    expect(bonusRow(ctx, 0, 0, 5, env, 2, 'market', out)).toBe(true);
    expect([...out.slice(0, 2)]).toEqual([0, 1]);
  });

  it('most-homes puts 1 from the first above-limit option with the most homes', () => {
    const tt = table([
      {
        options: [
          opt('V', 'walkup', 5, 45),
          opt('III', 'midrise', 6, 50),
          opt('III', 'midrise', 7, 50),
          opt('I', 'block', 8, 40)
        ],
        locationValue: 1e6
      }
    ]);
    const c = choiceCtxOf(tt, choiceModel(0.5), heightTime);
    const env: BonusEnvelope = { stories: 8, cap: 60, base: 45 };
    expect(bonusRow(c, 0, 0, 5, env, 2, 'most-homes', out)).toBe(true);
    expect([...out.slice(0, 4)]).toEqual([0, 1, 1, 1]);
  });

  it('is false with row 0 when nothing above the limit gains', () => {
    const env: BonusEnvelope = { stories: 7, cap: 40, base: 40 };
    out.fill(7);
    expect(bonusRow(ctx, 0, 2, 5, env, 40, 'market', out)).toBe(false);
    expect([...out.slice(0, 2)]).toEqual([0, 0]);
    expect(bonusRow(ctx, 0, 2, 5, env, 40, 'most-homes', out)).toBe(false);
  });

  it('gives a full row on a lot of 100 options', () => {
    const options = Array.from({ length: 100 }, (_, i) => opt('I', 'block', 5 + (i % 70), 20 + i));
    options.sort((a, b) => a.stories - b.stories);
    const tt = table([{ options, locationValue: 1e6 }]);
    const c = choiceCtxOf(tt, choiceModel(0.5), heightTime);
    const n = options.length;
    const env: BonusEnvelope = { stories: options[n - 1].stories, cap: 500, base: 50 };
    const limit = 20;
    const allowed = allowedCount(tt, 0, limit);
    const row = new Float32Array(n);
    expect(bonusRow(c, 0, 0, limit, env, 0, 'market', row)).toBe(true);
    expect(row[n - 1]).toBe(1);
    expect([...row.slice(0, allowed)].every((v) => v === 0)).toBe(true);
    for (let k = 1; k < n; k++) expect(row[k]).toBeGreaterThanOrEqual(row[k - 1]);
  });

  it('stays finite, non-decreasing and ends at 1 when in-limit options dwarf the others', () => {
    const tt = table([
      {
        options: [opt('I', 'tower', 20, 400), opt('I', 'tower', 21, 30), opt('I', 'tower', 22, 31)],
        locationValue: 1e9
      }
    ]);
    const c = choiceCtxOf(tt, choiceModel(0.01), heightTime);
    const env: BonusEnvelope = { stories: 22, cap: 40, base: 40 };
    const row = new Float32Array(3);
    expect(bonusRow(c, 0, 0, 20, env, 0, 'market', row)).toBe(true);
    expect([...row].every(Number.isFinite)).toBe(true);
    expect(row[0]).toBe(0);
    expect(row[1]).toBeLessThanOrEqual(row[2]);
    expect(row[2]).toBe(1);
  });
});

describe('pickBonus', () => {
  const ctx = choiceCtxOf(t, choiceModel(0.5), heightTime);
  const run = (uSize: number, uBonus: number) =>
    pickBonus(ctx, 0, 0, 5, null, 2, model(0.5), 'market', 'market', uSize, uBonus);

  it('is null when uBonus is at or above the share', () => {
    expect(run(0.5, 0.5)).toBeNull();
    expect(run(0.5, 0.9)).toBeNull();
  });
  it('picks an option above the limit within the envelope, deterministically', () => {
    const pick = run(0.5, 0.1)!;
    expect(pick.f).toBeGreaterThanOrEqual(allowedCount(t, 0, 5));
    expect(pick.stories).toBeGreaterThan(5);
    expect(pick.units).toBeLessThanOrEqual(pick.envelope.cap);
    expect(run(0.5, 0.1)!.f).toBe(pick.f);
  });
  it('is null when there is no envelope', () => {
    expect(pickBonus(ctx, 0, 0, 7, null, 2, model(1), 'market', 'market', 0.5, 0)).toBeNull();
  });
  it('priceStepOf reads the step the ctx resolves', () => {
    expect(priceStepOf(ctx, 0)).toBe(ctx.m.prices[0].value);
  });
});

describe('bonus seams', () => {
  it('P.BONUS is 13 and no other purpose', () => {
    expect(P.BONUS).toBe(13);
    expect(Object.values(P).filter((v) => v === 13)).toHaveLength(1);
  });
});
