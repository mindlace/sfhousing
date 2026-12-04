// `cardFundingOf` (S1): a row's funding on the card's day, read from its dated columns and
// `World.steps`, never from `fin`, `lost` or `programmes`. Hand rows on an empty world, then whole
// runs on the mini money world. Every number is a test value (tier 4).
import { describe, expect, it } from 'vitest';
import { STAGE_ORDER } from '$lib/timelapse/types';
import { addProject, emptyWorld, pushStep } from '../columns';
import { MINI_PROJECTS } from '../fixtures/mini-projects';
import { miniAffordable } from '../fixtures/money-mini';
import { statics as st } from '../money/test/hand';
import { applicant, RDAY } from '../money/test/rounds';
import { moneyCtx, moneyTimeline } from '../money/test/system';
import type { CompileCtx } from '../policy/compile';
import { miniDoc } from '../policy/test/fixtures';
import { snapshotRun, type Seen } from '../test/steps';
import {
  BACKING_OWN,
  FIN_NONE,
  NO_DAY,
  ORIGIN_PIPELINE,
  STEP_AWARD,
  STEP_COMMITTED,
  STEP_LOADED,
  STEP_ROUND,
  type World,
  type WorldEvent
} from '../types';
import { cardFundingOf } from './card-funding';

const MINI_AFFORDABLE = miniAffordable();
const STAGES = STAGE_ORDER.length;
const CONSTRUCTION = STAGE_ORDER.indexOf('construction');
const START = RDAY - 400;
const DAY = RDAY + 30;
const ASOF = st.asOf;

/** An applicant (`money/test/rounds.ts`) that started on `START`. */
function handRow(w: World, o: Parameters<typeof applicant>[1] = {}): number {
  const row = applicant(w, o);
  w.projects.entered[row * STAGES] = START;
  return row;
}

