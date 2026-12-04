import { describe, expect, it } from 'vitest';
import {
  PROGRAMMES,
  NOWHERE,
  statics,
  ARRIVALS,
  DAY,
  frameWith,
  handFinance,
  started,
  ctxOf,
  prog,
  affordableRow,
  sink
} from './test/hand';
import type { AffordableInFlight } from '$lib/timelapse/projects';
import { addProject, emptyWorld } from '../columns';
import type { Statics } from '../statics';
import {
  BACKING_CITY,
  BACKING_OWN,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_SEEKING,
  NO_BTYPE,
  ORIGIN_PIPELINE,
  type LedgerEvent,
  type StepSink,
  type World,
  type WorldEvent
} from '../types';
import {
  arrive,
  availableOf,
  bookPart,
  bookRound,
  cityPot,
  commitCity,
  initPools,
  moneyOf,
  moneyOnEvent,
  payCity,
  releaseCity,
  type MoneyPools,
  type Part
} from './pools';
import { closingOf, heldOf, priceRow } from './price';

describe('initPools and moneyOf', () => {
  it('makes one row per balance pool, in the frame order, every counter 0', () => {
    const world = emptyWorld(0);
    initPools(world, statics, frameWith(handFinance()), NOWHERE);
    const m = moneyOf(world);
    expect(m.n).toBe(4);
    expect(m.id).toEqual(['c-bond', 'c-gr', 'bank', 'c-tax']);
    for (const col of [
      m.received,
      m.committed,
      m.spentGrant,
      m.outLoan,
      m.lostLoan,
      m.lostGuarantee
    ]) {
      expect(Array.from(col.subarray(0, m.n))).toEqual([0, 0, 0, 0]);
    }
    expect([m.mN, m.gapDollars, m.gapHomes]).toEqual([0, 0, 0]);
  });
  it('throws before initPools', () => {
    expect(() => moneyOf(emptyWorld(0))).toThrow(/initPools/);
  });
  it('a frame with no round flags makes every pool a balance pool', () => {
    const world = emptyWorld(0);
    initPools(world, statics, frameWith(handFinance({ round: new Uint8Array(7) })), NOWHERE);
    expect(moneyOf(world).n).toBe(7);
  });
  it('a frame with no finance makes no pools', () => {
    const world = emptyWorld(0);
    initPools(world, statics, frameWith(null), NOWHERE);
    expect(moneyOf(world).n).toBe(0);
  });
  it('survives structuredClone', () => {
    const { world } = started();
    expect(structuredClone(moneyOf(world))).toEqual(moneyOf(world));
  });
});

describe('arrive', () => {
  it('books each arrival in list order with an in event; 0 skipped; a round pool never arrives', () => {
    const { world, events, ctx } = started({
      arrivals: [
        { pool: 0, day: DAY, dollars: 10_000_000 },
        { pool: 1, day: DAY, dollars: 5_000_000 },
        { pool: 3, day: DAY + 1, dollars: 0 },
        { pool: 2, day: DAY + 1, dollars: 6_000_000 }
      ]
    });
    arrive(ctx);
    const m = moneyOf(world);
    expect(Array.from(m.received.subarray(0, m.n))).toEqual([10_000_000, 6_000_000, 0, 0]);
    expect(events).toEqual([
      { day: DAY, pool: 'c-bond', programme: null, kind: 'in', dollars: 10_000_000 },
      { day: DAY + 1, pool: 'c-gr', programme: null, kind: 'in', dollars: 6_000_000 }
    ]);
  });
  it('moves the counters with no ledger on the sink', () => {
    const { world, frame } = started({ arrivals: ARRIVALS });
    arrive(ctxOf(world, frame, NOWHERE));
    const m = moneyOf(world);
    expect(Array.from(m.received.subarray(0, m.n))).toEqual([
      10_000_000, 6_000_000, 10_000_000, 4_000_000
    ]);
  });
});

describe('availableOf and cityPot', () => {
  it('reads leverage from the month frame', () => {
    const { ctx } = started({ arrivals: ARRIVALS });
    arrive(ctx);
    expect(availableOf(ctx, 3)).toBe(8_000_000);
    expect(availableOf(ctx, 0)).toBe(10_000_000);
    expect(() => availableOf(ctx, 1)).toThrow(RangeError);
  });
  it('a pool below 0 counts as 0 in the pot', () => {
    const { world, ctx } = started({ arrivals: ARRIVALS });
    arrive(ctx);
    expect(cityPot(ctx)).toBe(20_000_000);
    moneyOf(world).committed[3] = 5_000_000;
    expect(availableOf(ctx, 5)).toBe(-1_000_000);
    expect(cityPot(ctx)).toBe(16_000_000);
  });
  it('a pool switched off is not in the pot', () => {
    const { world, frame, ctx } = started({ arrivals: ARRIVALS });
    arrive(ctx);
    const off = (...g: number[]) => {
      const offered = new Uint8Array(PROGRAMMES.length).fill(1);
      for (const i of g) offered[i] = 0;
      return ctxOf(world, frameWith(handFinance({ arrivals: ARRIVALS, offered })), NOWHERE);
    };
    expect(cityPot(off(7))).toBe(16_000_000);
    expect(cityPot(off(0))).toBe(10_000_000);
    expect(frame.finance!.offered[0]).toBe(1);
  });
  it('a City pool whose only programme on offer is a loan is not in the pot', () => {
    const programmes = PROGRAMMES.slice();
    programmes[7] = prog('c-tax-loan', 'c-tax', {
      kind: 'loan',
      costShare: 0.1,
      rate: 0.03,
      requiredReturn: null
    });
    const { ctx } = started({ arrivals: ARRIVALS, programmes });
    arrive(ctx);
    expect(availableOf(ctx, 5)).toBe(4_000_000);
    expect(cityPot(ctx)).toBe(16_000_000);
  });
});

/** Started on ARRIVALS, the arrivals' events cleared, with a row of 40 homes, stories 8, paid 200,000. */
function booked(over: Parameters<typeof started>[0] = { arrivals: ARRIVALS }) {
  const s = started(over);
  arrive(s.ctx);
  s.events.length = 0;
  const row = affordableRow(s.world, 40, 8);
  s.world.projects.paid[row] = 200_000;
  return { ...s, m: moneyOf(s.world), row };
}
const counters = (m: MoneyPools) => Array.from(m.committed.subarray(0, m.n));
const bookings = (m: MoneyPools) =>
  Array.from({ length: m.mN }, (_, k) => [
    m.mRow[k],
    m.mProg[k],
    m.mPool[k],
    m.mInstr[k],
    m.mGrant[k]
  ]);
