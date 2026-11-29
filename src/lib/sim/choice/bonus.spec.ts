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
import type { PrototypeId } from '../finance/prototypes';
import type { BonusModel, Option } from './types';

const PROV: Provenance = { tier: 4, label: 'invented', sources: [], method: 'test' };
const ROOM = { A: 1 / 3, B: 1 / 3, C: 1 / 3, D: 1 / 3, E: 0.5 };
/** A story room wide enough that every lot's envelope reaches its last option's stories. */
const WIDE = { A: 1, B: 1, C: 1, D: 1, E: 1 };
const THIRD = { A: 1 / 3, B: 1 / 3, C: 1 / 3, D: 1 / 3, E: 1 / 3 };
/** The story room bonus-fit gives its hand-built models. */
const FIT = { A: 0.4, B: 0.375, C: 0.384615, D: 0.333333, E: 0.5 };
const prices = shippedPrices();

function model(
  share: number,
  upTo = [999999],
  shares = [share],
  storyRoom: Record<PrototypeId, number> = FIT
): BonusModel {
  return {
    room: { market: ROOM, affordable: ROOM },
    storyRoom,
    takeUp: { market: { upTo, share: shares }, affordable: { upTo, share: shares } },
    localProgramStacks: false,
    nearTransit: null,
    provenance: {
      room: PROV,
      storyRoom: PROV,
      takeUp: PROV,
      localProgramStacks: PROV,
      nearTransit: PROV
    }
  };
}

const t = table([
  { options: [opt('V', 'walkup', 5, 45), opt('III', 'midrise', 7, 70)], locationValue: 1e6 },
  { options: [opt('V', 'plex', 3, 13), opt('V', 'walkup', 6, 24)], locationValue: 1e6 },
  { options: [opt('V', 'walkup', 5, 45), opt('III', 'midrise', 7, 40)], locationValue: 1e6 },
  {
    options: [
      opt('V', 'walkup', 5, 45),
      opt('III', 'midrise', 6, 55),
      opt('III', 'midrise', 7, 65),
      opt('I', 'block', 9, 90),
      opt('I', 'block', 12, 120)
    ],
    locationValue: 1e6
  }
]);
/** Lot 3: the tall lot, options at 5, 6, 7, 9 and 12 stories. */
const TALL = 3;

const near = table([
  // lot 0: limit 4, base 40 homes of Type V prices as A; options at 4, 6, 7 and 9 stories
  {
    options: [
      opt('V', 'walkup', 4, 40),
      opt('III', 'midrise', 6, 66),
      opt('III', 'midrise', 7, 80),
      opt('I', 'block', 9, 110)
    ],
    locationValue: 1e6
  },
  // lot 1: limit 24, base 300 homes of Type I above the C anchor's 13 stories prices as D
  {
    options: [
      opt('I', 'tower', 24, 300),
      opt('I', 'tower', 28, 350),
      opt('I', 'tower', 32, 420),
      opt('I', 'tower', 36, 480)
    ],
    locationValue: 1e6
  },
  // lot 2: physical maximum 5
  { options: [opt('V', 'walkup', 4, 40), opt('V', 'walkup', 5, 50)], locationValue: 1e6 },
  // lot 3: limit 4, base 40; its one option above the limit holds 30, no more than 35 existing
  { options: [opt('V', 'walkup', 4, 40), opt('V', 'walkup', 5, 30)], locationValue: 1e6 },
  // lot 4: limit 4, base 40; its one option above the limit within 7 stories holds 35
  { options: [opt('V', 'walkup', 4, 40), opt('III', 'midrise', 6, 35)], locationValue: 1e6 },
  // lot 5: lot 4 with a 7-story option of 60 homes besides
  {
    options: [
      opt('V', 'walkup', 4, 40),
      opt('III', 'midrise', 6, 35),
      opt('III', 'midrise', 7, 60)
    ],
    locationValue: 1e6
  },
  // lot 6: limit 4, in-limit options of 30 and 40 homes; above it 35 at 5 stories, 50 at 6
  {
    options: [
      opt('V', 'walkup', 3, 30),
      opt('V', 'walkup', 4, 40),
      opt('III', 'midrise', 5, 35),
      opt('III', 'midrise', 6, 50)
    ],
    locationValue: 1e6
  }
]);
const nearCtx = choiceCtxOf(near, choiceModel(0.5), heightTime);

