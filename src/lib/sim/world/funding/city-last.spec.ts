// The City commits in order and the state award (money-limited spec, sec-design-city-last,
// sec-design-state-awards; sec-tests "The City commits in order", "Waiting" and "State awards").
// A month's serving reads the line once, in order: the City commits to each waiting affordable
// application whose gap it covers on what its earlier commitments left, and the first it cannot
// cover ends its commitments; one it commits to is awarded when the federal pool pays it, and its
// City money is withheld from later ones when that pool cannot. Every finance here is built by
// hand with two state streams: test values, not data.
import { describe, expect, it } from 'vitest';
import { allowedCount, capFrom, mostHomes, optionHomes } from '$lib/sim/choice/choose';
import { MARKET_TERMS, resolveTerms } from '$lib/sim/finance';
import { asksOf, awardSet, chooseStream, lineKey, type Award } from '$lib/sim/world/rules/funding';
import { seedHash } from '$lib/sim/world/rules/rng';
import type { SimInput } from '$lib/sim/world/input/types';
import type { LedgerEvent } from '$lib/sim/world/types';
import type { Day } from '$lib/timelapse/time';
import type { Inflow, Pool, Programme, ProjectKind } from '$lib/timelapse/types';
import { DEFAULT_POLICY4, type Policy } from '$lib/timeline/policy4';
import { addProject } from '../columns';
import { monthFirstDay, monthLastDay } from '../months';
import type { PolicyTimeline } from '../policy/frame';
import { staticsOf } from '../statics';
import { ORIGIN_SIM, type FundedStart, type StepCtx, type StepSink, type World } from '../types';
import { withFunding } from '../world';
import { applyLots, joinLine, planLotMonth, spellsOf, type Application } from './apply';
import { kindClock } from './clocks';
import { KIND_AFFORDABLE, KIND_MARKET, fundOf, poolRowOf, spellOf, type FundLine } from './columns';
import { frameMoney } from './frame-money';
import { linePrototype } from './line-price';
import { priceTag, sizedPrototype } from '../sized-price';
import { policyChanged } from './policy';
import { moneyIn } from './pools';
import { admit, federalLimits } from './roster';
import { serveLine } from './serve';
import { createFundingSystem } from './system';
import {
  benchMoney,
  fundedMini,
  moneyTimeline,
  oneMoneyTimeline,
  runFunded
} from './test/fixtures';
import { benchInput } from '../test/cities.node';
import { checkStep, type StepSums } from './test/identities';
import { miniDoc, span } from '../policy/test/fixtures';

type Finance = NonNullable<SimInput['finance']>;

const { asOf } = fundedMini();
const SEED = 7;
const TIERS = { veryLow: 0.5, low: 0.5, moderate: 0, aboveModerate: 0 };

const pool = (id: string, kind: Pool['kind'], inflows: Inflow[] = []): Pool => ({
  id,
  kind,
  label: id,
  inflows,
  debt: null,
  leverage: 1
});
const grant = (id: string, p: string, share: number): Programme => ({
  id,
  label: id,
  pool: p,
  reach: 'affordable',
  instrument: { kind: 'grant', share },
  from: asOf,
  to: null,
  minHomes: 2,
  tiers: { ...TIERS }
});

/**
 * Federal, two state streams (state-a then state-b, one grant each) and one City pool, with a
 * market guarantee on the City pool. Shares are of the uncovered cost: federal `fed`, state-a
 * `sa`, state-b `sb`; the City grant fills the gap. With `lapse` the federal pool lapses yearly on
 * a yearly inflow of `fedPerYear` (default ten trillion, so the size rule turns no row away; the
 * serving tests set the pools' money by hand).
 */
function twoStreams(
  o: {
    fed?: number;
    sa?: number;
    sb?: number;
    lapse?: boolean;
    fedPerYear?: number;
    holdYears?: number;
  } = {}
): Finance {
  const fedPool = pool('federal', 'federal', [
    { kind: 'yearly', from: asOf, to: null, dollarsPerYear: o.fedPerYear ?? 1e13 }
  ]);
  if (o.lapse) fedPool.lapse = 'yearly';
  if (o.holdYears !== undefined) fedPool.holdYears = o.holdYears;
  return {
    pools: [
      fedPool,
      pool('state-a', 'state'),
      pool('state-b', 'state'),
      pool('city', 'generalRevenue')
    ],
    programmes: [
      grant('fed-grant', 'federal', o.fed ?? 0.5),
      grant('sa-grant', 'state-a', o.sa ?? 0.1),
      grant('sb-grant', 'state-b', o.sb ?? 0.05),
      grant('city-grant', 'city', 0.5),
      {
        id: 'city-guarantee',
        label: 'city-guarantee',
        pool: 'city',
        reach: 'market',
        instrument: { kind: 'guarantee', costShare: 0.5, reserve: 0.1 },
        from: asOf,
        to: null,
        minHomes: 0,
        tiers: null
      }
    ],
    off: [],
    slope: 3,
    terms: fundedMini().finance!.terms
  };
}

const FULL = 'fed-grant,sa-grant,sb-grant,city-grant';
const input = fundedMini(twoStreams());
const statics = staticsOf(input);

/** A world with nothing in any pool; `money` sets each pool's received dollars. */
function worldWith(t: PolicyTimeline, money: Record<string, number>): World {
  const w = withFunding(createFundingSystem()).createWorld(statics, t, SEED, { event() {} });
  const { pools } = fundOf(w);
  for (const [id, dollars] of Object.entries(money)) pools.received[poolRowOf(pools, id)] = dollars;
  return w;
}

interface Started {
  lot: number;
  row: number;
  day: Day;
  funded: FundedStart | null;
}

/** A hand-made `StepCtx` for `month` whose `startProject` appends a row and logs the start. */
function harness(world: World, month: number, t: PolicyTimeline) {
  const starts: Started[] = [];
  const ledger: LedgerEvent[] = [];
  const out: StepSink = { event() {}, ledger: (e) => ledger.push(e) };
  const ctx: StepCtx = {
    world,
    due: {
      take() {
        throw new Error('no take');
      },
      put() {},
      drop() {}
    },
    statics,
    timeline: t,
    frame: t.frameAt(month),
    month,
    seed: SEED,
    out,
    firstDay: monthFirstDay(asOf, month),
    lastDay: monthLastDay(asOf, month),
    startProject(lot, day, funded) {
      const p = world.projects;
      const row = addProject(p);
      p.origin[row] = ORIGIN_SIM;
      p.src[row] = lot;
      p.funded[row] = funded === null ? 0 : 1;
      starts.push({ lot, row, day, funded });
      return row;
    },
    displace() {
      throw new Error('no displacement here');
    },
    startAffordable() {
      throw new Error('not implemented: startAffordable');
    },
    release() {
      throw new Error('not implemented: release');
    }
  };
  return { ctx, starts, ledger };
}

/** The lot's most-homes option (the size of a start there), or null. */
function bestOf(lot: number): { k: number; units: number; stories: number; btype: number } | null {
  const p = input.parcels;
  const t = input.options;
  const cap = capFrom(p.fzpCap[lot]);
  const k = mostHomes(
    t,
    lot,
    allowedCount(t, lot, p.envelopeStories[lot]),
    cap,
    p.existingUnits[lot]
  );
  if (k < 0) return null;
  const j = t.offset[lot] + k;
  return {
    k,
    units: optionHomes(t, j, cap, p.existingUnits[lot]),
    stories: t.stories[j],
    btype: t.type[j]
  };
}