const part = (programme: number, over: Partial<Part> = {}): Part => ({
  programme,
  granted: 0,
  lent: 0,
  reserve: 0,
  guaranteed: 0,
  ...over
});
const ev = (
  pool: string,
  programme: string,
  kind: LedgerEvent['kind'],
  dollars: number
): LedgerEvent => ({ day: DAY, pool, programme, kind, dollars });

describe('the City split', () => {
  it('is in proportion to the shares on offer', () => {
    const { m, ctx, row } = booked();
    commitCity(ctx, row, DAY, 1_000_000);
    // c-bond-market's 0.4 is market reach and weighs nothing.
    expect(counters(m)).toEqual([428_571, 428_572, 0, 142_857]);
  });
  it('a short pool gives what it has and the rest is split again', () => {
    const { m, ctx, row } = booked({
      arrivals: [
        { pool: 0, day: DAY, dollars: 10_000_000 },
        { pool: 2, day: DAY, dollars: 6_000_000 },
        { pool: 3, day: DAY, dollars: 10_000_000 },
        { pool: 5, day: DAY, dollars: 100_000 }
      ]
    });
    commitCity(ctx, row, DAY, 1_000_000);
    expect(counters(m)).toEqual([449_999, 450_001, 0, 100_000]);
    const gr = bookings(m).filter((b) => b[2] === 'c-gr');
    expect(gr.map((b) => [b[1], b[4]])).toEqual([
      ['c-gr-grant-a', 150_000],
      ['c-gr-grant-b', 300_001]
    ]);
  });
  it('a pool below 0 gives nothing', () => {
    const { m, ctx, row } = booked();
    m.committed[3] = 5_000_000;
    commitCity(ctx, row, DAY, 500_000);
    expect(m.committed[3]).toBe(5_000_000);
    expect(new Set(bookings(m).map((b) => b[2]))).toEqual(new Set(['c-bond', 'c-gr']));
    expect(m.committed[0] + m.committed[1]).toBe(500_000);
  });
  it('every split is whole dollars summing to the ask', () => {
    const sumOf = (es: LedgerEvent[], kind: LedgerEvent['kind']) => {
      const of = es.filter((e) => e.kind === kind);
      for (const e of of) expect(Number.isInteger(e.dollars)).toBe(true);
      return of.reduce((a, e) => a + e.dollars, 0);
    };
    for (const d of [1, 2, 7, 999_999, 1_000_001]) {
      const a = booked();
      commitCity(a.ctx, a.row, DAY, d);
      expect(sumOf(a.events, 'commit')).toBe(d);
      for (const q of counters(a.m)) expect(Number.isInteger(q)).toBe(true);
      const b = booked();
      expect(payCity(b.ctx, b.row, DAY, d)).toBe(true);
      expect(sumOf(b.events, 'commit')).toBe(d);
      expect(sumOf(b.events, 'spend')).toBe(d);
      const c = booked();
      commitCity(c.ctx, c.row, DAY, d);
      const r = Math.floor(d / 3);
      releaseCity(c.ctx, c.row, DAY, r);
      expect(sumOf(c.events, 'release')).toBe(r);
      for (let k = 0; k < c.m.mN; k++) expect(Number.isInteger(c.m.mGrant[k])).toBe(true);
      expect(counters(c.m).reduce((x, y) => x + y, 0)).toBe(d - r);
    }
  });
});

describe('no City grant programme on offer', () => {
  it('commitCity throws and payCity returns false, changing nothing', () => {
    const offered = new Uint8Array(PROGRAMMES.length).fill(1);
    for (const g of [0, 2, 3, 7]) offered[g] = 0;
    const { world, ctx, row, events } = booked({ arrivals: ARRIVALS, offered });
    const before = structuredClone(world);
    expect(() => commitCity(ctx, row, DAY, 1_000)).toThrow(/commitCity/);
    expect(payCity(ctx, row, DAY, 1_000)).toBe(false);
    expect(world).toEqual(before);
    expect(events).toEqual([]);
  });
});

describe('commitCity with 0 dollars and no City programme on offer', () => {
  it('adds the row paid and homes to the gap counters and moves nothing else', () => {
    const offered = new Uint8Array(PROGRAMMES.length).fill(1);
    for (const g of [0, 2, 3, 7]) offered[g] = 0;
    const { world, m, ctx, row, events } = booked({ arrivals: ARRIVALS, offered });
    const p = world.projects;
    p.paid[row] = 5_000;
    const before = structuredClone(world);
    expect(() => commitCity(ctx, row, DAY, 0)).not.toThrow();
    expect([m.gapDollars, m.gapHomes]).toEqual([5_000, p.units[row]]);
    expect(p.units[row]).toBeGreaterThan(0);
    expect([p.held[row], m.mN, Array.from(m.committed)]).toEqual([
      before.projects.held[row],
      0,
      Array.from(moneyOf(before).committed)
    ]);
    expect(events).toEqual([]);
  });
});

