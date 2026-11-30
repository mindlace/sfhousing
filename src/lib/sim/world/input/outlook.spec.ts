import { describe, expect, it } from 'vitest';
import { todayHolds, type Outlook } from '$lib/sim/choice/types';
import { parseCalibration } from '$lib/timelapse/model';
import { parseProjectsFile } from '$lib/timelapse/projects';
import type { Calibration } from '$lib/timelapse/types';
import miniCalibrationJson from '../fixtures/mini-calibration.json';
import { miniFunding, miniMarket } from '../fixtures/mini-market';
import { miniOptions } from '../fixtures/mini-options';
import { miniCity } from '../fixtures/mini-parcels';
import { miniProjectsJson } from '../fixtures/mini-projects';
import { miniFzpInput } from '../test/mini';
import { monthFirstDay } from '../months';
import { marketLevel, marketSteps, residualPath } from './market';
import type { WorldSetting } from '$lib/timeline/world-setting';
import { applyOutlook, outlookMarketSteps, resolveOutlook } from './outlook';
import { capFrom, optionHomes } from '$lib/sim/choice/choose';
import { AFFORDABLE, uncoveredPerHome } from '$lib/sim/finance';
import { miniFinance } from '../fixtures/mini-finance';
import { joinLine, type Application } from '../funding/apply';
import { KIND_AFFORDABLE, fundOf } from '../funding/columns';
import { frameMoney } from '../funding/frame-money';
import { linePrototype, rowPriceTag } from '../funding/line-price';
import { sizedPrototype } from '../sized-price';
import { createFundingSystem } from '../funding/system';
import { fundedMini, oneMoneyTimeline } from '../funding/test/fixtures';
import { lineKey } from '../rules/funding';
import { staticsOf } from '../statics';
import { withFunding } from '../world';
import { buildSimInput, choiceCtxFor, precomputeOf } from './build';
import type { SimInput } from './types';

describe('todayHolds', () => {
  it('is one residual change to 1 on model month 1, tier 4 owner’s assumption', () => {
    const o = todayHolds(100);
    expect(o.id).toBe('today-holds');
    expect(o.changes).toHaveLength(1);
    expect(o.changes[0]).toMatchObject({ what: 'residual', from: 101, to: 1 });
    expect(o.changes[0].from).toBe(monthFirstDay(100, 1));
    expect(o.changes[0].size.tier).toBe(4);
    expect(o.changes[0].size.label).toContain("owner's assumption");
    expect(o.changes[0].date).toEqual(o.changes[0].size);
  });
});

const PART_IDS = ['materials', 'labour', 'city-fees', 'soft-costs'];
const SHARES = [0.49, 0.33, 0.03, 0.15];
const IDS = ['A', 'B', 'C', 'D', 'E'] as const;

/** The mini input with four cost parts and an outlook set holding today-holds and dearer. */
function withParts(base: SimInput, setOutlooks = true): SimInput {
  const choice = base.calibration.choice!;
  const m = (k: number) => monthFirstDay(base.asOf, k);
  const dearer: Outlook = {
    id: 'dearer',
    label: 'Dearer',
    line: 'Materials 10% cheaper from year 3.',
    changes: [{ ...todayHolds(base.asOf).changes[0], what: 'materials', from: m(25), to: 0.9 }]
  };
  return {
    ...base,
    calibration: {
      ...base.calibration,
      choice: {
        ...choice,
        parts: {
          parts: PART_IDS.map((id) => ({ ...choice.parts.parts[0], id, label: id })),
          shares: Object.fromEntries(IDS.map((id) => [id, SHARES])) as never
        }
      },
      ...(setOutlooks
        ? { outlooks: { default: 'dearer', outlooks: [todayHolds(base.asOf), dearer] } }
        : {})
    }
  };
}

const custom = (...changes: { what: string; from: number; to: number }[]): WorldSetting => ({
  kind: 'custom',
  changes
});