/** Free lots with at least 2 homes, largest first (ties by rank). */
const LOTS = (() => {
  const t = oneMoneyTimeline(input, input.finance!);
  const w = worldWith(t, {});
  const has = new Set(Array.from(w.lots.lot.subarray(0, w.lots.n)));
  const out: number[] = [];
  for (let lot = 0; lot < statics.parcelId.length; lot++) {
    if (has.has(lot) || (bestOf(lot)?.units ?? 0) < 2) continue;
    out.push(lot);
  }
  return out.sort(
    (a, b) => bestOf(b)!.units - bestOf(a)!.units || statics.rank[a] - statics.rank[b]
  );
})();

/** Two lots, the first with more homes than the second. */
function bigSmall(): [number, number] {
  const big = LOTS[0];
  const small = LOTS.find((l) => bestOf(l)!.units < bestOf(big)!.units)!;
  return [big, small];
}

const day = (m: number, d: number): Day => monthFirstDay(asOf, m) + d;

function app(
  lot: number,
  kind: ProjectKind,
  applied: Day,
  bundle: string,
  t: PolicyTimeline,
  month = 1
): Application {
  const best = bestOf(lot)!;
  const choice = t.frameAt(1).view.pre.choice;
  const proto = sizedPrototype(choice, best.btype, best.stories, best.units, 0);
  return {
    lot,
    kind: kind === 'market' ? KIND_MARKET : KIND_AFFORDABLE,
    applied,
    keyDay: applied,
    key: lineKey(applied, statics.rank[lot], kind),
    bundle,
    f: best.k,
    btype: best.btype,
    cstep: 0,
    price: kind === 'market' ? priceTag(choice, proto, 0) : '',
    units: best.units,
    stories: best.stories,
    level: 1,
    viewMonth: month
  };
}

const kindOf = (line: FundLine, i: number): ProjectKind =>
  line.kind[i] === KIND_AFFORDABLE ? 'affordable' : 'market';

/** Row `i`'s award with every pool but those of `money` full, under `month`'s frame. */
function awardOf(
  t: PolicyTimeline,
  line: FundLine,
  i: number,
  month: number,
  money: Record<string, number> = {}
): Award {
  const fm = frameMoney(t, t.frameAt(month));
  const a = awardSet(
    fm.bundleIds(line.bundle[i])!,
    kindOf(line, i),
    linePrototype(t, line, i),
    line.units[i],
    (q) => money[fm.fin.pools[q].id] ?? Infinity,
    fm.index
  );
  if (a === null) throw new Error('no award');
  return a;
}

/** What row `i` asks of pool `id` with every pool full but those of `money`. */
function askOf(
  t: PolicyTimeline,
  line: FundLine,
  i: number,
  id: string,
  month: number,
  money: Record<string, number> = {}
): number {
  const fm = frameMoney(t, t.frameAt(month));
  return awardOf(t, line, i, month, money).asks.get(fm.pool.get(id)!) ?? 0;
}

/** The scan to run: the system's grouped serve, or the direct scan. */
const SCANS: [string, (ctx: StepCtx) => void][] = [
  ['grouped', (ctx) => serveLine(ctx)],
  ['direct', (ctx) => serveLine(ctx, { grouped: false })]
];

/**
 * A line of `apps` (in the order given, each applied a day after the last, in month 1) on
 * `finance`, the pools holding `money` (a function of the line, for asks), served in month 2 by
 * `scan`. Returns the starts, the ledger and the world.
 */
function serveOnce(
  finance: Finance,
  apps: { lot: number; bundle: string; kind?: ProjectKind; d?: number }[],
  money: (line: FundLine, t: PolicyTimeline) => Record<string, number>,
  scan: (ctx: StepCtx) => void
) {
  const t = oneMoneyTimeline(fundedMini(finance), finance);
  const w = worldWith(t, {});
  const { line, pools } = fundOf(w);
  joinLine(
    line,
    1,
    apps.map((a, n) => app(a.lot, a.kind ?? 'affordable', day(1, a.d ?? n + 1), a.bundle, t))
  );
  for (const [id, dollars] of Object.entries(money(line, t)))
    pools.received[poolRowOf(pools, id)] = dollars;
  const h = harness(w, 2, t);
  scan(h.ctx);
  return { ...h, world: w, line, pools, t };
}

const committedOf = (r: ReturnType<typeof serveOnce>, id: string) =>
  r.pools.committed[poolRowOf(r.pools, id)];

const AMPLE = 1e13;

