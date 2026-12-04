import { describe, expect, it } from 'vitest';
import { monthFirstDay } from '../months';
import type { FinanceFrame, FrameRound } from '../policy/frame';
import { drawOn, P } from '../rules/rng';
import { wins } from '../rules/rounds';
import {
  BACKING_OWN,
  END_COMPLETE,
  FIN_AWARDED,
  FIN_BUILDING,
  FIN_SEEKING,
  NO_DAY,
  type LedgerEvent,
  type StepCtx,
  type World,
  type WorldEvent
} from '../types';
import { bookRound, moneyOf, type Part } from './pools';
import { closingOf, heldOf, offeredOf, priceRow } from './price';
import { holdRounds } from './rounds';
import { asOf, ctxOf, frameWith, statics } from './test/hand';
import {
  AHSC,
  FED,
  MHP,
  PROP1,
  RDAY,
  RENEW_AHSC,
  STC,
  applicant,
  cityPartOf,
  entry,
  recorded,
  roundFinance,
  roundFrame,
  roundWorld
} from './test/rounds';

const STATE = entry({ pool: AHSC, closes: false });
const BOND = entry({ pool: FED, closes: true });

/** A world on `roundFinance(over, share)`'s frame. */
function on(over: Partial<FinanceFrame> = {}, share: Record<number, number> = {}) {
  return roundWorld(roundFrame(roundFinance(over, share)));
}
const roundsOf = (events: WorldEvent[]) => events.filter((e) => e.kind === 'round');
/** The 'round' events of `holdRounds(ctx, closes)`. */
function held(ctx: StepCtx, events: WorldEvent[], closes: boolean) {
  events.length = 0;
  holdRounds(ctx, closes);
  return roundsOf(events);
}
const grantPart = (programme: number, granted: number): Part => ({
  programme,
  granted,
  lent: 0,
  reserve: 0,
  guaranteed: 0
});
const sorted = (...sets: number[][]) => [...new Set(sets.flat())].sort((a, b) => a - b);
/** `row`'s granted part of `programme` priced over `set`. */
function partOf(ctx: StepCtx, row: number, set: number[], programme: number): number {
  return priceRow(ctx, row, set).parts.find((p) => p.programme === programme)!.granted;
}