describe('resolveOutlook', () => {
  const base = withParts(miniFzpInput());
  const cal = base.calibration;
  const asOf = base.asOf;
  const m = (k: number) => monthFirstDay(asOf, k);

  it('an absent setting is the default outlook', () => {
    expect(resolveOutlook(cal, asOf, undefined)).toEqual({
      id: 'dearer',
      days: [asOf, m(25)],
      cost: [
        [1, 1, 1, 1],
        [0.9, 1, 1, 1]
      ],
      value: [1, 1],
      residual: [null, null]
    });
  });

  it('a named id, and today-holds', () => {
    expect(resolveOutlook(cal, asOf, { kind: 'named', outlook: 'today-holds' })).toEqual({
      id: 'today-holds',
      days: [asOf, asOf + 1],
      cost: [
        [1, 1, 1, 1],
        [1, 1, 1, 1]
      ],
      value: [1, 1],
      residual: [null, 1]
    });
  });

  it('a custom list, in any order', () => {
    const r = resolveOutlook(
      cal,
      asOf,
      custom(
        { what: 'residual', from: m(25), to: 0.5 },
        { what: 'value', from: m(13), to: 1.1 },
        { what: 'materials', from: m(25), to: 0.9 }
      )
    );
    expect(r.id).toBe('custom');
    expect(r.days).toEqual([asOf, m(13), m(25)]);
    expect(r.value).toEqual([1, 1.1, 1.1]);
    expect(r.residual).toEqual([null, null, 0.5]);
    expect(r.cost[2]).toEqual([0.9, 1, 1, 1]);
  });

  it('no outlooks is id none with no change', () => {
    const bare = miniFzpInput().calibration;
    const one = bare.choice!.parts.parts.map(() => 1);
    expect(resolveOutlook(bare, asOf, undefined)).toEqual({
      id: 'none',
      days: [asOf],
      cost: [one],
      value: [1],
      residual: [null]
    });
  });

  const thirteen = Array.from({ length: 13 }, (_, i) => ({
    what: 'value',
    from: m(13 + i),
    to: 1.1
  }));
  it.each([
    [{ kind: 'named', outlook: 'nope' }, 'world.outlook'],
    [{ kind: 'x' }, 'world.kind'],
    [{ kind: 'custom', changes: 3 }, 'world.changes'],
    [custom({ what: 'steel', from: m(13), to: 1 }), 'world.changes[0].what'],
    [custom({ what: 'value', from: m(13) + 1, to: 1 }), 'world.changes[0].from'],
    [custom({ what: 'value', from: asOf, to: 1 }), 'world.changes[0].from'],
    [custom({ what: 'materials', from: m(13), to: 0 }), 'world.changes[0].to'],
    [custom({ what: 'residual', from: m(13), to: 2.5 }), 'world.changes[0].to'],
    [custom({ what: 'value', from: m(13), to: NaN }), 'world.changes[0].to'],
    [
      custom({ what: 'value', from: m(13), to: 1 }, { what: 'value', from: m(13), to: 2 }),
      'world.changes[1]'
    ],
    [custom(...thirteen), 'world.changes']
  ])('%j throws at %s', (w, path) => {
    expect(() => resolveOutlook(cal, asOf, w as WorldSetting)).toThrow(
      expect.objectContaining({ name: 'LeverFormatError', path })
    );
  });

  it('an unknown id names the ids the dataset has', () => {
    expect(() => resolveOutlook(cal, asOf, { kind: 'named', outlook: 'nope' })).toThrow(
      'world.outlook: no outlook nope; the dataset has today-holds, dearer'
    );
  });

  it('more than 24 changes throws', () => {
    const many = Array.from({ length: 25 }, () => ({ what: 'value', from: m(13), to: 1.1 }));
    expect(() => resolveOutlook(cal, asOf, custom(...many))).toThrow(
      expect.objectContaining({ path: 'world.changes' })
    );
  });
});

