import { describe, expect, it } from 'vitest';
import { isCityTier } from '$lib/sim/finance/instruments';
import type { Dollars } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import { monthOfDay } from '../months';
import {
  BACKING_OWN,
  FIN_AWARDED,
  FIN_COMMITTED,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_MASTER,
  ORIGIN_PHASE,
  ORIGIN_PIPELINE,
  type LedgerEvent,
  type StepCtx
} from '../types';
import { commitGaps, lendPredevelopment, settleGaps } from './city';
import { bookRound, cityPot, moneyOf, payCity } from './pools';
import { closingOf, heldOf, offeredOf, priceRow } from './price';
import { busyWorld, cityCtx, cityModel, cityRow, cityWorld, withModel } from './test/city';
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

describe('with no affordable model or no finance', () => {
  /** The month of 1 July 2027, when a site call would run. */
  const CALL = monthOfDay(asOf, dayOf(2027, 7, 1));
  const FNS: [string, (ctx: StepCtx) => void][] = [
    ['lendPredevelopment', lendPredevelopment],
    ['commitGaps', commitGaps],
    ['settleGaps', settleGaps]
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