describe.each(SCANS)('The City commits in order (%s scan)', (_name, scan) => {
  const [big, small] = bigSmall();
  /** Two small lots after `big`'s whose federal asks together are below big's. */
  const smallest = LOTS.slice(-2);

  it('of two applications the federal pool can both pay, with City money for the earlier only, the earlier is awarded and the later is not', () => {
    for (const [a, b] of [
      [big, small],
      [small, big]
    ]) {
      const r = serveOnce(
        twoStreams(),
        [
          { lot: a, bundle: FULL },
          { lot: b, bundle: FULL }
        ],
        (line, t) => ({
          federal: AMPLE,
          'state-a': AMPLE,
          'state-b': AMPLE,
          city: askOf(t, line, 0, 'city', 2)
        }),
        scan
      );
      expect(r.starts.map((s) => s.lot)).toEqual([a]);
      expect(r.line.gone[1]).toBe(0);
    }
  });

  it('with City money for the later only, neither is awarded, the money stays, and the next serving after City money arrives awards the earlier', () => {
    const r = serveOnce(
      twoStreams(),
      [
        { lot: big, bundle: FULL },
        { lot: small, bundle: FULL }
      ],
      (line, t) => {
        const citySmall = askOf(t, line, 1, 'city', 2);
        expect(citySmall).toBeLessThan(askOf(t, line, 0, 'city', 2));
        return { federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: citySmall };
      },
      scan
    );
    expect(r.starts).toEqual([]);
    expect(r.ledger).toEqual([]);
    const city = poolRowOf(r.pools, 'city');
    expect(r.pools.committed[city]).toBe(0);
    const had = r.pools.received[city];
    expect(had).toBe(askOf(r.t, r.line, 1, 'city', 2));
    // The next serving, after City money for the earlier arrives, awards it.
    r.pools.received[city] = had + askOf(r.t, r.line, 0, 'city', 3);
    const next = harness(r.world, 3, r.t);
    scan(next.ctx);
    expect(next.starts.map((s) => s.lot)[0]).toBe(big);
  });

  it('with City money for both and federal money for the later only, the later is awarded; the City money the earlier would take is not given to a third', () => {
    const [s1, s2] = smallest;
    const r = serveOnce(
      twoStreams(),
      [
        { lot: big, bundle: FULL },
        { lot: s1, bundle: FULL },
        { lot: s2, bundle: FULL }
      ],
      (line, t) => {
        const fed = [0, 1, 2].map((i) => askOf(t, line, i, 'federal', 2));
        const city = [0, 1, 2].map((i) => askOf(t, line, i, 'city', 2));
        expect(fed[1] + fed[2]).toBeLessThan(fed[0]);
        expect(city[2]).toBeGreaterThan(1);
        return {
          federal: fed[1] + fed[2],
          'state-a': AMPLE,
          'state-b': AMPLE,
          // enough for all three only if the first's share were offered to the third
          city: city[0] + city[1] + city[2] - 1
        };
      },
      scan
    );
    expect(r.starts.map((s) => s.lot)).toEqual([s1]);
    expect(Array.from(r.line.gone.subarray(0, 3))).toEqual([0, 1, 0]);
    // Only the award commits: the City's commitment to the first moves no pool.
    for (const id of ['federal', 'city'])
      expect(committedOf(r, id), id).toBe(askOf(r.t, r.line, 1, id, 2));
    expect(r.ledger.filter((e) => e.kind === 'lapse')).toEqual([]);
  });

  it('an application the City ceiling caps, and one whose federal programme is not offered, is passed over and a later one is awarded', () => {
    // federal 0.3: with state-b's award alone the City gap is 0.65 of the uncovered cost, over
    // the ceiling; with state-a's it is 0.5, under it.
    const capped = twoStreams({ fed: 0.3, sa: 0.2, sb: 0.05 });
    for (const first of ['fed-grant,sb-grant,city-grant', 'sa-grant,sb-grant,city-grant']) {
      const r = serveOnce(
        capped,
        [
          { lot: big, bundle: first },
          { lot: small, bundle: FULL }
        ],
        (line, t) => {
          const fm = frameMoney(t, t.frameAt(2));
          const bundle = fm.bundleIds(first)!;
          expect(fm.index.price('affordable', bundle, linePrototype(t, line, 0)).certain).toBe(
            false
          );
          return { federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: AMPLE };
        },
        scan
      );
      expect(r.starts.map((s) => s.lot)).toEqual([small]);
      expect(r.line.gone[0]).toBe(0);
    }
  });

  it('an application whose gap asks nothing of the City tier is awarded after the City has ended its commitments', () => {
    // federal 0.5 and state-a 0.5 cover the whole uncovered cost: the City grant asks nothing.
    const whole = twoStreams({ fed: 0.5, sa: 0.5 });
    const r = serveOnce(
      whole,
      [
        { lot: big, bundle: 'fed-grant,city-grant' },
        { lot: small, bundle: FULL }
      ],
      (line, t) => {
        expect(askOf(t, line, 1, 'city', 2)).toBe(0);
        expect(askOf(t, line, 0, 'city', 2)).toBeGreaterThan(0);
        return { federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: 0 };
      },
      scan
    );
    expect(r.starts.map((s) => s.lot)).toEqual([small]);
    expect(r.starts[0].funded!.programmes).toEqual(['fed-grant', 'sa-grant']);
    expect(committedOf(r, 'city')).toBe(0);
  });

  it('after the end no later application takes City money, though the City could cover it', () => {
    const r = serveOnce(
      twoStreams(),
      [
        { lot: big, bundle: FULL },
        { lot: small, bundle: FULL }
      ],
      (line, t) => ({
        federal: AMPLE,
        'state-a': AMPLE,
        'state-b': AMPLE,
        city: askOf(t, line, 1, 'city', 2)
      }),
      scan
    );
    expect(r.starts).toEqual([]);
    expect(committedOf(r, 'city')).toBe(0);
  });
  it('a market application behind one the City committed to but the federal pool could not pay is not offered that City money', () => {
    const fin = twoStreams();
    const lot = LOTS.find(
      (l) =>
        serveOnce(
          fin,
          [{ lot: l, bundle: 'city-guarantee', kind: 'market' }],
          () => ({ city: AMPLE }),
          scan
        ).starts.length === 1
    )!;
    const first = LOTS.find((l) => l !== lot)!;
    const served = (spare: number) =>
      serveOnce(
        fin,
        [
          { lot: first, bundle: FULL, d: 1 },
          { lot, bundle: 'city-guarantee', kind: 'market', d: 2 }
        ],
        (line, t) => ({
          federal: askOf(t, line, 0, 'federal', 2) - 1,
          'state-a': AMPLE,
          'state-b': AMPLE,
          city: askOf(t, line, 0, 'city', 2) + askOf(t, line, 1, 'city', 2) + spare
        }),
        scan
      );
    expect(served(-1).starts).toEqual([]);
    expect(served(0).starts.map((s) => s.lot)).toEqual([lot]);
  });

  it('a market application is served as it is with no affordable application in the line', () => {
    const fin = twoStreams();
    // A market row alone, then behind an affordable application the City cannot cover.
    const lot = LOTS.find((l) => {
      const alone = serveOnce(
        fin,
        [{ lot: l, bundle: 'city-guarantee', kind: 'market' }],
        () => ({ city: AMPLE }),
        scan
      );
      return alone.starts.length === 1;
    })!;
    expect(lot).toBeDefined();
    const holder = LOTS.find((l) => l !== lot)!;
    const money = (line: FundLine, t: PolicyTimeline, i: number) => ({
      federal: AMPLE,
      'state-a': AMPLE,
      'state-b': AMPLE,
      city: askOf(t, line, i, 'city', 2)
    });
    const alone = serveOnce(
      fin,
      [{ lot, bundle: 'city-guarantee', kind: 'market', d: 2 }],
      (line, t) => money(line, t, 0),
      scan
    );
    const behind = serveOnce(
      fin,
      [
        { lot: holder, bundle: FULL, d: 1 },
        { lot, bundle: 'city-guarantee', kind: 'market', d: 2 }
      ],
      (line, t) => money(line, t, 1),
      scan
    );
    expect(alone.starts).toHaveLength(1);
    // The view is the frame's (one object per run's timeline), so it is left out.
    const seen = (r: typeof alone) =>
      r.starts.map((s) => [s.lot, s.day, { ...s.funded!, view: null }]);
    expect(seen(behind)).toEqual(seen(alone));
    expect(behind.ledger).toEqual(alone.ledger);
  });
});

describe.each(SCANS)('State awards in serving (%s scan)', (_name, scan) => {
  const [big] = bigSmall();
  const one = (money: (line: FundLine, t: PolicyTimeline) => Record<string, number>) =>
    serveOnce(twoStreams(), [{ lot: big, bundle: FULL }], money, scan);

  it('takes the first listed state pool it can pay whole, and never two', () => {
    const r = one(() => ({ federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: AMPLE }));
    expect(r.starts[0].funded!.programmes).toEqual(['fed-grant', 'sa-grant', 'city-grant']);
    expect(committedOf(r, 'state-a')).toBeGreaterThan(0);
    expect(committedOf(r, 'state-b')).toBe(0);
  });

  it('a state pool short of the whole award is passed over for the next', () => {
    const r = one((line, t) => ({
      federal: AMPLE,
      'state-a': askOf(t, line, 0, 'state-a', 2) - 1,
      'state-b': AMPLE,
      city: AMPLE
    }));
    expect(r.starts[0].funded!.programmes).toEqual(['fed-grant', 'sb-grant', 'city-grant']);
    expect(committedOf(r, 'state-a')).toBe(0);
  });

  it('with every state pool short it is awarded, the City paying that part; it waits only if the City cannot', () => {
    const none = { 'state-a': 0, 'state-b': 0 };
    const r = one(() => ({ federal: AMPLE, ...none, city: AMPLE }));
    expect(r.starts[0].funded!.programmes).toEqual(['fed-grant', 'city-grant']);
    const withA = one(() => ({ federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: AMPLE }));
    const saAward = committedOf(withA, 'state-a');
    // the City's part is larger by the state award, to within rounding
    expect(
      Math.abs(committedOf(r, 'city') - committedOf(withA, 'city') - saAward)
    ).toBeLessThanOrEqual(1);
    const poor = one((line, t) => ({
      federal: AMPLE,
      ...none,
      city: askOf(t, line, 0, 'city', 2, none) - 1
    }));
    expect(poor.starts).toEqual([]);
  });

  // sec-design-state-bond: a policy's added state pool (id `u-`, kind state) is a state award
  // like a dataset stream's, tried after every dataset stream.
  const withAdded = (): Finance => {
    const f = twoStreams();
    return {
      ...f,
      pools: [...f.pools, pool('u-state', 'state')],
      programmes: [...f.programmes, grant('u-state-grant', 'u-state', 0.08)]
    };
  };
  const added = (money: (line: FundLine, t: PolicyTimeline) => Record<string, number>) =>
    serveOnce(withAdded(), [{ lot: big, bundle: `${FULL},u-state-grant` }], money, scan);
  const ample = { federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: AMPLE };

  it("takes one state award at most: the dataset's streams first, then a policy's added pool", () => {
    const r = added(() => ({ ...ample, 'u-state': AMPLE }));
    expect(r.starts[0].funded!.programmes).toEqual(['fed-grant', 'sa-grant', 'city-grant']);
    expect(committedOf(r, 'u-state')).toBe(0);
    const b = added(() => ({ ...ample, 'state-a': 0, 'u-state': AMPLE }));
    expect(b.starts[0].funded!.programmes).toEqual(['fed-grant', 'sb-grant', 'city-grant']);
    expect(committedOf(b, 'u-state')).toBe(0);
    const c = added(() => ({ ...ample, 'state-a': 0, 'state-b': 0, 'u-state': AMPLE }));
    expect(c.starts[0].funded!.programmes).toEqual(['fed-grant', 'city-grant', 'u-state-grant']);
    expect(committedOf(c, 'u-state')).toBeGreaterThan(0);
    expect(committedOf(c, 'state-a') + committedOf(c, 'state-b')).toBe(0);
  });

  it('with federal credits short it waits whatever the state pools hold', () => {
    const r = one((line, t) => ({
      federal: askOf(t, line, 0, 'federal', 2) - 1,
      'state-a': AMPLE,
      'state-b': AMPLE,
      city: AMPLE
    }));
    expect(r.starts).toEqual([]);
    expect(r.ledger).toEqual([]);
  });
});

