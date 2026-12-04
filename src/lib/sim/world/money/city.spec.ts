import { describe, expect, it } from 'vitest';
import { isCityTier } from '$lib/sim/finance/instruments';
import type { AffordableModel, Dollars, RoundProgramme } from '$lib/timelapse/types';
import { miniRoundsModel } from '../fixtures/money-mini';
import { affordableBuilding, type AffordableBuilding } from '../affordable';
import { bonusModel, withBonus } from '../fixtures/bonus-fixture';
import { ensureLot, lotRow } from '../columns';
import { monthFirstDay } from '../months';
import type { FinanceFrame, PolicyFrame } from '../policy/frame';
import { lotEntity } from '../rates';
import { P, drawOn, seedHash, streamOf } from '../rules/rng';
import { staticsOf } from '../statics';
import { affordableInput } from '../test/money';
import { Recorder, runWorld } from '../test/run';
import {
  BACKING_CITY,
  BACKING_OWN,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_MASTER,
  ORIGIN_PHASE,
  ORIGIN_PIPELINE,
  type LedgerEvent,
  type StepCtx,
  type World
} from '../types';
import { callHomes, fundedPerYear } from '../rules/city';
import { withMoney } from '../world';
import { commitGaps, holdSiteCall, lendPredevelopment, settleGaps } from './city';
import { arrive, bookRound, cityPot, moneyOf, payCity } from './pools';
import { closingOf, heldOf, offeredOf, priceBuilding, priceRow } from './price';
import { holdRounds } from './rounds';
import {
  CALL,
  JULY,
  WIDE,
  busyWorld,
  cityCtx,
  cityModel,
  cityMoney,
  cityRow,
  cityTimeline,
  cityWorld,
  siteSequence,
  siteSize,
  withModel,
  withPayer,
  type CityRecord
} from './test/city';
import {
  ARRIVALS,
  DAY,
  POOLS as HAND_POOLS,
  STEPPED,
  asOf,
  frameWith,
  handFinance
} from './test/hand';
import {
  AHSC,
  CITY_BOND,
  CITY_GR,
  FED,
  MHP,
  PROP1,
  RDAY,
  RENEW_AHSC,
  STC,
  applicant,
  roundFinance
} from './test/rounds';

const sum = (events: LedgerEvent[]): Dollars => events.reduce((a, e) => a + e.dollars, 0);

/** The commit bundle: the closing programmes, those the row holds and the balance pools' offered. */
function commitBundle(ctx: StepCtx, row: number): number[] {
  const fin = ctx.frame.finance!;
  const set = new Set([...closingOf(fin), ...heldOf(ctx, row)]);
  for (let q = 0; q < fin.pools.length; q++) {
    if (fin.round?.[q] !== 1) for (const g of offeredOf(fin, q)) set.add(g);
  }
  return [...set].sort((a, b) => a - b);
}

/** The granted dollars of the City tier's parts of `row` priced over the commit bundle. */
function cityPart(ctx: StepCtx, row: number): Dollars {
  const fin = ctx.frame.finance!;
  let total = 0;
  for (const part of priceRow(ctx, row, commitBundle(ctx, row)).parts) {
    const id = fin.programmes[part.programme].pool;
    const q = fin.pools.findIndex((d) => d.id === id);
    if (fin.round?.[q] !== 1 && isCityTier(fin.pools[q].kind)) total += part.granted;
  }
  return total;
}

describe('lendPredevelopment', () => {
  it('pays a call row and a phase that filed, each on its start day', () => {
    const { world, ctx, ledger } = cityWorld(handFinance({ arrivals: ARRIVALS }));
    const p = world.projects;
    const a = cityRow(world, 40, { started: DAY, stage: 'filed' });
    const b = cityRow(world, 30, { origin: ORIGIN_PHASE, started: DAY + 3 });
    lendPredevelopment(ctx);
    expect([p.paid[a], p.granted[a], p.paid[b], p.granted[b]]).toEqual([
      800_000, 800_000, 600_000, 600_000
    ]);
    expect(sum(ledger.filter((e) => e.kind === 'spend'))).toBe(1_400_000);
    expect(
      [...new Set(ledger.filter((e) => e.kind === 'spend').map((e) => e.day))].sort((x, y) => x - y)
    ).toEqual([DAY, DAY + 3]);
    expect(cityPot(ctx)).toBe(20_000_000 - 1_400_000);
  });

  it("pays no recorded row, no sponsor's own row, no master and no row started before this month", () => {
    const { world, ctx, ledger } = cityWorld(handFinance({ arrivals: ARRIVALS }));
    const p = world.projects;
    const rec = cityRow(world, 40, { origin: ORIGIN_PIPELINE, started: DAY });
    const master = cityRow(world, 40, { origin: ORIGIN_MASTER, started: DAY });
    const own = cityRow(world, 40, { backing: BACKING_OWN, started: DAY });
    const old = cityRow(world, 40, { started: ctx.firstDay - 5 });
    lendPredevelopment(ctx);
    expect([p.paid[rec], p.paid[master], p.paid[own], p.paid[old]]).toEqual([0, 0, 0, 0]);
    expect(ledger).toEqual([]);
  });

  it('skips a row the pot cannot pay and leaves it as it was', () => {
    const { world, ctx, ledger } = cityWorld(
      handFinance({ arrivals: [{ pool: 0, day: DAY, dollars: 100_000 }] })
    );
    cityRow(world, 40, { started: DAY });
    const before = structuredClone(world.projects);
    lendPredevelopment(ctx);
    expect(world.projects).toEqual(before);
    expect(ledger).toEqual([]);
    expect(cityPot(ctx)).toBe(100_000);
  });
});

describe('commitGaps', () => {
  /** A world on the hand money with `ARRIVALS`, the bank's arrival replaced by `bank` dollars. */
  function bankWorld(bank: number) {
    const arrivals = ARRIVALS.filter((a) => a.pool !== 3);
    if (bank > 0) arrivals.push({ pool: 3, day: DAY, dollars: bank });
    return cityWorld(handFinance({ arrivals }));
  }

  /** One 40-home row committed with the bank's arrival `bank`: its gap and its bank bookings. */
  function heldAfter(bank: number): { gap: number; bank: string[] } {
    const { world, ctx } = bankWorld(bank);
    const row = cityRow(world, 40, { ready: DAY });
    commitGaps(ctx);
    const money = moneyOf(world);
    const progs: string[] = [];
    for (let k = 0; k < money.mN; k++) {
      if (money.mRow[k] === row && money.mPool[k] === 'bank') progs.push(money.mProg[k]);
    }
    return { gap: world.projects.held[row], bank: progs };
  }

  it("commits in order of ready, then row, on the month's last day, with the City's dollars", () => {
    const { world, ctx, events } = cityWorld(handFinance({ arrivals: ARRIVALS }));
    const p = world.projects;
    const r0 = cityRow(world, 10, { stories: 4, ready: DAY + 10 });
    const r1 = cityRow(world, 10, { stories: 4, ready: DAY });
    const r2 = cityRow(world, 10, { stories: 4, ready: DAY });
    commitGaps(ctx);
    expect(events).toEqual(
      [r1, r2, r0].map((row) => ({
        kind: 'committed',
        row,
        day: ctx.lastDay,
        dollars: 4_232_177
      }))
    );
    for (const r of [r0, r1, r2]) {
      expect([p.fin[r], p.committedOn[r], p.held[r]]).toEqual([
        FIN_COMMITTED,
        ctx.lastDay,
        4_232_177
      ]);
    }
  });

  it('passes over a row the pot cannot cover and commits the next', () => {
    const { world, ctx, events } = cityWorld(handFinance({ arrivals: ARRIVALS }));
    const p = world.projects;
    const big = cityRow(world, 80, { stories: 8, ready: DAY - 10 });
    const small = cityRow(world, 10, { stories: 4, ready: DAY });
    expect(cityPart(ctx, big)).toBeGreaterThan(cityPot(ctx)); // guard
    commitGaps(ctx);
    expect([p.fin[big], p.committedOn[big], p.held[big]]).toEqual([FIN_SEEKING, NO_DAY, 0]);
    expect(events.map((e) => e.row)).toEqual([small]);
  });

  it('commits a row paid for its site and predevelopment its City part less those dollars', () => {
    const { world, ctx } = cityWorld(handFinance({ arrivals: ARRIVALS }));
    const p = world.projects;
    const row = cityRow(world, 40, { stories: 8, ready: DAY });
    expect(cityPart(ctx, row)).toBe(16_928_704); // guard
    expect(payCity(ctx, row, DAY, 2_000_000)).toBe(true);
    expect(payCity(ctx, row, DAY, 800_000)).toBe(true);
    commitGaps(ctx);
    expect(p.held[row]).toBe(16_928_704 - 2_800_000);
    expect(p.held[row] + p.paid[row]).toBe(16_928_704);
    expect([moneyOf(world).gapDollars, moneyOf(world).gapHomes]).toEqual([16_928_704, 40]);
  });

  it("commits a gap of 0 through commitCity, counting the row's paid and homes", () => {
    const { world, ctx, events, ledger } = cityWorld(handFinance({ arrivals: ARRIVALS }));
    const p = world.projects;
    const row = cityRow(world, 10, { stories: 4, ready: DAY });
    expect(cityPart(ctx, row)).toBe(4_232_177); // guard
    expect(payCity(ctx, row, DAY, 5_000_000)).toBe(true);
    const from = ledger.length;
    commitGaps(ctx);
    expect(events).toEqual([{ kind: 'committed', row, day: ctx.lastDay, dollars: 0 }]);
    expect([p.fin[row], p.held[row]]).toEqual([FIN_COMMITTED, 0]);
    expect([moneyOf(world).gapDollars, moneyOf(world).gapHomes]).toEqual([5_000_000, 10]);
    const after = ledger.slice(from);
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((e) => e.pool === 'bank')).toBe(true); // no City commit
  });

  it('commits a row the ceiling leaves short once a State award covers it', () => {
    const { world, ctx, events } = cityWorld(
      roundFinance(
        {
          arrivals: [
            { pool: CITY_GR, day: DAY, dollars: 20_000_000 },
            { pool: CITY_BOND, day: DAY, dollars: 20_000_000 }
          ]
        },
        { [FED]: 0.3 }
      )
    );
    const p = world.projects;
    const row = applicant(world);
    expect(priceRow(ctx, row, commitBundle(ctx, row)).covered).toBe(false); // guard
    commitGaps(ctx);
    expect(p.fin[row]).toBe(FIN_SEEKING); // [0, 5, 6] is not covered
    const award = priceRow(ctx, row, [FED, AHSC, CITY_GR, CITY_BOND]).parts[1];
    expect(award.granted).toBe(10_338_300); // guard
    bookRound(ctx, row, RDAY, award);
    commitGaps(ctx);
    expect(events.at(-1)).toEqual({
      kind: 'committed',
      row,
      day: ctx.lastDay,
      dollars: 25_845_750
    });
  });

  it("takes a bank's programmes only while the bank holds them, and the gap rises without them", () => {
    expect(heldAfter(10_000_000)).toEqual({
      gap: 16_928_704,
      bank: ['bank-loan', 'bank-guarantee']
    });
    expect(heldAfter(4_000_000)).toEqual({ gap: 17_150_021, bank: ['bank-guarantee'] });
    expect(heldAfter(0)).toEqual({ gap: 17_230_500, bank: [] });
  });

  it('keeps the earlier of two bank programmes when the bank holds each part and not both', () => {
    // bank arrival 5,250,000 (free 4,200,000): loan 3,816,508 fits alone, reserve 763,302 alone,
    // not both
    const { world, ctx } = bankWorld(5_250_000);
    const row = cityRow(world, 40, { ready: DAY });
    const parts = priceRow(ctx, row, commitBundle(ctx, row)).parts;
    const loan = parts.find((x) => x.programme === 4)!;
    const guarantee = parts.find((x) => x.programme === 5)!;
    expect([loan.lent, guarantee.reserve]).toEqual([3_816_508, 763_302]); // guard
    let got: unknown;
    expect(() => {
      got = heldAfter(5_250_000);
    }).not.toThrow();
    expect(got).toEqual({ gap: 17_009_183, bank: ['bank-loan'] });
  });

  it('commits no own row, no committed row, no row not ready, and nothing twice', () => {
    const { world, ctx, events } = cityWorld(handFinance({ arrivals: ARRIVALS }));
    const p = world.projects;
    const own = cityRow(world, 10, { stories: 4, backing: BACKING_OWN, ready: DAY });
    const done = cityRow(world, 10, { stories: 4, fin: FIN_COMMITTED, ready: DAY });
    const later = cityRow(world, 10, { stories: 4 });
    const one = cityRow(world, 10, { stories: 4, ready: DAY });
    commitGaps(ctx);
    commitGaps(ctx);
    expect(events.map((e) => e.row)).toEqual([one]);
    expect([p.fin[own], p.fin[done], p.fin[later]]).toEqual([
      FIN_SEEKING,
      FIN_COMMITTED,
      FIN_SEEKING
    ]);
  });
});

