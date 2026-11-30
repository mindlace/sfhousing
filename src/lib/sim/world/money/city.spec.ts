import { describe, expect, it } from 'vitest';
import { isCityTier } from '$lib/sim/finance/instruments';
import type { AffordableModel, Dollars } from '$lib/timelapse/types';
import { affordableBuilding } from '../affordable';
import type { FinanceFrame, PolicyFrame } from '../policy/frame';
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
  type StepCtx
} from '../types';
import { commitGaps, holdSiteCall, lendPredevelopment, settleGaps } from './city';
import { bookRound, cityPot, moneyOf, payCity } from './pools';
import { closingOf, heldOf, offeredOf, priceRow } from './price';
import {
  CALL,
  JULY,
  WIDE,
  busyWorld,
  cityCtx,
  cityModel,
  cityRow,
  cityWorld,
  withModel,
  type CityRecord
} from './test/city';
import { ARRIVALS, DAY, STEPPED, asOf, frameWith, handFinance } from './test/hand';
import { AHSC, CITY_BOND, CITY_GR, FED, RDAY, STC, applicant, roundFinance } from './test/rounds';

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

  /** The lots whose affordable building has the call's sizes, in lot order. */
  function admitted(ctx: StepCtx, model: AffordableModel): number[] {
    const out: number[] = [];
    for (let lot = 0; lot < ctx.statics.parcelId.length; lot++) {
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

  it('starts each site with its building and pays its acquisition only', () => {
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
    const { world, ctx, bought } = cityWorld(FIN, { month: CALL, model });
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
    const { world, ctx, bought } = cityWorld(FIN, { month: CALL, model });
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

  it("reads the City's commitments per home once it has made some", () => {
    // 9,600,000 over 6 homes: 1,600,000 a home, target 150, pipeline 0
    const { world, ctx, bought } = cityWorld(FIN, { month: CALL, model: WIDE });
    const all = homesOf(ctx, admitted(ctx, WIDE));
    const money = moneyOf(world);
    money.gapDollars = 9_600_000;
    money.gapHomes = 6;
    holdSiteCall(ctx);
    const homes = homesBought(bought);
    expect(homes).toBeGreaterThanOrEqual(150);
    expect(homes - bought.at(-1)!.start.units).toBeLessThan(150);
    expect(homes).toBeLessThan(all); // the model's 150,000 would buy every site
  });

  it('reads the model per home while every commitment so far was 0 dollars', () => {
    // gapHomes 6 with gapDollars 0: commitments of 0 to rows with nothing paid. The target is the
    // one before any commitment (1,600,000 a home: 150), never infinite.
    const model = wideAt(1_600_000);
    const fresh = cityWorld(FIN, { month: CALL, model });
    holdSiteCall(fresh.ctx);
    const zero = cityWorld(FIN, { month: CALL, model });
    const money = moneyOf(zero.world);
    money.gapHomes = 6;
    holdSiteCall(zero.ctx);
    expect(homesBought(fresh.bought)).toBeGreaterThanOrEqual(150); // guard
    expect(zero.bought.map((b) => b.lot)).toEqual(fresh.bought.map((b) => b.lot));
    expect(homesBought(zero.bought) - zero.bought.at(-1)!.start.units).toBeLessThan(150);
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
    const enough = cityWorld(arrivalOnPool5(PER_HOME * h1), { month: CALL, model: WIDE, seed });
    holdSiteCall(enough.ctx);
    // then the pot is 20,000 × h1, less the loan due: 0
    expect(enough.bought.map((b) => b.lot)).toEqual([firstLot]);
    const short = cityWorld(arrivalOnPool5(PER_HOME * h1 - 1), {
      month: CALL,
      model: WIDE,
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
      const w = cityWorld(fin, { month: CALL, model: WIDE });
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
    const { world, ctx, bought } = cityWorld(fin, { month: CALL, model: WIDE });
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
      const { ctx, bought } = cityWorld(FIN, { month: CALL, model, seed });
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