describe('A state award is one programme in serving', () => {
  const [big] = bigSmall();
  // A policy's grant on the dataset stream state-a's pool, beside state-a's own grant.
  const withUserGrant = (): Finance => {
    const f = twoStreams();
    return { ...f, programmes: [...f.programmes, grant('u-sa-grant', 'state-a', 0.07)] };
  };
  const serve = (
    scan: (ctx: StepCtx) => void,
    money: (line: FundLine, t: PolicyTimeline) => Record<string, number>
  ) => serveOnce(withUserGrant(), [{ lot: big, bundle: `${FULL},u-sa-grant` }], money, scan);
  const ample = { federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: AMPLE };
  const cases: [string, (line: FundLine, t: PolicyTimeline) => Record<string, number>][] = [
    ['every pool ample', () => ample],
    ['state-a empty', () => ({ ...ample, 'state-a': 0 })],
    [
      'state-a short of its own grant',
      (line, t) => ({ ...ample, 'state-a': askOf(t, line, 0, 'state-a', 2) - 1, 'state-b': 0 })
    ]
  ];

  it.each(cases)(
    "%s: never the stream's grant with the policy's, and grouped equals direct",
    (_name, money) => {
      const [grouped, direct] = SCANS.map(([, scan]) => serve(scan, money));
      for (const r of [grouped, direct]) {
        expect(r.starts).toHaveLength(1);
        const progs = r.starts[0].funded!.programmes;
        expect(progs.includes('sa-grant') && progs.includes('u-sa-grant')).toBe(false);
        expect(
          progs.filter((id) => ['sa-grant', 'sb-grant', 'u-sa-grant'].includes(id)).length
        ).toBeLessThanOrEqual(1);
      }
      // As JSON: the funded record carries no typed state the scans must share.
      const seen = (r: typeof grouped) =>
        JSON.stringify({ starts: r.starts.map((s) => [s.lot, s.day, s.funded]), ledger: r.ledger });
      expect(seen(direct)).toBe(seen(grouped));
    }
  );

  it('takes the policy grant alone when state-a cannot pay its own grant but can pay it', () => {
    const r = serve(SCANS[0][1], (line, t) => ({
      ...ample,
      'state-a': askOf(t, line, 0, 'state-a', 2) - 1,
      'state-b': 0
    }));
    expect(r.starts[0].funded!.programmes).toEqual(['fed-grant', 'city-grant', 'u-sa-grant']);
  });
});

describe('The City commits in order, over months', () => {
  it('an application that is not awarded commits nothing, and the ledger identity holds after every step', () => {
    // Federal money limited, no City money: every application waits, nothing is committed.
    const fin = twoStreams({ fedPerYear: 30_000_000, lapse: true });
    const run = fundedMini(fin);
    const t = moneyTimeline(run, DEFAULT_POLICY4);
    let prev: StepSums | null = null;
    let waiting = 0;
    const r = runFunded(staticsOf(run), t, 1, 36, {
      afterStep(w, m, ledger) {
        prev = checkStep(ledger, w, t.frameAt(m).finance!, prev);
        const { line } = fundOf(w);
        for (let i = 0; i < line.n; i++)
          if (line.gone[i] === 0 && line.kind[i] === KIND_AFFORDABLE) waiting++;
      }
    });
    expect(waiting).toBeGreaterThan(0);
    expect(r.ledger.filter((e) => e.kind === 'commit')).toEqual([]);
    expect(r.events.filter((e) => e.kind === 'award')).toEqual([]);
  });

  it('federal money no award spent lapses on the pool next arrival date', () => {
    const PER_YEAR = 300_000_000;
    const fin = twoStreams({ fedPerYear: PER_YEAR, lapse: true });
    const run = fundedMini(fin);
    const t = moneyTimeline(run, DEFAULT_POLICY4);
    const w = worldWith(t, {});
    const { line, pools } = fundOf(w);
    moneyIn(harness(w, 1, t).ctx);
    const q = poolRowOf(pools, 'federal');
    expect(pools.received[q]).toBe(PER_YEAR);
    joinLine(line, 1, [app(LOTS[0], 'affordable', day(1, 1), FULL, t)]);
    pools.received[poolRowOf(pools, 'state-a')] = AMPLE;
    // The City has no money for it, so it is not awarded and nothing is committed.
    expect(askOf(t, line, 0, 'federal', 2)).toBeLessThanOrEqual(PER_YEAR);
    const served = harness(w, 2, t);
    serveLine(served.ctx);
    expect(served.starts).toEqual([]);
    expect(pools.committed[q]).toBe(0);
    // The next arrival date of the federal pool lapses all it holds.
    let m = 2;
    while (!(t.frameAt(m).finance?.lapses ?? []).some((l) => fin.pools[l.pool].id === 'federal'))
      m++;
    const next = harness(w, m, t);
    moneyIn(next.ctx);
    const lapse = next.ledger.filter((e) => e.kind === 'lapse' && e.pool === 'federal');
    expect(lapse.map((e) => e.dollars)).toEqual([PER_YEAR]);
    expect(pools.lapsed[q]).toBe(PER_YEAR);
  });
});