describe('who applies', () => {
  it('a row never ready applies to nothing', () => {
    const { world, ctx, events } = on({ rounds: [STATE, BOND] });
    applicant(world, { ready: NO_DAY });
    expect(held(ctx, events, false)).toEqual([]);
    applicant(world, { ready: NO_DAY, committedOn: RDAY - 90 });
    expect(held(ctx, events, true)).toEqual([]);
  });

  it('a row ready after the lead does not apply', () => {
    const late = on({ rounds: [STATE] });
    applicant(late.world, { ready: RDAY - 89 });
    expect(held(late.ctx, late.events, false)).toEqual([]);
    const due = on({ rounds: [STATE] });
    applicant(due.world, { ready: RDAY - 90 });
    expect(held(due.ctx, due.events, false)).toHaveLength(1);
  });

  it('an uncommitted City row applies to State rounds, not bonds', () => {
    const { world, ctx, events } = on({ rounds: [STATE, BOND] });
    applicant(world);
    const state = held(ctx, events, false);
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ pool: 'state-ahsc' });
    expect(held(ctx, events, true)).toEqual([]);
  });

  it('a committed City row applies to State rounds and bonds', () => {
    const { world, ctx, events } = on({ rounds: [STATE, BOND] });
    applicant(world, { committedOn: RDAY - 90 });
    const state = held(ctx, events, false);
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({ pool: 'state-ahsc' });
    const bond = held(ctx, events, true);
    expect(bond).toHaveLength(1);
    expect(bond[0]).toMatchObject({ pool: 'federal-tax-credits' });
  });

  it('a committed and awarded City row applies to neither', () => {
    const { world, ctx, events } = on({ rounds: [STATE, BOND] });
    applicant(world, { committedOn: RDAY - 90, fin: FIN_AWARDED });
    expect(held(ctx, events, false)).toEqual([]);
    expect(held(ctx, events, true)).toEqual([]);
  });

  it('a City row committed after a State win still holds that award', () => {
    const { world, ctx, events } = on({ rounds: [STATE, BOND] });
    const row = applicant(world);
    bookRound(ctx, row, asOf, grantPart(AHSC, 1_000_000));
    world.projects.committedOn[row] = RDAY - 90;
    expect(held(ctx, events, false)).toEqual([]);
    expect(held(ctx, events, true)).toHaveLength(1);
  });

  it('a commitment too late for the lead waits for the next round it meets', () => {
    const later = entry({ pool: FED, closes: true, day: RDAY + 10 });
    const { world, ctx, events } = on({ rounds: [BOND, later] });
    applicant(world, { committedOn: RDAY - 85 });
    const bond = held(ctx, events, true);
    expect(bond).toHaveLength(1);
    expect(bond[0]).toMatchObject({ day: RDAY + 10 });
  });

  it("a sponsor's own row applies to bonds only, within the lead", () => {
    const own = on({ rounds: [STATE, BOND] });
    applicant(own.world, { backing: BACKING_OWN });
    expect(held(own.ctx, own.events, false)).toEqual([]);
    expect(held(own.ctx, own.events, true)).toHaveLength(1);
    const late = on({ rounds: [BOND] });
    applicant(late.world, { backing: BACKING_OWN, ready: RDAY - 89 });
    expect(held(late.ctx, late.events, true)).toEqual([]);
  });

  it('a row awarded by the programme does not apply', () => {
    const { world, ctx, events } = on({ rounds: [STATE] });
    const row = applicant(world);
    bookRound(ctx, row, asOf, grantPart(AHSC, 1_000_000));
    expect(held(ctx, events, false)).toEqual([]);
  });

  it('a row awarded, building or complete applies to nothing', () => {
    const cases = [
      { fin: FIN_AWARDED, end: false },
      { fin: FIN_BUILDING, end: false },
      { fin: FIN_BUILDING, end: true }
    ];
    for (const c of cases) {
      for (const isRecorded of [false, true]) {
        const { world, ctx, events } = on({ rounds: [STATE, BOND] });
        let row: number;
        let c2 = ctx;
        if (isRecorded) {
          const r = recorded(world, statics, []);
          row = r.row;
          c2 = { ...ctx, statics: r.statics };
        } else row = applicant(world);
        const p = world.projects;
        p.fin[row] = c.fin;
        p.committedOn[row] = RDAY - 90;
        if (c.end) p.endKind[row] = END_COMPLETE;
        expect(held(c2, events, false)).toEqual([]);
        expect(held(c2, events, true)).toEqual([]);
      }
    }
  });

  it('a recorded award with no booking stops the programme', () => {
    const { world, ctx, events } = on({ rounds: [STATE, BOND] });
    const r = recorded(world, statics, ['state-ahsc']);
    const c2 = { ...ctx, statics: r.statics };
    expect(held(c2, events, false)).toEqual([]);
    world.projects.committedOn[r.row] = RDAY - 90;
    expect(held(c2, events, true)).toHaveLength(1);
  });

  it("a booking of u-renew-state-ahsc-1 stops state-ahsc's rounds", () => {
    const { world, ctx, events } = on({ rounds: [STATE] });
    const row = applicant(world);
    bookRound(ctx, row, asOf, grantPart(RENEW_AHSC, 1_000_000));
    expect(held(ctx, events, false)).toEqual([]);
  });

  it("a booking of the pool behind stops the lead pool's round", () => {
    const { world, ctx, events } = on({ rounds: [entry({ pool: PROP1, closes: false })] });
    const row = applicant(world);
    bookRound(ctx, row, asOf, grantPart(MHP, 1_000_000));
    expect(held(ctx, events, false)).toEqual([]);
  });

  it('a booking of a pool the frame lacks is passed over', () => {
    const fin = roundFinance({ rounds: [STATE] });
    const { world, ctx, events } = roundWorld(roundFrame(fin));
    const row = applicant(world);
    bookRound(ctx, row, asOf, grantPart(RENEW_AHSC, 1_000_000));
    const cut: FinanceFrame = {
      ...fin,
      pools: fin.pools.slice(0, 7),
      programmes: fin.programmes.slice(0, 7),
      offered: fin.offered.slice(0, 7),
      round: fin.round!.slice(0, 7),
      programmePool: fin.programmePool!.slice(0, 7),
      scale: fin.scale!.slice(0, 7)
    };
    const c2 = { ...ctx, frame: roundFrame(cut) };
    expect(held(c2, events, false)).toHaveLength(1);
  });

  it('rows apply in order of ready, then row', () => {
    const { world, ctx, events } = on({ rounds: [STATE] });
    const a = applicant(world, { ready: RDAY - 100 });
    const b = applicant(world, { ready: RDAY - 120 });
    const c = applicant(world, { ready: RDAY - 120 });
    expect(held(ctx, events, false).map((e) => e.row)).toEqual([b, c, a]);
  });

  it('holds nothing with no finance or no rounds', () => {
    const frames = [
      frameWith(null),
      roundFrame(roundFinance({ rounds: undefined })),
      roundFrame(roundFinance({ rounds: [] }))
    ];
    for (const frame of frames) {
      const { world, ctx, events } = roundWorld(frame);
      applicant(world);
      applicant(world, { committedOn: RDAY - 90 });
      expect(() => holdRounds(ctx, false)).not.toThrow();
      expect(() => holdRounds(ctx, true)).not.toThrow();
      expect(events).toEqual([]);
    }
  });

  it('throws on rounds with no programmePool', () => {
    const { world, ctx } = on({ rounds: [STATE], programmePool: undefined });
    applicant(world);
    expect(() => holdRounds(ctx, false)).toThrow(
      'holdRounds: the frame has rounds and no programmePool'
    );
  });
});

