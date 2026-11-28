// City money last and the state award (money-limited spec, sec-design-city-last,
// sec-design-state-awards; sec-tests "City money last", "Waiting" and "State awards"). A month's
// serving reads the line once, in order: a waiting affordable application whose federal money is
// there holds it, with the state award it can have, out of what later applications are offered;
// the City tier pays, in line order, each holder whose whole gap it covers. Every finance here is
// built by hand with two state streams: test values, not data.
import { describe, expect, it } from 'vitest';
import { allowedCount, capFrom, mostHomes, optionHomes } from '$lib/sim/choice/choose';
import { awardSet, lineKey, type Award } from '$lib/sim/world/rules/funding';
import type { SimInput } from '$lib/sim/world/input/types';
import type { LedgerEvent } from '$lib/sim/world/types';
import type { Day } from '$lib/timelapse/time';
import type { Inflow, Pool, Programme, ProjectKind } from '$lib/timelapse/types';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';
import { addProject } from '../columns';
import { monthFirstDay, monthLastDay } from '../months';
import type { PolicyTimeline } from '../policy/frame';
import { staticsOf } from '../statics';
import { ORIGIN_SIM, type FundedStart, type StepCtx, type StepSink, type World } from '../types';
import { withFunding } from '../world';
import { joinLine, type Application } from './apply';
import { KIND_AFFORDABLE, KIND_MARKET, fundOf, poolRowOf, type FundLine } from './columns';
import { frameMoney } from './frame-money';
import { linePrototype, priceTag, sizedPrototype } from './line-price';
import { moneyIn } from './pools';
import { serveLine } from './serve';
import { createFundingSystem } from './system';
import { fundedMini, moneyTimeline, oneMoneyTimeline, runFunded } from './test/fixtures';
import { checkStep, type StepSums } from './test/identities';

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
 * a yearly inflow of `fedPerYear`.
 */
function twoStreams(
  o: { fed?: number; sa?: number; sb?: number; lapse?: boolean; fedPerYear?: number } = {}
): Finance {
  const fedPool = pool('federal', 'federal', [
    { kind: 'yearly', from: asOf, to: null, dollarsPerYear: o.fedPerYear ?? 0 }
  ]);
  if (o.lapse) fedPool.lapse = 'yearly';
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

describe.each(SCANS)('City money last (%s scan)', (_name, scan) => {
  const [big, small] = bigSmall();

  it('of two applications that both have their federal money, with City money for one, the earlier is awarded', () => {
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
          city: Math.max(askOf(t, line, 0, 'city', 2), askOf(t, line, 1, 'city', 2))
        }),
        scan
      );
      expect(r.starts.map((s) => s.lot)).toEqual([a]);
    }
  });

  it('with federal money for one application only, the earlier holds it and the later is not awarded even when the City could cover it', () => {
    const r = serveOnce(
      twoStreams(),
      [
        { lot: big, bundle: FULL },
        { lot: small, bundle: FULL }
      ],
      (line, t) => {
        const fedBig = askOf(t, line, 0, 'federal', 2);
        const fedSmall = askOf(t, line, 1, 'federal', 2);
        expect(fedSmall).toBeLessThanOrEqual(fedBig);
        // the City covers the later one only
        const citySmall = askOf(t, line, 1, 'city', 2);
        expect(citySmall).toBeLessThan(askOf(t, line, 0, 'city', 2));
        return { federal: fedBig, 'state-a': AMPLE, 'state-b': AMPLE, city: citySmall };
      },
      scan
    );
    expect(r.starts).toEqual([]);
    expect(r.ledger).toEqual([]);
    for (const id of ['federal', 'state-a', 'state-b', 'city']) expect(committedOf(r, id)).toBe(0);
    expect(Array.from(r.line.gone.subarray(0, 2))).toEqual([0, 0]);
  });

  it('a holder the City cannot cover is passed over and a later holder it can cover is awarded', () => {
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
    expect(r.starts.map((s) => s.lot)).toEqual([small]);
    expect(r.line.gone[0]).toBe(0);
  });

  it('an application the City ceiling caps holds nothing, nor one whose federal programme is not offered; a later one is awarded', () => {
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
          // federal enough for the later one only
          return {
            federal: askOf(t, line, 1, 'federal', 2),
            'state-a': AMPLE,
            'state-b': AMPLE,
            city: AMPLE
          };
        },
        scan
      );
      expect(r.starts.map((s) => s.lot)).toEqual([small]);
    }
  });

  it('a holder takes its state award out of what later applications are offered, though not awarded', () => {
    const r = serveOnce(
      twoStreams(),
      [
        { lot: big, bundle: FULL },
        { lot: small, bundle: FULL }
      ],
      (line, t) => ({
        federal: AMPLE,
        // state-a pays one award: the earlier holder's
        'state-a': askOf(t, line, 0, 'state-a', 2),
        'state-b': AMPLE,
        // the City covers the later one only, with state-b's award
        city: askOf(t, line, 1, 'city', 2, { 'state-a': 0 })
      }),
      scan
    );
    expect(r.starts.map((s) => s.lot)).toEqual([small]);
    expect(r.starts[0].funded!.programmes).toEqual(['fed-grant', 'sb-grant', 'city-grant']);
    expect(committedOf(r, 'state-a')).toBe(0);
    expect(committedOf(r, 'state-b')).toBeGreaterThan(0);
  });

  it('a market application is served as it is with no affordable application in the line', () => {
    const fin = twoStreams();
    // A market row alone, then behind an affordable holder the City cannot cover.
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

describe('City money last over months', () => {
  it('a holder that is not awarded commits nothing, and the ledger identity holds after every step', () => {
    // Federal money limited, no City money: every holder waits, nothing is committed.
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

  it('federal money a holder took and no award spent lapses on the pool next arrival date', () => {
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
    // The holder takes its federal money; the City has none, so it is not awarded.
    expect(askOf(t, line, 0, 'federal', 2)).toBeLessThanOrEqual(PER_YEAR);
    const served = harness(w, 2, t);
    serveLine(served.ctx);
    expect(served.starts).toEqual([]);
    expect(pools.committed[q]).toBe(0);
    // The next arrival date of the federal pool lapses all it holds, the held money with it.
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