describe('commitCity', () => {
  it('moves the counters, held, the bookings, the events and the gap counters', () => {
    const { world, m, ctx, row, events } = booked();
    const p = world.projects;
    const finBefore = p.fin[row];
    const committedOnBefore = p.committedOn[row];
    commitCity(ctx, row, DAY, 1_000_000);
    expect(p.held[row]).toBe(1_000_000);
    expect(p.granted[row]).toBe(1_000_000);
    expect(bookings(m)).toEqual([
      [row, 'c-bond-grant', 'c-bond', 0, 428_571],
      [row, 'c-gr-grant-a', 'c-gr', 0, 142_857],
      [row, 'c-gr-grant-b', 'c-gr', 0, 285_715],
      [row, 'c-tax-grant', 'c-tax', 0, 142_857]
    ]);
    expect(p.programmes[row]).toBe('c-bond-grant,c-gr-grant-a,c-gr-grant-b,c-tax-grant');
    expect(events).toEqual([
      ev('c-bond', 'c-bond-grant', 'commit', 428_571),
      ev('c-gr', 'c-gr-grant-a', 'commit', 142_857),
      ev('c-gr', 'c-gr-grant-b', 'commit', 285_715),
      ev('c-tax', 'c-tax-grant', 'commit', 142_857)
    ]);
    expect([m.gapDollars, m.gapHomes]).toEqual([1_200_000, 40]);
    expect(p.committedOn[row]).toBe(committedOnBefore);
    expect(p.fin[row]).toBe(finBefore);
  });
  it('throws when the pot is short and changes nothing', () => {
    const { world, ctx, row, events } = booked({
      arrivals: [
        { pool: 0, day: DAY, dollars: 400_000 },
        { pool: 2, day: DAY, dollars: 400_000 },
        { pool: 5, day: DAY, dollars: 100_000 }
      ]
    });
    const before = structuredClone(world);
    expect(() => commitCity(ctx, row, DAY, 1_000_000)).toThrow(/commitCity/);
    expect(world).toEqual(before);
    expect(events).toEqual([]);
  });
  it('a second commitment to the row adds to its bookings', () => {
    const { world, m, ctx, row } = booked();
    commitCity(ctx, row, DAY, 1_000_000);
    commitCity(ctx, row, DAY, 60_000);
    expect(m.mN).toBe(4);
    expect(world.projects.held[row]).toBe(1_060_000);
  });
  it('more bookings than the columns first hold', () => {
    const { world, m, ctx } = booked();
    const rows = [0, 1, 2].map(() => affordableRow(world, 10, 4));
    for (const r of rows) commitCity(ctx, r, DAY, 100_000);
    expect(m.mN).toBe(12);
    expect(m.mRow.length).toBeGreaterThanOrEqual(12);
    expect(m.mProg.slice(8, 12)).toEqual([
      'c-bond-grant',
      'c-gr-grant-a',
      'c-gr-grant-b',
      'c-tax-grant'
    ]);
    expect(Array.from(m.mRow.subarray(0, 12))).toEqual(rows.flatMap((r) => [r, r, r, r]));
    expect(structuredClone(m)).toEqual(m);
  });
});

describe('payCity', () => {
  it('writes a commit and a spend of the same dollars and leaves no booking', () => {
    const { world, m, ctx, row, events } = booked();
    expect(payCity(ctx, row, DAY, 60_000)).toBe(true);
    expect(events).toEqual([
      ev('c-bond', 'c-bond-grant', 'commit', 25_714),
      ev('c-bond', 'c-bond-grant', 'spend', 25_714),
      ev('c-gr', 'c-gr-grant-a', 'commit', 8_571),
      ev('c-gr', 'c-gr-grant-a', 'spend', 8_571),
      ev('c-gr', 'c-gr-grant-b', 'commit', 17_143),
      ev('c-gr', 'c-gr-grant-b', 'spend', 17_143),
      ev('c-tax', 'c-tax-grant', 'commit', 8_572),
      ev('c-tax', 'c-tax-grant', 'spend', 8_572)
    ]);
    expect(Array.from(m.spentGrant.subarray(0, m.n))).toEqual([25_714, 25_714, 0, 8_572]);
    expect(counters(m)).toEqual([0, 0, 0, 0]);
    expect(m.mN).toBe(0);
    const p = world.projects;
    expect([p.paid[row], p.granted[row], p.programmes[row]]).toEqual([260_000, 60_000, '']);
  });
  it('returns false and changes nothing when the pot is short', () => {
    const { world, ctx, row, events } = booked({
      arrivals: [{ pool: 0, day: DAY, dollars: 50_000 }]
    });
    const before = structuredClone(world);
    expect(payCity(ctx, row, DAY, 60_000)).toBe(false);
    expect(world).toEqual(before);
    expect(events).toEqual([]);
  });
});

describe('releaseCity', () => {
  it('lowers held, the bookings and the pools by the release', () => {
    const { world, m, ctx, row, events } = booked();
    world.projects.committedOn[row] = statics.asOf + 1;
    commitCity(ctx, row, DAY, 1_000_000);
    events.length = 0;
    releaseCity(ctx, row, DAY, 250_000);
    expect(bookings(m).map((b) => b[4])).toEqual([321_428, 107_143, 214_286, 107_143]);
    expect(counters(m)).toEqual([321_428, 321_429, 0, 107_143]);
    expect([world.projects.held[row], world.projects.granted[row]]).toEqual([750_000, 750_000]);
    expect([m.gapDollars, m.gapHomes]).toEqual([950_000, 40]);
    expect(m.committed.reduce((a, b) => a + b, 0)).toBe(750_000);
    expect(events).toEqual([
      ev('c-bond', 'c-bond-grant', 'release', 107_143),
      ev('c-gr', 'c-gr-grant-a', 'release', 35_714),
      ev('c-gr', 'c-gr-grant-b', 'release', 71_429),
      ev('c-tax', 'c-tax-grant', 'release', 35_714)
    ]);
  });
  it('throws above held', () => {
    const { ctx, row } = booked();
    commitCity(ctx, row, DAY, 1_000_000);
    expect(() => releaseCity(ctx, row, DAY, 1_000_001)).toThrow(/releaseCity/);
  });
  it('a booking released to 0 is dropped', () => {
    const { world, m, ctx, row } = booked();
    commitCity(ctx, row, DAY, 1_000_000);
    releaseCity(ctx, row, DAY, 1_000_000);
    expect([m.mN, world.projects.held[row]]).toEqual([0, 0]);
    expect(counters(m)).toEqual([0, 0, 0, 0]);
  });
});