describe('the ask', () => {
  /** A committed City row on a bond round `r`, with its FED part priced over the round's set. */
  function bond(r: Partial<FrameRound>[], over: Partial<FinanceFrame> = {}) {
    const rounds = r.map((x) => entry({ pool: FED, closes: true, ...x }));
    const w = on({ rounds, ...over });
    const row = applicant(w.world, { committedOn: RDAY - 90 });
    const fin = w.ctx.frame.finance!;
    const set = sorted(closingOf(fin), heldOf(w.ctx, row), offeredOf(fin, FED));
    return { ...w, row, expected: partOf(w.ctx, row, set, FED) };
  }

  it("is the paying pool's part of the stated bundle", () => {
    const { expected } = bond([{}]);
    expect(expected).toBe(10_338_300);
    const at = bond([{ cap: expected }]);
    expect(held(at.ctx, at.events, true)).toHaveLength(1);
    const over = bond([{ cap: expected - 1 }]);
    over.events.length = 0;
    holdRounds(over.ctx, true);
    expect(over.events).toEqual([]);
  });

  it('leaves a rider out of the ask', () => {
    const probe = bond([{}]);
    const fin = probe.ctx.frame.finance!;
    const withStc = sorted(closingOf(fin), offeredOf(fin, FED), offeredOf(fin, STC));
    const cap = partOf(probe.ctx, probe.row, withStc, FED);
    const w = bond([{ riders: [{ pool: STC, odds: 1 }], cap }]);
    expect(held(w.ctx, w.events, true)).toHaveLength(1);
  });

  it('holds the cap against the part priced without the riders', () => {
    // STC made a federal pool and both shares 0.6: together they scale, so the FED part falls.
    const fedStc = (fin: FinanceFrame) =>
      fin.pools.map((d, q) => (q === STC ? { ...d, kind: 'federal' as const } : d));
    const base = roundFinance({}, { [FED]: 0.6, [STC]: 0.6 });
    const pools = fedStc(base);
    const probe = roundWorld(roundFrame({ ...base, pools }));
    const row = applicant(probe.world, { committedOn: RDAY - 90 });
    const withStc = partOf(probe.ctx, row, [FED, STC], FED);
    const without = partOf(probe.ctx, row, [FED], FED);
    expect(withStc).toBeLessThan(without);
    const cap = Math.floor((withStc + without) / 2);
    const rounds = [entry({ pool: FED, closes: true, riders: [{ pool: STC, odds: 1 }], cap })];
    const w = roundWorld(roundFrame({ ...base, pools, rounds }));
    applicant(w.world, { committedOn: RDAY - 90 });
    holdRounds(w.ctx, true);
    expect(w.events).toEqual([]);
  });

  it('reads a null cap as no cap', () => {
    const w = bond([{ cap: null }]);
    expect(held(w.ctx, w.events, true)).toHaveLength(1);
  });

  it('over the cap, the row still applies to other programmes and later rounds', () => {
    const { expected } = bond([{}]);
    const w = bond([{ cap: expected - 1 }, { cap: null, day: RDAY + 10 }]);
    const got = held(w.ctx, w.events, true);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ day: RDAY + 10 });
    // Another programme's closing round in the same call: FED's cap turns the row away, STC's
    // round (no cap) still takes it.
    const other = bond([{ cap: expected - 1 }, { pool: STC }]);
    const both = held(other.ctx, other.events, true);
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ row: other.row, pool: 'state-tax-credits' });
  });

  it('a round whose ask is 0 is not applied to', () => {
    const offered = new Uint8Array(8).fill(1);
    offered[AHSC] = 0;
    const { world, ctx, events } = on({
      rounds: [entry({ pool: AHSC, pays: AHSC, closes: false })],
      offered
    });
    applicant(world);
    expect(held(ctx, events, false)).toEqual([]);
  });
});