describe('settleGaps', () => {
  const POOLS = [FED, STC, CITY_GR, CITY_BOND];
  const fin = () =>
    roundFinance(
      {
        arrivals: [
          { pool: CITY_GR, day: DAY, dollars: 20_000_000 },
          { pool: CITY_BOND, day: DAY, dollars: 20_000_000 }
        ]
      },
      { [FED]: 0.5 }
    );

  /** A 60-home applicant on the City money, committed by `commitGaps`. */
  function committed() {
    const w = cityWorld(fin());
    const row = applicant(w.world);
    commitGaps(w.ctx);
    w.ledger.length = 0;
    return { ...w, row };
  }

  /** Awards `row` the given parts of its price on RDAY. */
  function awarded(w: ReturnType<typeof committed>, pick: number[]): void {
    const parts = priceRow(w.ctx, w.row, POOLS).parts;
    for (const i of pick) bookRound(w.ctx, w.row, RDAY, parts[i]);
    w.world.projects.awarded[w.row] = RDAY;
    w.world.projects.fin[w.row] = FIN_AWARDED;
  }

  it('lowers the held gap by State credits won with the bond award, with release events', () => {
    const w = committed();
    const p = w.world.projects;
    expect(p.held[w.row]).toBe(25_845_750);
    awarded(w, [0, 1]);
    const from = w.ledger.length;
    settleGaps(w.ctx);
    expect(p.held[w.row]).toBe(15_507_450);
    expect(w.ledger.slice(from)).toEqual([
      {
        day: RDAY,
        pool: 'city-general',
        programme: 'city-general-grant',
        kind: 'release',
        dollars: 5_169_150
      },
      {
        day: RDAY,
        pool: 'city-bond',
        programme: 'city-bond-grant',
        kind: 'release',
        dollars: 5_169_150
      }
    ]);
  });

  it('lowers the held gap at the bond award by a State housing award won after the commitment', () => {
    const w = committed();
    const p = w.world.projects;
    const h0 = p.held[w.row];
    expect([p.fin[w.row], h0]).toEqual([FIN_COMMITTED, 25_845_750]);
    const pick = [FED, AHSC, CITY_GR, CITY_BOND];
    // month 3: the State housing award, a month after the commitment
    const b = cityCtx(w.world, w.frame, { month: 3 });
    const dayB = b.ctx.lastDay;
    const state = priceRow(b.ctx, w.row, pick).parts[1];
    expect(state.programme).toBe(AHSC); // guard
    expect(state.granted).toBe(10_338_300); // guard
    bookRound(b.ctx, w.row, dayB, state);
    expect(p.held[w.row]).toBe(h0); // nothing settles at a State award
    expect(b.ledger.filter((e) => e.kind === 'release')).toEqual([]);
    // month 4: the bond and credit award, priced over the State booking
    const c = cityCtx(w.world, w.frame, { month: 4 });
    const dayC = c.ctx.firstDay + 10;
    const closing = priceRow(c.ctx, w.row, pick).parts[0];
    bookRound(c.ctx, w.row, dayC, closing);
    p.awarded[w.row] = dayC;
    p.fin[w.row] = FIN_AWARDED;
    expect(p.committedOn[w.row]).toBeLessThan(dayB);
    expect(dayB).toBeLessThan(c.ctx.firstDay); // three distinct, increasing months
    settleGaps(c.ctx);
    const released = c.ledger.filter((e) => e.kind === 'release');
    expect(released.every((e) => e.day === dayC)).toBe(true);
    expect(p.held[w.row]).toBe(15_507_450);
    expect(released.map((e) => [e.pool, e.dollars])).toEqual([
      ['city-general', 5_169_150],
      ['city-bond', 5_169_150]
    ]);
    expect(sum(released)).toBe(h0 - p.held[w.row]);
  });

  it('keeps the commitment of a row whose price rose', () => {
    const early = cityWorld(fin(), { base: STEPPED });
    const row = applicant(early.world);
    commitGaps(early.ctx);
    const p = early.world.projects;
    expect(p.held[row]).toBe(25_845_750);
    const later = cityCtx(early.world, withModel(frameWith(fin(), STEPPED, 1), cityModel()));
    const parts = priceRow(later.ctx, row, POOLS).parts;
    expect(parts[2].granted + parts[3].granted).toBe(29_400_000);
    bookRound(later.ctx, row, RDAY, parts[0]);
    p.awarded[row] = RDAY;
    p.fin[row] = FIN_AWARDED;
    const from = later.ledger.length;
    settleGaps(later.ctx);
    expect(p.held[row]).toBe(25_845_750);
    expect(later.ledger.slice(from)).toEqual([]);
  });

  it('releases all of held, no more, when the final City part is below what was paid', () => {
    const w = cityWorld(fin());
    const row = applicant(w.world);
    const p = w.world.projects;
    payCity(w.ctx, row, RDAY, 20_000_000);
    commitGaps(w.ctx);
    expect(p.held[row]).toBe(5_845_750);
    awarded({ ...w, row, ledger: w.ledger }, [0, 1]);
    expect(() => settleGaps(w.ctx)).not.toThrow();
    expect([p.held[row], p.paid[row]]).toEqual([0, 20_000_000]);
  });

  it('visits no row awarded before this month and no own row', () => {
    const w = committed();
    const p = w.world.projects;
    awarded(w, [1]);
    p.awarded[w.row] = asOf;
    const own = applicant(w.world, { backing: BACKING_OWN });
    p.awarded[own] = RDAY;
    p.fin[own] = FIN_AWARDED;
    p.held[own] = 1_000;
    const from = w.ledger.length;
    settleGaps(w.ctx);
    expect(p.held[w.row]).toBe(25_845_750);
    expect(p.held[own]).toBe(1_000);
    expect(w.ledger.slice(from)).toEqual([]);
  });

  it('changes nothing when called twice in a month', () => {
    const w = committed();
    awarded(w, [0, 1]);
    settleGaps(w.ctx);
    const after = structuredClone(w.world);
    const from = w.ledger.length;
    settleGaps(w.ctx);
    expect(w.world).toEqual(after);
    expect(w.ledger.length).toBe(from);
  });
});