describe('bookPart and bookRound', () => {
  it('bookPart commits a loan, and a guarantee reserve, to its pool', () => {
    const { world, m, ctx, row, events } = booked();
    bookPart(ctx, row, DAY, part(4, { lent: 3_816_508 }));
    expect(m.committed[2]).toBe(3_816_508);
    expect(events).toEqual([ev('bank', 'bank-loan', 'commit', 3_816_508)]);
    expect(world.projects.lent[row]).toBe(3_816_508);
    bookPart(ctx, row, DAY, part(5, { guaranteed: 7_633_016, reserve: 763_302 }));
    expect(m.committed[2]).toBe(3_816_508 + 763_302);
    expect(world.projects.guaranteed[row]).toBe(7_633_016);
    expect(bookings(m).map((b) => [b[1], b[3]])).toEqual([
      ['bank-loan', 1],
      ['bank-guarantee', 2]
    ]);
  });
  it('bookPart throws when its pool is short, or for a City or round programme', () => {
    const { ctx, row } = booked();
    expect(() => bookPart(ctx, row, DAY, part(4, { lent: 8_000_001 }))).toThrow(/bookPart/);
    expect(() => bookPart(ctx, row, DAY, part(0, { granted: 1 }))).toThrow(/bookPart/);
    expect(() => bookPart(ctx, row, DAY, part(6, { granted: 1 }))).toThrow(/bookPart/);
  });
  it('bookPart of 0 dollars is a no-op when its pool is below 0 free', () => {
    const { world, m, ctx, row, events } = booked();
    m.committed[2] = 9_000_000;
    const before = structuredClone(world);
    bookPart(ctx, row, DAY, part(4));
    bookPart(ctx, row, DAY, part(5));
    expect(world).toEqual(before);
    expect(events).toEqual([]);
  });
  it('bookRound makes a booking and a commit event and moves no counter', () => {
    const { world, m, ctx, row, events } = booked();
    const before = structuredClone(m);
    bookRound(ctx, row, DAY, part(6, { granted: 17_230_500 }));
    expect(bookings(m)).toEqual([[row, 'fed-credits-grant', 'fed-credits', 0, 17_230_500]]);
    expect(events).toEqual([ev('fed-credits', 'fed-credits-grant', 'commit', 17_230_500)]);
    for (const k of [
      'received',
      'committed',
      'spentGrant',
      'outLoan',
      'lostLoan',
      'lostGuarantee'
    ] as const) {
      expect(m[k]).toEqual(before[k]);
    }
    expect([m.gapDollars, m.gapHomes]).toEqual([before.gapDollars, before.gapHomes]);
    expect(world.projects.granted[row]).toBe(17_230_500);
    expect(() => bookRound(ctx, row, DAY, part(0, { granted: 1 }))).toThrow(/bookRound/);
  });
  it('parts of 0 dollars make no booking and no event', () => {
    const { world, m, ctx, row, events } = booked();
    bookPart(ctx, row, DAY, part(4));
    bookRound(ctx, row, DAY, part(6));
    commitCity(ctx, row, DAY, 0);
    expect(payCity(ctx, row, DAY, 0)).toBe(true);
    expect(m.mN).toBe(0);
    expect(events).toEqual([]);
    expect(world.projects.programmes[row]).toBe('');
    expect([m.gapDollars, m.gapHomes]).toEqual([200_000, 40]);
  });
  it('programmes stays in frame order', () => {
    const { world, ctx, row } = booked();
    commitCity(ctx, row, DAY, 1_000_000);
    bookRound(ctx, row, DAY, part(6, { granted: 17_230_500 }));
    expect(world.projects.programmes[row]).toBe(
      'c-bond-grant,c-gr-grant-a,c-gr-grant-b,fed-credits-grant,c-tax-grant'
    );
  });
});

describe('heldOf', () => {
  it("maps the row's bookings to frame indices, ascending", () => {
    const { ctx, row } = booked();
    bookRound(ctx, row, DAY, part(6, { granted: 17_230_500 }));
    commitCity(ctx, row, DAY, 1_000_000);
    expect(heldOf(ctx, row)).toEqual([0, 2, 3, 6, 7]);
  });
  it('leaves out a booking whose programme the frame no longer has', () => {
    const { world, ctx, row } = booked();
    commitCity(ctx, row, DAY, 1_000_000);
    bookRound(ctx, row, DAY, part(6, { granted: 17_230_500 }));
    const programmes = PROGRAMMES.filter((g) => g.id !== 'c-tax-grant');
    const fin = handFinance({ programmes, offered: new Uint8Array(9).fill(1) });
    const later = ctxOf(world, frameWith(fin), NOWHERE);
    const held = heldOf(later, row);
    expect(held).toEqual([0, 2, 3, 6]);
    expect(held.map((g) => programmes[g].id)).toEqual([
      'c-bond-grant',
      'c-gr-grant-a',
      'c-gr-grant-b',
      'fed-credits-grant'
    ]);
  });
});

/** Booked: commitCity 1,000,000, a bank loan, a bank guarantee and a fed-credits award; events cleared. */
function fourBooked(over: Parameters<typeof started>[0] = { arrivals: ARRIVALS }) {
  const b = booked(over);
  commitCity(b.ctx, b.row, DAY, 1_000_000);
  bookPart(b.ctx, b.row, DAY, part(4, { lent: 3_816_508 }));
  bookPart(b.ctx, b.row, DAY, part(5, { guaranteed: 7_633_016, reserve: 763_302 }));
  bookRound(b.ctx, b.row, DAY, part(6, { granted: 17_230_500 }));
  b.events.length = 0;
  return b;
}
const D2 = DAY + 30;
const D3 = DAY + 400;
const enter = (
  row: number,
  stage: 'construction' | 'permitIssued' = 'construction'
): WorldEvent => ({
  kind: 'enter',
  row,
  day: D2,
  stage
});
const end = (row: number, how: 'complete' | 'exit' | 'entitled' = 'complete'): WorldEvent => ({
  kind: 'end',
  row,
  day: D3,
  how
});
const at = (day: number, pool: string, programme: string, kind: LedgerEvent['kind'], d: number) =>
  ({ day, pool, programme, kind, dollars: d }) as LedgerEvent;
const col = (c: Float64Array, m: MoneyPools) => Array.from(c.subarray(0, m.n));