describe('bonusEnvelope: near transit', () => {
  it('a 4-story A lot given 3 added stories has stories 7 and no cap below its 7-story option', () => {
    expect(bonusEnvelope(near, 0, 4, null, 0, ROOM, FIT, prices, null)).toEqual({
      stories: 6,
      cap: 53,
      base: 40
    });
    expect(bonusEnvelope(near, 0, 4, null, 0, ROOM, FIT, prices, 3)).toEqual({
      stories: 7,
      cap: 80,
      base: 40
    });
  });
  it("a 24-story D lot has stories 32, the Controller's story room being larger, and no cap below 420", () =>
    expect(bonusEnvelope(near, 1, 24, null, 0, ROOM, FIT, prices, 3)).toEqual({
      stories: 32,
      cap: 420,
      base: 300
    }));
  it('a lot with physical maximum 5 and limit 4 has stories 5', () =>
    expect(bonusEnvelope(near, 2, 4, null, 0, ROOM, FIT, prices, 3)!.stories).toBe(5));
  it('takes the ordinary cap when the tallest near-transit option holds fewer homes', () => {
    // base 40 as A: round(40 × 4/3) = 53; the 5-story option holds 50
    expect(bonusEnvelope(near, 2, 4, null, 0, ROOM, FIT, prices, null)!.cap).toBe(53);
    expect(bonusEnvelope(near, 2, 4, null, 0, ROOM, FIT, prices, 3)).toEqual({
      stories: 5,
      cap: 53,
      base: 40
    });
  });
  it('is null when no option above the limit within the near-transit stories holds more than the existing homes', () => {
    expect(bonusEnvelope(near, 3, 4, null, 35, ROOM, FIT, prices, 3)).toBeNull();
    expect(bonusEnvelope(near, 3, 4, null, 20, ROOM, FIT, prices, 3)).not.toBeNull();
  });
  it('is null when the base does not exceed the existing homes', () =>
    expect(bonusEnvelope(near, 2, 4, null, 50, ROOM, FIT, prices, 3)).toBeNull());
});

it('pickBonus with added stories picks within the near-transit envelope', () =>
  expect(
    pickBonus(nearCtx, 0, 0, 4, null, 0, model(1), 'affordable', 'most-homes', 0.5, 0, 3, 0)
  ).toMatchObject({
    units: 80,
    stories: 7,
    envelope: { stories: 7, cap: 80, base: 40 }
  }));

describe('pickBonus near transit: only for more homes', () => {
  // A spread wide enough that every gaining option above the limit has weight in the market row
  // (lot 5's: [0, 0.39, 1]). The in-limit draw's size on lots 4 and 5 is option 0 (40 homes),
  // their only in-limit option.
  const wideCtx = choiceCtxOf(near, choiceModel(1e6), heightTime);
  const nearPick = (lot: number, uSize: number, added: number | null) =>
    pickBonus(wideCtx, 0, lot, 4, null, 0, model(1), 'affordable', 'market', uSize, 0, added, 0);
  it('is null when the options above the limit hold fewer homes than the in-limit size', () => {
    for (const u of [0, 0.2, 0.5, 0.999]) expect(nearPick(4, u, 3)).toBeNull();
  });
  it('picks the option holding more homes than the in-limit size', () => {
    for (const u of [0, 0.2, 0.5, 0.999])
      expect(nearPick(5, u, 3)).toMatchObject({
        f: 2,
        units: 60,
        stories: 7,
        envelope: { stories: 7, cap: 60, base: 40 }
      });
  });
  it('holds the ordinary pick to the same floor', () => {
    // Lot 4's ordinary envelope (6 stories) holds only the 35-home option above the limit, fewer
    // than the 40 within it; lot 5's likewise.
    for (const u of [0, 0.2, 0.5, 0.999]) {
      expect(nearPick(4, u, null)).toBeNull();
      expect(nearPick(5, u, null)).toBeNull();
    }
  });
});