describe('the round event', () => {
  it("names the round's pool, the day and the outcome", () => {
    for (const [odds, won] of [
      [1, true],
      [0, false]
    ] as const) {
      const { world, ctx, events } = on({ rounds: [entry({ pool: AHSC, closes: false, odds })] });
      const row = applicant(world);
      expect(held(ctx, events, false)).toEqual([
        { kind: 'round', row, day: RDAY, pool: 'state-ahsc', won }
      ]);
    }
    const renew = entry({ pool: AHSC, closes: false, pays: RENEW_AHSC });
    const { world, ctx, events } = on({ rounds: [renew] });
    const row = applicant(world);
    expect(held(ctx, events, false)).toEqual([
      { kind: 'round', row, day: RDAY, pool: 'state-ahsc', won: true }
    ]);
  });
});

/** `row`'s bookings in the order made: the frame programme and its granted dollars. */
function bookingsOf(ctx: StepCtx, row: number): { programme: number; granted: number }[] {
  const fin = ctx.frame.finance!;
  const money = moneyOf(ctx.world);
  const out: { programme: number; granted: number }[] = [];
  for (let k = 0; k < money.mN; k++) {
    if (money.mRow[k] !== row) continue;
    const programme = fin.programmes.findIndex((g) => g.id === money.mProg[k]);
    out.push({ programme, granted: money.mGrant[k] });
  }
  return out;
}
/** The frame programmes `row` holds a booking of, in the order booked. */
const booked = (ctx: StepCtx, row: number) => bookingsOf(ctx, row).map((b) => b.programme);
const kindsOf = (events: WorldEvent[]) => events.map((e) => e.kind);
/** The closing day a bond win of `row` on `day` sets: day + the mini model's closingDays. */
const closingFor = (stream: number, day: number) =>
  day + [120, 180, 240][Math.floor(drawOn(stream, P.CLOSING, 0) * 3)];
/**
 * roundFinance with STC made a federal pool and FED and STC at share 0.6: STC lowers FED's part.
 */
function fedStcFinance(over: Partial<FinanceFrame> = {}): FinanceFrame {
  const base = roundFinance({}, { [FED]: 0.6, [STC]: 0.6 });
  const pools = base.pools.map((d, q) => (q === STC ? { ...d, kind: 'federal' as const } : d));
  return { ...base, pools, ...over };
}
/** The columns E3 sets of `row`. */
function columnsOf(world: World, row: number) {
  const p = world.projects;
  return {
    fin: p.fin[row],
    awarded: p.awarded[row],
    closing: p.closing[row],
    lost: p.lost[row],
    applied: p.applied[row],
    funded: p.funded[row],
    granted: p.granted[row]
  };
}

describe('a State win', () => {
  it('books the award, leaves fin, and lowers the City gap', () => {
    const w = on({ rounds: [STATE] }, { [AHSC]: 0.4 });
    const row = applicant(w.world);
    const before = cityPartOf(w.ctx, row);
    expect(before).toBe(29_400_000);
    holdRounds(w.ctx, false);
    expect(heldOf(w.ctx, row)).toContain(AHSC);
    const commits = w.ledger.filter((e) => e.kind === 'commit');
    expect(commits).toHaveLength(1);
    expect(commits[0]).toMatchObject({ pool: 'state-ahsc', day: RDAY });
    const p = w.world.projects;
    expect(p.fin[row]).toBe(FIN_SEEKING);
    expect(p.awarded[row]).toBe(NO_DAY);
    expect(kindsOf(w.events)).not.toContain('award');
    expect(cityPartOf(w.ctx, row)).toBeLessThan(before);
  });

  it('books the added pool only when no baseline pool pays', () => {
    const baseline = on({ rounds: [entry({ pool: AHSC, closes: false })] });
    const a = applicant(baseline.world);
    holdRounds(baseline.ctx, false);
    expect(booked(baseline.ctx, a)).toContain(AHSC);
    expect(booked(baseline.ctx, a)).not.toContain(RENEW_AHSC);
    const offered = new Uint8Array(8).fill(1);
    offered[AHSC] = 0;
    const added = on({
      rounds: [entry({ pool: AHSC, closes: false, pays: RENEW_AHSC })],
      offered
    });
    const b = applicant(added.world);
    holdRounds(added.ctx, false);
    expect(booked(added.ctx, b)).toContain(RENEW_AHSC);
    expect(booked(added.ctx, b)).not.toContain(AHSC);
    for (const e of [...roundsOf(baseline.events), ...roundsOf(added.events)]) {
      expect(e).toMatchObject({ pool: 'state-ahsc' });
    }
    const half = (pays: number, off: Uint8Array | undefined) => {
      const w = on({
        rounds: [entry({ pool: AHSC, closes: false, pays, odds: 0.5 })],
        ...(off ? { offered: off } : {})
      });
      applicant(w.world, { stream: 7 });
      return held(w.ctx, w.events, false).map((e) => e.kind === 'round' && e.won);
    };
    expect(half(AHSC, undefined)).toEqual(half(RENEW_AHSC, offered));
  });
});