describe('moneyOnEvent', () => {
  it('at construction spends grants and lends loans, held to 0', () => {
    const { world, m, ctx, row, events } = fourBooked();
    expect(world.projects.held[row]).toBe(1_000_000);
    moneyOnEvent(ctx, enter(row));
    expect(events).toEqual([
      at(D2, 'c-bond', 'c-bond-grant', 'spend', 428_571),
      at(D2, 'c-gr', 'c-gr-grant-a', 'spend', 142_857),
      at(D2, 'c-gr', 'c-gr-grant-b', 'spend', 285_715),
      at(D2, 'bank', 'bank-loan', 'spend', 3_816_508),
      at(D2, 'fed-credits', 'fed-credits-grant', 'spend', 17_230_500),
      at(D2, 'c-tax', 'c-tax-grant', 'spend', 142_857)
    ]);
    expect(col(m.spentGrant, m)).toEqual([428_571, 428_572, 0, 142_857]);
    expect(col(m.outLoan, m)).toEqual([0, 0, 3_816_508, 0]);
    expect(counters(m)).toEqual([0, 0, 763_302, 0]);
    expect(world.projects.held[row]).toBe(0);
    expect(m.mN).toBe(7);
  });
  it('at completion repays loans, releases reserves and drops the bookings', () => {
    const { m, ctx, row, events } = fourBooked();
    moneyOnEvent(ctx, enter(row));
    events.length = 0;
    moneyOnEvent(ctx, end(row));
    expect(events).toEqual([
      at(D3, 'bank', 'bank-loan', 'repay', 3_816_508),
      at(D3, 'bank', 'bank-guarantee', 'release', 763_302)
    ]);
    expect(col(m.outLoan, m)).toEqual([0, 0, 0, 0]);
    expect(counters(m)).toEqual([0, 0, 0, 0]);
    expect(col(m.spentGrant, m)).toEqual([428_571, 428_572, 0, 142_857]);
    expect(m.mN).toBe(0);
  });
  it("completion keeps the order of the other rows' bookings", () => {
    const { world, m, ctx, row } = fourBooked();
    const other = affordableRow(world, 10, 4);
    commitCity(ctx, other, DAY, 100_000);
    const before = bookings(m).filter((b) => b[0] === other);
    moneyOnEvent(ctx, enter(row));
    moneyOnEvent(ctx, end(row));
    expect(bookings(m)).toEqual(before);
  });
  it('does nothing on any other event or for a row with no bookings', () => {
    const { world, ctx, row, events } = fourBooked();
    const bare = affordableRow(world, 10, 4);
    const before = structuredClone(world);
    const others: WorldEvent[] = [
      { kind: 'start', row, day: D2 },
      enter(row, 'permitIssued'),
      end(row, 'exit'),
      end(row, 'entitled'),
      { kind: 'award', row, day: D2 },
      enter(bare),
      end(bare)
    ];
    for (const e of others) moneyOnEvent(ctx, e);
    expect(world).toEqual(before);
    expect(events).toEqual([]);
  });
  it('moves the counters with no ledger', () => {
    const a = fourBooked();
    const b = fourBooked();
    const quiet = ctxOf(b.world, b.frame, NOWHERE);
    moneyOnEvent(a.ctx, enter(a.row));
    moneyOnEvent(quiet, enter(b.row));
    expect(b.world).toEqual(a.world);
    moneyOnEvent(a.ctx, end(a.row));
    moneyOnEvent(quiet, end(b.row));
    expect(b.world).toEqual(a.world);
    expect(b.events).toEqual([]);
  });
  it('spends a booking whose programme the frame no longer has', () => {
    const { world, m, row, events } = fourBooked();
    const programmes = PROGRAMMES.filter((g) => g.id !== 'c-tax-grant');
    const fin = handFinance({ programmes, offered: new Uint8Array(9).fill(1) });
    const later = ctxOf(world, frameWith(fin), { event() {}, ledger: (e) => events.push(e) });
    moneyOnEvent(later, enter(row));
    expect(events[0]).toEqual(at(D2, 'c-tax', 'c-tax-grant', 'spend', 142_857));
    expect(events.map((e) => e.programme)).toEqual([
      'c-tax-grant',
      'c-bond-grant',
      'c-gr-grant-a',
      'c-gr-grant-b',
      'bank-loan',
      'fed-credits-grant'
    ]);
    expect(m.spentGrant[3]).toBe(142_857);
  });
  it('what is spent at construction is what is left after a release', () => {
    const { m, ctx, row, events } = booked();
    commitCity(ctx, row, DAY, 1_000_000);
    releaseCity(ctx, row, DAY, 250_000);
    events.length = 0;
    moneyOnEvent(ctx, enter(row));
    expect(events.reduce((a, e) => a + e.dollars, 0)).toBe(750_000);
    expect(col(m.spentGrant, m).reduce((a, b) => a + b, 0)).toBe(750_000);
    expect(counters(m)).toEqual([0, 0, 0, 0]);
  });
});

describe('the ledger identities for a balance pool', () => {
  it('hold after a run of bookings, a construction and a completion', () => {
    const { world, frame, ctx, events } = started({ arrivals: ARRIVALS });
    const m = moneyOf(world);
    const row = affordableRow(world, 40, 8);
    const fin = frame.finance!;
    const instrOf = new Map(fin.programmes.map((g) => [g.id, g.instrument.kind]));
    const all: LedgerEvent[] = [];
    const steps: (() => void)[] = [
      () => arrive(ctx),
      () => commitCity(ctx, row, DAY, 1_000_000),
      () => expect(payCity(ctx, row, DAY, 60_000)).toBe(true),
      () => bookPart(ctx, row, DAY, part(4, { lent: 3_816_508 })),
      () => bookPart(ctx, row, DAY, part(5, { guaranteed: 7_633_016, reserve: 763_302 })),
      () => releaseCity(ctx, row, DAY, 250_000),
      () => moneyOnEvent(ctx, enter(row)),
      () => moneyOnEvent(ctx, end(row))
    ];
    for (const step of steps) {
      step();
      all.push(...events.splice(0));
      for (let q = 0; q < m.n; q++) {
        const id = m.id[q];
        const p = fin.pools.findIndex((d) => d.id === id);
        const of = (kind: LedgerEvent['kind'], instr?: string) =>
          all
            .filter((e) => e.pool === id && e.kind === kind)
            .filter((e) => instr === undefined || instrOf.get(e.programme!) === instr)
            .reduce((a, e) => a + e.dollars, 0);
        expect(m.received[q]).toBe(of('in'));
        expect(Math.min(m.committed[q], m.outLoan[q])).toBeGreaterThanOrEqual(0);
        expect(of('commit')).toBe(of('release') + of('spend') + m.committed[q]);
        expect(of('spend', 'loan')).toBe(m.outLoan[q] + of('repay') + of('loss', 'loan'));
        const free =
          fin.pools[p].leverage * m.received[q] -
          m.committed[q] -
          m.spentGrant[q] -
          m.outLoan[q] -
          m.lostLoan[q] -
          m.lostGuarantee[q];
        expect(availableOf(ctx, p)).toBe(free);
        expect(availableOf(ctx, p)).toBeGreaterThanOrEqual(0);
      }
    }
    expect(all.filter((e) => e.kind === 'repay')).toHaveLength(1);
  });
});

describe('a world cloned after bookings', () => {
  it('behaves identically', () => {
    const a = fourBooked();
    const w2 = structuredClone(a.world);
    const s2 = sink();
    const ctx2 = ctxOf(w2, a.frame, s2.out);
    for (const [c, r] of [
      [a.ctx, a.row],
      [ctx2, a.row]
    ] as const) {
      releaseCity(c, r, DAY, 100_000);
      moneyOnEvent(c, enter(r));
      moneyOnEvent(c, end(r));
    }
    expect(w2).toEqual(a.world);
    expect(s2.events).toEqual(a.events);
    expect(a.events.length).toBeGreaterThan(0);
  });
});

