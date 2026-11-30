// world-funding Task 6: serving and the award (spec rules 10, 11).
import { describe, expect, it } from 'vitest';
import { allowedCount, capFrom, mostHomes, optionHomes } from '$lib/sim/choice/choose';
import { MARKET_TERMS, projectDollars, prototypeFor, resolveTerms } from '$lib/sim/finance';
import { BUILDING_TYPES } from '$lib/sim/choice/types';
import { pathwayFrom } from '$lib/sim/world/rules/stages';
import { awardSet, coverageLevel, lineKey, type Award } from '$lib/sim/world/rules/funding';
import { miniFinance } from '$lib/sim/world/fixtures/mini-finance';
import type { LedgerEvent } from '$lib/sim/world/types';
import { seedHash, streamOf } from '$lib/sim/world/rules/rng';
import type { SimInput } from '$lib/sim/world/input/types';
import { LEGACY_UNCAPPED_DOLLARS } from '$lib/timelapse/model';
import type { Day } from '$lib/timelapse/time';
import { PATHWAYS, type Pathway, type ProjectKind } from '$lib/timelapse/types';
import { addProject, ensureLot, lotRow } from '../columns';
import { monthFirstDay, monthLastDay, monthOfDay } from '../months';
import type { PolicyTimeline } from '../policy/frame';
import { lotEntity, ordinaryStart } from '../rates';
import { staticsOf } from '../statics';
import { runWorld } from '../test/run';
import {
  LOT_DONE,
  ORIGIN_SIM,
  type FundedStart,
  type StepCtx,
  type StepSink,
  type World,
  type WorldEvent
} from '../types';
import { withFunding } from '../world';
import { joinLine, type Application } from './apply';
import { KIND_AFFORDABLE, KIND_MARKET, fundOf, poolRowOf, type FundLine } from './columns';
import { frameMoney } from './frame-money';
import { lineIndex } from './line-index';
import { linePrototype, rowPriceTag } from './line-price';
import { priceTag, sizedPrototype } from '../sized-price';
import { availableOf, heldOf, moneyOnEvent } from './pools';
import { awardDay, fundedStartOf, serveLine } from './serve';
import { createFundingSystem } from './system';
import { benchFunded } from './test/cities.node';
import {
  MONEY_MONTHS,
  fundedMini,
  moneyTimeline,
  oneMoneyTimeline,
  runFunded
} from './test/fixtures';

type Finance = NonNullable<SimInput['finance']>;

const input = fundedMini();
const statics = staticsOf(input);
const fin = miniFinance(input.asOf);
const timeline = oneMoneyTimeline(input, fin);
const AFF = 'm-city-grant,federal-grant';
const SEED = 7;

/** Every log line of one serve: starts, awards, other events and ledger events, in order. */
type Line =
  | { what: 'start'; lot: number; row: number; day: Day; funded: FundedStart | null }
  | { what: 'event'; e: WorldEvent }
  | { what: 'ledger'; e: LedgerEvent };

interface Harness {
  ctx: StepCtx;
  log: Line[];
  starts: () => { lot: number; row: number; day: Day; funded: FundedStart | null }[];
}

/**
 * A hand-made `StepCtx` for `month` whose `startProject` appends a row (as a funded start does)
 * and then runs `chain` for it, standing in for the start's chain.
 */
