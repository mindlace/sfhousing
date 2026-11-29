/* eslint-disable @typescript-eslint/no-explicit-any */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LIVE_MARKET } from '$lib/fzp/fixtures/market';
import miniCalibration from '$lib/sim/world/fixtures/mini-calibration.json';
import { baselineFixture } from '$lib/sim/levers/fixtures/finance';
import { NEUTRAL_COST_PARTS } from '$lib/sim/choice/types';
import { MONTH_DAYS } from './time';
import { CalibrationFormatError, parseCalibration } from './model';
import { PERSISTENCE_HELD } from './types';

const SRC = { label: 's', url: 'https://example.org/s' };
const PROV = { tier: 4, label: 'x', sources: [SRC], method: 'm' };
const HELD = { yearly: 1, standardError: 0, years: 0, provenance: PERSISTENCE_HELD };
const part = (id: string) => ({ id, label: id, provenance: PROV });
const SOFT = part('soft-costs');
const ONE = { A: [1], B: [1], C: [1], D: [1], E: [1] };
const FOUR = ['materials', 'labour', 'city-fees', 'soft-costs'];

/** `ids` as parts (or `FOUR` and `extra` more), each prototype's first share 1. */
function fourParts(ids: string[], extra = 0, shares?: Record<string, number[]>): any {
  const all = [...ids, ...Array.from({ length: extra }, (_, i) => `more-${'x'.repeat(i + 1)}`)];
  const row = all.map((_, i) => (i === 0 ? 1 : 0));
  return {
    parts: all.map(part),
    shares: shares
      ? { ...{ A: row, B: row, C: row, D: row, E: row }, ...shares }
      : {
          A: row,
          B: row,
          C: row,
          D: row,
          E: row
        }
  };
}

const month = (asOf: number, m: number) => asOf + Math.floor((m - 1) * MONTH_DAYS) + 1;
const size = { tier: 3, label: 'size', sources: [SRC], method: 'm' };
const change = (asOf: number, o: Record<string, unknown> = {}) => ({
  what: 'soft-costs',
  from: month(asOf, 2),
  to: 1.5,
  size,
  date: size,
  ...o
});
const outlook = (id: string, changes: unknown[]) => ({ id, label: id, line: id, changes });
const todayOnly = (asOf: number) => ({
  default: 'today-holds',
  outlooks: [
    outlook('today-holds', [change(asOf, { what: 'residual', from: month(asOf, 1), to: 1 })])
  ]
});
const withOutlook = (asOf: number, o: unknown) => ({
  default: 'today-holds',
  outlooks: [...todayOnly(asOf).outlooks, o]
});
const setWith = (asOf: number, o: Record<string, unknown>) =>
  withOutlook(asOf, outlook('late', [change(asOf, o)]));
const setWithMany = (asOf: number, n: number) =>
  withOutlook(
    asOf,
    outlook(
      'many',
      Array.from({ length: n }, (_, i) =>
        change(asOf, {
          what: i % 2 ? 'value' : 'soft-costs',
          from: month(asOf, 2 + Math.floor(i / 2))
        })
      )
    )
  );
const setWithDays = (asOf: number, n: number) =>
  withOutlook(
    asOf,
    outlook(
      'days',
      Array.from({ length: n }, (_, i) => change(asOf, { from: month(asOf, 2 + i) }))
    )
  );
const setDescending = (asOf: number) =>
  withOutlook(
    asOf,
    outlook('desc', [
      change(asOf, { from: month(asOf, 5) }),
      change(asOf, { from: month(asOf, 3) })
    ])
  );
const setTwinned = (asOf: number) =>
  withOutlook(asOf, outlook('twin', [change(asOf), change(asOf, { to: 2 })]));

const STORY_ROOM = { A: 0.4, B: 0.375, C: 0.384615, D: 0.333333, E: 0.5 };

const bonusWith = (o: { room?: number; storyRoom?: number; share?: number; upTo?: number[] }) => {
  const room = (x: number) => ({ A: x, B: x, C: x, D: x, E: x });
  const takeUp = () => ({
    upTo: o.upTo ?? [5, 20, 999999],
    share: [o.share ?? 0.1, 0.2, 0.3]
  });
  return {
    room: { market: room(o.room ?? 0.5), affordable: room(0.8) },
    storyRoom: o.storyRoom === undefined ? { ...STORY_ROOM } : room(o.storyRoom),
    takeUp: { market: takeUp(), affordable: takeUp() },
    localProgramStacks: false,
    nearTransit: null as { addedStories: number; lots: string } | null,
    provenance: {
      room: PROV,
      storyRoom: PROV,
      takeUp: PROV,
      localProgramStacks: PROV,
      nearTransit: PROV
    }
  };
};