describe("pickBonus: the pick's floor", () => {
  const wideCtx = choiceCtxOf(near, choiceModel(1e6), heightTime);
  const ordinary = (lot: number, uSize: number, within: number) =>
    pickBonus(wideCtx, 0, lot, 4, null, 0, model(1), 'market', 'market', uSize, 0, null, within);
  it('never picks an option above the limit holding fewer homes than the in-limit size', () => {
    // in-limit size 40 (option 1): the 35-home option is left out, the 50-home one is the pick
    for (const u of [0, 0.01, 0.2, 0.5, 0.999])
      expect(ordinary(6, u, 1)).toMatchObject({ f: 3, units: 50, stories: 6 });
  });
  it('counts from the size the same draw picks within the limit', () => {
    // in-limit size 30 (option 0): the 35-home option holds more, so some draw picks it
    const picked = new Set([0, 0.01, 0.2, 0.5, 0.999].map((u) => ordinary(6, u, 0)!.f));
    expect(picked).toEqual(new Set([2, 3]));
  });
  it('is null when no option above the limit holds more homes than the in-limit size', () => {
    for (const rule of ['market', 'most-homes'] as const)
      for (const u of [0, 0.5, 0.999])
        expect(
          pickBonus(wideCtx, 0, 4, 4, null, 0, model(1), 'market', rule, u, 0, null, 0)
        ).toBeNull();
  });
  it('most-homes takes the option with the most homes above the in-limit size', () =>
    expect(
      pickBonus(wideCtx, 0, 6, 4, null, 0, model(1), 'market', 'most-homes', 0.5, 0, null, 1)
    ).toMatchObject({ f: 3, units: 50 }));
});

describe('bonusEnvelope', () => {
  it('base 45 as prototype A gives cap 60', () =>
    expect(bonusEnvelope(t, 0, 5, null, 2, ROOM, WIDE, prices, null)).toEqual({
      stories: 7,
      cap: 60,
      base: 45
    }));
  it('base 13 as E gives cap 20', () =>
    expect(bonusEnvelope(t, 1, 4, null, 0, ROOM, WIDE, prices, null)).toEqual({
      stories: 6,
      cap: 20,
      base: 13
    }));
  it('is null when the base does not exceed the existing homes', () =>
    expect(bonusEnvelope(t, 0, 5, null, 45, ROOM, WIDE, prices, null)).toBeNull());
  it('is null on a lot whose limit is its physical maximum', () =>
    expect(bonusEnvelope(t, 0, 7, null, 2, ROOM, WIDE, prices, null)).toBeNull());
  it('a cap of 30 on a lot whose largest in-limit option holds 45 gives base 30', () =>
    expect(bonusEnvelope(t, 0, 5, 30, 2, ROOM, WIDE, prices, null)).toEqual({
      stories: 7,
      cap: 40,
      base: 30
    }));
  it('is null when no option above the limit gains after the envelope cap', () =>
    expect(bonusEnvelope(t, 2, 5, null, 40, ROOM, WIDE, prices, null)).toBeNull());
  it('is null when the limit is below every option', () =>
    expect(bonusEnvelope(t, 0, 2, null, 0, ROOM, WIDE, prices, null)).toBeNull());
});