describe.each(SCANS)('Waiting (%s scan)', (_name, scan) => {
  const [big, small] = bigSmall();

  it('a row that has waited 60 months is in its place and is read before every later row', () => {
    const fin = twoStreams();
    const t = oneMoneyTimeline(fundedMini(fin), fin);
    const w = worldWith(t, {});
    const { line, pools } = fundOf(w);
    joinLine(line, 1, [app(big, 'affordable', day(1, 1), FULL, t)]);
    joinLine(line, 60, [app(small, 'affordable', day(60, 1), FULL, t, 60)]);
    // federal money for the earlier one only, City money for either
    pools.received[poolRowOf(pools, 'federal')] = askOf(t, line, 0, 'federal', 61);
    pools.received[poolRowOf(pools, 'state-a')] = AMPLE;
    pools.received[poolRowOf(pools, 'city')] = AMPLE;
    const h = harness(w, 61, t);
    scan(h.ctx);
    expect(h.starts.map((s) => s.lot)).toEqual([big]);
    expect(line.gone[1]).toBe(0);
  });

  it("adding money to any pool never takes an earlier application's federal money for a later one", () => {
    const fin = twoStreams();
    let cases = 0;
    for (const city of [0, 'small', 'big-1', AMPLE] as const)
      for (const state of [0, AMPLE]) {
        const r = serveOnce(
          fin,
          [
            { lot: big, bundle: FULL },
            { lot: small, bundle: FULL }
          ],
          (line, t) => {
            const none: Record<string, number> = state === 0 ? { 'state-a': 0, 'state-b': 0 } : {};
            const cityBig = askOf(t, line, 0, 'city', 2, none);
            const citySmall = askOf(t, line, 1, 'city', 2, none);
            return {
              federal: askOf(t, line, 0, 'federal', 2),
              'state-a': state,
              'state-b': state,
              city: city === 'small' ? citySmall : city === 'big-1' ? cityBig - 1 : city
            };
          },
          scan
        );
        expect(r.starts.map((s) => s.lot)).not.toContain(small);
        if (city === AMPLE) expect(r.starts.map((s) => s.lot)).toEqual([big]);
        cases++;
      }
    expect(cases).toBe(8);
  });
});