describe('cardFundingOf on hand rows', () => {
  it('each of the six standings from a row made by hand', () => {
    const w = emptyWorld(0);
    const p = w.projects;
    const site = handRow(w, { ready: NO_DAY });
    const ready = handRow(w);
    const committed = handRow(w, { committedOn: RDAY - 10 });
    const applied = handRow(w, { committedOn: RDAY - 200 });
    pushStep(w.steps, applied, RDAY, STEP_ROUND, 'fed', false, '', 1);
    const awarded = handRow(w, { committedOn: RDAY - 200 });
    p.awarded[awarded] = RDAY;
    pushStep(w.steps, awarded, RDAY, STEP_ROUND, 'fed', true, 'fed-grant', 0);
    pushStep(w.steps, awarded, RDAY, STEP_AWARD, '', false, 'fed-grant', 0);
    // In construction on RDAY with no award by then, whatever rounds it lost.
    const building = handRow(w, { committedOn: RDAY - 200 });
    p.entered[building * STAGES + CONSTRUCTION] = RDAY;
    pushStep(w.steps, building, RDAY - 100, STEP_LOADED, '', false, '', 2);
    // The latest-state columns are never read: these say otherwise.
    for (const r of [site, ready, committed]) p.lost[r] = 9;
    p.programmes[ready] = 'stale';
    expect(cardFundingOf(w, st, site, DAY)!.standing).toBe('site');
    expect(cardFundingOf(w, st, ready, DAY)!.standing).toBe('ready');
    expect(cardFundingOf(w, st, committed, DAY)!.standing).toBe('committed');
    expect(cardFundingOf(w, st, applied, DAY)!.standing).toBe('applied');
    expect(cardFundingOf(w, st, awarded, DAY)!.standing).toBe('awarded');
    expect(cardFundingOf(w, st, building, DAY)!.standing).toBe('building');
    expect(cardFundingOf(w, st, building, RDAY - 1)!.standing).toBe('applied');
    expect(cardFundingOf(w, st, ready, DAY)).toEqual({
      programmes: [],
      backing: 'city',
      standing: 'ready',
      lost: 0,
      steps: [
        { day: START, what: 'site' },
        { day: RDAY - 90, what: 'ready' }
      ]
    });
    expect(cardFundingOf(w, st, committed, DAY)!.steps.map((s) => s.what)).toEqual([
      'site',
      'ready'
    ]);
    expect(cardFundingOf(w, st, applied, DAY)).toMatchObject({ lost: 1, programmes: [] });
    expect(cardFundingOf(w, st, awarded, DAY)).toMatchObject({ programmes: ['fed-grant'] });
  });

  it("a sponsor's own row is backed by its own", () => {
    const w = emptyWorld(0);
    const row = handRow(w, { backing: BACKING_OWN });
    expect(cardFundingOf(w, st, row, DAY)!.backing).toBe('own');
  });

  it('a State housing round won leaves the standing as it was', () => {
    const w = emptyWorld(0);
    const row = handRow(w);
    pushStep(w.steps, row, RDAY, STEP_ROUND, 'state-ahsc', true, 'state-ahsc-grant', 0);
    const card = cardFundingOf(w, st, row, DAY)!;
    expect(card).toMatchObject({ standing: 'ready', lost: 0, programmes: ['state-ahsc-grant'] });
    expect(card.steps.at(-1)).toEqual({ day: RDAY, what: 'round', pool: 'state-ahsc', won: true });
  });

  it('reads the last entry written on or before the day, whatever the days of earlier ones', () => {
    // One month: the State round is held first, on a later day than the bond round after it.
    const w = emptyWorld(0);
    const row = handRow(w);
    pushStep(w.steps, row, RDAY + 10, STEP_ROUND, 'state-ahsc', true, 'state-ahsc-grant', 0);
    pushStep(w.steps, row, RDAY, STEP_ROUND, 'fed', false, 'state-ahsc-grant', 1);
    const card = cardFundingOf(w, st, row, RDAY + 20)!;
    expect(card).toMatchObject({ standing: 'applied', lost: 1, programmes: ['state-ahsc-grant'] });
    expect(card.steps.slice(-2).map((s) => s.day)).toEqual([RDAY, RDAY + 10]);
  });

  it('a round and an award on one day are listed in that order', () => {
    const w = emptyWorld(0);
    const row = handRow(w);
    w.projects.awarded[row] = RDAY;
    pushStep(w.steps, row, RDAY, STEP_ROUND, 'fed', true, 'fed-grant', 0);
    pushStep(w.steps, row, RDAY, STEP_AWARD, '', false, 'fed-grant', 0);
    const card = cardFundingOf(w, st, row, DAY)!;
    expect(card.steps.slice(-2).map((s) => s.what)).toEqual(['round', 'award']);
  });

  it('a card dated before the award lists no award', () => {
    const w = emptyWorld(0);
    const row = handRow(w);
    w.projects.awarded[row] = RDAY;
    pushStep(w.steps, row, RDAY, STEP_ROUND, 'fed', true, 'fed-grant', 0);
    pushStep(w.steps, row, RDAY, STEP_AWARD, '', false, 'fed-grant', 0);
    const card = cardFundingOf(w, st, row, RDAY - 1)!;
    expect(card.standing).toBe('ready');
    expect(card.steps.map((s) => s.what)).toEqual(['site', 'ready']);
  });

  it('a recorded award before the dataset date is listed on its day, with no entry', () => {
    const w = emptyWorld(0);
    const row = handRow(w, { ready: ASOF });
    const award = ASOF - 30;
    w.projects.awarded[row] = award;
    pushStep(w.steps, row, ASOF, STEP_LOADED, '', false, 'fed-grant', 1);
    const card = cardFundingOf(w, st, row, ASOF)!;
    expect(card).toMatchObject({ standing: 'awarded', lost: 1, programmes: ['fed-grant'] });
    expect(card.steps).toEqual([
      { day: START, what: 'site' },
      { day: award, what: 'award' },
      { day: ASOF, what: 'ready' }
    ]);
  });

  it("a market row's funding is null", () => {
    const w = emptyWorld(0);
    const market = addProject(w.projects);
    expect(w.projects.fin[market]).toBe(FIN_NONE);
    w.projects.entered[market * STAGES] = START;
    expect(cardFundingOf(w, st, market, DAY)).toBeNull();
  });
});

// The mini money world.
type Ev = Extract<WorldEvent, { kind: 'start' | 'ready' | 'round' | 'committed' | 'award' }>;
const CARD_KINDS = new Set(['start', 'ready', 'round', 'committed', 'award']);
const isCardEvent = (e: WorldEvent): e is Ev => CARD_KINDS.has(e.kind);