function base(): any {
  const c: any = structuredClone(miniCalibration);
  const market: any = structuredClone(LIVE_MARKET);
  delete market.persistence;
  delete market.slope.crossChecks.fromResidual;
  market.today.provenance = PROV;
  market.crossCheck.provenance = PROV;
  market.slope.provenance = PROV;
  market.slope.crossChecks.provenance = PROV;
  c.market = market;
  c.baselineFunding = structuredClone(baselineFixture(c.asOf).baselineFunding);
  return c;
}

const CASES: [string, (c: any) => void, string][] = [
  [
    'prices not ascending',
    (c) => (c.choice.prices = [c.choice.prices[0], { ...c.choice.prices[0], from: c.asOf - 5 }]),
    'choice.prices[1].from'
  ],
  [
    'first price step after asOf',
    (c) => (c.choice.prices[0].from = c.asOf + 1),
    'choice.prices[0].from'
  ],
  [
    'anchor cost 0',
    (c) => (c.choice.prices[0].value.anchors.A.costPerHome = 0),
    'choice.prices[0].value.anchors.A.costPerHome'
  ],
  [
    'ratio above top 0',
    (c) => (c.choice.prices[0].value.aboveTopCostRatio = 0),
    'choice.prices[0].value.aboveTopCostRatio'
  ],
  [
    'carrying rate 1.5',
    (c) => (c.choice.prices[0].value.carrying.rate = 1.5),
    'choice.prices[0].value.carrying.rate'
  ],
  [
    'drawn share -0.1',
    (c) => (c.choice.prices[0].value.carrying.drawn = -0.1),
    'choice.prices[0].value.carrying.drawn'
  ],
  ['spread 0', (c) => (c.choice.choiceSpread = 0), 'choice.choiceSpread'],
  ['unknown affordable rule', (c) => (c.choice.affordableRule = 'x'), 'choice.affordableRule'],
  [
    'part id with a digit',
    (c) => (c.choice.parts = { parts: [{ ...SOFT, id: 'soft2' }], shares: ONE }),
    'choice.parts.parts[0].id'
  ],
  [
    'parts out of order',
    (c) => (c.choice.parts = fourParts(['labour', 'materials', 'city-fees', 'soft-costs'])),
    'choice.parts.parts'
  ],
  ['nine parts', (c) => (c.choice.parts = fourParts(FOUR, 5)), 'choice.parts.parts'],
  [
    'shares do not sum to 1',
    (c) => (c.choice.parts = { parts: [SOFT], shares: { ...ONE, A: [0.9] } }),
    'choice.parts.shares.A'
  ],
  [
    'negative share',
    (c) => (c.choice.parts = fourParts(FOUR, 0, { A: [1.1, -0.1, 0, 0] })),
    'choice.parts.shares.A[1]'
  ],
  [
    'missing prototype',
    (c) => (c.choice.parts = { parts: [SOFT], shares: { A: [1], B: [1], C: [1], D: [1] } }),
    'choice.parts.shares.E'
  ],
  ['band edges not to 999', (c) => (c.heightTime.upTo = [4, 7, 12, 20, 99]), 'heightTime.upTo'],
  [
    'multiplier 0',
    (c) => (c.heightTime.steps[0].value.permitIssued[0] = 0),
    'heightTime.steps[0].value.permitIssued[0]'
  ],
  [
    'negative months',
    (c) => (c.heightTime.steps[0].value.constructionMonths[0] = -1),
    'heightTime.steps[0].value.constructionMonths[0]'
  ],
  [
    'one band short',
    (c) => c.heightTime.steps[0].value.construction.pop(),
    'heightTime.steps[0].value.construction'
  ],
  [
    'part multiple 5',
    (c) => (c.outlooks = setWith(c.asOf, { to: 5 })),
    'outlooks.outlooks[1].changes[0].to'
  ],
  [
    'residual multiple 3',
    (c) => (c.outlooks = setWith(c.asOf, { what: 'residual', to: 3 })),
    'outlooks.outlooks[1].changes[0].to'
  ],
  [
    'unknown what',
    (c) => (c.outlooks = setWith(c.asOf, { what: 'land' })),
    'outlooks.outlooks[1].changes[0].what'
  ],
  [
    'from not a model month',
    (c) => (c.outlooks = setWith(c.asOf, { from: c.asOf + 3 })),
    'outlooks.outlooks[1].changes[0].from'
  ],
  [
    'from on asOf',
    (c) => (c.outlooks = setWith(c.asOf, { from: c.asOf })),
    'outlooks.outlooks[1].changes[0].from'
  ],
  ['25 changes', (c) => (c.outlooks = setWithMany(c.asOf, 25)), 'outlooks.outlooks[1].changes'],
  [
    '13 distinct days',
    (c) => (c.outlooks = setWithDays(c.asOf, 13)),
    'outlooks.outlooks[1].changes'
  ],
  [
    'changes not ascending',
    (c) => (c.outlooks = setDescending(c.asOf)),
    'outlooks.outlooks[1].changes'
  ],
  [
    'two of one what on one day',
    (c) => (c.outlooks = setTwinned(c.asOf)),
    'outlooks.outlooks[1].changes'
  ],
  [
    'named size tier 4',
    (c) => (c.outlooks = setWith(c.asOf, { size: { ...size, tier: 4 } })),
    'outlooks.outlooks[1].changes[0].size'
  ],
  [
    'labour changed',
    (c) => {
      c.choice.parts = fourParts(FOUR);
      c.outlooks = setWith(c.asOf, { what: 'labour' });
    },
    'outlooks.outlooks[1].changes[0].what'
  ],
  [
    'no today-holds',
    (c) => (c.outlooks = { default: 'late', outlooks: [outlook('late', [])] }),
    'outlooks.outlooks'
  ],
  [
    'id custom',
    (c) => (c.outlooks = withOutlook(c.asOf, outlook('custom', []))),
    'outlooks.outlooks[1].id'
  ],
  [
    'default not in the set',
    (c) => (c.outlooks = { ...todayOnly(c.asOf), default: 'nope' }),
    'outlooks.default'
  ],
  ['room 5', (c) => (c.bonus = bonusWith({ room: 5 })), 'bonus.room.market.A'],
  ['story room -0.1', (c) => (c.bonus = bonusWith({ storyRoom: -0.1 })), 'bonus.storyRoom.A'],
  ['story room 4.1', (c) => (c.bonus = bonusWith({ storyRoom: 4.1 })), 'bonus.storyRoom.A'],
  [
    'story room missing',
    (c) => {
      c.bonus = bonusWith({});
      delete c.bonus.storyRoom;
    },
    'bonus.storyRoom'
  ],
  [
    'story room missing a prototype',
    (c) => {
      c.bonus = bonusWith({});
      delete c.bonus.storyRoom.E;
    },
    'bonus.storyRoom.E'
  ],
  [
    'story room provenance missing',
    (c) => {
      c.bonus = bonusWith({});
      delete c.bonus.provenance.storyRoom;
    },
    'bonus.provenance.storyRoom'
  ],
  [
    'bonus without nearTransit',
    (c) => {
      c.bonus = bonusWith({});
      delete c.bonus.nearTransit;
    },
    'bonus.nearTransit'
  ],
  [
    'near-transit added stories 0',
    (c) => {
      c.bonus = bonusWith({});
      c.bonus.nearTransit = { addedStories: 0, lots: 'gSE=' };
    },
    'bonus.nearTransit.addedStories'
  ],
  [
    'near-transit lots not base64',
    (c) => {
      c.bonus = bonusWith({});
      c.bonus.nearTransit = { addedStories: 3, lots: 'g S!' };
    },
    'bonus.nearTransit.lots'
  ],
  [
    'near-transit provenance missing',
    (c) => {
      c.bonus = bonusWith({});
      delete c.bonus.provenance.nearTransit;
    },
    'bonus.provenance.nearTransit'
  ],
  [
    'take-up share 1.2',
    (c) => (c.bonus = bonusWith({ share: 1.2 })),
    'bonus.takeUp.market.share[0]'
  ],
  [
    'take-up lengths differ',
    (c) => (c.bonus = bonusWith({ upTo: [5, 999999] })),
    'bonus.takeUp.market.share'
  ],
  [
    'persistence 1.5',
    (c) => (c.market.persistence = { ...HELD, yearly: 1.5 }),
    'market.persistence.yearly'
  ],
  ['slope not a number', (c) => (c.market.slope.perCostShare = 'x'), 'market.slope.perCostShare'],
  ['lag 6', (c) => (c.initiation.valueLagMonths = 6), 'initiation.valueLagMonths'],
  [
    'lapse monthly',
    (c) => (c.baselineFunding.pools[0].lapse = 'monthly'),
    'baselineFunding.pools[0].lapse'
  ],
  [
    'holdYears 0.9',
    (c) => (c.baselineFunding.pools[0].holdYears = 0.9),
    'baselineFunding.pools[0].holdYears'
  ],
  [
    'holdYears not a number',
    (c) => (c.baselineFunding.pools[0].holdYears = '1.5'),
    'baselineFunding.pools[0].holdYears'
  ],
  [
    'holdYears infinite',
    (c) => (c.baselineFunding.pools[0].holdYears = Infinity),
    'baselineFunding.pools[0].holdYears'
  ]
];