function harness(
  world: World,
  month: number,
  o: {
    t?: PolicyTimeline;
    seed?: number;
    chain?: (ctx: StepCtx, row: number, lot: number, day: Day) => void;
    result?: (row: number) => number;
  } = {}
): Harness {
  const log: Line[] = [];
  const t = o.t ?? timeline;
  const out: StepSink = {
    event: (e) => log.push({ what: 'event', e }),
    ledger: (e) => log.push({ what: 'ledger', e })
  };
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
    seed: o.seed ?? SEED,
    out,
    firstDay: monthFirstDay(statics.asOf, month),
    lastDay: monthLastDay(statics.asOf, month),
    startProject(lot, day, funded) {
      const p = world.projects;
      const row = addProject(p);
      p.origin[row] = ORIGIN_SIM;
      p.src[row] = lot;
      p.funded[row] = funded === null ? 0 : 1;
      log.push({ what: 'start', lot, row, day, funded });
      o.chain?.(ctx, row, lot, day);
      return o.result ? o.result(row) : row;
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
  return {
    ctx,
    log,
    starts: () =>
      log.flatMap((l) =>
        l.what === 'start' ? [{ lot: l.lot, row: l.row, day: l.day, funded: l.funded }] : []
      )
  };
}

/**
 * A new world whose federal pool has received month 1's arrival (ten trillion on `asOf`), as
 * system 2 gives it; the other pools hold nothing until a test gives them money. With `federal`
 * false the federal pool holds nothing either.
 */
function freshWorld(t: PolicyTimeline = timeline, federal = true): World {
  const w = withFunding(createFundingSystem()).createWorld(statics, t, SEED, { event() {} });
  const { pools } = fundOf(w);
  const q = pools.id.slice(0, pools.n).indexOf('federal');
  if (q >= 0 && federal) {
    pools.received[q] = LEGACY_UNCAPPED_DOLLARS;
    pools.moneyDay[q] = statics.asOf;
    pools.moneyMonth[q] = 1;
  }
  return w;
}

/** The lot's most-homes option at its envelope and cap (the size of a start there), or null. */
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

/** Free lots (no row in the new world) whose most-homes option has at least 2 homes, in rank order. */
const LOTS = (() => {
  const w = freshWorld();
  const has = new Set(Array.from(w.lots.lot.subarray(0, w.lots.n)));
  const out: number[] = [];
  for (let lot = 0; lot < statics.parcelId.length; lot++) {
    if (has.has(lot) || (bestOf(lot)?.units ?? 0) < 2) continue;
    out.push(lot);
  }
  return out.sort((a, b) => statics.rank[a] - statics.rank[b]);
})();

/** An application of `lot` at its most-homes option, applied on `applied`. */
function app(lot: number, kind: ProjectKind, applied: Day, bundle: string, keyDay = applied) {
  const best = bestOf(lot)!;
  const f = best.k;
  const units = best.units;
  return {
    lot,
    kind: kind === 'market' ? KIND_MARKET : KIND_AFFORDABLE,
    applied,
    keyDay,
    key: lineKey(keyDay, statics.rank[lot], kind),
    bundle,
    f,
    btype: best.btype,
    cstep: 0,
    price: kind === 'market' ? tagOf(best.btype, best.stories, units, 0) : '',
    units,
    stories: best.stories,
    level: 1,
    viewMonth: 1
  } satisfies Application;
}

/** The price tag of a market row of this size at cost step `cstep` (the mini's one choice). */
function tagOf(btype: number, stories: number, units: number, cstep: number, t = timeline): string {
  const choice = t.frameAt(1).view.pre.choice;
  return priceTag(choice, sizedPrototype(choice, btype, stories, units, cstep), cstep);
}

const day = (m: number, d: number): Day => monthFirstDay(statics.asOf, m) + d;
const kindOf = (line: FundLine, i: number): ProjectKind =>
  line.kind[i] === KIND_AFFORDABLE ? 'affordable' : 'market';

/** The award line row `i` would get with unlimited money, under `month`'s frame. */
function awardOf(line: FundLine, i: number, month: number, t = timeline): Award {
  const fm = frameMoney(t, t.frameAt(month));
  const units = line.units[i];
  const a = awardSet(
    fm.bundleIds(line.bundle[i])!,
    kindOf(line, i),
    linePrototype(t, line, i),
    units,
    () => Infinity,
    fm.index
  );
  if (a === null) throw new Error('no award');
  return a;
}

/** What row `i` asks of pool `id`. */
function askOf(line: FundLine, i: number, id: string, month: number): number {
  const fm = frameMoney(timeline, timeline.frameAt(month));
  return awardOf(line, i, month).asks.get(fm.pool.get(id)!) ?? 0;
}

describe('serveLine', () => {
  it('serves once a month in line order; money released after the scan waits a month', () => {
    // Line order: month applied, then key. C applied in month 2 with a key before A's.
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    const [a, b, c] = LOTS;
    joinLine(line, 1, [app(a, 'affordable', day(1, 3), AFF)]);
    joinLine(line, 2, [
      app(b, 'affordable', day(2, 9), AFF),
      app(c, 'affordable', day(2, 2), AFF, day(1, 0))
    ]);
    expect(Array.from(line.lot.subarray(0, 3))).toEqual([a, c, b]);
    const q = poolRowOf(pools, 'm-city');

    // Ample money: every row is awarded, in line order.
    pools.received[q] = 1e12;
    const h = harness(w, 2);
    serveLine(h.ctx);
    expect(h.starts().map((s) => s.lot)).toEqual([a, c, b]);
    const awards = h.log.flatMap((l) =>
      l.what === 'event' && l.e.kind === 'award' ? [l.e.row] : []
    );
    expect(awards).toEqual(h.starts().map((s) => s.row));
    expect(Array.from(line.gone.subarray(0, 3))).toEqual([1, 1, 1]);

    // Money for the first only: A is awarded, B waits (P2: without m-city, federal-grant alone
    // leaves part of the cost uncovered).
    const w2 = freshWorld(timeline);
    const fl = fundOf(w2);
    joinLine(fl.line, 2, [
      app(a, 'affordable', day(2, 3), AFF),
      app(b, 'affordable', day(2, 9), AFF)
    ]);
    const askA = askOf(fl.line, 0, 'm-city', 2);
    const askB = askOf(fl.line, 1, 'm-city', 2);
    expect(askA).toBeGreaterThan(0);
    expect(askB).toBeGreaterThan(0);
    const q2 = poolRowOf(fl.pools, 'm-city');
    fl.pools.received[q2] = askA + askB - 1;
    const h2 = harness(w2, 2);
    const sys = createFundingSystem();
    sys.serve(h2.ctx);
    expect(h2.starts().map((s) => s.lot)).toEqual([a]);
    const rowA = h2.starts()[0].row;
    // After the scan, A exits before construction: its grant is released this month.
    moneyOnEvent(h2.ctx, { kind: 'end', row: rowA, day: day(2, 20), how: 'exit' });
    expect(fl.pools.committed[q2]).toBe(0);
    expect(fl.pools.moneyMonth[q2]).toBe(2);
    // Nothing more is served in month 2, though B now fits.
    expect(h2.starts().map((s) => s.lot)).toEqual([a]);
    expect(fl.line.gone[1]).toBe(0);
    // Month 3's scan serves B, on the month's first day.
    const h3 = harness(w2, 3);
    sys.serve(h3.ctx);
    expect(h3.starts().map((s) => [s.lot, s.day])).toEqual([[b, monthFirstDay(statics.asOf, 3)]]);
  });

  it('rule 10: money a chain returns during the scan waits for next month; money already there serves', () => {
    // Asks of m-city by lot (one application alone on a fresh line).
    const askLot = (lot: number): number => {
      const fl = fundOf(freshWorld());
      joinLine(fl.line, 2, [app(lot, 'affordable', day(2, 1), AFF)]);
      return askOf(fl.line, 0, 'm-city', 2);
    };
    // By ask, largest first: A asks the most, B more than C. B fits only on A's returned money,
    // C on money already there.
    const byAsk = LOTS.slice(0, 8).sort((x, y) => askLot(y) - askLot(x));
    const [a, b, c] = [byAsk[0], byAsk[1], byAsk[byAsk.length - 1]];
    const askA = askLot(a);
    const askB = askLot(b);
    const askC = askLot(c);
    expect(askB).toBeGreaterThan(askC);
    expect(askA + askC).toBeGreaterThanOrEqual(askB);

    // P2: a row short on m-city waits (federal-grant alone leaves part of the cost uncovered)
    const w = freshWorld(timeline);
    const { line, pools } = fundOf(w);
    // C before B: the City commits in line order (sec-design-city-last), so a B it cannot cover
    // would end its commitments before C.
    joinLine(line, 2, [
      app(a, 'affordable', day(2, 1), AFF),
      app(c, 'affordable', day(2, 2), AFF),
      app(b, 'affordable', day(2, 3), AFF)
    ]);
    expect(Array.from(line.lot.subarray(0, 3))).toEqual([a, c, b]);
    const q = poolRowOf(pools, 'm-city');
    // A's ask and C's: after A, C fits on what is left; after C, B does not.
    pools.received[q] = askA + askC;
    const sys = createFundingSystem();
    const exit = day(2, 5);
    const def = fin.pools.find((p) => p.id === 'm-city')!;
    let held = -1;
    let mid = -1;
    const h2 = harness(w, 2, {
      chain(ctx, row, lot) {
        if (lot !== a) return;
        // A's chain: it exits before construction in its award month, releasing its grant.
        const e: WorldEvent = { kind: 'end', row, day: exit, how: 'exit' };
        ctx.out.event(e);
        sys.onProjectEvent(ctx, e);
        held = heldOf(pools, q);
        // Mid-scan E4: the scan's available money is the ledger's less the held amount.
        mid = availableOf(pools, q, def) - held;
      }
    });
    sys.serve(h2.ctx);
    // B, which needs A's returned money, is not awarded this month; C, on money already there, is.
    expect(h2.starts().map((s) => s.lot)).toEqual([a, c]);
    expect(Array.from(line.gone.subarray(0, 3))).toEqual([1, 1, 0]);
    // The release is written at the event and the counters move at once; during the scan the
    // returned dollars are held out of available money (E4 less the held amount).
    expect(
      h2.log.some((l) => l.what === 'ledger' && l.e.kind === 'release' && l.e.pool === 'm-city')
    ).toBe(true);
    expect(held).toBe(askA);
    expect(mid).toBe(def.leverage * (askA + askC) - askA);
    // After the scan nothing is held, and the release did not set the pool's money day (T17).
    expect(heldOf(pools, q)).toBe(0);
    expect(pools.moneyMonth[q]).not.toBe(2);
    expect(pools.committed[q]).toBe(askC);
    expect(availableOf(pools, q, def)).toBe(def.leverage * (askA + askC) - askC);
    // Month 3's scan serves B, on the month's first day.
    const h3 = harness(w, 3);
    sys.serve(h3.ctx);
    expect(h3.starts().map((s) => [s.lot, s.day])).toEqual([[b, monthFirstDay(statics.asOf, 3)]]);
  });

  it('T17: an award is dated no earlier than the latest money that reached a pool it draws on this month', () => {
    // m-city gets one inflow, on a day late in month 3; nothing before.
    const m = 3;
    const d = monthLastDay(statics.asOf, m) - 2;
    const f: Finance = {
      ...fin,
      pools: fin.pools.map((p) =>
        p.id === 'm-city' ? { ...p, inflows: [{ kind: 'once', day: d, dollars: 1e12 }] } : p
      )
    };
    const t = oneMoneyTimeline(input, f);
    // P2: a row short on m-city waits (federal-grant alone leaves part of the cost uncovered)
    const w = freshWorld(t);
    const { line, pools } = fundOf(w);
    const [a] = LOTS;
    joinLine(line, 2, [app(a, 'affordable', day(2, 5), AFF)]);
    const sys = createFundingSystem();
    // Month 2: no money in m-city, the application waits.
    const h2 = harness(w, 2, { t });
    sys.moneyIn(h2.ctx);
    sys.serve(h2.ctx);
    expect(h2.starts()).toEqual([]);
    // Month 3: the money arrives on d, and the award is dated d (after the first day).
    const h3 = harness(w, m, { t });
    sys.moneyIn(h3.ctx);
    const q = poolRowOf(pools, 'm-city');
    expect(pools.moneyDay[q]).toBe(d);
    sys.serve(h3.ctx);
    expect(d).toBeGreaterThan(h3.ctx.firstDay);
    expect(h3.starts().map((s) => s.day)).toEqual([d]);
    const commit = h3.log.find((l) => l.what === 'ledger' && l.e.kind === 'commit');
    expect(commit?.what === 'ledger' && commit.e.day).toBe(d);
    // awardDay: the latest of the applied-or-first day and the asked pools' money days this month.
    expect(awardDay(h3.ctx, line, 0, pools, [q])).toBe(d);
  });

  it('T17: a release earlier in the month, booked after a late arrival, does not date the award earlier', () => {
    // m-city gets one inflow, late in month 3. A is awarded in month 2 on money set by hand;
    // B waits for want of money.
    const m = 3;
    const d = monthLastDay(statics.asOf, m) - 2;
    const f: Finance = {
      ...fin,
      pools: fin.pools.map((p) =>
        p.id === 'm-city' ? { ...p, inflows: [{ kind: 'once', day: d, dollars: 1e12 }] } : p
      )
    };
    const t = oneMoneyTimeline(input, f);
    // P2: a row short on m-city waits (federal-grant alone leaves part of the cost uncovered)
    const w = freshWorld(t);
    const { line, pools } = fundOf(w);
    const [a, b] = LOTS;
    joinLine(line, 2, [app(a, 'affordable', day(2, 3), AFF), app(b, 'affordable', day(2, 9), AFF)]);
    const q = poolRowOf(pools, 'm-city');
    pools.received[q] = askOf(line, 0, 'm-city', 2);
    const sys = createFundingSystem();
    const h2 = harness(w, 2, { t });
    sys.serve(h2.ctx);
    expect(h2.starts().map((s) => s.lot)).toEqual([a]);
    const rowA = h2.starts()[0].row;

    // Month 3, in system order: the arrival on d (system 2), then A's exit on day e < d releases
    // its commitment (system 3), then the scan (system 5).
    const h3 = harness(w, m, { t });
    sys.moneyIn(h3.ctx);
    const e = day(m, 4);
    expect(e).toBeLessThan(d);
    moneyOnEvent(h3.ctx, { kind: 'end', row: rowA, day: e, how: 'exit' });
    expect(pools.committed[q]).toBe(0);
    expect(pools.moneyMonth[q]).toBe(m);
    expect(pools.moneyDay[q]).toBe(d);
    sys.serve(h3.ctx);
    expect(h3.starts().map((s) => [s.lot, s.day])).toEqual([[b, d]]);
  });

  it('FundedStart carries kind, view, size, applied, paying programme ids and fundingOf dollars', () => {
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    const [a, b] = LOTS;
    joinLine(line, 2, [
      app(a, 'affordable', day(2, 4), AFF),
      app(b, 'market', day(2, 6), 'm-bank-loan,m-city-guarantee')
    ]);
    pools.received[poolRowOf(pools, 'm-city')] = 1e12;
    pools.received[poolRowOf(pools, 'm-bank')] = 1e12;
    const h = harness(w, 2);
    const fm = frameMoney(timeline, h.ctx.frame);
    const view = timeline.frameAt(1).view;
    const want = (i: number): FundedStart => {
      const award = awardOf(line, i, 2);
      const units = line.units[i];
      const fs = fundedStartOf(h.ctx, fm, line, i, award);
      // fundingOf: paying ids and summed project dollars.
      const ids: string[] = [];
      let granted = 0;
      let lent = 0;
      let guaranteed = 0;
      award.set.forEach((g, n) => {
        const it = award.priced.items[n];
        if (it.granted > 0 || it.lent > 0 || it.guaranteed > 0) ids.push(fm.fin.programmes[g].id);
        granted += projectDollars(it.granted, units);
        lent += projectDollars(it.lent, units);
        guaranteed += projectDollars(it.guaranteed, units);
      });
      const lot = line.lot[i];
      const certain = coverageLevel(award.priced.coverage) === 1;
      const stream = streamOf(seedHash(SEED), lotEntity(statics, lot), 0);
      const pathway: Pathway | null =
        view.parcels.localProgram[lot] === 1
          ? 'streamlined'
          : certain && kindOf(line, i) === 'affordable'
            ? pathwayFrom(h.ctx.frame.newCalibration.affordableRoutes!, stream)
            : null;
      expect(fs).toEqual({
        kind: kindOf(line, i),
        view,
        f: line.f[i],
        units,
        stories: line.stories[i],
        applied: line.applied[i],
        programmes: ids,
        granted,
        lent,
        guaranteed,
        certain,
        pathway
      });
      expect(fs.view).toBe(view);
      return fs;
    };
    const fa = want(0);
    const fb = want(1);
    expect(fa.kind).toBe('affordable');
    expect(fa.programmes).toEqual(['m-city-grant', 'federal-grant']);
    expect(fa.granted).toBeGreaterThan(0);
    expect(fa.certain).toBe(true);
    expect(fa.pathway).not.toBeNull();
    expect(fb.kind).toBe('market');
    expect(fb.lent).toBeGreaterThan(0);
    expect(fb.guaranteed).toBeGreaterThan(0);
    expect(fb.programmes).toEqual(['m-bank-loan', 'm-city-guarantee']);
    // The serve hands startProject exactly these.
    serveLine(h.ctx);
    expect(h.starts().map((s) => s.funded)).toEqual([fa, fb]);
  });

  it('rule 11: an award on a Local Program lot takes the streamlined route, whatever its kind', () => {
    const lp = timeline.frameAt(1).view.parcels.localProgram;
    const lot = LOTS.find((l) => lp[l] === 1);
    expect(lot).toBeDefined();
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    // A market award that is not certain: off the Local Program its route would be null.
    joinLine(line, 2, [app(lot!, 'market', day(2, 6), 'm-bank-loan,m-city-guarantee')]);
    pools.received[poolRowOf(pools, 'm-city')] = 1e12;
    pools.received[poolRowOf(pools, 'm-bank')] = 1e12;
    const h = harness(w, 2);
    const fs = fundedStartOf(
      h.ctx,
      frameMoney(timeline, h.ctx.frame),
      line,
      0,
      awardOf(line, 0, 2)
    );
    expect(fs.kind).toBe('market');
    expect(fs.certain).toBe(false);
    expect(fs.pathway).toBe('streamlined');
    serveLine(h.ctx);
    expect(h.starts().map((s) => s.funded?.pathway)).toEqual(['streamlined']);
  });

  it('Review Focus 1: a lot removed from the line during the scan is skipped and the line is scanned once', () => {
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    const [a, b, c] = LOTS;
    joinLine(line, 2, [
      app(a, 'affordable', day(2, 1), AFF),
      app(b, 'market', day(2, 2), 'm-bank-loan'),
      app(b, 'affordable', day(2, 3), AFF),
      app(c, 'affordable', day(2, 4), AFF)
    ]);
    expect(Array.from(line.lot.subarray(0, 4))).toEqual([a, b, b, c]);
    pools.received[poolRowOf(pools, 'm-city')] = 1e12;
    pools.received[poolRowOf(pools, 'm-bank')] = 1e12;
    const sys = createFundingSystem();
    // A's chain frees and ordinarily starts lot b: its 'start' reaches onProjectEvent.
    const h = harness(w, 2, {
      chain(ctx, _row, lot, d) {
        if (lot !== a) return;
        const p = ctx.world.projects;
        const r = addProject(p);
        p.origin[r] = ORIGIN_SIM;
        p.src[r] = b;
        sys.onProjectEvent(ctx, { kind: 'start', row: r, day: d });
      }
    });
    sys.serve(h.ctx);
    expect(h.starts().map((s) => s.lot)).toEqual([a, c]);
    expect(Array.from(line.gone.subarray(0, 4))).toEqual([1, 1, 1, 1]);
    // One award per start, each after its start: a single pass.
    const awards = h.log.flatMap((l) =>
      l.what === 'event' && l.e.kind === 'award' ? [l.e.row] : []
    );
    expect(awards).toEqual(h.starts().map((s) => s.row));
    expect(fundOf(w).pools.mN).toBe(2 * 2);
  });

  it('Review Focus 2: an award entering construction in its own month spends that month', () => {
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    const [a] = LOTS;
    joinLine(line, 2, [app(a, 'affordable', day(2, 4), AFF)]);
    const q = poolRowOf(pools, 'm-city');
    pools.received[q] = 1e12;
    const sys = createFundingSystem();
    const h = harness(w, 2, {
      chain(ctx, row, _lot, d) {
        const e: WorldEvent = { kind: 'enter', row, day: d + 3, stage: 'construction' };
        ctx.out.event(e);
        sys.onProjectEvent(ctx, e);
      }
    });
    sys.serve(h.ctx);
    const row = h.starts()[0].row;
    const ask = askOf(line, 0, 'm-city', 2);
    expect(pools.committed[q]).toBe(0);
    expect(pools.spentGrant[q]).toBe(ask);
    const kinds = h.log.flatMap((l) =>
      l.what === 'ledger'
        ? [`${l.e.kind}:${l.e.pool}`]
        : l.what === 'event' && l.e.row === row
          ? [`ev:${l.e.kind}`]
          : []
    );
    expect(kinds).toEqual([
      'commit:m-city',
      'commit:federal',
      'ev:enter',
      'spend:m-city',
      'spend:federal',
      'ev:award'
    ]);
  });

  it('Review Focus 3: an award asking only a pool that had no money this month is dated its applied day or the first day', () => {
    // P2: an affordable award needs full coverage, so here federal-grant pays the whole cost.
    const tFull = oneMoneyTimeline(input, {
      ...fin,
      programmes: fin.programmes.map((g) =>
        g.id === 'federal-grant' ? { ...g, instrument: { kind: 'grant', share: 1 } } : g
      )
    });
    const w = freshWorld(tFull);
    const { line, pools } = fundOf(w);
    const [a, b] = LOTS;
    // federal-grant alone draws only the federal pool, whose money came in month 1.
    joinLine(line, 1, [app(a, 'affordable', day(1, 6), 'federal-grant')]);
    joinLine(line, 2, [app(b, 'affordable', day(2, 8), 'federal-grant')]);
    // Every other pool had money late this month.
    for (const id of ['m-city', 'm-bank']) {
      const q = poolRowOf(pools, id);
      pools.received[q] = 1e12;
      pools.moneyDay[q] = monthLastDay(statics.asOf, 2);
      pools.moneyMonth[q] = 2;
    }
    const h = harness(w, 2, { t: tFull });
    const fed = poolRowOf(pools, 'federal');
    expect([...awardOf(line, 0, 2, tFull).asks.keys()]).toEqual([
      frameMoney(tFull, tFull.frameAt(2)).pool.get('federal')
    ]);
    expect(awardDay(h.ctx, line, 0, pools, [fed])).toBe(h.ctx.firstDay);
    expect(awardDay(h.ctx, line, 1, pools, [fed])).toBe(day(2, 8));
    serveLine(h.ctx);
    expect(h.starts().map((s) => [s.lot, s.day])).toEqual([
      [a, h.ctx.firstDay],
      [b, day(2, 8)]
    ]);
  });

  it('a lot whose ordinary start gained no home leaves the line at serving: no award, no money', () => {
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    const [a, b] = LOTS;
    joinLine(line, 2, [
      app(a, 'market', day(2, 1), 'm-bank-loan'),
      app(a, 'affordable', day(2, 2), AFF),
      app(b, 'affordable', day(2, 3), AFF)
    ]);
    pools.received[poolRowOf(pools, 'm-city')] = 1e12;
    pools.received[poolRowOf(pools, 'm-bank')] = 1e12;
    // Month 2's system 6: lot a's ordinary start gains no home, as startRow makes it
    // (world.ts:311-314): the lot is done, no row, no 'start'. Its rows stay on the line.
    const li = ensureLot(w.lots, a, statics.asOf);
    w.lots.state[li] = LOT_DONE;
    const rows = w.projects.n;
    expect(Array.from(line.gone.subarray(0, 3))).toEqual([0, 0, 0]);
    // Month 3: a's applications would pass, but a is not free.
    const before = structuredClone(pools);
    const h = harness(w, 3);
    const sys = createFundingSystem();
    expect(() => sys.serve(h.ctx)).not.toThrow();
    expect(h.starts().map((s) => s.lot)).toEqual([b]);
    expect(Array.from(line.gone.subarray(0, 3))).toEqual([1, 1, 1]);
    const bRow = h.starts()[0].row;
    expect(bRow).toBe(rows);
    // Only b's award moved money; nothing names lot a.
    const awards = h.log.flatMap((l) =>
      l.what === 'event' && l.e.kind === 'award' ? [l.e.row] : []
    );
    expect(awards).toEqual([bRow]);
    const ask = askOf(line, 2, 'm-city', 3);
    const q = poolRowOf(pools, 'm-city');
    expect(pools.committed[q] - before.committed[q]).toBe(ask);
    expect(pools.committed[poolRowOf(pools, 'm-bank')]).toBe(
      before.committed[poolRowOf(pools, 'm-bank')]
    );
    expect(Array.from(pools.mRow.subarray(0, pools.mN)).every((r) => r === bRow)).toBe(true);
    expect(
      h.log
        .filter((l) => l.what === 'ledger')
        .every((l) => l.what === 'ledger' && l.e.kind === 'commit')
    ).toBe(true);
    expect(h.log.filter((l) => l.what === 'ledger')).toHaveLength(2);
  });

  it('a funded startProject never returns -1; serve throws if the row is not the predicted one', () => {
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    joinLine(line, 2, [app(LOTS[0], 'affordable', day(2, 4), AFF)]);
    pools.received[poolRowOf(pools, 'm-city')] = 1e12;
    const h = harness(w, 2, { result: () => -1 });
    expect(() => serveLine(h.ctx)).toThrow(/returned -1/);
    const w2 = freshWorld();
    const f2 = fundOf(w2);
    joinLine(f2.line, 2, [app(LOTS[0], 'affordable', day(2, 4), AFF)]);
    f2.pools.received[poolRowOf(f2.pools, 'm-city')] = 1e12;
    const h2 = harness(w2, 2, { result: (r) => r + 1 });
    expect(() => serveLine(h2.ctx)).toThrow(/predicted/);
  });
});

describe('rule 10 on the bench city', () => {
  // Built once at collection, outside the test's time budget (as compaction.spec does).
  const { input: bench, doc } = benchFunded('bench');
  const st = staticsOf(bench);
  const t = moneyTimeline(bench, doc);

  it('synthCity bench funding set, seed 1: awards waiting on money returned in month 240 come in month 241', () => {
    const { world, events, ledger } = runFunded(st, t, 1, 241);
    const p = world.projects;
    const awards = (m: number): number[] =>
      events
        .flatMap((e) => (e.kind === 'award' && e.month === m ? [p.src[e.row]] : []))
        .sort((x, y) => x - y);
    // In month 240 money returns to u-bench-fund (a release); lot 43384, which applied before
    // month 240, is awarded on month 241's first day: the money returned inside month 240's scan
    // serves it only from the next month (rule 10). Recorded under the money-limited award rule
    // (P2: the federal grant required, full coverage; a market award never delays a start; P4: no
    // waiting expiry; the City committing in line order and one state award or none) with
    // prototype E's cost of
    // 959,700 (cost parts), found by a search of seed 1's months for such a release and such awards.
    expect(
      ledger.some(
        (e) =>
          e.kind === 'release' && e.pool === 'u-bench-fund' && monthOfDay(bench.asOf, e.day) === 240
      )
    ).toBe(true);
    const first = monthFirstDay(bench.asOf, 241);
    for (const lot of [43384]) {
      const award = events.find(
        (e) => e.kind === 'award' && e.month === 241 && p.src[e.row] === lot
      )!;
      expect(award.day).toBe(first);
      expect(p.applied[award.row]).toBeLessThan(monthFirstDay(bench.asOf, 240));
    }
    expect(awards(240)).toEqual([93078, 104270]);
    expect(awards(241)).toEqual([43384, 46464, 62024, 72563, 81624, 93479, 93592, 144358]);
  });
});

/**
 * A federal 100% affordable grant on the mini city, ten trillion a year (as engine-finance.spec.ts
 * has it).
 */
const ROUTE_FIN: Finance = {
  pools: [
    {
      id: 'fed',
      kind: 'federal',
      label: 'fed',
      inflows: [
        { kind: 'yearly', from: input.asOf, to: null, dollarsPerYear: LEGACY_UNCAPPED_DOLLARS }
      ],
      debt: null,
      leverage: 1
    }
  ],
  programmes: [
    {
      id: 'aff',
      label: 'aff',
      pool: 'fed',
      reach: 'affordable',
      instrument: { kind: 'grant', share: 1 },
      from: input.asOf,
      to: null,
      minHomes: 1,
      tiers: { veryLow: 0.5, low: 0.5, moderate: 0, aboveModerate: 0 }
    }
  ],
  off: [],
  // A steep slope (test value): at full coverage the affordable odds pass within the three months
  // on most lots (R2: the ordinary odds at full coverage, no longer certain).
  slope: 50,
  terms: resolveTerms(MARKET_TERMS)
};
const ROUTE_INPUT = fundedMini(ROUTE_FIN);
const ROUTE_TIMELINE = oneMoneyTimeline(ROUTE_INPUT, ROUTE_FIN);
const ROUTE_MONTHS = 3;
const ROUTE_SEEDS = 500;

/** Pathway counts of certain affordable awards off the Local Program, seeds `from..to`. */
function routeCount(from: number, to: number): Record<Pathway, number> {
  const counts: Record<Pathway, number> = { discretionary: 0, streamlined: 0, permitOnly: 0 };
  const core = withFunding(createFundingSystem());
  const lp = ROUTE_TIMELINE.frameAt(1).view.parcels.localProgram;
  for (let seed = from; seed <= to; seed++) {
    const w = runWorld(
      statics,
      ROUTE_TIMELINE,
      seed,
      ROUTE_MONTHS,
      { event() {} },
      {
        create: core.createWorld,
        step: core.step,
        plan: core.planDue
      }
    );
    const p = w.projects;
    for (let row = 0; row < p.n; row++) {
      if (p.funded[row] !== 1 || p.kind[row] !== 1 || p.certain[row] !== 1) continue;
      if (lp[p.src[row]] === 1) continue;
      counts[PATHWAYS[p.pathway[row]]]++;
    }
  }
  return counts;
}

describe('the route of a certain affordable award', () => {
  it('a certain affordable award draws its route from affordableRoutes, within 3 standard errors over 500 seeds', () => {
    // 500 runs of the mini city through month 3 (well under a second).
    const counts = routeCount(1, ROUTE_SEEDS);
    const routes = ROUTE_INPUT.calibration.affordableRoutes!;
    const n = PATHWAYS.reduce((s, p) => s + counts[p], 0);
    expect(n).toBeGreaterThan(1000);
    for (const p of PATHWAYS) {
      const share = routes[p];
      const se = Math.sqrt((share * (1 - share)) / n);
      expect(Math.abs(counts[p] / n - share), p).toBeLessThanOrEqual(3 * se);
    }
  });
});

describe('a line row is priced by its option (building-choice Task 10)', () => {
  it('a Type I row at 18 stories is priced between C and D: 857,700 + 5/11 × 61,000 a home', () => {
    const w = freshWorld();
    const { line } = fundOf(w);
    const lot = LOTS[0];
    const I = BUILDING_TYPES.indexOf('I');
    joinLine(line, 1, [
      {
        ...app(lot, 'market', day(1, 3), 'm-bank-loan'),
        btype: I,
        stories: 18,
        units: 200,
        price: tagOf(I, 18, 200, 0)
      }
    ]);
    const p = linePrototype(timeline, line, 0);
    expect(p.id).toBe('I18');
    expect(p.costPerHome).toBeCloseTo(857_700 + (5 / 11) * 61_000, 6);
    // not the binning's C (13 to 18 stories), whose cost is C's own
    expect(prototypeFor(18, 200).costPerHome).toBe(857_700);
    const fm = frameMoney(timeline, timeline.frameAt(1));
    const set = fm.bundleIds('m-bank-loan')!;
    expect(fm.index.price('market', set, p)).not.toBe(
      fm.index.price('market', set, prototypeFor(18, 200))
    );
  });

  it('a row is priced on the cost step its size was drawn at, whatever month serves it', () => {
    // A second price step from month 60: Type I costs half as much.
    const choice = input.calibration.choice!;
    const step0 = choice.prices[0];
    const anchors = structuredClone(step0.value.anchors);
    for (const id of ['C', 'D'] as const) anchors[id].costPerHome *= 0.5;
    const from = monthFirstDay(statics.asOf, 60);
    const two: SimInput = {
      ...input,
      calibration: {
        ...input.calibration,
        choice: { ...choice, prices: [step0, { from, value: { ...step0.value, anchors } }] }
      }
    };
    const t2 = oneMoneyTimeline(two, fin);
    const ctx = t2.frameAt(1).view.pre.choice;
    expect(ctx.from).toEqual([step0.from, from]);
    const w = withFunding(createFundingSystem()).createWorld(staticsOf(two), t2, SEED, {
      event() {}
    });
    const { line } = fundOf(w);
    const I = BUILDING_TYPES.indexOf('I');
    const row = (cstep: number) => ({
      ...app(LOTS[0], 'market', day(1, 3), 'm-bank-loan'),
      btype: I,
      stories: 18,
      units: 200,
      cstep,
      price: tagOf(I, 18, 200, cstep, t2)
    });
    joinLine(line, 1, [row(0), { ...row(1), lot: LOTS[1] }]);
    const before = linePrototype(t2, line, 0);
    const after = linePrototype(t2, line, 1);
    expect(before.costPerHome).toBeCloseTo(857_700 + (5 / 11) * 61_000, 6);
    expect(after.costPerHome).toBeCloseTo(0.5 * (857_700 + (5 / 11) * 61_000), 6);
    expect(line.price[0]).toBe('I18@0');
    expect(line.price[1]).toBe('I18@1');
    // the same PriceKey on two price steps: two prices, never one cached for both
    const fm = frameMoney(t2, t2.frameAt(61));
    const set = fm.bundleIds('m-bank-loan')!;
    expect(fm.index.price('market', set, before)).not.toEqual(fm.index.price('market', set, after));
  });

  it('a funded start on an option index above 255 builds that option', () => {
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    const lot = LOTS[0];
    joinLine(line, 1, [{ ...app(lot, 'affordable', day(1, 3), AFF), f: 300 }]);
    expect(line.f[0]).toBe(300);
    pools.received[poolRowOf(pools, 'm-city')] = 1e12;
    const h = harness(w, 1);
    serveLine(h.ctx);
    expect(h.starts().map((s) => [s.lot, s.funded?.f])).toEqual([[lot, 300]]);
  });
});

describe('an affordable row is grouped by its cost multiple', () => {
  // A second price step from month 60: Type I at 18 stories costs 0.8 of the first's, so a row
  // drawn on cost step 1 carries costMultiple 0.8 and one on cost step 0 none (1).
  const choice = input.calibration.choice!;
  const step0 = choice.prices[0];
  const anchors = structuredClone(step0.value.anchors);
  for (const id of ['C', 'D'] as const) anchors[id].costPerHome *= 0.8;
  const two: SimInput = {
    ...input,
    calibration: {
      ...input.calibration,
      choice: {
        ...choice,
        prices: [
          step0,
          { from: monthFirstDay(statics.asOf, 60), value: { ...step0.value, anchors } }
        ]
      }
    }
  };
  const t2 = oneMoneyTimeline(two, fin);
  const I = BUILDING_TYPES.indexOf('I');
  const ctx2 = t2.frameAt(1).view.pre.choice;
  /**
   * Affordable rows on LOTS[0] (cost step 0) then LOTS[1] (cost step 1), one bundle. The federal
   * pool holds month 1's arrival: its grant is required, so with it empty every affordable row
   * waits; with it paid, the City's residual differs between the rows.
   */
  function twoRows(): World {
    const w = freshWorld(t2);
    const row = (lot: number, cstep: number) => ({
      ...app(lot, 'affordable', day(1, 3), AFF),
      btype: I,
      stories: 18,
      units: 200,
      cstep,
      price: rowPriceTag(
        'affordable',
        sizedPrototype(ctx2, I, 18, 200, cstep),
        tagOf(I, 18, 200, cstep, t2)
      )
    });
    joinLine(fundOf(w).line, 1, [row(LOTS[0], 0), row(LOTS[1], 1)]);
    return w;
  }

  it('two waiting affordable rows at cost multiples 1 and 0.8 fall in two groups', () => {
    const { line } = fundOf(twoRows());
    expect(linePrototype(t2, line, 0).costMultiple ?? 1).toBe(1);
    expect(linePrototype(t2, line, 1).costMultiple).toBeCloseTo(0.8, 12);
    expect(line.price.slice(0, 2)).toEqual(['1', `${linePrototype(t2, line, 1).costMultiple}`]);
    const groups = lineIndex(line).groups.filter((g) => g.alive > 0);
    expect(groups.map((g) => [g.price, g.alive])).toEqual([
      [line.price[0], 1],
      [line.price[1], 1]
    ]);
  });

  it('the grouped and direct scans award the same rows: the dearer, first in line, on its own City money only', () => {
    const w0 = twoRows();
    const { line } = fundOf(w0);
    const city = (i: number) => {
      const fm = frameMoney(t2, t2.frameAt(1));
      return awardOf(line, i, 1, t2).asks.get(fm.pool.get('m-city')!) ?? 0;
    };
    const dear = city(0);
    const cheap = city(1);
    expect(cheap).toBeLessThan(dear);
    const served = (grouped: boolean, money: number) => {
      const w = twoRows();
      fundOf(w).pools.received[poolRowOf(fundOf(w).pools, 'm-city')] = money;
      const h = harness(w, 1, { t: t2 });
      serveLine(h.ctx, { grouped });
      return h.starts().map((s) => s.lot);
    };
    expect(line.lot[0]).toBe(LOTS[0]);
    // The City commits in line order (sec-design-city-last): the dearer row comes first, and the
    // first it cannot cover ends its commitments, so the cheaper is not offered what is left.
    expect(served(false, dear)).toEqual([LOTS[0]]);
    expect(served(false, (dear + cheap) / 2)).toEqual([]);
    expect(served(false, dear + cheap)).toEqual([LOTS[0], LOTS[1]]);
    for (const money of [dear, (dear + cheap) / 2, dear + cheap])
      expect(served(true, money)).toEqual(served(false, money));
  });
});

describe('P2: a market award never delays a start', () => {
  const sh = seedHash(SEED);
  // A free lot whose ordinary start (attempt 0, free since `asOf`) falls after month 2 on a day
  // with room either side in its month, the bank pool on around that day.
  const pick = (() => {
    for (const lot of LOTS) {
      const s = ordinaryStart(statics, timeline, MONEY_MONTHS, sh, lot, statics.asOf, 0);
      if (s === null || s.month <= 2) continue;
      if (s.day - 1 <= monthFirstDay(statics.asOf, s.month)) continue;
      if (s.day + 1 >= monthLastDay(statics.asOf, s.month)) continue;
      if (s.day + 1 >= statics.asOf + 2000 && s.day - 1 <= statics.asOf + 2400) continue;
      return { lot, s };
    }
    throw new Error('no lot with an ordinary start inside a month');
  })();
  const { lot, s } = pick;

  /** Serves one waiting row of `lot` of `kind`, applied in month 2, in the month of its ordinary
   * start, the pool it asks having money from `moneyDay` of that month. */
  const served = (kind: ProjectKind, moneyDay: Day, grouped = true) => {
    const w = freshWorld();
    const { line, pools } = fundOf(w);
    const bundle = kind === 'market' ? 'm-bank-loan' : AFF;
    joinLine(line, 2, [app(lot, kind, day(2, 4), bundle)]);
    const q = poolRowOf(pools, kind === 'market' ? 'm-bank' : 'm-city');
    pools.received[q] = 1e12;
    pools.moneyDay[q] = moneyDay;
    pools.moneyMonth[q] = s.month;
    const h = harness(w, s.month);
    const before = structuredClone(pools);
    serveLine(h.ctx, { grouped });
    return { w, line, pools, before, h };
  };

  it('a market row whose ordinary start falls before the award day gets no award; its rows leave the line, the lot free', () => {
    for (const grouped of [true, false]) {
      const { w, line, pools, before, h } = served('market', s.day + 1, grouped);
      expect(h.starts()).toEqual([]);
      expect(h.log).toEqual([]);
      expect(pools.committed).toEqual(before.committed);
      // Its application leaves the line; the lot stays free for the month's ordinary starts.
      expect(line.gone[0]).toBe(1);
      expect(lotRow(w.lots, lot)).toBe(-1);
      expect(line.shadowN).toBe(0);
    }
  });

  it('in the engine, that lot starts on its ordinary day, unfunded, and its row leaves the line', () => {
    // Money for market loans only (no affordable award takes the lots first), on one frame for
    // every month (no re-make, rule 17), and no money in the bank pool until the test gives it.
    // A free lot whose ordinary start falls inside its month after month 2, and on which a run
    // with nothing added has started nothing before that month.
    const f1 = oneMoneyTimeline(input, {
      ...fin,
      // The others are kept, never offered, so the frame id is this timeline's own.
      programmes: fin.programmes.map((g) =>
        g.id === 'm-bank-loan' ? g : { ...g, from: input.asOf + 100_000 }
      )
    }).frameAt(1);
    const timeline: PolicyTimeline = {
      frameAt: () => f1,
      changes: () => [],
      touched: () => new Int32Array(0),
      readyThrough: () => Number.MAX_SAFE_INTEGER
    };
    const sh = seedHash(SEED);
    const lotEvents = (r: ReturnType<typeof runFunded>, lot: number) =>
      r.events.filter(
        (x) =>
          (x.kind === 'start' || x.kind === 'award') &&
          r.world.projects.origin[x.row] === ORIGIN_SIM &&
          r.world.projects.src[x.row] === lot
      );
    let found: { lot: number; e: { day: Day; month: number } } | null = null;
    const ordinary = LOTS.flatMap((lot) => {
      const o = ordinaryStart(statics, timeline, MONEY_MONTHS, sh, lot, statics.asOf, 0);
      return o === null || o.month > MONEY_MONTHS ? [] : [{ lot, o }];
    }).sort((a, b) => a.o.day - b.o.day);
    for (const { lot, o } of ordinary) {
      if (o.month <= 2) continue;
      if (o.day - 1 <= monthFirstDay(statics.asOf, o.month)) continue;
      if (o.day + 1 >= monthLastDay(statics.asOf, o.month)) continue;
      const base = runFunded(statics, timeline, SEED, o.month - 1, { poolClosing: false });
      if (lotEvents(base, lot).length > 0) continue;
      found = { lot, e: o };
      break;
    }
    expect(found).not.toBeNull();
    const { lot: l, e } = found!;
    // The same run with a market row for that lot joining the line the month before, and the
    // bank's money arriving the day after its ordinary start.
    let left = -1;
    const r = runFunded(statics, timeline, SEED, e.month, {
      // A pool with no money stays open, so the loan stays on offer.
      poolClosing: false,
      afterStep: (w, m) => {
        if (m === e.month - 1) {
          const { line, pools } = fundOf(w);
          const waiting = Array.from(line.lot.subarray(0, line.n)).some(
            (x, i) => x === l && line.gone[i] === 0 && line.kind[i] === KIND_MARKET
          );
          if (!waiting) joinLine(line, m, [app(l, 'market', day(m, 4), 'm-bank-loan')]);
          const q = poolRowOf(pools, 'm-bank');
          pools.received[q] += 1e12;
          pools.moneyDay[q] = e.day + 1;
          pools.moneyMonth[q] = e.month;
        }
        if (m === e.month) {
          const { line } = fundOf(w);
          left = Array.from(line.lot.subarray(0, line.n)).filter(
            (x, i) => x === l && line.gone[i] === 0
          ).length;
        }
      }
    });
    const evs = lotEvents(r, l);
    expect(evs.map((x) => [x.kind, x.day])).toEqual([['start', e.day]]);
    expect(r.world.projects.funded[evs[0].row]).toBe(0);
    expect(left).toBe(0);
  });

  it('a market row whose ordinary start is on or after the award day keeps its funded award', () => {
    for (const d of [s.day, s.day - 1]) {
      for (const grouped of [true, false]) {
        const { h } = served('market', d, grouped);
        expect(h.starts().map((x) => [x.lot, x.day, x.funded?.kind])).toEqual([[lot, d, 'market']]);
      }
    }
  });

  it('an affordable row keeps the award day after the ordinary start', () => {
    for (const grouped of [true, false]) {
      const { h } = served('affordable', s.day + 1, grouped);
      expect(h.starts().map((x) => [x.lot, x.day, x.funded?.kind])).toEqual([
        [lot, s.day + 1, 'affordable']
      ]);
    }
  });
});