describe('holdSiteCall', () => {
  /** The City pools' arrivals this month: 50,000,000 on each. */
  const FIN = roundFinance({
    arrivals: [
      { pool: CITY_GR, day: RDAY, dollars: 50_000_000 },
      { pool: CITY_BOND, day: RDAY, dollars: 50_000_000 }
    ]
  });
  /** 500,000,000 on each City pool: enough to buy every admitted site of the mini city. */
  const AMPLE = roundFinance({
    arrivals: [
      { pool: CITY_GR, day: RDAY, dollars: 500_000_000 },
      { pool: CITY_BOND, day: RDAY, dollars: 500_000_000 }
    ]
  });
  /**
   * 100,000,000,000 on each City pool: at 240,000,000 a home (need 1) the sites' share of it,
   * 70,000 over 240,000,000, still buys any one site.
   */
  const VAST = roundFinance({
    arrivals: [
      { pool: CITY_GR, day: RDAY, dollars: 1e11 },
      { pool: CITY_BOND, day: RDAY, dollars: 1e11 }
    ]
  });
  /** One arrival of `dollars` on pool 5, the City's general revenue. */
  const arrivalOnPool5 = (dollars: number) =>
    roundFinance({ arrivals: [{ pool: CITY_GR, day: RDAY, dollars }] });
  const provenance = WIDE.call.provenance;
  /** `WIDE` with the City's part per home `dollars`. */
  const wideAt = (dollars: number, over: Partial<AffordableModel> = {}) =>
    cityModel({ ...WIDE, gapPerHome: { dollars, provenance }, ...over });
  /** WIDE at 15,000 a home: target 16,000 homes, above every admitted lot's homes together. */
  const ALL = wideAt(15_000);
  /** Acquisition and predevelopment per home in `cityModel()`. */
  const PER_HOME = 50_000 + 20_000;
  /** WIDE at 70,000 a home: the sites' share is 1, so the pot alone ends a call. */
  const WHOLE = wideAt(PER_HOME);

  /** The lots that hold no home and whose affordable building has the call's sizes, in lot order. */
  function admitted(ctx: StepCtx, model: AffordableModel): number[] {
    const out: number[] = [];
    const l = ctx.world.lots;
    for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
      const row = lotRow(l, lot);
      const demolished = row >= 0 && l.demolished[row] === 1;
      if (!demolished && ctx.frame.view.parcels.existingUnits[lot] > 0) continue;
      const b = affordableBuilding(ctx, lot);
      if (b && b.units >= model.call.minHomes && b.units <= model.call.maxHomes) out.push(lot);
    }
    return out;
  }

  /** The homes of `lots`' affordable buildings. */
  function homesOf(ctx: StepCtx, lots: number[]): number {
    return lots.reduce((s, lot) => s + affordableBuilding(ctx, lot)!.units, 0);
  }

  /** The homes bought. */
  const homesBought = (bought: CityRecord['bought']) =>
    bought.reduce((s, b) => s + b.start.units, 0);

  /** Each lot's affordable building on a fresh `cityWorld` of the same seed and month. */
  function buildingBefore(fin: FinanceFrame, o: { model: AffordableModel; seed?: number }) {
    const { ctx } = cityWorld(fin, { month: CALL, ...o });
    const out = new Map<number, ReturnType<typeof affordableBuilding>>();
    for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
      out.set(lot, affordableBuilding(ctx, lot));
    }
    return out;
  }

  /** The bought lots, in order, of the WIDE call on FIN at `seed`. */
  function lotsFor(seed: number): number[] {
    const { ctx, bought } = cityWorld(FIN, { month: CALL, model: WIDE, seed });
    holdSiteCall(ctx);
    return bought.map((b) => b.lot);
  }

  /** The smallest `lotAreaM2` above the median of the view's lots with an affordable building. */
  function areaSplit(ctx: StepCtx): number {
    const area = ctx.frame.view.parcels.lotAreaM2;
    const areas: number[] = [];
    for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
      if (affordableBuilding(ctx, lot)) areas.push(area[lot]);
    }
    areas.sort((a, b) => a - b);
    const median = areas[Math.floor(areas.length / 2)];
    return areas.find((a) => a > median)!;
  }

  /** A site draw with one term on `lotAreaM2`: weight 1 below `split`, 2 at or above it. */
  const twiceAbove = (split: number): AffordableModel['siteDraw'] => ({
    terms: [{ feature: 'lotAreaM2', bins: [0, split], coef: [0, Math.LN2] }],
    provenance
  });

  /**
   * The call's order of the admitted lots with no siteDraw (every weight 1): each lot's key is
   * P.SITE at index 0 on its own stream at attempt 0, greatest first, the lower lot on a tie.
   */
  function keyOrder(ctx: StepCtx, model: AffordableModel): number[] {
    const seed = seedHash(ctx.seed);
    const key = (lot: number) => drawOn(streamOf(seed, lotEntity(ctx.statics, lot), 0), P.SITE, 0);
    return admitted(ctx, model)
      .map((lot) => ({ lot, key: key(lot) }))
      .sort((a, b) => b.key - a.key || a.lot - b.lot)
      .map((k) => k.lot);
  }

  /** `cityModel()` with a call of 15 to 300 homes drawing its sizes from `homes`. */
  const sized = (homes: number[], dollars = 15_000) =>
    cityModel({
      call: { minHomes: 15, maxHomes: 300, homes, provenance },
      gapPerHome: { dollars, provenance }
    });

  /**
   * A frame edit setting `calibration.rounds` to miniRoundsModel() with `caps` laid on its
   * programmes by pool id, `offered` set to 0 for the frame programmes in `off`, and `payer` as E6
   * sets it on that offer (`withPayer`), then `payer` laid on it.
   */
  const withRounds =
    (
      caps: Record<string, RoundProgramme['caps']>,
      off: number[] = [],
      payer: Record<number, number> = {}
    ) =>
    (frame: PolicyFrame): PolicyFrame => {
      const rounds = miniRoundsModel();
      rounds.programmes = rounds.programmes.map((prog) =>
        caps[prog.pool] === undefined ? prog : { ...prog, caps: caps[prog.pool] }
      );
      const fin = frame.finance!;
      const offered = fin.offered.slice();
      for (const g of off) offered[g] = 0;
      return {
        ...frame,
        calibration: { ...frame.calibration, rounds },
        finance: withPayer({ ...fin, offered }, payer)
      };
    };

  /**
   * The ask of a building of the State programme paid by frame pool `pays`: the pool's granted
   * dollars of the building priced over the closing programmes and the pool's on offer.
   */
  function askOf(ctx: StepCtx, lot: number, building: AffordableBuilding, pays: number): Dollars {
    const fin = ctx.frame.finance!;
    const set = [...new Set([...closingOf(fin), ...offeredOf(fin, pays)])].sort((a, b) => a - b);
    let ask = 0;
    for (const part of priceBuilding(ctx, lot, building, set).parts) {
      if (fin.programmes[part.programme].pool === fin.pools[pays].id) ask += part.granted;
    }
    return ask;
  }

  /** A cap list of one cap of `dollars` from day 0. */
  const capOf = (dollars: Dollars | null): RoundProgramme['caps'] => [{ from: 0, dollars }];

  it('acts only in the month holding 1 July', () => {
    for (const month of [CALL - 1, CALL + 1]) {
      const { ctx, bought, ledger } = cityWorld(FIN, { month, model: WIDE });
      holdSiteCall(ctx);
      expect([bought, ledger]).toEqual([[], []]);
    }
    const { ctx, bought } = cityWorld(FIN, { month: CALL, model: WIDE });
    holdSiteCall(ctx);
    expect(bought.length).toBeGreaterThan(0);
    expect(bought.every((b) => b.day === JULY && b.start.backing === BACKING_CITY)).toBe(true);
  });

  it("with no call.homes starts each site with its lot's own building, paying its acquisition only", () => {
    const before = buildingBefore(FIN, { model: WIDE });
    const { world, ctx, bought, ledger } = cityWorld(FIN, { month: CALL, model: WIDE });
    const p = world.projects;
    holdSiteCall(ctx);
    expect(bought.length).toBeGreaterThan(0);
    for (const b of bought) {
      expect(b.start).toEqual({
        backing: BACKING_CITY,
        view: ctx.frame.view,
        ...before.get(b.lot)
      });
      expect(p.paid[b.row]).toBe(b.start.units * 50_000);
    }
    expect(sum(ledger.filter((e) => e.kind === 'spend'))).toBe(homesBought(bought) * 50_000);
  });

  it('buys until the homes reach callHomes', () => {
    // 240,000,000 over six years at 1,600,000 a home: 25 a year, target 150; less 120: 30
    const model = wideAt(1_600_000);
    const { world, ctx, bought } = cityWorld(AMPLE, { month: CALL, model });
    cityRow(world, 120, { fin: FIN_SEEKING });
    expect(homesOf(ctx, admitted(ctx, model))).toBeGreaterThan(30); // guard
    holdSiteCall(ctx);
    const homes = homesBought(bought);
    expect(homes).toBeGreaterThanOrEqual(30);
    expect(homes - bought.at(-1)!.start.units).toBeLessThan(30);
  });

  it("counts the City's pipeline: City-backed rows not yet building", () => {
    // as above, the 120 homes split over a seeking row, a committed phase and an awarded row; a
    // building City row and a sponsor's own row are not in the pipeline
    const model = wideAt(1_600_000);
    const { world, ctx, bought } = cityWorld(AMPLE, { month: CALL, model });
    cityRow(world, 40, { fin: FIN_SEEKING });
    cityRow(world, 50, { origin: ORIGIN_PHASE, fin: FIN_COMMITTED });
    cityRow(world, 30, { fin: FIN_AWARDED });
    cityRow(world, 500, { fin: FIN_BUILDING });
    cityRow(world, 500, { backing: BACKING_OWN });
    holdSiteCall(ctx);
    const homes = homesBought(bought);
    expect(homes).toBeGreaterThanOrEqual(30);
    expect(homes - bought.at(-1)!.start.units).toBeLessThan(30);
  });

  /** The hand money with 40,000,000 a year on c-gr from 1 July: a call's target. */
  const callFinance = (arrivals: FinanceFrame['arrivals']) =>
    handFinance({
      pools: HAND_POOLS.map((d, q) =>
        q === 2
          ? { ...d, inflows: [{ kind: 'yearly', from: JULY, to: null, dollarsPerYear: 40e6 }] }
          : d
      ),
      arrivals
    });
  /** `dollars` on c-gr, the hand money's general revenue. */
  const onCityGr = (dollars: number) => callFinance([{ pool: 2, day: DAY, dollars }]);
  /** A 10-home row's City gap on the hand money. */
  const GAP = 4_232_177;
  /** The share at the record's gap per home in `cityModel()`: 70,000 over 150,000. */
  const SHARE = PER_HOME / 150_000;
  /** What the call's sites cost: acquisition and predevelopment loan of each. */
  const costOf = (bought: CityRecord['bought']) => homesBought(bought) * PER_HOME;
  /** The homes the call needs on `fin` at the gap per home `perHome`, less `pipeline`. */
  const needOf = (fin: FinanceFrame, perHome: number, pipeline = 0) =>
    callHomes(pipeline, fundedPerYear(fin, JULY, perHome, 6), 6);
  /** The call's order of the admitted lots of `WIDE`, each with its building's homes. */
  const orderOf = (ctx: StepCtx) =>
    keyOrder(ctx, WIDE).map((lot) => ({ lot, homes: affordableBuilding(ctx, lot)!.units }));

  describe('The gap per home', () => {
    /**
     * `count` City rows committed after the dataset date, building, of 6 homes each, as phases (a
     * phase's row takes no site number), and the gap counters at `perHome` dollars a home over
     * them: the run's figure, which the call does not read.
     */
    function commitMany(world: World, count: number, perHome: number): void {
      for (let k = 0; k < count; k++) {
        const row = cityRow(world, 6, { origin: ORIGIN_PHASE, fin: FIN_BUILDING });
        world.projects.committedOn[row] = JULY - 30;
      }
      const money = moneyOf(world);
      money.gapDollars = count * 6 * perHome;
      money.gapHomes = count * 6;
    }

    /** The lots a call buys on `fin` under `model` with `count` commitments at `perHome`. */
    function lotsWith(
      fin: FinanceFrame,
      model: AffordableModel,
      count: number,
      perHome: number
    ): number[] {
      const { world, ctx, bought } = cityWorld(fin, { month: CALL, model });
      commitMany(world, count, perHome);
      holdSiteCall(ctx);
      return bought.map((b) => b.lot);
    }

    it("is the record's at every call, before any commitment and after many at half the record's figure or at twice it", () => {
      // 1,600,000 a home: target 150 on AMPLE, short of every admitted lot's homes; the call ends
      // at its need, and a gap per home of 800,000 or 3,200,000 would move the need.
      const record = 1_600_000;
      const model = wideAt(record);
      const { ctx, bought } = cityWorld(AMPLE, { month: CALL, model });
      const need = callHomes(0, fundedPerYear(AMPLE, JULY, record, 6), 6);
      expect(need).toBe(150); // guard
      expect(callHomes(0, fundedPerYear(AMPLE, JULY, record / 2, 6), 6)).toBe(300); // guard
      expect(homesOf(ctx, admitted(ctx, model))).toBeGreaterThan(300); // guard
      holdSiteCall(ctx);
      const homes = homesBought(bought);
      expect(homes).toBeGreaterThanOrEqual(need);
      expect(homes - bought.at(-1)!.start.units).toBeLessThan(need);
      const fresh = bought.map((b) => b.lot);
      for (const perHome of [record / 2, record * 2]) {
        for (const count of [1, 44, 400]) {
          expect(lotsWith(AMPLE, model, count, perHome), `${count} at ${perHome}`).toEqual(fresh);
        }
      }
    });

    it("a call's target and budget are the same whatever the gap counters hold", () => {
      // The budget ends the WIDE call on 30,000,000 (its need is beyond the budget): a share
      // over a gap per home of half the record's would double the budget.
      const fin = onCityGr(30_000_000);
      const { ctx, bought } = cityWorld(fin, { month: CALL, model: WIDE });
      const pot = cityPot(ctx);
      const budget = Math.floor(pot * SHARE);
      const order = orderOf(ctx);
      expect(needOf(fin, 150_000)).toBeGreaterThan(pot / PER_HOME); // guard
      holdSiteCall(ctx);
      const fresh = bought.map((b) => b.lot);
      expect(fresh.length).toBeGreaterThan(0); // guard
      const next = order[fresh.length];
      expect(costOf(bought) + next.homes * PER_HOME).toBeGreaterThan(budget); // guard: the budget
      for (const perHome of [0, 75_000, 300_000]) {
        for (const count of [0, 1, 44]) {
          // the counters alone, with no commitment row, and with rows
          expect(lotsWith(fin, WIDE, count, perHome), `${count} at ${perHome}`).toEqual(fresh);
        }
      }
      // and counters with homes and no dollars
      const { world, ctx: c2, bought: b2 } = cityWorld(fin, { month: CALL, model: WIDE });
      moneyOf(world).gapHomes = 600;
      holdSiteCall(c2);
      expect(b2.map((b) => b.lot)).toEqual(fresh);
    });
  });

  describe("The sites' share", () => {
    it('a call whose need is beyond its budget spends on its sites at most the share of the pot it opened with, and a ready, covered row whose gap is within the rest is committed that month', () => {
      const fin = callFinance(ARRIVALS);
      const { world, ctx, events, bought } = cityWorld(fin, { month: CALL, model: WIDE });
      const row = cityRow(world, 10, { stories: 4, ready: ctx.firstDay - 30 });
      const pot = cityPot(ctx);
      const budget = Math.floor(pot * SHARE);
      const order = orderOf(ctx);
      expect(cityPart(ctx, row)).toBe(GAP); // guard
      holdSiteCall(ctx);
      const spent = costOf(bought);
      expect(bought.length).toBeGreaterThan(0);
      expect(spent).toBeLessThanOrEqual(budget);
      // guard: the budget ends the call. The next lot in order is within the pot and the need,
      // and would take the call's sites over the budget.
      expect(bought.map((b) => b.lot)).toEqual(order.slice(0, bought.length).map((o) => o.lot));
      const next = order[bought.length];
      expect(spent + next.homes * PER_HOME).toBeGreaterThan(budget);
      expect(spent + next.homes * PER_HOME).toBeLessThanOrEqual(pot);
      expect(homesBought(bought) + next.homes).toBeLessThan(needOf(fin, 150_000, 10));
      // the call commits nothing; the month's commitments, in their place, find the rest
      expect(world.projects.fin[row]).toBe(FIN_SEEKING);
      expect(GAP).toBeLessThanOrEqual(pot - spent); // guard
      lendPredevelopment(ctx);
      holdRounds(ctx, false);
      holdRounds(ctx, true);
      settleGaps(ctx);
      commitGaps(ctx);
      expect(world.projects.fin[row]).toBe(FIN_COMMITTED);
      expect(events.filter((e) => e.kind === 'committed')).toEqual([
        { kind: 'committed', row, day: ctx.lastDay, dollars: GAP }
      ]);
    });

    it('a call whose need is within its budget buys its need', () => {
      const fin = onCityGr(100_000_000);
      const { world, ctx, bought } = cityWorld(fin, { month: CALL, model: WIDE });
      cityRow(world, needOf(fin, 150_000) - 40, { fin: FIN_COMMITTED });
      expect(needOf(fin, 150_000, world.projects.units[0])).toBe(40); // guard
      expect(homesOf(ctx, admitted(ctx, WIDE))).toBeGreaterThan(40); // guard
      const budget = Math.floor(cityPot(ctx) * SHARE);
      expect(200 * 2 * PER_HOME).toBeLessThan(budget); // guard: two sites of the most homes
      holdSiteCall(ctx);
      const homes = homesBought(bought);
      expect(homes).toBeGreaterThanOrEqual(40);
      expect(homes - bought.at(-1)!.start.units).toBeLessThan(40);
      expect(costOf(bought)).toBeLessThanOrEqual(budget);
    });

    it('with a calibration whose gapPerHome is half as large the share is twice as large', () => {
      // The record's 150,000 a home against 75,000: the share 70,000 over 75,000, still below 1.
      const fin = onCityGr(30_000_000);
      const fresh = cityWorld(fin, { month: CALL, model: WIDE });
      const halved = cityWorld(fin, { month: CALL, model: wideAt(75_000) });
      const pot = cityPot(fresh.ctx);
      expect(cityPot(halved.ctx)).toBe(pot); // guard
      expect(needOf(fin, 150_000)).toBeGreaterThan(pot / PER_HOME); // guard: beyond either budget
      holdSiteCall(fresh.ctx);
      holdSiteCall(halved.ctx);
      const freshLots = fresh.bought.map((b) => b.lot);
      expect(freshLots.length).toBeGreaterThan(0);
      expect(costOf(fresh.bought)).toBeLessThanOrEqual(Math.floor(pot * SHARE));
      expect(costOf(halved.bought)).toBeLessThanOrEqual(Math.floor(pot * 2 * SHARE));
      expect(costOf(halved.bought)).toBeGreaterThan(Math.floor(pot * SHARE));
      // the same order: the fresh call stopped at its budget, short of what the pot held
      expect(halved.bought.map((b) => b.lot).slice(0, freshLots.length)).toEqual(freshLots);
    });

    it('a share above 1 is 1', () => {
      // At 35,000 a home the share would be 2: the budget is the whole pot, and the pot holds the
      // first site drawn exactly, as at a share of 1.
      const first = cityWorld(FIN, { month: CALL, model: WIDE });
      holdSiteCall(first.ctx);
      const cost = first.bought[0].start.units * PER_HOME;
      for (const dollars of [35_000, PER_HOME]) {
        const w = cityWorld(arrivalOnPool5(cost), { month: CALL, model: wideAt(dollars) });
        expect(cityPot(w.ctx)).toBe(cost); // guard: the exact boundary
        holdSiteCall(w.ctx);
        expect(w.bought.map((b) => b.lot)).toEqual([first.bought[0].lot]);
        expect(costOf(w.bought)).toBe(cost);
      }
    });

    it('a pot of 0 buys nothing', () => {
      const fin = callFinance([]);
      const { ctx, bought, ledger } = cityWorld(fin, { month: CALL, model: WIDE });
      expect(cityPot(ctx)).toBe(0); // guard
      expect(needOf(fin, 150_000)).toBeGreaterThan(0); // guard
      expect(admitted(ctx, WIDE).length).toBeGreaterThan(0); // guard
      holdSiteCall(ctx);
      expect([bought, ledger]).toEqual([[], []]);
    });
  });

  it('ends when the pot cannot pay the site drawn, even when a smaller site is left', () => {
    let seed = 0;
    let firstLot = -1;
    let h1 = 0;
    for (let s = 1; s <= 20 && seed === 0; s++) {
      const { ctx, bought } = cityWorld(FIN, { month: CALL, model: WIDE, seed: s });
      const smallest = Math.min(
        ...admitted(ctx, WIDE).map((l) => affordableBuilding(ctx, l)!.units)
      );
      holdSiteCall(ctx);
      if (bought[0].start.units > smallest) {
        [seed, firstLot, h1] = [s, bought[0].lot, bought[0].start.units];
      }
    }
    expect(seed).toBeGreaterThan(0); // guard: such a seed exists
    // No phase files: no loans are due at the call's start.
    const enough = cityWorld(arrivalOnPool5(PER_HOME * h1), { month: CALL, model: WHOLE, seed });
    holdSiteCall(enough.ctx);
    // then the pot is 20,000 × h1, less the loan due: 0
    expect(enough.bought.map((b) => b.lot)).toEqual([firstLot]);
    const short = cityWorld(arrivalOnPool5(PER_HOME * h1 - 1), {
      month: CALL,
      model: WHOLE,
      seed
    });
    holdSiteCall(short.ctx);
    expect([short.bought, short.ledger]).toEqual([[], []]);
  });

  it("pays the site's acquisition when the pot holds exactly its cost", () => {
    // the first site drawn at seed 1, on one pool and split unevenly over both
    const first = cityWorld(FIN, { month: CALL, model: WIDE });
    holdSiteCall(first.ctx);
    const h1 = first.bought[0].start.units;
    const cost = PER_HOME * h1;
    const uneven = roundFinance({
      arrivals: [
        { pool: CITY_GR, day: RDAY, dollars: Math.floor(cost / 3) },
        { pool: CITY_BOND, day: RDAY, dollars: cost - Math.floor(cost / 3) }
      ]
    });
    for (const fin of [arrivalOnPool5(cost), uneven]) {
      const w = cityWorld(fin, { month: CALL, model: WHOLE });
      expect(cityPot(w.ctx)).toBe(cost); // guard: the exact boundary
      holdSiteCall(w.ctx);
      expect(w.bought.map((b) => b.lot)).toEqual([first.bought[0].lot]);
      expect(w.world.projects.paid[w.bought[0].row]).toBe(50_000 * h1);
      expect(cityPot(w.ctx)).toBe(20_000 * h1);
      lendPredevelopment(w.ctx);
      expect(w.world.projects.paid[w.bought[0].row]).toBe(cost);
      expect(cityPot(w.ctx)).toBe(0);
    }
  });

  it('counts the loans due this month, so every site bought and a phase filed get theirs', () => {
    const fin = arrivalOnPool5(10_000_000);
    const { world, ctx, bought } = cityWorld(fin, { month: CALL, model: WHOLE });
    const p = world.projects;
    const phase = cityRow(world, 30, { origin: ORIGIN_PHASE, started: ctx.firstDay + 2 });
    const before = admitted(ctx, WIDE);
    holdSiteCall(ctx);
    expect(bought.length).toBeGreaterThan(0);
    expect(bought.length).toBeLessThan(before.length); // guard: the pot ended it
    lendPredevelopment(ctx);
    for (const b of bought) expect(p.paid[b.row]).toBe(b.start.units * PER_HOME);
    expect(p.paid[phase]).toBe(600_000);
  });

  it("admits no lot outside the call's sizes", () => {
    const model = cityModel();
    const { ctx, bought } = cityWorld(AMPLE, { month: CALL, model });
    const sizes: number[] = [];
    for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
      const b = affordableBuilding(ctx, lot);
      if (b) sizes.push(b.units);
    }
    // guard: some lot has a building outside 20..120 on each side
    expect([sizes.some((u) => u < 20), sizes.some((u) => u > 120)]).toEqual([true, true]);
    const lots = admitted(ctx, model);
    // guard: the pot and the target fit every admitted lot
    expect(homesOf(ctx, lots) * PER_HOME).toBeLessThanOrEqual(cityPot(ctx));
    expect(homesOf(ctx, lots)).toBeLessThan(1_600);
    holdSiteCall(ctx);
    expect(new Set(bought.map((b) => b.lot))).toEqual(new Set(lots));
  });

  it('never draws a lot twice and buys every admitted lot when money and homes allow', () => {
    const { ctx, bought } = cityWorld(AMPLE, { month: CALL, model: ALL });
    const lots = admitted(ctx, ALL);
    // guard: the pot and the target (16,000) fit every admitted lot
    expect(homesOf(ctx, lots) * PER_HOME).toBeLessThanOrEqual(cityPot(ctx));
    expect(homesOf(ctx, lots)).toBeLessThan(16_000);
    holdSiteCall(ctx);
    const got = bought.map((b) => b.lot);
    expect(new Set(got).size).toBe(got.length);
    expect(got.length).toBe(lots.length);
  });

  it('Homes on a lot: a lot with one existing home is not admitted, whatever its building, with call.homes and without; the same lot with its homes already demolished is', () => {
    /** A frame edit setting the view's existing homes of `lot` to `homes`. */
    const withHomes =
      (lot: number, homes: number) =>
      (frame: PolicyFrame): PolicyFrame => {
        const parcels = frame.view.parcels;
        const existingUnits = parcels.existingUnits.slice();
        existingUnits[lot] = homes;
        return { ...frame, view: { ...frame.view, parcels: { ...parcels, existingUnits } } };
      };
    const inRange = (b: AffordableBuilding | null) =>
      b !== null && b.units >= ALL.call.minHomes && b.units <= ALL.call.maxHomes;
    // The first lot of one existing home whose building, against that home and against none, is
    // of the call's sizes.
    const base = cityWorld(AMPLE, { month: CALL, model: ALL }).ctx;
    let lot = -1;
    for (let l = 0; l < base.statics.parcelId.length && lot < 0; l++) {
      if (base.frame.view.parcels.existingUnits[l] !== 1) continue;
      const none = cityWorld(AMPLE, { month: CALL, model: ALL, edit: withHomes(l, 0) }).ctx;
      if (inRange(affordableBuilding(base, l)) && inRange(affordableBuilding(none, l))) lot = l;
    }
    expect(lot).toBeGreaterThanOrEqual(0); // guard
    const sizes = [affordableBuilding(base, lot)!.units];
    const models = [ALL, cityModel({ ...ALL, call: { ...ALL.call, homes: sizes } })];
    for (const model of models) {
      const call = (homes: number, demolished: boolean) => {
        const { world, ctx, bought } = cityWorld(AMPLE, {
          month: CALL,
          model,
          edit: withHomes(lot, homes)
        });
        if (demolished) {
          // ensureLot may grow the columns: read them after it
          const row = ensureLot(world.lots, lot, asOf);
          world.lots.demolished[row] = 1;
        }
        holdSiteCall(ctx);
        return bought.map((b) => b.lot);
      };
      const what = model.call.homes ? 'with call.homes' : 'without call.homes';
      // guard: with no home on it the call buys the lot
      expect(call(0, false), what).toContain(lot);
      expect(call(1, false), what).not.toContain(lot);
      expect(call(1, true), what).toContain(lot);
    }
  });

  it('draws a lot of twice the weight about twice as often over many seeds', () => {
    // 240,000,000 a home: need 1, so each call buys one site
    const split = areaSplit(cityWorld(FIN, { month: CALL, model: WIDE }).ctx);
    const model = wideAt(240_000_000, { siteDraw: twiceAbove(split) });
    const area = (ctx: StepCtx, lot: number) => ctx.frame.view.parcels.lotAreaM2[lot];
    let sumHit = 0;
    let sumP = 0;
    let sumEven = 0;
    let sumVar = 0;
    for (let seed = 1; seed <= 2000; seed++) {
      const { ctx, bought } = cityWorld(VAST, { month: CALL, model, seed });
      const lots = admitted(ctx, model);
      const big = lots.filter((lot) => area(ctx, lot) >= split).length;
      const small = lots.length - big;
      const p = (2 * big) / (2 * big + small);
      holdSiteCall(ctx);
      expect(bought.length).toBe(1);
      sumHit += area(ctx, bought[0].lot) >= split ? 1 : 0;
      sumP += p;
      sumEven += big / (big + small);
      sumVar += p * (1 - p);
    }
    expect(Math.abs(sumHit - sumP)).toBeLessThan(4 * Math.sqrt(sumVar));
    expect(Math.abs(sumP - sumEven)).toBeGreaterThan(8 * Math.sqrt(sumVar)); // guard
  });

  it('buys first each admitted lot in proportion to its weight over many seeds', () => {
    // 240,000,000 a home: need 1, so each call buys one site. A lot's building, and so whether it
    // is admitted, varies with the seed: its expected count sums its share of each seed's weight.
    const split = areaSplit(cityWorld(FIN, { month: CALL, model: WIDE }).ctx);
    const model = wideAt(240_000_000, { siteDraw: twiceAbove(split) });
    const hits = new Map<number, number>();
    const expected = new Map<number, number>();
    const n = 3000;
    for (let seed = 1; seed <= n; seed++) {
      const { ctx, bought } = cityWorld(VAST, { month: CALL, model, seed });
      const lots = admitted(ctx, model);
      const weight = (lot: number) => (ctx.frame.view.parcels.lotAreaM2[lot] >= split ? 2 : 1);
      const total = lots.reduce((s, lot) => s + weight(lot), 0);
      for (const lot of lots) expected.set(lot, (expected.get(lot) ?? 0) + weight(lot) / total);
      holdSiteCall(ctx);
      expect(bought.length).toBe(1);
      hits.set(bought[0].lot, (hits.get(bought[0].lot) ?? 0) + 1);
    }
    // Pearson's chi-square over the lots, with one fewer degrees of freedom than lots, within six
    // of its standard deviations of its mean
    let chi = 0;
    for (const [lot, e] of expected) {
      const off = (hits.get(lot) ?? 0) - e;
      chi += (off * off) / e;
    }
    const df = expected.size - 1;
    expect(expected.size).toBeGreaterThanOrEqual(15); // guard
    expect([...hits.keys()].every((lot) => expected.has(lot))).toBe(true);
    expect(chi).toBeLessThan(df + 6 * Math.sqrt(2 * df));
  });

  it('never buys a lot with a feature that is not finite', () => {
    const L = admitted(cityWorld(FIN, { month: CALL, model: WIDE }).ctx, WIDE)[0];
    const split = areaSplit(cityWorld(FIN, { month: CALL, model: WIDE }).ctx);
    const siteDraw = {
      terms: [
        ...twiceAbove(split)!.terms,
        { feature: 'improvementShare' as const, bins: [0], coef: [0] }
      ],
      provenance
    };
    const model = wideAt(15_000, { siteDraw });
    const edit = (frame: PolicyFrame): PolicyFrame => {
      const improvementShare = frame.view.parcels.improvementShare.slice();
      improvementShare[L] = NaN;
      const parcels = { ...frame.view.parcels, improvementShare };
      return { ...frame, view: { ...frame.view, parcels } };
    };
    for (let seed = 1; seed <= 20; seed++) {
      const { ctx, bought } = cityWorld(AMPLE, { month: CALL, model, seed, edit });
      const bySize = admitted(ctx, model);
      expect(bySize).toContain(L); // guard: L has a building of the call's sizes
      expect(homesOf(ctx, bySize) * PER_HOME).toBeLessThanOrEqual(cityPot(ctx)); // guard
      holdSiteCall(ctx);
      expect(bought.some((b) => b.lot === L)).toBe(false);
      expect(bought.length).toBe(bySize.filter((lot) => lot !== L).length);
    }
  });

  it('buys the admitted lots in the order of their keys', () => {
    const { ctx, bought } = cityWorld(AMPLE, { month: CALL, model: ALL });
    const order = keyOrder(ctx, ALL);
    holdSiteCall(ctx);
    expect(order.length).toBeGreaterThan(10); // guard
    expect(bought.map((b) => b.lot)).toEqual(order);
  });

  it("the poorer call's sites are the first of the richer call's, in the same order", () => {
    const rich = cityWorld(AMPLE, { month: CALL, model: ALL });
    holdSiteCall(rich.ctx);
    const richer = rich.bought.map((b) => b.lot);
    // pots of the first one, three and six sites' costs, and half the next site's more
    for (const m of [1, 3, 6]) {
      const first = homesBought(rich.bought.slice(0, m)) * PER_HOME;
      const dollars = first + (rich.bought[m].start.units * PER_HOME) / 2;
      const poor = cityWorld(arrivalOnPool5(dollars), { month: CALL, model: ALL });
      holdSiteCall(poor.ctx);
      const poorer = poor.bought.map((b) => b.lot);
      expect(poorer).toEqual(richer.slice(0, m));
    }
  });

  it('buys no lot of one July again the next, and the lots after it keep their order', () => {
    const rich = cityWorld(AMPLE, { month: CALL, model: ALL });
    holdSiteCall(rich.ctx);
    const order = rich.bought.map((b) => b.lot);
    // the pot holds exactly the first three sites
    const three = homesBought(rich.bought.slice(0, 3)) * PER_HOME;
    const { world, frame, ctx, bought } = cityWorld(arrivalOnPool5(three), {
      month: CALL,
      model: ALL
    });
    holdSiteCall(ctx);
    expect(bought.map((b) => b.lot)).toEqual(order.slice(0, 3));
    const next = cityCtx(world, withModel({ ...frame, finance: AMPLE }, ALL), {
      month: CALL + 12
    });
    arrive(next.ctx);
    holdSiteCall(next.ctx);
    expect(next.bought.every((b) => b.day === JULY + 366)).toBe(true); // 2028 is a leap year
    expect(next.bought.map((b) => b.lot)).toEqual(order.slice(3));
  });

  /** The size of `homes` (ascending) a lot of `units` is of: the nearest, the smaller on a tie. */
  const sizeOf = (homes: number[], units: number) =>
    homes.reduce((best, h) => (Math.abs(h - units) < Math.abs(best - units) ? h : best));

  it('with call.homes takes the first lot in order of the size drawn, with its own building', () => {
    const homes = [20, 40, 60];
    const model = sized(homes);
    let missed = 0;
    for (const seed of [1, 2, 3]) {
      const before = buildingBefore(AMPLE, { model, seed });
      const { ctx, bought } = cityWorld(AMPLE, { month: CALL, model, seed });
      const order = keyOrder(ctx, model);
      // The draws as the spec reads them: site n's j-th draw on its own stream (`siteSize`), the
      // first lot in order not yet taken whose own building is of the size drawn; a size with no
      // such lot is drawn again for the same site.
      const want: { lot: number; building: AffordableBuilding; drawn: number }[] = [];
      const taken = new Set<number>();
      for (let n = 0; taken.size < order.length; n++) {
        let lot: number | undefined;
        let drawn = 0;
        for (let j = 0; j < 255 && lot === undefined; j++) {
          drawn = siteSize(seed, homes, n, j);
          lot = order.find((l) => !taken.has(l) && sizeOf(homes, before.get(l)!.units) === drawn);
          if (lot === undefined) missed++;
        }
        if (lot === undefined) break;
        want.push({ lot, building: before.get(lot)!, drawn });
        taken.add(lot);
      }
      holdSiteCall(ctx);
      expect(bought.length).toBeGreaterThan(3); // guard
      // guard: some site's homes are not the size drawn
      expect(bought.some((b, i) => b.start.units !== want[i].drawn)).toBe(true);
      expect(bought.map((b) => [b.lot, b.start])).toEqual(
        want
          .slice(0, bought.length)
          .map((w) => [w.lot, { backing: BACKING_CITY, view: ctx.frame.view, ...w.building }])
      );
      // each site's homes are nearer the size drawn than any other size of the list
      for (const [i, b] of bought.entries()) {
        const near = Math.abs(b.start.units - want[i].drawn);
        for (const h of homes) {
          if (h === want[i].drawn) continue;
          const other = Math.abs(b.start.units - h);
          expect(near < other || (near === other && want[i].drawn < h)).toBe(true);
        }
      }
    }
    // guard: some draw found no lot, and the same site drew again
    expect(missed).toBeGreaterThan(0);
  });

  it('a lot midway between two sizes is of the smaller', () => {
    // the first lot in order, of u homes, under the list [u - 2, u + 2]; need 1, so the call buys
    // its first draw's site
    const checked = [false, false];
    for (let seed = 1; seed <= 40 && !(checked[0] && checked[1]); seed++) {
      const probe = cityWorld(FIN, { month: CALL, model: sized([20]), seed });
      const order = keyOrder(probe.ctx, sized([20]));
      const units = order.map((lot) => affordableBuilding(probe.ctx, lot)!.units);
      const u = units[0];
      const bigger = units.findIndex((v) => v > u);
      if (u - 2 < 1 || bigger < 0) continue;
      const homes = [u - 2, u + 2];
      const index = siteSize(seed, homes, 0, 0) === homes[0] ? 0 : 1;
      if (checked[index]) continue;
      const model = sized(homes, 240_000_000);
      const { ctx, bought } = cityWorld(VAST, { month: CALL, model, seed });
      expect(keyOrder(ctx, model)).toEqual(order); // guard: the order is the lots' alone
      holdSiteCall(ctx);
      expect(bought.length).toBe(1);
      // a draw of u - 2 takes the midway lot; a draw of u + 2 the first lot above it
      expect(bought[0].lot).toBe(order[index === 0 ? 0 : bigger]);
      expect(bought[0].start.units).toBe(units[index === 0 ? 0 : bigger]);
      checked[index] = true;
    }
    expect(checked).toEqual([true, true]); // guard: both draws were seen
  });

  it('Sizes: a size no admitted lot is of is drawn again for the same site', () => {
    // every admitted lot (15 to 300 homes) is nearer 20 than 1,000
    const homes = [20, 1_000];
    const model = sized(homes);
    // a seed whose site 0 first draws 1,000 and whose site 1 first draws 20
    const seed = [...Array(40).keys()]
      .map((s) => s + 1)
      .find((s) => siteSize(s, homes, 0, 0) === 1_000 && siteSize(s, homes, 1, 0) === 20)!;
    expect(seed).toBeDefined(); // guard
    const { ctx, bought } = cityWorld(AMPLE, { month: CALL, model, seed });
    const order = keyOrder(ctx, model);
    holdSiteCall(ctx);
    expect(bought.length).toBeGreaterThan(1);
    // site 0 takes the first lot at a later draw; site 1 the next lot
    expect(bought.slice(0, 2).map((b) => b.lot)).toEqual(order.slice(0, 2));
    expect(bought.every((b) => sizeOf(homes, b.start.units) === 20)).toBe(true);
  });

  it('a site whose 255 draws find no lot ends the call and throws nothing', () => {
    // every lot kept out by the caps: site 0 makes its 255 draws and finds none
    const homes = [20, 1_000];
    const model = sized(homes);
    const zero = capOf(0);
    const none = cityWorld(AMPLE, {
      month: CALL,
      model,
      edit: withRounds({ 'state-ahsc': zero, 'state-prop-1-2026': zero })
    });
    expect(admitted(none.ctx, model).length).toBeGreaterThan(0); // guard
    expect(() => holdSiteCall(none.ctx)).not.toThrow();
    expect([none.bought, none.ledger]).toEqual([[], []]);
  });

  it("Site numbers: with City-backed rows of origin ORIGIN_SIM already in the world, a call's first site takes the draws of that count; a phase's row, a recorded row and a sponsor's row do not count", () => {
    const homes = [20, 40, 60];
    const model = sized(homes);
    const seed = 1;
    const before = buildingBefore(AMPLE, { model, seed });
    const of = (lot: number) => sizeOf(homes, before.get(lot)!.units);
    const order = keyOrder(cityWorld(AMPLE, { month: CALL, model, seed }).ctx, model);
    const from = (first: number) => siteSequence(seed, homes, order, of, { first }).lots;
    const COUNT = 3;
    // building rows, out of the pipeline, so the need is the same
    const counted = cityWorld(AMPLE, { month: CALL, model, seed });
    for (let k = 0; k < COUNT; k++) cityRow(counted.world, 6, { fin: FIN_BUILDING });
    holdSiteCall(counted.ctx);
    const got = counted.bought.map((b) => b.lot);
    expect(got.length).toBeGreaterThan(COUNT); // guard
    expect(got).toEqual(from(COUNT).slice(0, got.length));
    // guard: site 0's sequence differs
    expect(from(0).slice(0, got.length)).not.toEqual(got);

    const others = cityWorld(AMPLE, { month: CALL, model, seed });
    cityRow(others.world, 6, { origin: ORIGIN_PHASE, fin: FIN_BUILDING });
    cityRow(others.world, 6, { origin: ORIGIN_PIPELINE, fin: FIN_BUILDING });
    cityRow(others.world, 6, { backing: BACKING_OWN, fin: FIN_BUILDING });
    holdSiteCall(others.ctx);
    const plain = others.bought.map((b) => b.lot);
    expect(plain.length).toBeGreaterThan(0); // guard
    expect(plain).toEqual(from(0).slice(0, plain.length));
  });

  it('One queue: a site a call stopped before for its budget is the first the next call buys, and a site added to one July changes the lot of no site after it', () => {
    // At 150,000 a home the share is 70,000 over 150,000. A rich call's sites are the queue; a
    // poorer July 2027 buys its first m, and July 2028, with ample money, the rest in order.
    const homes = [50, 100, 200, 280];
    const model = sized(homes, 150_000);
    const share = PER_HOME / 150_000;
    const rich = cityWorld(AMPLE, { month: CALL, model });
    holdSiteCall(rich.ctx);
    const queue = rich.bought.map((b) => b.lot);
    expect(queue.length).toBeGreaterThan(8); // guard
    // guard: the queue's sites are of every size, so the draws choose among them
    expect(new Set(rich.bought.map((b) => sizeOf(homes, b.start.units))).size).toBe(4);
    const seen: number[][] = [];
    for (const m of [3, 4, 6]) {
      const cost = (k: number) => homesBought(rich.bought.slice(0, k)) * PER_HOME;
      const dollars = Math.ceil((cost(m) + (cost(m + 1) - cost(m)) / 2) / share);
      const { world, frame, ctx, bought } = cityWorld(arrivalOnPool5(dollars), {
        month: CALL,
        model
      });
      const pot = cityPot(ctx);
      holdSiteCall(ctx);
      expect(bought.map((b) => b.lot)).toEqual(queue.slice(0, m));
      // guard: the budget stopped it, and the pot alone would have paid the next site
      expect(cost(m + 1)).toBeGreaterThan(Math.floor(pot * share));
      expect(cost(m + 1)).toBeLessThanOrEqual(pot);
      const next = cityCtx(world, withModel({ ...frame, finance: AMPLE }, model), {
        month: CALL + 12
      });
      arrive(next.ctx);
      holdSiteCall(next.ctx);
      const later = next.bought.map((b) => b.lot);
      expect(later.length).toBeGreaterThan(0); // guard
      expect(later[0]).toBe(queue[m]);
      expect([...bought.map((b) => b.lot), ...later]).toEqual(queue.slice(0, m + later.length));
      seen.push(later);
    }
    // a site added to July 2027 changes the lot of no site after it
    expect(seen[1]).toEqual(seen[0].slice(1, 1 + seen[1].length));
  });

  it("over many draws the median of the sites' homes is within the list's gaps of its median", () => {
    // 240,000,000 a home: need 1, so each call buys one site, site 0, at its first draw of a size
    // some admitted lot is of
    const homes = [20, 40, 60];
    const model = sized(homes, 240_000_000);
    const counts = [0, 0, 0];
    // Each size's expected count and variance: the call's first draw of a size some admitted lot
    // is of takes each such size evenly, and some seed's admitted lots are of fewer sizes.
    const expected = [0, 0, 0];
    const variance = [0, 0, 0];
    const units: number[] = [];
    const n = 900;
    for (let seed = 1; seed <= n; seed++) {
      const { ctx, bought } = cityWorld(VAST, { month: CALL, model, seed });
      // the sizes the admitted lots are of; the call buys at its first draw of one of them
      const of = new Set(
        admitted(ctx, model).map((l) => sizeOf(homes, affordableBuilding(ctx, l)!.units))
      );
      for (const size of of) {
        expected[homes.indexOf(size)] += 1 / of.size;
        variance[homes.indexOf(size)] += (1 / of.size) * (1 - 1 / of.size);
      }
      let k = 0;
      while (!of.has(siteSize(seed, homes, 0, k))) k++;
      holdSiteCall(ctx);
      expect(bought.length).toBe(1);
      const size = sizeOf(homes, bought[0].start.units);
      expect(size).toBe(siteSize(seed, homes, 0, k));
      counts[homes.indexOf(size)]++;
      units.push(bought[0].start.units);
    }
    counts.forEach((c, i) => {
      expect(Math.abs(c - expected[i])).toBeLessThan(4 * Math.sqrt(variance[i]));
    });
    units.sort((a, b) => a - b);
    const median = units[Math.floor(n / 2)];
    // the list's median is 40; the list's values beside it are 20 and 60
    expect(median).toBeGreaterThanOrEqual(20);
    expect(median).toBeLessThanOrEqual(60);
  });

  it("a site whose lot's own building is above the lot's limit is bought with that building", () => {
    // A whole run under a bonus every affordable start takes where it can, the call buying every
    // admitted lot: each City site's row is its lot's own building at the call, and a building
    // above the lot's limit keeps its stories above it, with the row's bonus columns set.
    const model = sized([20, 40, 60]);
    const bonusInput = withBonus(
      affordableInput({ model }),
      bonusModel({ affordableTakeUp: 1, localProgramStacks: true })
    );
    const st = staticsOf(bonusInput);
    const fin = withPayer(
      roundFinance({
        arrivals: [CITY_GR, CITY_BOND].map((pool) => ({
          pool,
          day: monthFirstDay(asOf, 1),
          dollars: 500_000_000
        }))
      })
    );
    const at = new Map<number, AffordableBuilding>();
    const money = cityMoney();
    const { createWorld, step, planDue } = withMoney({
      ...money,
      month(ctx) {
        if (ctx.month === CALL) {
          for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
            const b = affordableBuilding(ctx, lot);
            if (b) at.set(lot, b);
          }
        }
        money.month(ctx);
      }
    });
    const rec = new Recorder();
    const world = runWorld(st, cityTimeline(bonusInput, fin), 1, CALL, rec, {
      create: createWorld,
      step,
      plan: planDue
    });
    const limit = bonusInput.parcels.envelopeStories;
    const p = world.projects;
    const rows = rec.events.filter(
      (e) => e.kind === 'start' && e.day === JULY && p.backing[e.row] === BACKING_CITY
    );
    let above = 0;
    for (const { row } of rows) {
      const lot = p.src[row];
      const b = at.get(lot)!;
      expect([p.level[row], p.units[row], p.stories[row]]).toEqual([b.f, b.units, b.stories]);
      if (b.stories <= limit[lot]) continue;
      above++;
      expect(p.stories[row]).toBeGreaterThan(limit[lot]);
      expect(p.limitStories[row]).toBe(limit[lot]);
      expect(p.bonusBase[row]).toBeGreaterThan(0);
      expect(p.withinUnits[row]).toBeGreaterThan(0);
      expect(p.withinStories[row]).toBeLessThanOrEqual(limit[lot]);
    }
    expect(rows.length).toBeGreaterThan(2); // guard
    expect(above).toBeGreaterThan(0); // guard: some site's own building is above its limit
  });

  describe('caps', () => {
    /** WIDE at 240,000,000 a home: need 1, so the call buys one site. */
    const ONE = wideAt(240_000_000);

    /**
     * The order of keys, each lot's ask of the State AHSC programme (its own pool paying), and
     * the first lot in the order whose ask is below the first lot's, with its ask.
     */
    function asks() {
      const { ctx } = cityWorld(FIN, { month: CALL, model: ONE, edit: withRounds({}) });
      const order = keyOrder(ctx, ONE);
      const ask = order.map((lot) => askOf(ctx, lot, affordableBuilding(ctx, lot)!, AHSC));
      const j = ask.findIndex((a) => a < ask[0]);
      expect(j).toBeGreaterThan(0); // guard
      expect(askOf(ctx, order[0], affordableBuilding(ctx, order[0])!, PROP1)).toBe(ask[0]);
      return { order, ask, j };
    }

    /** The lots the ONE call buys with the frame edited by `edit`. */
    function boughtWith(edit: (frame: PolicyFrame) => PolicyFrame): number[] {
      const { ctx, bought } = cityWorld(VAST, { month: CALL, model: ONE, edit });
      holdSiteCall(ctx);
      return bought.map((b) => b.lot);
    }

    it('buys no building over every cap, and the next lot in order under one', () => {
      const { order, ask, j } = asks();
      const cap = capOf(ask[j]);
      const both = { 'state-ahsc': cap, 'state-prop-1-2026': cap };
      expect(boughtWith(withRounds(both))).toEqual([order[j]]);
      // with no rounds model, and with a cap at the first lot's ask, the first lot
      expect(boughtWith((f) => f)).toEqual([order[0]]);
      const at = capOf(ask[0]);
      expect(boughtWith(withRounds({ 'state-ahsc': at, 'state-prop-1-2026': at }))).toEqual([
        order[0]
      ]);
    });

    it('buys a building over one cap and under another', () => {
      const { order, ask, j } = asks();
      const caps = { 'state-ahsc': capOf(ask[j]), 'state-prop-1-2026': capOf(ask[0]) };
      expect(boughtWith(withRounds(caps))).toEqual([order[0]]);
    });

    it('a programme with no cap, or none in force on 1 July, shuts nothing out', () => {
      const { order, ask, j } = asks();
      const low = capOf(ask[j]);
      expect(
        boughtWith(withRounds({ 'state-ahsc': low, 'state-prop-1-2026': capOf(null) }))
      ).toEqual([order[0]]);
      const later = [
        { from: 0, dollars: null },
        { from: JULY + 1, dollars: ask[j] }
      ];
      expect(boughtWith(withRounds({ 'state-ahsc': low, 'state-prop-1-2026': later }))).toEqual([
        order[0]
      ]);
    });

    it('a programme in force whose payer is -1 at the call is not counted', () => {
      // State AHSC pays and its cap is under the first lot's ask; State Prop 1 is in force with
      // its cap at that ask, but no pool pays it: the first lot is not bought
      const { order, ask, j } = asks();
      const caps = { 'state-ahsc': capOf(ask[j]), 'state-prop-1-2026': capOf(ask[0]) };
      expect(boughtWith(withRounds(caps, [], { [PROP1]: -1 }))).toEqual([order[j]]);
      // guard: with both paying, it is bought
      expect(boughtWith(withRounds(caps))).toEqual([order[0]]);
    });

    it('a closing programme and a rider are no State housing programmes', () => {
      // were the bond and credit programme or a rider one, its null cap would shut nothing out
      const { order, ask, j } = asks();
      const low = capOf(ask[j]);
      const none = capOf(null);
      const caps = {
        'federal-tax-credits': none,
        'state-tax-credits': none,
        'state-mhp-general-fund-2026': none,
        'state-ahsc': low,
        'state-prop-1-2026': low
      };
      expect(boughtWith(withRounds(caps))).toEqual([order[j]]);
    });

    it('with no State housing programme on offer shuts nothing out', () => {
      const { order, ask, j } = asks();
      const low = capOf(ask[j]);
      const caps = { 'state-ahsc': low, 'state-prop-1-2026': low };
      // the added State pool u-renew-state-ahsc-1 is a source of State AHSC, so it too is off
      expect(boughtWith(withRounds(caps, [AHSC, PROP1, MHP, RENEW_AHSC]))).toEqual([order[0]]);
    });

    it('reads a programme whose own pool has nothing on offer by the first pool behind it', () => {
      // State Prop 1 paid by the MHP pool riding behind it, State AHSC by the added State pool
      // u-renew-state-ahsc-1, as the frame's payer names them (withPayer, as E6 sets it); each
      // alone on offer shuts the first lot out
      const { order, ask, j } = asks();
      const low = capOf(ask[j]);
      const caps = { 'state-ahsc': low, 'state-prop-1-2026': low };
      expect(boughtWith(withRounds(caps, [AHSC, PROP1, RENEW_AHSC]))).toEqual([order[j]]);
      expect(boughtWith(withRounds(caps, [AHSC, PROP1, MHP]))).toEqual([order[j]]);
    });
  });

  it('the same seed buys the same sites and another seed others', () => {
    expect(lotsFor(1).length).toBeGreaterThan(0);
    expect(lotsFor(1)).toEqual(lotsFor(1));
    expect(lotsFor(2)).not.toEqual(lotsFor(1));
  });

  it('does nothing with the pipeline at its target', () => {
    // target 1,600 at the model's 150,000
    const { world, ctx, bought, ledger } = cityWorld(FIN, { month: CALL, model: WIDE });
    cityRow(world, 1_600, { fin: FIN_SEEKING });
    holdSiteCall(ctx);
    expect([bought, ledger]).toEqual([[], []]);
  });

  it('a cloned world calls and commits identically', () => {
    // the federal credits at half the cost, so the ready row's bundle covers it; a call of 110
    // homes, so the pot still holds its gap
    const fin = roundFinance({ arrivals: FIN.arrivals }, { [FED]: 0.5 });
    const model = wideAt(1_600_000);
    const { world, frame, ctx, events, ledger } = cityWorld(fin, { month: CALL, model });
    cityRow(world, 40, { ready: ctx.firstDay - 30 });
    const twin = cityCtx(structuredClone(world), frame, { month: CALL });
    for (const c of [ctx, twin.ctx]) {
      holdSiteCall(c);
      lendPredevelopment(c);
      commitGaps(c);
    }
    expect(events.some((e) => e.kind === 'committed')).toBe(true); // guard
    expect(twin.ctx.world).toEqual(world);
    expect([twin.events, twin.ledger]).toEqual([events, ledger]);
  });
});