function recordedCtx(lost: number): CompileCtx {
  return moneyCtx({
    projects: { [MINI_PROJECTS.permitFiled]: { affordable: { ...miniAffordable()[0], lost } } }
  });
}

function recordedRow(run: ReturnType<typeof snapshotRun>): number {
  const p = run.world.projects;
  for (let r = 0; r < p.n; r++) {
    const id = run.statics.projects[p.src[r]]?.id;
    if (p.origin[r] === ORIGIN_PIPELINE && id === MINI_PROJECTS.permitFiled) return r;
  }
  throw new Error('no recorded row');
}

function eventsOf(seen: Seen[], row: number): Ev[] {
  const out: Ev[] = [];
  for (const s of seen) if (s.e.row === row && isCardEvent(s.e)) out.push(s.e);
  return out;
}

describe('cardFundingOf on the mini money world', () => {
  const CLOSING = new Set(
    moneyCtx()
      .input.finance!.rounds!.programmes.filter((p) => p.closes)
      .map((p) => p.pool)
  );

  it('a recorded row loaded in construction with no award is building, with two rounds lost before the dataset date as with none, and one loaded in construction with an award is awarded', () => {
    const id = MINI_PROJECTS.permitIssued;
    const standingOf = (affordable: (typeof MINI_AFFORDABLE)[number]) => {
      const ctx = moneyCtx({ projects: { [id]: { stage: 'construction', affordable } } });
      const run = snapshotRun(ctx, moneyTimeline(miniDoc(), ctx), 1, 0);
      const p = run.world.projects;
      let row = -1;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] === ORIGIN_PIPELINE && run.statics.projects[p.src[r]].id === id) row = r;
      }
      // The precondition: the row is loaded affordable and in construction by the dataset date.
      expect(row).toBeGreaterThanOrEqual(0);
      expect(p.fin[row]).not.toBe(FIN_NONE);
      expect(p.entered[row * STAGES + CONSTRUCTION]).toBeLessThanOrEqual(run.statics.asOf);
      return cardFundingOf(run.world, run.statics, row, run.statics.asOf)!;
    };
    const none = { ...MINI_AFFORDABLE[0], cityCommitted: 0 };
    expect(standingOf(none)).toMatchObject({ standing: 'building', lost: 0 });
    expect(standingOf({ ...none, lost: 2 })).toMatchObject({ standing: 'building', lost: 2 });
    const award = { ...MINI_AFFORDABLE[1], cityCommitted: 0 };
    expect(standingOf(award).standing).toBe('awarded');
  });

  it('a recorded row loaded committed is committed with no committed step', () => {
    const ctx = recordedCtx(0);
    const run = snapshotRun(ctx, moneyTimeline(miniDoc(), ctx), 1, 0);
    const row = recordedRow(run);
    const card = cardFundingOf(run.world, run.statics, row, run.statics.asOf)!;
    expect(card).toMatchObject({ standing: 'committed', lost: 0, backing: 'city' });
    expect(card.steps.some((s) => s.what === 'committed')).toBe(false);
  });

  it('a recorded row loaded with two rounds lost is applied with lost 2 and no round step, and 3 after it loses one in the run', () => {
    const ctx = recordedCtx(2);
    const tl = moneyTimeline(miniDoc(), ctx);
    let found = 0;
    for (let seed = 1; seed <= 20 && found === 0; seed++) {
      const run = snapshotRun(ctx, tl, seed, ctx.windowMonths);
      const row = recordedRow(run);
      const before = cardFundingOf(run.world, run.statics, row, run.statics.asOf)!;
      expect(before).toMatchObject({ standing: 'applied', lost: 2 });
      expect(before.steps.some((s) => s.what === 'round')).toBe(false);
      const loss = eventsOf(run.seen, row).find(
        (e) => e.kind === 'round' && !e.won && CLOSING.has(e.pool)
      );
      if (!loss) continue;
      const after = cardFundingOf(run.world, run.statics, row, loss.day)!;
      expect(after.lost).toBe(3);
      found++;
    }
    // The precondition: some seed loses a bond round in the run.
    expect(found).toBe(1);
  });

  it('each step in order', () => {
    const ctx = moneyCtx();
    const tl = moneyTimeline(miniDoc(), ctx);
    let rows = 0;
    let applied = 0;
    for (const seed of [1, 2, 3]) {
      const run = snapshotRun(ctx, tl, seed, ctx.windowMonths);
      const p = run.world.projects;
      const started = run.seen.filter((s) => s.month > 0 && s.e.kind === 'start');
      for (const { e } of started) {
        if (p.fin[e.row] === FIN_NONE) continue;
        const events = eventsOf(run.seen, e.row);
        const last = Math.max(...run.seen.filter((s) => s.e.row === e.row).map((s) => s.e.day));
        const card = cardFundingOf(run.world, run.statics, e.row, last + 1)!;
        const want = events.map((x) => ({
          day: x.day,
          what: x.kind === 'start' ? 'site' : x.kind,
          ...(x.kind === 'round' ? { pool: x.pool, won: x.won } : {})
        }));
        expect(card.steps).toEqual(want);
        rows++;
        if (events.some((x) => x.kind === 'round')) applied++;
      }
    }
    // The precondition: affordable rows started in the run, one at least applied to a round.
    expect(applied).toBeGreaterThan(0);
    expect(rows).toBeGreaterThanOrEqual(applied);
  });

  it('a card of an earlier day from a world stepped past it', () => {
    const ctx = moneyCtx();
    const tl = moneyTimeline(miniDoc(), ctx);
    let checked = 0;
    for (let seed = 1; seed <= 10 && checked === 0; seed++) {
      const run = snapshotRun(ctx, tl, seed, ctx.windowMonths);
      const p = run.world.projects;
      for (let row = 0; row < p.n && checked === 0; row++) {
        if (p.fin[row] === FIN_NONE) continue;
        const events = eventsOf(run.seen, row);
        const commit = events.find((e) => e.kind === 'committed');
        const award = events.find((e) => e.kind === 'award');
        const ready = events.find((e) => e.kind === 'ready');
        if (!commit || !award || !ready) continue;
        // Before the commitment and its first round (a City row wins its State money first).
        const first = events.find((e) => e.kind === 'round' || e.kind === 'committed')!;
        const early = first.day - 1;
        if (ready.day > early) continue;
        const losses = events.filter(
          (e) => e.kind === 'round' && !e.won && CLOSING.has(e.pool) && e.day < award.day
        );
        if (losses.length !== 1 || losses[0].day < commit.day) continue;
        // The row has since been committed, lost a round and been awarded: its columns say so.
        expect(p.committedOn[row]).toBe(commit.day);
        expect(p.lost[row]).toBeGreaterThanOrEqual(1);
        expect(p.awarded[row]).toBe(award.day);
        const beforeCommit = cardFundingOf(run.world, run.statics, row, early)!;
        expect(beforeCommit).toMatchObject({ standing: 'ready', lost: 0, programmes: [] });
        expect(beforeCommit.steps.map((s) => s.what)).toEqual(['site', 'ready']);
        const between = award.day - 1;
        let booked = '';
        for (const s of run.seen) {
          const money = s.e.kind === 'round' || s.e.kind === 'committed' || s.e.kind === 'award';
          if (money && s.e.row === row && s.e.day <= between) booked = s.programmes;
        }
        const bookedByThen = booked === '' ? [] : booked.split(',');
        const betweenLossAndAward = cardFundingOf(run.world, run.statics, row, between)!;
        expect(betweenLossAndAward).toMatchObject({
          standing: 'applied',
          lost: 1,
          programmes: bookedByThen
        });
        checked++;
      }
    }
    // The precondition: a row committed, then lost one bond round, then awarded.
    expect(checked).toBe(1);
  });
});

// Kept beside the cases above: a STEP_COMMITTED entry is the committed step.
describe('cardFundingOf: the committed step', () => {
  it('is listed at its entry', () => {
    const w = emptyWorld(0);
    const row = handRow(w, { committedOn: RDAY - 10 });
    pushStep(w.steps, row, RDAY - 10, STEP_COMMITTED, '', false, 'city-grant', 0);
    const card = cardFundingOf(w, st, row, DAY)!;
    expect(card.steps.at(-1)).toEqual({ day: RDAY - 10, what: 'committed' });
    expect(card).toMatchObject({ standing: 'committed', programmes: ['city-grant'] });
  });
});