describe('a bond and credit round', () => {
  /** A committed City row on bond rounds `r` (FED, closes). */
  function bondRow(r: Partial<FrameRound>[], over: Partial<FinanceFrame> = {}) {
    const rounds = r.map((x) => entry({ pool: FED, closes: true, ...x }));
    const w = on({ rounds, ...over });
    const row = applicant(w.world, { committedOn: RDAY - 90 });
    return { ...w, row };
  }

  it('a win sets the columns and sends round then award', () => {
    const w = bondRow([{ odds: 1 }]);
    const seen: number[] = [];
    const sink = (e: WorldEvent) => {
      w.events.push(e);
      seen.push(moneyOf(w.world).mN);
    };
    holdRounds({ ...w.ctx, out: { ...w.ctx.out, event: sink } }, true);
    expect(kindsOf(w.events)).toEqual(['round', 'award']);
    expect(w.events[0]).toMatchObject({ won: true, pool: 'federal-tax-credits' });
    expect(w.events[1]).toEqual({ kind: 'award', row: w.row, day: RDAY });
    expect(seen[0]).toBe(1);
    const p = w.world.projects;
    expect(p.awarded[w.row]).toBe(RDAY);
    expect(p.funded[w.row]).toBe(1);
    expect(p.fin[w.row]).toBe(FIN_AWARDED);
    expect(p.applied[w.row]).toBe(RDAY);
    expect(p.closing[w.row]).toBe(closingFor(p.stream[w.row], RDAY));
    expect(booked(w.ctx, w.row)).toContain(FED);
  });

  it('a loss adds one to lost and sets applied', () => {
    const w = bondRow([{ odds: 0 }]);
    holdRounds(w.ctx, true);
    expect(w.events).toEqual([
      { kind: 'round', row: w.row, day: RDAY, pool: 'federal-tax-credits', won: false }
    ]);
    const p = w.world.projects;
    expect(p.lost[w.row]).toBe(1);
    expect(p.applied[w.row]).toBe(RDAY);
    expect(p.fin[w.row]).toBe(FIN_SEEKING);
    expect(bookingsOf(w.ctx, w.row)).toEqual([]);
  });

  it('a lost round is counted in lost and applied before its round event', () => {
    for (const before of [0, 255]) {
      const w = bondRow([{ odds: 0 }]);
      const p = w.world.projects;
      p.lost[w.row] = before;
      const seen: { lost: number; applied: number }[] = [];
      const sink = (e: WorldEvent) => {
        w.events.push(e);
        if (e.kind === 'round') seen.push({ lost: p.lost[e.row], applied: p.applied[e.row] });
      };
      holdRounds({ ...w.ctx, out: { ...w.ctx.out, event: sink } }, true);
      expect(seen, `lost ${before} before`).toEqual([
        { lost: Math.min(255, before + 1), applied: RDAY }
      ]);
    }
  });

  it('lost stops at 255', () => {
    const w = bondRow([{ odds: 0 }]);
    w.world.projects.lost[w.row] = 255;
    holdRounds(w.ctx, true);
    expect(w.world.projects.lost[w.row]).toBe(255);
  });

  it('a row that lost applies to the next round and can win it', () => {
    const w = bondRow([{ odds: 0 }, { odds: 1, day: RDAY + 10 }]);
    holdRounds(w.ctx, true);
    expect(w.events.map((e) => (e.kind === 'round' ? e.won : e.kind))).toEqual([
      false,
      true,
      'award'
    ]);
    expect(w.events[2]).toMatchObject({ day: RDAY + 10 });
    const p = w.world.projects;
    expect(p.lost[w.row]).toBe(1);
    expect(p.applied[w.row]).toBe(RDAY);
  });

  it('a first application keeps its day', () => {
    for (const odds of [0, 1]) {
      const w = bondRow([{ odds }]);
      w.world.projects.applied[w.row] = RDAY - 30;
      holdRounds(w.ctx, true);
      expect(w.world.projects.applied[w.row], `odds ${odds}`).toBe(RDAY - 30);
    }
  });

  it('a recorded row keeps its loaded applied', () => {
    const w = on({ rounds: [entry({ pool: FED, closes: true, odds: 0 })] });
    const r = recorded(w.world, statics, []);
    const p = w.world.projects;
    p.applied[r.row] = RDAY - 400;
    p.committedOn[r.row] = RDAY - 90;
    const ctx = { ...w.ctx, statics: r.statics };
    expect(held(ctx, w.events, true)).toHaveLength(1);
    expect(p.applied[r.row]).toBe(RDAY - 400);
  });

  it('a losing rider leaves the booking within the cap', () => {
    const probe = roundWorld(roundFrame(fedStcFinance()));
    const pr = applicant(probe.world, { committedOn: RDAY - 90 });
    const cap = partOf(probe.ctx, pr, [FED], FED);
    expect(partOf(probe.ctx, pr, [FED, STC], FED)).toBeLessThan(cap);
    const rounds = [entry({ pool: FED, closes: true, riders: [{ pool: STC, odds: 0 }], cap })];
    const w = roundWorld(roundFrame(fedStcFinance({ rounds })));
    const row = applicant(w.world, { committedOn: RDAY - 90 });
    expect(held(w.ctx, w.events, true)).toMatchObject([{ won: true }]);
    const fed = bookingsOf(w.ctx, row).filter((b) => b.programme === FED);
    expect(fed).toHaveLength(1);
    expect(fed[0].granted).toBeLessThanOrEqual(cap);
  });

  it('holds two rounds of a month in day order', () => {
    const w = on({
      rounds: [
        entry({ pool: FED, closes: true, odds: 0 }),
        entry({ pool: FED, closes: true, odds: 1, day: RDAY + 10 })
      ]
    });
    applicant(w.world, { committedOn: RDAY - 90 });
    applicant(w.world, { committedOn: RDAY - 100 });
    const days = held(w.ctx, w.events, true).map((e) => e.day);
    expect(days).toHaveLength(4);
    for (let i = 1; i < days.length; i++) {
      expect(days[i], `event ${i}`).toBeGreaterThanOrEqual(days[i - 1]);
    }
  });

  it('throws on a win with no closingDays', () => {
    const fin = roundFinance({ rounds: [entry({ pool: FED, closes: true, odds: 1 })] });
    const w = roundWorld(roundFrame(fin, false));
    applicant(w.world, { committedOn: RDAY - 90 });
    expect(() => holdRounds(w.ctx, true)).toThrow('closingDays');
  });
});

