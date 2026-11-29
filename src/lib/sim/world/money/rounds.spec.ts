import { describe, expect, it } from 'vitest';
import type { FinanceFrame, FrameRound } from '../policy/frame';
import {
  BACKING_OWN,
  END_COMPLETE,
  FIN_AWARDED,
  FIN_BUILDING,
  NO_DAY,
  type StepCtx,
  type WorldEvent
} from '../types';
import { bookRound, type Part } from './pools';
import { closingOf, heldOf, offeredOf, priceRow } from './price';
import { holdRounds } from './rounds';
import { asOf, frameWith, statics } from './test/hand';
import {
  AHSC,
  FED,
  MHP,
  PROP1,
  RDAY,
  RENEW_AHSC,
  STC,
  applicant,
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

  it('a committed City row applies to bonds, not State rounds', () => {
    const { world, ctx, events } = on({ rounds: [STATE, BOND] });
    applicant(world, { committedOn: RDAY - 90 });
    expect(held(ctx, events, false)).toEqual([]);
    const bond = held(ctx, events, true);
    expect(bond).toHaveLength(1);
    expect(bond[0]).toMatchObject({ pool: 'federal-tax-credits' });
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

  it("a booking of renew-state-ahsc stops state-ahsc's rounds", () => {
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
    const s = on({ rounds: [entry({ pool: FED, closes: true, cap: expected - 1 }), STATE] });
    applicant(s.world);
    expect(held(s.ctx, s.events, false)).toHaveLength(1);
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