describe('applyOutlook', () => {
  const base = withParts(miniFzpInput());
  const asOf = base.asOf;
  const m = (k: number) => monthFirstDay(asOf, k);
  const prices = base.calibration.choice!.prices;

  it('materials at 0.9 gives cost times 0.951; the dataset-date step is the shipped object', () => {
    const a = applyOutlook(base, custom({ what: 'materials', from: m(13), to: 0.9 }));
    const [p0, p1] = a.calibration.choice!.prices;
    expect(p0).toBe(prices[0]);
    expect(p1.from).toBe(m(13));
    for (const id of IDS) {
      const s = p0.value.anchors[id];
      expect(p1.value.anchors[id].costPerHome).toBe(Math.round(s.costPerHome * 0.951));
      expect(p1.value.anchors[id].valuePerHome).toBe(s.valuePerHome);
    }
    expect(p1.value.carrying).toBe(p0.value.carrying);
    expect(p1.value.aboveTopCostRatio).toBe(p0.value.aboveTopCostRatio);
  });

  it("the value's multiple reaches every anchor's value", () => {
    const a = applyOutlook(base, custom({ what: 'value', from: m(13), to: 1.2 }));
    const p1 = a.calibration.choice!.prices[1];
    for (const id of IDS) {
      const s = prices[0].value.anchors[id];
      expect(p1.value.anchors[id].valuePerHome).toBe(Math.round(s.valuePerHome * 1.2));
      expect(p1.value.anchors[id].costPerHome).toBe(s.costPerHome);
    }
  });

  it('returns base for an absent setting with no change, every multiple 1, and today-holds', () => {
    const plain = withParts(miniFzpInput());
    plain.calibration.outlooks!.default = 'today-holds';
    expect(applyOutlook(plain, undefined)).toBe(plain);
    expect(applyOutlook(plain, custom({ what: 'materials', from: m(13), to: 1 }))).toBe(plain);
    expect(applyOutlook(plain, { kind: 'named', outlook: 'today-holds' })).toBe(plain);
    const bare = withParts(miniFzpInput(), false);
    expect(applyOutlook(bare, undefined)).toBe(bare);
  });

  it('mutates nothing and shares every other key', () => {
    const before = structuredClone(base.calibration);
    const a = applyOutlook(base, { kind: 'named', outlook: 'dearer' });
    expect(base.calibration).toEqual(before);
    expect(a).not.toBe(base);
    expect(a.calibration).not.toBe(base.calibration);
    expect(a.calibration.heightTime).toBe(base.calibration.heightTime);
    expect(a.calibration.choice!.parts).toBe(base.calibration.choice!.parts);
    expect(a.parcels).toBe(base.parcels);
    expect(a.options).toBe(base.options);
    expect(a.projects).toBe(base.projects);
  });

  it('is memoised by base and canonical resolution, four entries, least recent dropped', () => {
    const w = [1.1, 1.2, 1.3, 1.4, 1.5].map((to) => custom({ what: 'value', from: m(13), to }));
    const first = applyOutlook(base, w[0]);
    expect(
      applyOutlook(base, { kind: 'custom', changes: [{ to: 1.1, from: m(13), what: 'value' }] })
    ).toBe(first);
    for (const x of w.slice(1)) applyOutlook(base, x);
    expect(applyOutlook(base, w[0])).not.toBe(first);
    expect(applyOutlook(base, w[4])).toBe(applyOutlook(base, w[4]));
  });

  it('a hit becomes the newest entry', () => {
    const b = withParts(miniFzpInput());
    const w = [1.1, 1.2, 1.3, 1.4, 1.5].map((to) => custom({ what: 'value', from: m(13), to }));
    const kept = applyOutlook(b, w[0]);
    applyOutlook(b, w[1]);
    applyOutlook(b, w[2]);
    applyOutlook(b, w[3]);
    expect(applyOutlook(b, w[0])).toBe(kept);
    applyOutlook(b, w[4]);
    expect(applyOutlook(b, w[0])).toBe(kept);
  });

  describe('outlookMarketSteps', () => {
    const FADE = [
      { from: asOf, logOdds: -1 },
      { from: m(37), logOdds: -0.6 },
      { from: m(85), logOdds: 0 }
    ];
    const TODAY = -1;

    it('no residual change gives the fade', () => {
      const s = outlookMarketSteps(FADE, TODAY, [asOf, m(13)], [null, null]);
      expect(s).toEqual(FADE);
      expect(s).not.toBe(FADE);
    });

    it('a change to 1 in month 1 gives one held level', () => {
      expect(outlookMarketSteps(FADE, TODAY, [asOf, asOf + 1], [null, 1])).toEqual([
        { from: asOf, logOdds: -1 }
      ]);
    });

    it("a change to 0.5 in year 5 gives the fade before it and half of today's level from it", () => {
      expect(outlookMarketSteps(FADE, TODAY, [asOf, m(61)], [null, 0.5])).toEqual([
        { from: asOf, logOdds: -1 },
        { from: m(37), logOdds: -0.6 },
        { from: m(61), logOdds: -0.5 }
      ]);
    });
  });

  describe('with a market model', () => {
    const withMarket = (input: SimInput): SimInput => ({
      ...input,
      calibration: { ...input.calibration, market: miniMarket() }
    });

    it('the applied market is the residual laid over residualPath', () => {
      const b = withMarket(base);
      const a = applyOutlook(b, custom({ what: 'residual', from: m(13), to: 0.5 }));
      const mm = b.calibration.market!;
      const level = marketLevel(b.calibration);
      const r = resolveOutlook(
        b.calibration,
        asOf,
        custom({ what: 'residual', from: m(13), to: 0.5 })
      );
      expect(a.market).toEqual(
        outlookMarketSteps(residualPath(mm, asOf, level), mm.today[level], r.days, r.residual)
      );
      expect(a.market).toEqual([
        { from: asOf, logOdds: mm.today[level] },
        { from: m(13), logOdds: mm.today[level] * 0.5 }
      ]);
    });

    it('without a market model a residual change leaves market as it was', () => {
      const a = applyOutlook(base, custom({ what: 'residual', from: m(13), to: 0.5 }));
      expect(a).toBe(base);
      const b = applyOutlook(base, custom({ what: 'value', from: m(13), to: 1.2 }));
      expect(b.market).toBe(base.market);
    });
  });
});