describe('with no affordable model or no finance', () => {
  const FNS: [string, (ctx: StepCtx) => void][] = [
    ['lendPredevelopment', lendPredevelopment],
    ['commitGaps', commitGaps],
    ['settleGaps', settleGaps],
    ['holdSiteCall', holdSiteCall]
  ];

  it.each(FNS)('%s leaves the world and the sink untouched with no affordable model', (_, fn) => {
    const b = busyWorld(handFinance({ arrivals: ARRIVALS }), { model: null, month: CALL });
    b.world.projects.held[3] = 1_000;
    const before = structuredClone(b.world);
    fn(b.ctx);
    expect(b.world).toEqual(before);
    expect([b.events, b.ledger, b.bought]).toEqual([[], [], []]);
  });

  it.each(FNS)('%s leaves the world and the sink untouched with no finance', (_, fn) => {
    const b = busyWorld(handFinance({ arrivals: ARRIVALS }), { month: CALL });
    const c = cityCtx(b.world, withModel(frameWith(null), cityModel()), { month: CALL });
    b.world.projects.held[3] = 1_000;
    const before = structuredClone(b.world);
    fn(c.ctx);
    expect(b.world).toEqual(before);
    expect([c.events, c.ledger, c.bought]).toEqual([[], [], []]);
  });

  it('runs the guards in the month of the site call', () => {
    expect(CALL).toBe(9);
  });
});