describe('bonusEnvelope: the story room', () => {
  it('stories are round(limit × (1 + storyRoom)): 5 × 4/3 gives 7, 5 × 2 gives 10', () => {
    expect(bonusEnvelope(t, TALL, 5, null, 2, ROOM, THIRD, prices, null)).toEqual({
      stories: 7,
      cap: 60,
      base: 45
    });
    expect(bonusEnvelope(t, TALL, 5, null, 2, ROOM, WIDE, prices, null)!.stories).toBe(10);
  });
  it("is held to the lot's last option's stories", () =>
    expect(bonusEnvelope(t, TALL, 5, null, 2, ROOM, { ...WIDE, A: 3 }, prices, null)!.stories).toBe(
      12
    ));
  it("reads the story room of the base's prototype (13 homes of Type V: E)", () => {
    const only = (id: PrototypeId) => ({ A: 0, B: 0, C: 0, D: 0, E: 0, [id]: 0.5 });
    expect(bonusEnvelope(t, 1, 4, null, 0, ROOM, only('E'), prices, null)).toEqual({
      stories: 6,
      cap: 20,
      base: 13
    });
    expect(bonusEnvelope(t, 1, 4, null, 0, ROOM, only('A'), prices, null)).toBeNull();
  });
  it("is null when the only gaining options above the limit are above the envelope's stories", () => {
    // limit 4 × 4/3 = 5.33 → 5 stories; the lot's only option above 4 stories has 6
    expect(bonusEnvelope(t, 1, 4, null, 0, ROOM, THIRD, prices, null)).toBeNull();
    // the tall lot under a limit of 6 with no story room: nothing above 6 within 6 stories
    expect(bonusEnvelope(t, TALL, 6, null, 2, ROOM, { ...THIRD, B: 0 }, prices, null)).toBeNull();
  });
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
    const env = bonusEnvelope(t, 0, 5, null, 2, ROOM, WIDE, prices, null)!;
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

  it("puts no weight on an option above the envelope's stories, and ends at 1", () => {
    expect(bonusEnvelope(t, TALL, 5, null, 2, ROOM, THIRD, prices, null)).toEqual({
      stories: 7,
      cap: 60,
      base: 45
    });
    // 9 and 12 stories would hold the capped 60 homes most cheaply; the envelope stops at 7
    const env: BonusEnvelope = { stories: 7, cap: 60, base: 45 };
    const row = new Float32Array(5);
    expect(bonusRow(ctx, 0, TALL, 5, env, 2, 'market', row)).toBe(true);
    expect([...row]).toEqual([0, 0, 1, 1, 1]);
    const wide = new Float32Array(5);
    expect(bonusRow(ctx, 0, TALL, 5, { ...env, stories: 12 }, 2, 'market', wide)).toBe(true);
    expect(wide[2]).toBeLessThan(1);
    expect(wide[4]).toBe(1);
  });

  it("most-homes takes the most homes within the envelope's stories, not the tallest", () => {
    const env: BonusEnvelope = { stories: 7, cap: 200, base: 45 };
    const row = new Float32Array(5);
    expect(bonusRow(ctx, 0, TALL, 5, env, 2, 'most-homes', row)).toBe(true);
    expect([...row]).toEqual([0, 0, 1, 1, 1]);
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
    pickBonus(ctx, 0, 0, 5, null, 2, model(0.5), 'market', 'market', uSize, uBonus, null, 0);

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
  it("never picks an option above the envelope's stories", () => {
    const third = model(1, [999999], [1], THIRD);
    for (const rule of ['market', 'most-homes'] as const)
      for (const uSize of [0.01, 0.3, 0.6, 0.9, 0.999]) {
        const pick = pickBonus(ctx, 0, TALL, 5, null, 2, third, 'market', rule, uSize, 0, null, 0)!;
        expect(pick.envelope.stories).toBe(7);
        expect(pick.stories).toBeGreaterThan(5);
        expect(pick.stories).toBeLessThanOrEqual(7);
      }
  });
  it('is null when there is no envelope', () => {
    expect(
      pickBonus(ctx, 0, 0, 7, null, 2, model(1), 'market', 'market', 0.5, 0, null, 0)
    ).toBeNull();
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