describe('residualPath', () => {
  it("is today's one step on the dataset date", () => {
    const m = miniMarket();
    expect(residualPath(m, 100, 'private')).toEqual([{ from: 100, logOdds: m.today.private }]);
    expect(residualPath(m, 100, 'all')).toEqual([{ from: 100, logOdds: m.today.all }]);
  });

  it('feeds buildSimInput the same steps as before', () => {
    const city = miniCity();
    const projects = parseProjectsFile(miniProjectsJson(), { onInvalid() {} });
    const m = miniMarket();
    const calibration: Calibration = {
      ...parseCalibration(structuredClone(miniCalibrationJson) as unknown),
      market: m,
      baselineFunding: miniFunding()
    };
    const files = { parcels: city.parcels, projects, calibration, options: miniOptions(city) };
    expect(buildSimInput(files).market).toEqual(marketSteps(m, projects.asOf, 'private'));
  });
});

describe('an affordable home at a later cost step', () => {
  it('an affordable home priced at a step with every cost doubled', () => {
    // Soft-costs carries share 1 in the mini's one-part calibration, so soft-costs at 2 from
    // month 13 doubles every cost on cost step 1. The bundle adds an affordable loan of half the
    // cost so the priced bundle shows the cost per home (lent) beside the uncovered cost (total).
    const plain = fundedMini();
    const m = (k: number) => monthFirstDay(plain.asOf, k);
    const doubled = applyOutlook(plain, custom({ what: 'soft-costs', from: m(13), to: 2 }));
    const base = miniFinance(plain.asOf);
    const loan = {
      ...base.programmes.find((g) => g.id === 'm-bank-loan')!,
      id: 'aff-loan',
      pool: 'm-city',
      reach: 'affordable' as const,
      instrument: { kind: 'loan' as const, costShare: 0.5, rate: 0.04, requiredReturn: null }
    };
    const fin = { ...base, programmes: [...base.programmes, loan] };
    const t = oneMoneyTimeline(doubled, fin);
    const statics = staticsOf(doubled);
    const pre = precomputeOf(doubled);
    const best = pre.columns(1).best;
    const lots = Array.from(best)
      .flatMap((b, lot) => (b >= 0 ? [lot] : []))
      .slice(0, 2);
    expect(lots).toHaveLength(2); // two gaining lots
    const opts = pre.choice.t;
    const p = doubled.parcels;
    const row = (lot: number, cstep: number): Application => {
      const j = opts.offset[lot] + best[lot];
      const units = optionHomes(opts, j, capFrom(p.fzpCap[lot]), p.existingUnits[lot]);
      const proto = sizedPrototype(
        choiceCtxFor(doubled),
        opts.type[j],
        opts.stories[j],
        units,
        cstep
      );
      return {
        lot,
        kind: KIND_AFFORDABLE,
        applied: m(13),
        keyDay: m(13),
        key: lineKey(m(13), statics.rank[lot], 'affordable'),
        bundle: 'm-city-grant,federal-grant,aff-loan',
        f: best[lot],
        btype: opts.type[j],
        cstep,
        price: rowPriceTag('affordable', proto, ''),
        units,
        stories: opts.stories[j],
        level: 1,
        viewMonth: 13
      };
    };
    const w = withFunding(createFundingSystem()).createWorld(statics, t, 7, { event() {} });
    const { line } = fundOf(w);
    joinLine(line, 13, [row(lots[0], 0), row(lots[1], 1)]);
    const at = (lot: number) => Array.from(line.lot.subarray(0, line.n)).indexOf(lot);
    const fm = frameMoney(t, t.frameAt(13));
    // one run, one memo, one bundle: the first-step row is priced first, then the doubled one
    const priced = (i: number) => {
      const proto = linePrototype(t, line, i);
      const r = fm.index.price('affordable', fm.bundleIds(line.bundle[i])!, proto);
      const lent = r.items[fm.bundleIds(line.bundle[i])!.indexOf(fm.prog.get('aff-loan')!)].lent;
      return {
        tag: line.price[i],
        multiple: proto.costMultiple,
        cost: lent / 0.5,
        uncovered: r.grantEquivalent
      };
    };
    const { costPerHome: cost, ownPerHome: own } = AFFORDABLE.value;
    const first = priced(at(lots[0]));
    const later = priced(at(lots[1]));
    // one bundle array for both, so the memo's by-array entry is the one a reused key would hit
    expect(fm.bundleIds(line.bundle[at(lots[1])])).toBe(fm.bundleIds(line.bundle[at(lots[0])]));
    expect([first, later].map((r) => r.tag)).toEqual(['1', '2']);
    expect(first.multiple).toBeUndefined();
    expect(first.cost).toBe(cost);
    expect(first.uncovered).toBeCloseTo(cost - own, 6);
    expect(later.multiple).toBe(2);
    expect(later.cost).toBe(2 * cost);
    expect(uncoveredPerHome('affordable', linePrototype(t, line, at(lots[1])))).toBeCloseTo(
      2 * cost - own,
      6
    );
  });
});