describe('parseCalibration: the new keys', () => {
  it("the regenerated fixture's calibration parses with the new keys written", () => {
    const raw = JSON.parse(
      readFileSync('e2e/fixtures/data/fixture-0/scenarios/fzp/calibration.json', 'utf8')
    );
    // written by the build (K1's four sourced parts), not filled by the parse
    expect(raw.choice.parts.parts.map((p: { id: string }) => p.id)).toEqual(FOUR);
    expect(raw.outlooks.default).toBe('today-holds');
    expect(raw.initiation.valueLagMonths).toBe(0);
    expect(raw.initiation.keptFalls).toEqual([]);
    expect(raw.market.persistence.yearly).toBe(1);
    expect(raw.market.slope.crossChecks.fromResidual).toBe(raw.market.slope.perCostShare);
    const cal = parseCalibration(raw);
    expect(cal.choice!.parts).toEqual(raw.choice.parts);
    expect(cal.outlooks!.default).toBe('today-holds');
    expect(cal.initiation.valueLagMonths).toBe(0);
    expect(cal.market!.persistence.yearly).toBe(1);
  });

  it.each(CASES)('%s fails at its path', (_, edit, path) => {
    const c = base();
    edit(c);
    expect(() => parseCalibration(c)).toThrow(CalibrationFormatError);
    expect(() => parseCalibration(c)).toThrow(expect.objectContaining({ path }));
  });

  it('accepts a slope of 0 and below', () => {
    for (const slope of [0, -1, -0.3]) {
      const c = base();
      c.market.slope.perCostShare = slope;
      expect(parseCalibration(c).market!.slope.perCostShare).toBe(slope);
    }
  });

  it('an old market and an old pool parse: the new keys are optional', () => {
    const c = base();
    expect(parseCalibration(c).market!.today.all).toBe(c.market.today.all);
    expect(c.baselineFunding.pools[0].lapse).toBeUndefined();
  });

  it('a calibration with holdYears parses, and one without parses and has none', () => {
    const c = base();
    c.baselineFunding.pools[0].lapse = 'yearly';
    expect(parseCalibration(c).baselineFunding!.pools[0].holdYears).toBeUndefined();
    c.baselineFunding.pools[0].holdYears = 1.7289;
    expect(parseCalibration(c).baselineFunding!.pools[0].holdYears).toBe(1.7289);
    c.baselineFunding.pools[0].holdYears = 1;
    expect(parseCalibration(c).baselineFunding!.pools[0].holdYears).toBe(1);
  });

  it('accepts lapse yearly, a record on the check, and the full four parts', () => {
    const c = base();
    c.baselineFunding.pools[0].lapse = 'yearly';
    c.baselineFunding.check.record = {
      federalHomesPerYear: 120,
      federalHomesThreeYearRange: [90, 150],
      waitingHomes: [{ homes: 2000, projects: 14, asOf: '2025-06-30' }],
      provenance: [PROV]
    };
    c.choice.parts = fourParts(FOUR, 4);
    c.outlooks = setWith(c.asOf, {});
    c.bonus = bonusWith({});
    const cal = parseCalibration(c);
    expect(cal.baselineFunding!.pools[0].lapse).toBe('yearly');
    expect(cal.choice!.parts.parts).toHaveLength(8);
    expect(cal.bonus!.room.market.A).toBe(0.5);
    expect(cal.bonus!.storyRoom).toEqual(STORY_ROOM);
  });

  it('a bonus with nearTransit null parses', () => {
    const c = base();
    c.bonus = bonusWith({});
    expect(parseCalibration(c).bonus!.nearTransit).toBeNull();
  });

  it('a bonus with a near-transit rule parses with the rule as written', () => {
    const c = base();
    c.bonus = bonusWith({});
    c.bonus.nearTransit = { addedStories: 3, lots: 'gSE=' };
    expect(parseCalibration(c).bonus!.nearTransit).toEqual({ addedStories: 3, lots: 'gSE=' });
  });

  it('parse of an old calibration is a copy with neutral reads and leaves the input as it was', () => {
    const json = base();
    const before = structuredClone(json);
    const cal = parseCalibration(json);
    expect(cal).not.toBe(json);
    expect(json).toEqual(before);
    expect(cal.initiation.valueLagMonths).toBe(0);
    expect(cal.initiation.keptFalls).toEqual([]);
    expect(cal.market!.persistence).toEqual(HELD);
    expect(cal.market!.slope.crossChecks.fromResidual).toBe(cal.market!.slope.perCostShare);
    expect(cal.choice!.parts).toBe(NEUTRAL_COST_PARTS);
    expect(cal.outlooks).toBeUndefined();
  });

  it('returns a calibration that has every key as the same object', () => {
    const once = parseCalibration(base());
    expect(parseCalibration(once)).toBe(once);
  });
});