/** Three recorded projects: copies of the hand statics' first with `affordable`. */
const REC_BASE: AffordableInFlight = {
  origin: 'call',
  cityBacked: true,
  cityCommitted: 0,
  cityPaid: 0,
  awarded: [],
  bondAward: null,
  lost: 0,
  site: null
};
const RECORDED: Statics = {
  ...statics,
  projects: [
    { ...REC_BASE, cityCommitted: 1_000_000, cityPaid: 200_000, awarded: ['st-ahsc'] },
    { ...REC_BASE, cityPaid: 300_000, awarded: ['st-ahsc', 'fed-credits'] },
    { ...REC_BASE, origin: 'own' as const, cityBacked: false }
  ].map((affordable) => ({ ...statics.projects[0], affordable }))
};

/** A recorded row by hand, of `src`, 40 homes at 8 stories. */
function recordedRow(
  world: World,
  src: number,
  backing: number,
  fin: number,
  held: number,
  paid: number
) {
  const p = world.projects;
  const row = addProject(p);
  p.origin[row] = ORIGIN_PIPELINE;
  p.src[row] = src;
  p.kind[row] = 1;
  p.units[row] = 40;
  p.stories[row] = 8;
  p.btype[row] = NO_BTYPE;
  p.backing[row] = backing;
  p.fin[row] = fin;
  p.held[row] = held;
  p.paid[row] = paid;
  return row;
}

/** A world with R1, R2 and R3 and the hand frame, after `initPools` with `out`. */
function recorded(
  out: StepSink,
  over: Parameters<typeof handFinance>[0] | null = {},
  s: Statics = RECORDED
) {
  const world = emptyWorld(0);
  const r1 = recordedRow(world, 0, BACKING_CITY, FIN_COMMITTED, 1_000_000, 200_000);
  const r2 = recordedRow(world, 1, BACKING_CITY, FIN_BUILDING, 0, 300_000);
  const r3 = recordedRow(world, 2, BACKING_OWN, FIN_SEEKING, 0, 0);
  const frame = frameWith(over === null ? null : handFinance(over));
  initPools(world, s, frame, out);
  return { world, frame, r1, r2, r3, m: moneyOf(world) };
}