describe('riders', () => {
  /** A committed City row on a FED bond round with STC riding with it. */
  function ridden(odds: number, riderOdds: number, fin = roundFinance) {
    const rounds = [
      entry({ pool: FED, closes: true, odds, riders: [{ pool: STC, odds: riderOdds }] })
    ];
    const w = roundWorld(roundFrame(fin({ rounds })));
    const row = applicant(w.world, { committedOn: RDAY - 90 });
    return { ...w, row };
  }

  it('a pool riding with is booked only on a win of the round and of its own draw', () => {
    const both = ridden(1, 1);
    holdRounds(both.ctx, true);
    expect(booked(both.ctx, both.row).sort()).toEqual([FED, STC]);
    const lost = ridden(1, 0, fedStcFinance);
    const fin = lost.ctx.frame.finance!;
    const without = sorted(closingOf(fin), offeredOf(fin, FED));
    const want = partOf(lost.ctx, lost.row, without, FED);
    expect(partOf(lost.ctx, lost.row, sorted(without, offeredOf(fin, STC)), FED)).not.toBe(want);
    holdRounds(lost.ctx, true);
    expect(bookingsOf(lost.ctx, lost.row)).toEqual([{ programme: FED, granted: want }]);
    const none = ridden(0, 1);
    holdRounds(none.ctx, true);
    expect(bookingsOf(none.ctx, none.row)).toEqual([]);
  });

  it("a row holding the rider's booking has no rider draw and no second booking", () => {
    for (const riderOdds of [0, 1]) {
      const w = ridden(1, riderOdds);
      bookRound(w.ctx, w.row, asOf, grantPart(STC, 1_000_000));
      holdRounds(w.ctx, true);
      const stc = bookingsOf(w.ctx, w.row).filter((b) => b.programme === STC);
      expect(stc, `rider odds ${riderOdds}`).toEqual([{ programme: STC, granted: 1_000_000 }]);
      expect(booked(w.ctx, w.row), `rider odds ${riderOdds}`).toContain(FED);
    }
  });

  it('a recorded row with State credits gets no second booking on its bond win', () => {
    const rounds = [entry({ pool: FED, closes: true, riders: [{ pool: STC, odds: 1 }] })];
    const w = on({ rounds });
    const r = recorded(w.world, statics, ['state-tax-credits']);
    w.world.projects.committedOn[r.row] = RDAY - 90;
    const ctx = { ...w.ctx, statics: r.statics };
    expect(held(ctx, w.events, true)).toMatchObject([{ won: true }]);
    expect(booked(ctx, r.row)).toContain(FED);
    expect(booked(ctx, r.row)).not.toContain(STC);
  });

  it('a pool riding behind pays only when the lead pool has nothing on offer', () => {
    const lead = on({ rounds: [entry({ pool: PROP1, closes: false })] });
    const a = applicant(lead.world);
    holdRounds(lead.ctx, false);
    expect(booked(lead.ctx, a)).toContain(PROP1);
    expect(booked(lead.ctx, a)).not.toContain(MHP);
    const offered = new Uint8Array(8).fill(1);
    offered[PROP1] = 0;
    const behind = on({ rounds: [entry({ pool: PROP1, closes: false, pays: MHP })], offered });
    const b = applicant(behind.world);
    expect(held(behind.ctx, behind.events, false)).toMatchObject([
      { pool: 'state-prop-1-2026', won: true }
    ]);
    expect(booked(behind.ctx, b)).toContain(MHP);
    expect(booked(behind.ctx, b)).not.toContain(PROP1);
  });

  it("a rider's outcome sends no event", () => {
    for (const riderOdds of [0, 1]) {
      const w = ridden(1, riderOdds);
      holdRounds(w.ctx, true);
      expect(kindsOf(w.events), `rider odds ${riderOdds}`).toEqual(['round', 'award']);
    }
  });
});