// sec-tests "The roster": who joins the line. Every roster here is hand-made: test values.
describe('The roster', () => {
  // Built once at collection, outside the tests' time budget (as serve.spec does).
  const bench = benchMoney(benchInput());
  const [big, small] = bigSmall();
  const third = LOTS.find((l) => l !== big && l !== small)!;
  const fourth = LOTS.find((l) => l !== big && l !== small && l !== third)!;

  /** A world on `fin` whose line holds a waiting affordable row of `waiting` homes on `fourth`. */
  function setup(fin: Finance, waiting: number, month = 1) {
    const t = oneMoneyTimeline(fundedMini(fin), fin);
    const w = worldWith(t, {});
    const { line } = fundOf(w);
    if (waiting > 0)
      joinLine(line, 1, [{ ...app(fourth, 'affordable', day(1, 1), FULL, t), units: waiting }]);
    const h = harness(w, month, t);
    const fm = frameMoney(t, t.frameAt(month));
    return { t, w, line, ctx: h.ctx, fm };
  }
  const sized = (lot: number, units: number, t: PolicyTimeline, d: number, month = 1) => ({
    ...app(lot, 'affordable', day(month, d), FULL, t, month),
    units
  });
  const lots = (a: Application[]) => a.map((x) => x.lot);
  const roster = (homes?: number): Finance => ({
    ...twoStreams({ fedPerYear: AMPLE }),
    ...(homes === undefined ? {} : { rosterHomes: homes })
  });

  it('with 500 on the roster and 450 waiting, applications of 100 and 80 give one joiner, the first', () => {
    const { t, line, ctx, fm } = setup(roster(500), 450);
    const apps = [sized(big, 100, t, 2), sized(small, 80, t, 3)];
    expect(lots(admit(ctx, fm, line, apps))).toEqual([big]);
    // tested in joining order, not in the order given
    expect(lots(admit(ctx, fm, line, [apps[1], apps[0]]))).toEqual([big]);
  });

  it('with 500 waiting neither joins; with no roster both join', () => {
    const full = setup(roster(500), 500);
    const apps = [sized(big, 100, full.t, 2), sized(small, 80, full.t, 3)];
    expect(admit(full.ctx, full.fm, full.line, apps)).toEqual([]);
    const none = setup(roster(), 5000);
    expect(lots(admit(none.ctx, none.fm, none.line, apps))).toEqual([big, small]);
  });

  it('a market application joins whatever waits', () => {
    const { t, line, ctx, fm } = setup(roster(500), 500);
    const m = app(big, 'market', day(1, 2), 'city-guarantee', t);
    expect(lots(admit(ctx, fm, line, [m]))).toEqual([big]);
  });

  /** What application `a` asks of the federal pool, every pool full, under `month`'s frame. */
  function fedAsk(t: PolicyTimeline, a: Application, month = 1): number {
    const fm = frameMoney(t, t.frameAt(month));
    const bundle = fm.bundleIds(a.bundle)!;
    const choice = t.frameAt(month).view.pre.choice;
    const proto = sizedPrototype(choice, a.btype, a.stories, a.units, a.cstep);
    const { set } = chooseStream(bundle, 'affordable', proto, a.units, () => Infinity, fm.index);
    return asksOf(fm.index, 'affordable', set, proto, a.units).get(fm.pool.get('federal')!)!;
  }

  it('one asking more of the federal pool than its largest arrival does not join; one asking exactly that arrival does', () => {
    const probe = setup(roster(), 0);
    const a = app(big, 'affordable', day(1, 2), FULL, probe.t);
    const ask = fedAsk(probe.t, a);
    expect(ask).toBeGreaterThan(0);
    for (const [perYear, joins] of [
      [ask, true],
      [ask - 1, false]
    ] as const) {
      const { line, ctx, fm } = setup(twoStreams({ fedPerYear: perYear }), 0);
      expect(admit(ctx, fm, line, [a]).length, `${perYear}`).toBe(joins ? 1 : 0);
    }
  });

  it('one asking more of the federal pool than holdYears times its largest arrival does not join; one asking exactly that does', () => {
    const HOLD = 2;
    const probe = setup(roster(), 0);
    const a = app(big, 'affordable', day(1, 2), FULL, probe.t);
    const ask = fedAsk(probe.t, a);
    expect(ask).toBeGreaterThan(0);
    for (const [perYear, joins] of [
      [ask / HOLD, true],
      [(ask - 1) / HOLD, false],
      [ask - 1, true]
    ] as const) {
      const { line, ctx, fm } = setup(twoStreams({ fedPerYear: perYear, holdYears: HOLD }), 0);
      const q = fm.pool.get('federal')!;
      expect(federalLimits(fm, ctx.frame.finance!, ctx.firstDay).get(q)).toBe(HOLD * perYear);
      expect(admit(ctx, fm, line, [a]).length, `${perYear}`).toBe(joins ? 1 : 0);
    }
  });

  it('under a policy that halves the federal pool the limit halves from the policy month', () => {
    const PER_YEAR = 600_000_000;
    // The market guarantee is left out: the lever build asks a term the fixture does not source.
    // The terms are the ones `buildFinance` resolves, as a real dataset has them, so the money
    // key of months 12 and 13 is the same and only the inflows differ (the frame id leaves them
    // out).
    const both = twoStreams({ fedPerYear: PER_YEAR });
    const fin: Finance = {
      ...both,
      programmes: both.programmes.filter((g) => g.reach === 'affordable'),
      terms: resolveTerms(MARKET_TERMS, {})
    };
    const halving: Policy = {
      id: 'half',
      label: 'half',
      preset: null,
      on: true,
      where: { tag: 'baseline' },
      spans: [
        span(asOf, 13, null, {
          tag: 'scales',
          entries: [{ pool: 'federal', from: monthFirstDay(asOf, 13), scale: 0.5 }]
        })
      ]
    };
    const t = moneyTimeline(fundedMini(fin), miniDoc(halving));
    // The case at issue: the two months share one frame id, and so one FrameMoney.
    expect(t.frameAt(13).id).toBe(t.frameAt(12).id);
    const fedQ = (m: number) => frameMoney(t, t.frameAt(m)).pool.get('federal')!;
    const limitAt = (m: number) =>
      federalLimits(frameMoney(t, t.frameAt(m)), t.frameAt(m).finance!, monthFirstDay(asOf, m)).get(
        fedQ(m)
      );
    expect(limitAt(12)).toBe(PER_YEAR);
    expect(limitAt(13)).toBe(PER_YEAR / 2);
    // An application asking between the two joins in month 12 and not in month 13.
    const lot = LOTS.find((l) => {
      const ask = fedAsk(t, app(l, 'affordable', day(1, 2), FULL, t));
      return ask > PER_YEAR / 2 && ask <= PER_YEAR;
    });
    if (lot === undefined) {
      // No lot of the mini city asks between them at its size: hand-size one.
      const a = app(big, 'affordable', day(1, 2), FULL, t);
      const perHome = fedAsk(t, a) / a.units;
      const units = Math.ceil((0.75 * PER_YEAR) / perHome);
      for (const [m, joins] of [
        [12, 1],
        [13, 0]
      ] as const) {
        const w = worldWith(t, {});
        const ctx = harness(w, m, t).ctx;
        const x = { ...app(big, 'affordable', day(m, 2), FULL, t, m), units };
        expect(admit(ctx, frameMoney(t, t.frameAt(m)), fundOf(w).line, [x]).length).toBe(joins);
      }
      return;
    }
    for (const [m, joins] of [
      [12, 1],
      [13, 0]
    ] as const) {
      const w = worldWith(t, {});
      const ctx = harness(w, m, t).ctx;
      const x = app(lot, 'affordable', day(m, 2), FULL, t, m);
      expect(admit(ctx, frameMoney(t, t.frameAt(m)), fundOf(w).line, [x]).length).toBe(joins);
    }
  });

  /**
   * A lot whose affordable application joins in month m0 without a roster and whose new spell from
   * the next month's first day applies in month `again` with `pick(m0, again)`; then, on a roster
   * held full by another row, it is turned away in m0 and applies again in `again` once room is
   * made. Checks the spell, that no row appears before `again`, and that the plan after the turn
   * away is `again` (no pass lost to the month's applications having been made).
   */
  function turnedAway(pick: (m0: number, again: number) => boolean) {
    // Without a roster: the month its affordable application joins.
    const fin = roster();
    const t = oneMoneyTimeline(fundedMini(fin), fin);
    const joinedAt = (w: World, lot: number, from: number, to: number): number => {
      const { line } = fundOf(w);
      for (let m = from; m <= to; m++) {
        const before = line.n;
        applyLots(harness(w, m, t).ctx, Int32Array.of(lot));
        for (let i = before; i < line.n; i++) if (line.kind[i] === KIND_AFFORDABLE) return m;
      }
      return 0;
    };
    const capped: Finance = { ...fin, rosterHomes: 10 };
    const tc = oneMoneyTimeline(fundedMini(capped), capped);
    /** The month the new spell from month m0 + 1's first day applies in (clock read through 240). */
    const respellMonth = (w: World, lot: number, m0: number): number => {
      const ctx = harness(w, m0, tc).ctx;
      const spell = { ...spellsOf(ctx, lot).affordable, r: monthLastDay(asOf, m0) };
      const c = kindClock(statics, tc, 240, seedHash(SEED), spell, 'affordable');
      return c.day === null ? 0 : c.month;
    };
    let lot = -1;
    let m0 = 0;
    let again = 0;
    for (const l of LOTS) {
      const m = joinedAt(worldWith(t, {}), l, 1, 240);
      if (m === 0) continue;
      const r = respellMonth(worldWith(tc, {}), l, m);
      if (r > 0 && pick(m, r)) {
        lot = l;
        m0 = m;
        again = r;
        break;
      }
    }
    expect(lot).toBeGreaterThanOrEqual(0);
    // With the roster full, it is turned away in month m0, and its kind starts a new spell on
    // the next month's first day; it holds no place meanwhile.
    const w = worldWith(tc, {});
    const { line } = fundOf(w);
    const other = LOTS.find((l) => l !== lot)!;
    joinLine(line, 1, [{ ...app(other, 'affordable', day(1, 1), FULL, tc), units: 10 }]);
    const tAt = (m: number) => harness(w, m, tc).ctx;
    const rowsOf = (l: number) => {
      const out: number[] = [];
      for (let i = 0; i < line.n; i++)
        if (line.lot[i] === l && line.kind[i] === KIND_AFFORDABLE) out.push(i);
      return out;
    };
    for (let m = 1; m <= m0; m++) applyLots(tAt(m), Int32Array.of(lot));
    expect(rowsOf(lot)).toEqual([]);
    expect(spellOf(line, lot, KIND_AFFORDABLE, 0)).toBe(monthLastDay(asOf, m0));
    // Planned again after the turn away: the new spell's month, never lost to month m0.
    line.gone[0] = 1;
    line.version++;
    expect(planLotMonth(tAt(m0), lot)).toBe(again);
    // Room made: it applies again when the new spell's month comes, and joins then.
    for (let m = m0 + 1; m <= 240; m++) {
      applyLots(tAt(m), Int32Array.of(lot));
      if (m < again) expect(rowsOf(lot), `month ${m}`).toEqual([]);
    }
    const rows = rowsOf(lot);
    expect(rows.length).toBe(1);
    expect(line.month[rows[0]]).toBe(again);
  }

  it('one turned away starts a new spell on the next month first day and applies again when that spell comes', () => {
    turnedAway((m0, again) => again > m0 + 1);
  });

  it('one turned away whose new spell would pass at once applies in the next month and is not lost', () => {
    turnedAway((m0, again) => again === m0 + 1);
  });

  it('one the size rule turns away starts a new spell on the next month first day', () => {
    const fin = roster();
    const t = oneMoneyTimeline(fundedMini(fin), fin);
    // The federal pool too small for any application: the size rule turns every one away.
    const small = twoStreams({ fedPerYear: 1 });
    const ts = oneMoneyTimeline(fundedMini(small), small);
    let checked = 0;
    for (const lot of LOTS.slice(0, 8)) {
      const w = worldWith(t, {});
      const ws = worldWith(ts, {});
      for (let m = 1; m <= 240; m++) {
        const { line } = fundOf(w);
        const before = line.n;
        applyLots(harness(w, m, t).ctx, Int32Array.of(lot));
        applyLots(harness(ws, m, ts).ctx, Int32Array.of(lot));
        let joined = false;
        for (let i = before; i < line.n; i++) if (line.kind[i] === KIND_AFFORDABLE) joined = true;
        if (!joined) continue;
        const lineS = fundOf(ws).line;
        for (let i = 0; i < lineS.n; i++)
          expect(lineS.lot[i] === lot && lineS.kind[i] === KIND_AFFORDABLE).toBe(false);
        expect(spellOf(lineS, lot, KIND_AFFORDABLE, 0)).toBe(monthLastDay(asOf, m));
        checked++;
        break;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('one turned away again while the roster stays full starts another spell each time', () => {
    const fin: Finance = { ...roster(), rosterHomes: 10 };
    const tc = oneMoneyTimeline(fundedMini(fin), fin);
    const w = worldWith(tc, {});
    const { line } = fundOf(w);
    const [big] = bigSmall();
    const lot = LOTS.find((l) => l !== big)!;
    joinLine(line, 1, [{ ...app(big, 'affordable', day(1, 1), FULL, tc), units: 10 }]);
    const spells: number[] = [];
    for (let m = 1; m <= 240; m++) {
      const before = spellOf(line, lot, KIND_AFFORDABLE, 0);
      applyLots(harness(w, m, tc).ctx, Int32Array.of(lot));
      const after = spellOf(line, lot, KIND_AFFORDABLE, 0);
      if (after !== before) {
        expect(after).toBe(monthLastDay(asOf, m));
        spells.push(m);
      }
    }
    for (let i = 0; i < line.n; i++)
      expect(line.lot[i] === lot && line.kind[i] === KIND_AFFORDABLE).toBe(false);
    expect(spells.length).toBeGreaterThan(1);
  });

  it('with federal credits withdrawn the line fills to the roster and stays there', () => {
    // On the bench city, its federal programmes offered only after the run: no affordable
    // application can be awarded.
    const R = 3000;
    const off = (f: Finance): Finance => ({
      ...f,
      programmes: f.programmes.map((g) =>
        g.pool === 'federal' ? { ...g, from: bench.asOf + 100_000 } : g
      )
    });
    const st = staticsOf(bench);
    const waitingHomes = (f: Finance) => {
      const t = oneMoneyTimeline({ ...bench, finance: f }, f);
      const homes: number[] = [];
      let most = 0;
      const r = runFunded(st, t, 1, 120, {
        ledger: false,
        afterStep(w) {
          const { line } = fundOf(w);
          let h = 0;
          for (let i = 0; i < line.n; i++)
            if (line.gone[i] === 0 && line.kind[i] === KIND_AFFORDABLE) {
              h += line.units[i];
              most = Math.max(most, line.units[i]);
            }
          homes.push(h);
        }
      });
      expect(r.events.filter((e) => e.kind === 'award' && e.month > 0)).toEqual([]);
      return { homes, most };
    };
    const { homes, most } = waitingHomes({ ...off(bench.finance!), rosterHomes: R });
    const full = homes.findIndex((h) => h >= R);
    expect(full).toBeGreaterThanOrEqual(0);
    // Each joiner came in below the roster, so the line never passes it by a whole application,
    // and once full it stays near it: rows leave only when their lots start ordinarily.
    for (const h of homes) expect(h).toBeLessThan(R + most);
    for (const h of homes.slice(full)) expect(h).toBeGreaterThanOrEqual(R - 2 * most);
    // Not vacuous: with no roster the line grows past it.
    expect(Math.max(...waitingHomes(off(bench.finance!)).homes)).toBeGreaterThanOrEqual(R + most);
  });

  it('a re-make of a waiting application keeps its place with the roster full, and over the size rule', () => {
    // sb-grant is offered from month 13: the money changes and every waiting row is re-made.
    const withLater = (fedPerYear: number): Finance => {
      const f = twoStreams({ fedPerYear });
      return {
        ...f,
        rosterHomes: 1,
        programmes: f.programmes.map((g) =>
          g.id === 'sb-grant' ? { ...g, from: monthFirstDay(asOf, 13) } : g
        )
      };
    };
    const remakeAt13 = (fedPerYear: number, lot: number) => {
      const fin = withLater(fedPerYear);
      const t = oneMoneyTimeline(fundedMini(fin), fin);
      const w = worldWith(t, {});
      const { line } = fundOf(w);
      joinLine(line, 1, [
        app(lot, 'affordable', day(1, 1), 'fed-grant,sa-grant,city-grant', t),
        app(
          third === lot ? fourth : third,
          'affordable',
          day(1, 2),
          'fed-grant,sa-grant,city-grant',
          t
        )
      ]);
      policyChanged(harness(w, 13, t).ctx);
      return { w, line };
    };
    // A lot whose row is re-made, not lapsed, with ample federal money.
    const lot = LOTS.find((l) => remakeAt13(AMPLE, l).line.gone[0] === 0)!;
    expect(lot).toBeDefined();
    const kept = remakeAt13(AMPLE, lot);
    expect(Array.from(kept.line.gone.subarray(0, 2))).toEqual([0, 0]);
    expect(kept.line.lot[0]).toBe(lot);
    expect(kept.line.bundle[0]).toBe(FULL);
    // A federal pool of one dollar a year: the re-made row is over the size rule and keeps its
    // place all the same (no waiting application leaves the line for its size).
    const over = remakeAt13(1, lot);
    expect(Array.from(over.line.gone.subarray(0, 2))).toEqual([0, 0]);
    expect(over.line.lot[0]).toBe(lot);
    expect(over.line.bundle[0]).toBe(FULL);
  });
});

// sec-design-p4 and sec-design-city-last: a waiting application over the size rule under the
// policy in force that month keeps its place, is not counted for the cap and is passed over in
// serving; when a later step restores the pool it is counted and served again. Production terms:
// months 12, 13 and 25 share one frame id, and only their inflows differ.
describe('A waiting application over the size rule', () => {
  const [big, small] = bigSmall();
  const PER_YEAR = 600_000_000;
  const both = twoStreams({ fedPerYear: PER_YEAR });
  const base: Finance = {
    ...both,
    programmes: both.programmes.filter((g) => g.reach === 'affordable'),
    terms: resolveTerms(MARKET_TERMS, {})
  };
  /** Federal credits halved from month 13 through month 24, then restored. */
  const halving: Policy = {
    id: 'half',
    label: 'half',
    preset: null,
    on: true,
    where: { tag: 'baseline' },
    spans: [
      span(asOf, 13, 24, {
        tag: 'scales',
        entries: [{ pool: 'federal', from: monthFirstDay(asOf, 13), scale: 0.5 }]
      })
    ]
  };
  const timelineOf = (f: Finance) => moneyTimeline(fundedMini(f), miniDoc(halving));
  /** What an application of `units` homes on `lot` asks of the federal pool, every pool full. */
  const fedAskOf = (t: PolicyTimeline, lot: number, units: number): number => {
    const a = { ...app(lot, 'affordable', day(1, 1), FULL, t), units };
    const fm = frameMoney(t, t.frameAt(1));
    const choice = t.frameAt(1).view.pre.choice;
    const proto = sizedPrototype(choice, a.btype, a.stories, a.units, a.cstep);
    const { set } = chooseStream(
      fm.bundleIds(FULL)!,
      'affordable',
      proto,
      units,
      () => Infinity,
      fm.index
    );
    return asksOf(fm.index, 'affordable', set, proto, units).get(fm.pool.get('federal')!)!;
  };
  /** Homes on `big` asking three quarters of the yearly arrival: over only under the halving. */
  const overUnits = (t: PolicyTimeline): number => {
    const per = fedAskOf(t, big, 100) / 100;
    const u = Math.round((0.75 * PER_YEAR) / per);
    const ask = fedAskOf(t, big, u);
    expect(ask).toBeGreaterThan(PER_YEAR / 2);
    expect(ask).toBeLessThanOrEqual(PER_YEAR);
    return u;
  };

  it('is not counted for the cap while over, and is counted again once the pool is restored', () => {
    const fin: Finance = { ...base, rosterHomes: 100 };
    const t = timelineOf(fin);
    expect(t.frameAt(13).id).toBe(t.frameAt(12).id);
    const u = overUnits(t);
    expect(u).toBeGreaterThanOrEqual(100);
    const joins = (m: number): number => {
      const w = worldWith(t, {});
      const { line } = fundOf(w);
      joinLine(line, 1, [{ ...app(big, 'affordable', day(1, 1), FULL, t), units: u }]);
      const ctx = harness(w, m, t).ctx;
      const x = { ...app(small, 'affordable', day(m, 2), FULL, t, m), units: 10 };
      return admit(ctx, frameMoney(t, t.frameAt(m)), line, [x]).length;
    };
    expect(joins(12)).toBe(0);
    expect(joins(13)).toBe(1);
    expect(joins(25)).toBe(0);
  });

  describe.each(SCANS)('in serving (%s scan)', (_name, scan) => {
    it('is passed over without ending the City commitments while over, and read again once restored', () => {
      const t = timelineOf(base);
      const u = overUnits(t);
      const served = (m: number) => {
        const w = worldWith(t, {});
        const { line, pools } = fundOf(w);
        joinLine(line, 1, [
          { ...app(big, 'affordable', day(1, 1), FULL, t), units: u },
          app(small, 'affordable', day(1, 2), FULL, t)
        ]);
        const cityBig = askOf(t, line, 0, 'city', m);
        const citySmall = askOf(t, line, 1, 'city', m);
        expect(citySmall).toBeLessThan(cityBig);
        for (const [id, dollars] of Object.entries({
          federal: AMPLE,
          'state-a': AMPLE,
          'state-b': AMPLE,
          city: citySmall
        }))
          pools.received[poolRowOf(pools, id)] = dollars;
        const h = harness(w, m, t);
        scan(h.ctx);
        return { starts: h.starts.map((s) => s.lot), line };
      };
      // Not over: the City cannot cover it, so its commitments end and the later one waits.
      expect(served(12).starts).toEqual([]);
      // Over: passed over, no commitment, no end; the later one is awarded; it keeps its place.
      const over = served(13);
      expect(over.starts).toEqual([small]);
      expect(over.line.gone[0]).toBe(0);
      // Restored: read in its place again.
      expect(served(25).starts).toEqual([]);
    });
  });
});

describe.each(SCANS)('The City tier is one pot in serving (%s scan)', (_name, scan) => {
  /** `twoStreams` with the City grant split over two City pools of equal weight. */
  const twoCities = (): Finance => {
    const base = twoStreams();
    return {
      ...base,
      pools: [...base.pools, pool('city-2', 'goBond')],
      programmes: [
        ...base.programmes.map((g) =>
          g.id === 'city-grant' ? { ...g, instrument: { kind: 'grant' as const, share: 0.25 } } : g
        ),
        grant('city-2-grant', 'city-2', 0.25)
      ]
    };
  };
  const BOTH = `${FULL},city-2-grant`;
  const [big] = bigSmall();

  /** The one row served with the City pools holding `held(pot)` of the pot `pot`. */
  function serveHeld(held: (pot: number) => [number, number]) {
    let pot = 0;
    const r = serveOnce(
      twoCities(),
      [{ lot: big, bundle: BOTH }],
      (line, t) => {
        pot = askOf(t, line, 0, 'city', 2) + askOf(t, line, 0, 'city-2', 2);
        const [a, b] = held(pot);
        return { federal: AMPLE, 'state-a': AMPLE, 'state-b': AMPLE, city: a, 'city-2': b };
      },
      scan
    );
    // The ledger identities, pool by pool: the money set by hand enters as 'in' events.
    const ins: LedgerEvent[] = [];
    for (let q = 0; q < r.pools.n; q++)
      if (r.pools.received[q] > 0)
        ins.push({
          day: monthFirstDay(asOf, 2),
          pool: r.pools.id[q],
          programme: null,
          kind: 'in',
          dollars: r.pools.received[q]
        });
    checkStep([...ins, ...r.ledger], r.world, r.t.frameAt(2).finance!, null);
    // The ledger's commits are each pool's committed money, and no pool pays more than it holds.
    for (const id of ['federal', 'state-a', 'state-b', 'city', 'city-2']) {
      const q = poolRowOf(r.pools, id);
      const commits = r.ledger
        .filter((e) => e.kind === 'commit' && e.pool === id)
        .reduce((s, e) => s + e.dollars, 0);
      expect(r.pools.committed[q], id).toBe(commits);
      expect(r.pools.received[q] - r.pools.committed[q], id).toBeGreaterThanOrEqual(0);
    }
    return { r, pot };
  }

  it('pools holding 30 and 100 of a pot of 100 pay 30 and 70', () => {
    const { r, pot } = serveHeld((p) => [Math.round(0.3 * p), p]);
    expect(r.starts.map((s) => s.lot)).toEqual([big]);
    expect(committedOf(r, 'city')).toBe(Math.round(0.3 * pot));
    expect(committedOf(r, 'city-2')).toBe(pot - Math.round(0.3 * pot));
  });

  it('pools holding 30 and 60 of a pot of 100: no award, nothing committed', () => {
    const { r } = serveHeld((p) => [Math.round(0.3 * p), Math.round(0.6 * p)]);
    expect(r.starts).toEqual([]);
    expect(r.ledger.filter((e) => e.kind === 'commit')).toEqual([]);
  });
});

describe('Pool closing reads the one pot', () => {
  /** `twoStreams` with a second City pool whose one arrival was on the dataset date. */
  const withOld = (): Finance => {
    const base = twoStreams();
    return {
      ...base,
      pools: [
        ...base.pools,
        pool('city-old', 'generalRevenue', [{ kind: 'once', day: asOf, dollars: 1 }])
      ],
      programmes: [
        ...base.programmes.map((g) =>
          g.id === 'city-grant' ? { ...g, instrument: { kind: 'grant' as const, share: 0.25 } } : g
        ),
        grant('city-old-grant', 'city-old', 0.25)
      ]
    };
  };
  const BOTH = `${FULL},city-old-grant`;
  const [big, small] = bigSmall();
  const shutOf = (w: World, id: string): boolean => {
    const { pools } = fundOf(w);
    for (let k = 0; k < pools.shutN; k++) if (pools.id[pools.shutRow[k]] === id) return true;
    return false;
  };

  it('a City pool past its last arrival holding less than its part of every gap stays open, pays what it holds, and closes under a dollar', () => {
    const fin = withOld();
    const t = oneMoneyTimeline(fundedMini(fin), fin);
    const w = worldWith(t, {});
    const { line, pools } = fundOf(w);
    joinLine(line, 1, [
      app(big, 'affordable', day(1, 1), BOTH, t),
      app(small, 'affordable', day(1, 2), BOTH, t)
    ]);
    const part = Math.min(askOf(t, line, 0, 'city-old', 2), askOf(t, line, 1, 'city-old', 2));
    expect(part).toBeGreaterThan(2);
    const held = Math.floor(part / 2);
    const set = (id: string, dollars: number) => {
      const q = poolRowOf(pools, id);
      pools.received[q] = pools.committed[q] + dollars;
    };
    for (const id of ['federal', 'state-a', 'state-b']) set(id, AMPLE);
    set('city', 0);
    set('city-old', held);
    // Month 2: past city-old's last arrival, it holds less than its part of every waiting gap,
    // and the City cannot cover either gap: nothing is awarded, and city-old stays open.
    const m2 = harness(w, 2, t);
    serveLine(m2.ctx, { closing: true });
    expect(m2.starts).toEqual([]);
    expect(shutOf(w, 'city-old')).toBe(false);
    // Month 3: the other City pool has money; the first row is awarded, city-old paying all it
    // holds.
    set('city', AMPLE);
    const m3 = harness(w, 3, t);
    serveLine(m3.ctx, { closing: true });
    expect(m3.starts.length).toBeGreaterThan(0);
    expect(
      m3.ledger
        .filter((e) => e.kind === 'commit' && e.pool === 'city-old')
        .reduce((x, e) => x + e.dollars, 0)
    ).toBe(held);
    expect(shutOf(w, 'city-old')).toBe(false);
    // Holding less than a dollar with a row still asking it, it closes.
    set('city', 0);
    const third = LOTS.find((l) => l !== big && l !== small)!;
    joinLine(line, 3, [app(third, 'affordable', day(3, 1), BOTH, t)]);
    const q = poolRowOf(pools, 'city-old');
    expect(pools.received[q] - pools.committed[q] - pools.spentGrant[q]).toBeLessThan(1);
    expect(line.gone.subarray(0, line.n).some((g) => g === 0)).toBe(true);
    serveLine(harness(w, 4, t).ctx, { closing: true });
    expect(shutOf(w, 'city-old')).toBe(true);
  });
});