describe('initPools with recorded rows', () => {
  const at0 = (pool: string, programme: string, dollars: number): LedgerEvent => ({
    day: statics.asOf,
    pool,
    programme,
    kind: 'commit',
    dollars
  });
  it('splits a recorded commitment across the City tier and leaves pools below 0', () => {
    const s = sink();
    const { world, frame, r1, r2, m } = recorded(s.out);
    const ctx = ctxOf(world, frame, s.out);
    expect(Array.from(m.committed.subarray(0, m.n))).toEqual([428_571, 428_572, 0, 142_857]);
    expect(availableOf(ctx, 0)).toBe(-428_571);
    expect(cityPot(ctx)).toBe(0);
    const p = world.projects;
    expect(p.held[r1]).toBe(1_000_000);
    expect([m.gapDollars, m.gapHomes]).toEqual([0, 0]);
    expect(p.granted[r1]).toBe(8_092_200);
    expect(p.granted[r2]).toBe(300_000);
    expect(s.events).toEqual([
      at0('c-bond', 'c-bond-grant', 428_571),
      at0('st-ahsc', 'st-ahsc-grant', 6_892_200),
      at0('c-gr', 'c-gr-grant-a', 142_857),
      at0('c-gr', 'c-gr-grant-b', 285_715),
      at0('c-tax', 'c-tax-grant', 142_857)
    ]);
  });
  it('a recorded State award is booked from the start and heldOf lists it', () => {
    const s = sink();
    const { world, frame, r1, m } = recorded(s.out);
    const k = Array.from({ length: m.mN }, (_, i) => i).filter(
      (i) => m.mRow[i] === r1 && m.mProg[i] === 'st-ahsc-grant'
    );
    expect(k).toHaveLength(1);
    expect([m.mPool[k[0]], m.mInstr[k[0]], m.mGrant[k[0]]]).toEqual(['st-ahsc', 0, 6_892_200]);
    expect(heldOf(ctxOf(world, frame, s.out), r1)).toEqual([0, 1, 2, 3, 7]);
    expect(s.events.find((e) => e.programme === 'st-ahsc-grant')?.day).toBe(statics.asOf);
  });
  it('a recorded row in construction has programmes and no booking', () => {
    const s = sink();
    const { world, frame, r2, m } = recorded(s.out);
    expect(Array.from(m.mRow.subarray(0, m.mN))).not.toContain(r2);
    expect(heldOf(ctxOf(world, frame, s.out), r2)).toEqual([]);
    expect(world.projects.programmes[r2]).toBe(
      'c-bond-grant,st-ahsc-grant,c-gr-grant-a,c-gr-grant-b,fed-credits-grant,c-tax-grant'
    );
  });
  it("a sponsor's own row with nothing recorded gets nothing", () => {
    const { world, r3, m } = recorded(sink().out);
    expect(Array.from(m.mRow.subarray(0, m.mN))).not.toContain(r3);
    expect(world.projects.programmes[r3]).toBe('');
    expect(world.projects.granted[r3]).toBe(0);
  });
  it('writes no events to a sink with no ledger, and moves the same counters', () => {
    const a = recorded(sink().out);
    const b = recorded(NOWHERE);
    expect(b.m).toEqual(a.m);
    expect(b.world).toEqual(a.world);
  });
  it('commits nothing more until arrivals bring a pool above 0', () => {
    const s = sink();
    const first = recorded(s.out, { arrivals: [{ pool: 0, day: DAY, dollars: 400_000 }] });
    const ctx = ctxOf(first.world, first.frame, s.out);
    arrive(ctx);
    expect(cityPot(ctx)).toBe(0);
    const row = affordableRow(first.world, 10, 4);
    expect(() => commitCity(ctx, row, DAY, 1)).toThrow(/commitCity/);
    const more = frameWith(handFinance({ arrivals: [{ pool: 0, day: DAY, dollars: 100_000 }] }));
    const ctx2 = ctxOf(first.world, more, s.out);
    arrive(ctx2);
    expect(cityPot(ctx2)).toBe(71_429);
  });
  it("adds a recorded row's paid to granted when the frame has no finance", () => {
    const { world, r1, r2, r3, m } = recorded(NOWHERE, null);
    const p = world.projects;
    expect([p.granted[r1], p.granted[r2], p.granted[r3]]).toEqual([200_000, 300_000, 0]);
    expect([m.n, m.mN]).toEqual([0, 0]);
    expect([p.programmes[r1], p.programmes[r2]]).toEqual(['', '']);
  });
  it('lists a City pool offering only loans in a row in construction', () => {
    const loanOnly = PROGRAMMES.map((g) =>
      g.id === 'c-tax-grant'
        ? prog('c-tax-loan', 'c-tax', {
            kind: 'loan',
            costShare: 0.1,
            rate: 0.03,
            requiredReturn: null
          })
        : g
    );
    const { world, r2 } = recorded(sink().out, { programmes: loanOnly });
    expect(world.projects.programmes[r2]).toBe(
      'c-bond-grant,st-ahsc-grant,c-gr-grant-a,c-gr-grant-b,fed-credits-grant,c-tax-loan'
    );
  });
  /** RECORDED with R1's `awarded` set to `pools`. */
  const awarding = (pools: string[]): Statics => ({
    ...RECORDED,
    projects: RECORDED.projects.map((ip, i) =>
      i === 0 ? { ...ip, affordable: { ...ip.affordable!, awarded: pools } } : ip
    )
  });
  it.each([
    ['another balance pool', 'bank', /initPools: row 0's award names pool bank, a balance pool/],
    ['a City-tier pool', 'c-bond', /initPools: row 0's award names pool c-bond, a balance pool/],
    [
      'a pool the frame lacks',
      'nowhere',
      /initPools: row 0's award names pool nowhere, which the frame lacks/
    ]
  ])('throws on a recorded award to %s, naming the row and the pool', (_, id, message) => {
    expect(() => recorded(sink().out, {}, awarding(['st-ahsc', id]))).toThrow(message);
  });
  it('books a recorded award with its pool switched off', () => {
    const offered = new Uint8Array(PROGRAMMES.length).fill(1);
    offered[1] = 0;
    const { r1, m } = recorded(sink().out, { offered });
    const k = Array.from({ length: m.mN }, (_, i) => i).filter(
      (i) => m.mRow[i] === r1 && m.mProg[i] === 'st-ahsc-grant'
    );
    expect(k.map((i) => [m.mPool[i], m.mGrant[i]])).toEqual([['st-ahsc', 6_892_200]]);
  });
  it('makes no second booking over the City split', () => {
    const { r1, m } = recorded(sink().out);
    const rows = Array.from({ length: m.mN }, (_, i) => i).filter((i) => m.mRow[i] === r1);
    expect(rows.map((i) => [m.mProg[i], m.mGrant[i]])).toEqual([
      ['c-bond-grant', 428_571],
      ['c-gr-grant-a', 142_857],
      ['c-gr-grant-b', 285_715],
      ['c-tax-grant', 142_857],
      ['st-ahsc-grant', 6_892_200]
    ]);
    expect(Array.from(m.committed.subarray(0, m.n))).toEqual([428_571, 428_572, 0, 142_857]);
  });
  /** The hand programmes on offer but those of every City pool (0, 2, 3, 7): each City pool off. */
  const cityOff = () => {
    const offered = new Uint8Array(PROGRAMMES.length).fill(1);
    for (const g of [0, 2, 3, 7]) offered[g] = 0;
    return { offered };
  };
  it('books a recorded commitment by shares with every City pool switched off', () => {
    const s = sink();
    const { world, r1, m } = recorded(s.out, cityOff());
    expect(Array.from(m.committed.subarray(0, m.n))).toEqual([428_571, 428_572, 0, 142_857]);
    const city = Array.from({ length: m.mN }, (_, i) => i)
      .filter((i) => m.mRow[i] === r1 && m.mPool[i] !== 'st-ahsc')
      .map((i) => [m.mProg[i], m.mGrant[i]]);
    expect(city).toEqual([
      ['c-bond-grant', 428_571],
      ['c-gr-grant-a', 142_857],
      ['c-gr-grant-b', 285_715],
      ['c-tax-grant', 142_857]
    ]);
    expect(world.projects.held[r1]).toBe(1_000_000);
  });
  it.each([
    ['held', 1_000_000.5, 200_000],
    ['paid', 1_000_000, 200_000.25]
  ])('throws on a fractional loaded %s, naming the row', (name, held, paid) => {
    const world = emptyWorld(0);
    recordedRow(world, 0, BACKING_CITY, FIN_COMMITTED, held, paid);
    const frame = frameWith(handFinance());
    expect(() => initPools(world, RECORDED, frame, NOWHERE)).toThrow(
      new RegExp(`initPools: row 0's ${name} .* is not a whole number of dollars`)
    );
  });
  /** The hand programmes with those of `ids` starting the day after the dataset date. */
  const later = (ids: string[]) => ({
    programmes: PROGRAMMES.map((g) => (ids.includes(g.id) ? { ...g, from: statics.asOf + 1 } : g))
  });
  it('a City programme that starts after the dataset date gets none of a recorded commitment', () => {
    const { r1, m } = recorded(sink().out, later(['c-tax-grant']));
    const city = Array.from({ length: m.mN }, (_, i) => i)
      .filter((i) => m.mRow[i] === r1 && m.mPool[i] !== 'st-ahsc')
      .map((i) => [m.mProg[i], m.mGrant[i]]);
    expect(city).toEqual([
      ['c-bond-grant', 500_000],
      ['c-gr-grant-a', 166_667],
      ['c-gr-grant-b', 333_333]
    ]);
    expect(Array.from(m.committed.subarray(0, m.n))).toEqual([500_000, 500_000, 0, 0]);
  });
  it('throws naming the row when no City grant programme is in force on the dataset date', () => {
    const over = later(['c-bond-grant', 'c-gr-grant-a', 'c-gr-grant-b', 'c-tax-grant']);
    expect(() => recorded(sink().out, over)).toThrow(/initPools: row 0 holds 1000000 of City/);
  });
  it('throws naming the row when the frame has no City grant programme', () => {
    const keep = PROGRAMMES.filter((_, g) => ![0, 2, 3, 7].includes(g));
    const over = { programmes: keep, offered: new Uint8Array(keep.length).fill(1) };
    expect(() => recorded(sink().out, over)).toThrow(/initPools: row 0 holds 1000000 of City/);
  });
  it('releaseCity lowers a recorded commitment booked with every City pool switched off', () => {
    const s = sink();
    const { world, frame, r1, m } = recorded(s.out, cityOff());
    s.events.length = 0;
    const p = world.projects;
    const granted = p.granted[r1];
    releaseCity(ctxOf(world, frame, s.out), r1, DAY, 100_000);
    expect(p.held[r1]).toBe(900_000);
    expect(p.granted[r1]).toBe(granted - 100_000);
    const committed = Array.from(m.committed.subarray(0, m.n));
    expect(committed.reduce((a, b) => a + b, 0)).toBe(900_000);
    expect(s.events.map((e) => e.kind)).toEqual(['release', 'release', 'release', 'release']);
    expect(s.events.reduce((a, e) => a + e.dollars, 0)).toBe(100_000);
  });
});

describe('releaseCity on a row loaded committed', () => {
  it('lowers held, the bookings and the pools and leaves gapDollars at 0', () => {
    const s = sink();
    const { world, frame, r1, m } = recorded(s.out);
    const p = world.projects;
    p.committedOn[r1] = statics.asOf;
    const ctx = ctxOf(world, frame, s.out);
    const city = () => bookings(m).reduce((a, b) => a + Number(b[4]), 0);
    const bookedBefore = city();
    expect([m.gapDollars, m.gapHomes]).toEqual([0, 0]);
    releaseCity(ctx, r1, DAY, 400_000);
    expect(p.held[r1]).toBe(600_000);
    expect(counters(m).reduce((a, b) => a + b, 0)).toBe(600_000);
    expect(bookedBefore - city()).toBe(400_000);
    expect([m.gapDollars, m.gapHomes]).toEqual([0, 0]);
    releaseCity(ctx, r1, DAY, 600_000);
    expect(p.held[r1]).toBe(0);
    expect(counters(m).reduce((a, b) => a + b, 0)).toBe(0);
    expect([m.gapDollars, m.gapHomes]).toEqual([0, 0]);
  });
});

describe('a recorded award priced as in the run (money-core-11)', () => {
  /** The booking `m` holds of `row` and programme `id`, its grant, or undefined. */
  const grantOf = (m: MoneyPools, row: number, id: string) => {
    for (let k = 0; k < m.mN; k++) if (m.mRow[k] === row && m.mProg[k] === id) return m.mGrant[k];
    return undefined;
  };
  it('prices a State award on a row with no bond award with the closing programmes in the set', () => {
    // Federal 0.9 of the uncovered cost leaves 0.1 for the State grant of 0.2: the closing
    // programme scales it, which the hand shares (0.5 and 0.2, under 1) never show.
    const richFed = {
      programmes: PROGRAMMES.map((g) =>
        g.id === 'fed-credits-grant'
          ? { ...g, instrument: { kind: 'grant' as const, share: 0.9 } }
          : g
      )
    };
    const s = sink();
    const { world, frame, r1, m } = recorded(s.out, richFed);
    const ctx = ctxOf(world, frame, s.out);
    expect(closingOf(frame.finance!)).toEqual([6]);
    const partOf = (set: number[]) => priceRow(ctx, r1, set).parts.find((q) => q.programme === 1)!;
    const withClosing = partOf([0, 1, 2, 3, 6, 7]);
    expect(withClosing.granted).toBe(3_446_100);
    expect(partOf([0, 1, 2, 3, 7]).granted).toBe(6_892_200);
    expect(grantOf(m, r1, 'st-ahsc-grant')).toBe(withClosing.granted);
    expect(grantOf(m, r1, 'fed-credits-grant')).toBeUndefined();
    expect(s.events.filter((e) => e.programme === 'st-ahsc-grant')).toEqual([
      {
        day: statics.asOf,
        pool: 'st-ahsc',
        programme: 'st-ahsc-grant',
        kind: 'commit',
        dollars: 3_446_100
      }
    ]);
    expect(world.projects.granted[r1]).toBe(1_000_000 + 3_446_100 + 200_000);
  });
  it('a programme whose to is the dataset date is in force; one from the day after is not', () => {
    const ending = (ids: string[], to: number) => ({
      programmes: PROGRAMMES.map((g) => (ids.includes(g.id) ? { ...g, to } : g))
    });
    const s = sink();
    const { r1, m } = recorded(s.out, ending(['c-tax-grant', 'st-ahsc-grant'], statics.asOf));
    expect(grantOf(m, r1, 'c-tax-grant')).toBe(142_857);
    expect(grantOf(m, r1, 'st-ahsc-grant')).toBe(6_892_200);
    expect(Array.from(m.committed.subarray(0, m.n))).toEqual([428_571, 428_572, 0, 142_857]);
    const ended = recorded(sink().out, ending(['c-tax-grant'], statics.asOf - 1));
    expect(grantOf(ended.m, ended.r1, 'c-tax-grant')).toBeUndefined();
    const later = recorded(sink().out, {
      programmes: PROGRAMMES.map((g) =>
        g.id === 'st-ahsc-grant' ? { ...g, from: statics.asOf + 1 } : g
      )
    });
    expect(grantOf(later.m, later.r1, 'st-ahsc-grant')).toBeUndefined();
  });
  it('leaves a market-reach programme out of the City split and an awarded pool', () => {
    const withMarket = [
      ...PROGRAMMES,
      prog('st-ahsc-market', 'st-ahsc', { kind: 'grant', share: 0.3 }, 'market')
    ];
    const s = sink();
    const { world, r1, r2, m } = recorded(s.out, {
      programmes: withMarket,
      offered: new Uint8Array(withMarket.length).fill(1)
    });
    expect(grantOf(m, r1, 'c-bond-market')).toBeUndefined();
    expect(grantOf(m, r1, 'st-ahsc-market')).toBeUndefined();
    expect(grantOf(m, r1, 'c-bond-grant')).toBe(428_571);
    expect(grantOf(m, r1, 'st-ahsc-grant')).toBe(6_892_200);
    expect(s.events.map((e) => e.programme)).not.toContain('st-ahsc-market');
    expect(s.events.map((e) => e.programme)).not.toContain('c-bond-market');
    const p = world.projects;
    expect(p.programmes[r1].split(',')).not.toContain('st-ahsc-market');
    expect(p.programmes[r2]).toBe(
      'c-bond-grant,st-ahsc-grant,c-gr-grant-a,c-gr-grant-b,fed-credits-grant,c-tax-grant'
    );
  });
  it('a row in construction gets no booking and no ledger event; its paid goes to granted', () => {
    const world = emptyWorld(0);
    const r2 = recordedRow(world, 1, BACKING_CITY, FIN_BUILDING, 0, 300_000);
    const s = sink();
    initPools(world, RECORDED, frameWith(handFinance()), s.out);
    const m = moneyOf(world);
    expect(m.mN).toBe(0);
    expect(s.events).toEqual([]);
    expect(Array.from(m.committed.subarray(0, m.n))).toEqual([0, 0, 0, 0]);
    expect(world.projects.granted[r2]).toBe(300_000);
    expect(world.projects.programmes[r2]).toBe(
      'c-bond-grant,st-ahsc-grant,c-gr-grant-a,c-gr-grant-b,fed-credits-grant,c-tax-grant'
    );
  });
});