describe('end to end on the mini model', () => {
  const ODDS = { [AHSC]: 0.5, [FED]: 0.75, [PROP1]: 0.5 };
  const ROUNDS = [
    entry({ pool: AHSC, closes: false, odds: ODDS[AHSC] }),
    entry({
      pool: FED,
      closes: true,
      day: RDAY + 5,
      odds: ODDS[FED],
      riders: [{ pool: STC, odds: 0.25 }]
    }),
    entry({ pool: PROP1, closes: false, day: RDAY + 10, odds: ODDS[PROP1] })
  ];

  /** A world with the committed City row first, then (unless `alone`) the four other kinds. */
  function mini(alone = false, rounds = ROUNDS) {
    const w = on({ rounds });
    const committed = applicant(w.world, { committedOn: RDAY - 90, stream: 11 });
    if (alone) return { ...w, rows: { committed } };
    const uncommitted = applicant(w.world, { stream: 12 });
    const own = applicant(w.world, { backing: BACKING_OWN, stream: 13 });
    const r = recorded(w.world, statics, ['state-ahsc']);
    const building = applicant(w.world, { fin: FIN_BUILDING, committedOn: RDAY - 90, stream: 15 });
    // MHP, the pool riding behind Prop 1: a row holding its booking is awarded by Prop 1.
    const behind = applicant(w.world, { stream: 16 });
    bookRound(w.ctx, behind, asOf, grantPart(MHP, 1_000_000));
    const ctx = { ...w.ctx, statics: r.statics };
    return { ...w, ctx, rows: { committed, uncommitted, own, recorded: r.row, building, behind } };
  }
  const month = (ctx: StepCtx) => {
    holdRounds(ctx, false);
    holdRounds(ctx, true);
  };

  it("holds the five pools' rounds with riders", () => {
    const w = mini();
    month(w.ctx);
    const rounds = roundsOf(w.events);
    expect(rounds.length).toBeGreaterThan(0);
    const ids = ['state-ahsc', 'federal-tax-credits', 'state-prop-1-2026'];
    const oddsOf: Record<string, number> = {
      'state-ahsc': ODDS[AHSC],
      'federal-tax-credits': ODDS[FED],
      'state-prop-1-2026': ODDS[PROP1]
    };
    const p = w.world.projects;
    for (const e of rounds) {
      if (e.kind !== 'round') continue;
      expect(ids, `row ${e.row}`).toContain(e.pool);
      expect(e.won, `row ${e.row} ${e.pool}`).toBe(
        wins(p.stream[e.row], e.pool, e.day, oddsOf[e.pool])
      );
    }
    expect(rounds.filter((e) => e.row === w.rows.building)).toEqual([]);
    expect(
      rounds.filter((e) => e.row === w.rows.own).map((e) => e.kind === 'round' && e.pool)
    ).toEqual(['federal-tax-credits']);
    const poolsOf = (row: number) =>
      rounds.filter((e) => e.row === row).map((e) => e.kind === 'round' && e.pool);
    // mini() with every row: behind and uncommitted are set (absent only when alone).
    expect(w.rows.behind).toBeDefined();
    expect(w.rows.uncommitted).toBeDefined();
    const behind = w.rows.behind!;
    const uncommitted = w.rows.uncommitted!;
    expect(poolsOf(behind)).toEqual(['state-ahsc']);
    expect(poolsOf(uncommitted)).toEqual(['state-ahsc', 'state-prop-1-2026']);
    const mhp = bookingsOf(w.ctx, behind).filter((b) => b.programme === MHP);
    expect(mhp).toEqual([{ programme: MHP, granted: 1_000_000 }]);
    expect(booked(w.ctx, behind)).not.toContain(PROP1);
  });

  it("one row's outcome is the same whatever other rows apply", () => {
    const alone = mini(true);
    const all = mini();
    month(alone.ctx);
    month(all.ctx);
    const row = alone.rows.committed;
    expect(all.rows.committed).toBe(row);
    const mine = (events: WorldEvent[]) => events.filter((e) => 'row' in e && e.row === row);
    expect(mine(all.events)).toEqual(mine(alone.events));
    expect(mine(all.events).length).toBeGreaterThan(0);
    expect(columnsOf(all.world, row)).toEqual(columnsOf(alone.world, row));
    expect(bookingsOf(all.ctx, row)).toEqual(bookingsOf(alone.ctx, row));
  });

  it("a cloned world holds the next month's rounds identically", () => {
    const w = mini();
    month(w.ctx);
    const next = ROUNDS.map((r) => ({ ...r, day: r.day - RDAY + monthFirstDay(asOf, 3) + 14 }));
    const frame = roundFrame(roundFinance({ rounds: next }));
    const run = (world: World) => {
      const events: WorldEvent[] = [];
      const ledger: LedgerEvent[] = [];
      const out = {
        event: (e: WorldEvent) => events.push(e),
        ledger: (e: LedgerEvent) => ledger.push(e)
      };
      month({ ...ctxOf(world, frame, out, 3), statics: w.ctx.statics });
      return { events, ledger };
    };
    const w2 = structuredClone(w.world);
    const a = run(w.world);
    const b = run(w2);
    expect(a.events.filter((e) => e.kind === 'round').length).toBeGreaterThan(0);
    expect(a.ledger.length).toBeGreaterThan(0);
    expect(b.events).toEqual(a.events);
    expect(b.ledger).toEqual(a.ledger);
    expect(w2.projects).toEqual(w.world.projects);
    expect(w2.pools).toEqual(w.world.pools);
  });

  it('sends award once per row over a whole run', () => {
    const first = roundFrame(roundFinance());
    const w = roundWorld(first);
    for (let i = 0; i < 20; i++) applicant(w.world, { committedOn: RDAY - 90 });
    const events: WorldEvent[] = [];
    const out = { event: (e: WorldEvent) => events.push(e) };
    for (let m = 2; m <= 37; m++) {
      const day = monthFirstDay(asOf, m) + 14;
      const fin = roundFinance({ rounds: [entry({ pool: FED, closes: true, day, odds: 0.3 })] });
      holdRounds(ctxOf(w.world, roundFrame(fin), out, m), true);
    }
    const p = w.world.projects;
    let awards = 0;
    for (let row = 0; row < 20; row++) {
      const mine = events.filter((e) => e.row === row);
      const award = mine.filter((e) => e.kind === 'award');
      expect(award.length, `row ${row}`).toBeLessThanOrEqual(1);
      if (award.length === 0) continue;
      awards++;
      expect(p.fin[row], `row ${row}`).toBe(FIN_AWARDED);
      const after = mine.filter((e) => e.kind === 'round' && e.day > award[0].day);
      expect(after, `row ${row}`).toEqual([]);
    }
    expect(awards).toBeGreaterThan(0);
  });
});
