// The series files the money system's events: homes waiting for money (ruling money-results-3),
// the City's pipeline, funded homes at completion and the rounds by pool and month.
import { beforeAll, describe, expect, it } from 'vitest';
import { miniAffordable } from '$lib/sim/world/fixtures/money-mini';
import { MINI_PROJECTS } from '$lib/sim/world/fixtures/mini-projects';
import type { InFlightProject } from '$lib/timelapse/projects';
import type { AffordableModel } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import { emptyWorld, pushRev } from '../columns';
import { affordableRow, asOf, input, statics as handStatics } from '../money/test/hand';
import { cityModel, WIDE } from '../money/test/city';
import { moneyCtx, moneyTimeline } from '../money/test/system';
import { monthFirstDay } from '../months';
import { miniDoc } from '../policy/test/fixtures';
import { staticsOf } from '../statics';
import { BACKING_OWN, NO_DAY, ORIGIN_PIPELINE, type World, type WorldEvent } from '../types';
import { createWorldSeries, extrasOf } from './series';
import { horizonOf } from './statics';
import { feedFunded, testStatics, timelineStatics, type FeedMode } from './test/feed';
import type { ScoreStatics, WorldSeries } from './types';

/** The calendar month of `day` under `score`. */
function calOf(score: ScoreStatics, day: Day): number {
  let i = 0;
  while (i + 1 < score.months.length && score.months[i + 1] <= day) i++;
  return i;
}

describe('the series on a hand world', () => {
  const score = testStatics(input, 120);
  const c = (day: Day) => calOf(score, day);
  const dk = (k: number): Day => monthFirstDay(asOf, k) + 3;
  const [d2, d4, d6, d7, d8, d10] = [dk(2), dk(4), dk(6), dk(7), dk(8), dk(10)];

  /** A fed series: A (City-backed) and/or B (its own), stepped through month 12. */
  function fed(o: { a?: boolean; b?: boolean; closing?: Day; rounds?: WorldEvent[] } = {}) {
    const world: World = emptyWorld(0);
    const series = createWorldSeries(score);
    const add = (e: WorldEvent) => series.add(e, world, handStatics);
    const rowA = o.a === false ? -1 : affordableRow(world, 40, 8);
    const rowB = o.b === false ? -1 : affordableRow(world, 40, 8);
    if (rowA >= 0) pushRev(world.projects, rowA, d2, 40, 8);
    if (rowB >= 0) {
      world.projects.backing[rowB] = BACKING_OWN;
      pushRev(world.projects, rowB, d2, 40, 8);
    }
    for (const row of [rowA, rowB]) {
      if (row < 0) continue;
      add({ kind: 'start', row, day: d2 });
      add({ kind: 'enter', row, day: d2, stage: 'filed' });
      add({ kind: 'enter', row, day: d4, stage: 'entitled' });
      add({ kind: 'ready', row, day: d4 });
    }
    if (rowA >= 0) {
      world.projects.funded[rowA] = 1;
      world.projects.closing[rowA] = o.closing ?? d8;
      add({ kind: 'award', row: rowA, day: d6 });
      add({ kind: 'enter', row: rowA, day: d6, stage: 'permitFiled' });
      add({ kind: 'enter', row: rowA, day: d7, stage: 'permitIssued' });
      add({ kind: 'enter', row: rowA, day: d8, stage: 'construction' });
      add({ kind: 'end', row: rowA, day: d10, how: 'complete' });
    }
    for (const e of o.rounds ?? []) add({ ...e, row: rowA } as WorldEvent);
    for (let m = 1; m <= 12; m++) series.stepped(m);
    const last = series.finalThrough();
    return { world, series, x: extrasOf(series), last, add, rowA };
  }

  it('a City-backed row moves through pipeline and waiting at the right months', () => {
    const { world, x, last } = fed();
    // waiting: A and B from c(d4); A leaves at c(d6)
    expect(x.waiting(world, 0, last)[c(d4) - 1]).toBe(0);
    expect(x.waiting(world, 0, last)[c(d4)]).toBe(80);
    expect(x.waiting(world, 0, last)[c(d6)]).toBe(40);
    // pipeline: A only, from c(d2) until it enters construction
    expect(x.pipeline(0, last)[c(d2) - 1]).toBe(0);
    expect(x.pipeline(0, last)[c(d2)]).toBe(40);
    expect(x.pipeline(0, last)[c(d8) - 1]).toBe(40);
    expect(x.pipeline(0, last)[c(d8)]).toBe(0);
  });

  it("a sponsor's own row is in waiting and never in pipeline", () => {
    const { world, x, last } = fed({ a: false });
    expect(x.pipeline(0, last).every((v) => v === 0)).toBe(true);
    const waiting = x.waiting(world, 0, last);
    for (let i = 0; i <= last; i++) expect(waiting[i]).toBe(i < c(d4) ? 0 : 40);
  });

  it('funded homes count a funded row with a closing day at completion', () => {
    const { x, last } = fed();
    expect(x.homes(0, last)[c(d10) - 1].funded).toBe(0);
    expect(x.homes(0, last)[c(d10)].funded).toBe(40); // existing 0
  });

  it('a funded row whose closing is NO_DAY adds nothing at completion', () => {
    const { x, last } = fed({ closing: NO_DAY });
    expect(x.homes(0, last).every((h) => h.funded === 0)).toBe(true);
  });

  it('applications and awards count round events by pool and month', () => {
    const d3 = dk(3);
    const d5 = dk(5);
    const round = (day: Day, pool: string, won: boolean) =>
      ({ kind: 'round', row: 0, day, pool, won }) as WorldEvent;
    const { x, last } = fed({
      b: false,
      rounds: [
        round(d3, 'federal-tax-credits', false),
        round(d3, 'federal-tax-credits', true),
        round(d5, 'state-ahsc', false)
      ]
    });
    const r = x.rounds(0, last);
    expect(Object.keys(r).sort()).toEqual(['federal-tax-credits', 'state-ahsc']);
    expect(r['federal-tax-credits'].applications[c(d3)]).toBe(2);
    expect(r['federal-tax-credits'].awards[c(d3)]).toBe(1);
    expect(r['federal-tax-credits'].applications[c(d3) + 1]).toBe(0);
    expect(r['state-ahsc'].applications[c(d5)]).toBe(1);
    expect(r['state-ahsc'].awards[c(d5)]).toBe(0);
    expect(r['federal-tax-credits'].applications).toHaveLength(last + 1);
  });

  it('a round dated in a final month throws', () => {
    const { add, rowA, series } = fed();
    const final = series.finalThrough();
    // A day in the final calendar month of model month 11.
    const day = monthFirstDay(asOf, 11);
    expect(calOf(score, day)).toBeLessThanOrEqual(final);
    expect(() =>
      add({ kind: 'round', row: rowA, day, pool: 'federal-tax-credits', won: true })
    ).toThrow(/files into month/);
  });

  it('a round after the horizon files nothing', () => {
    const { add, rowA, x, series } = fed({ b: false });
    const before = JSON.stringify(x.rounds(0, series.finalThrough()));
    add({ kind: 'round', row: rowA, day: horizonOf(score) + 1, pool: 'late', won: true });
    expect(JSON.stringify(x.rounds(0, series.finalThrough()))).toBe(before);
  });
});

type Projects = Record<string, Partial<InFlightProject>>;

/** An affordable model under which no affordable row starts in the run: no call fits, no own. */
const ONLY_RECORDED: AffordableModel = cityModel({
  call: {
    minHomes: 1_000_000,
    maxHomes: 1_000_000,
    provenance: structuredClone(WIDE.call.provenance)
  },
  own: { ...WIDE.own, perYear: 0 }
});

/** The mini money world on `projects`, its statics and score statics through its window. */
function miniMoney(projects: Projects = {}, model?: AffordableModel) {
  const ctx = moneyCtx({ projects, model });
  const timeline = moneyTimeline(miniDoc(), ctx);
  const months = ctx.windowMonths;
  return {
    ctx,
    timeline,
    months,
    statics: staticsOf(ctx.input),
    score: timelineStatics(ctx.input, timeline, months)
  };
}
type Mini = ReturnType<typeof miniMoney>;

interface Fed {
  series: WorldSeries;
  world: World;
  events: { e: WorldEvent; month: number }[];
}

function feedMini(m: Mini, seed: number, mode: FeedMode = 'live'): Fed {
  const series = createWorldSeries(m.score);
  const events: Fed['events'] = [];
  const got = feedFunded(
    m.statics,
    m.timeline,
    seed,
    m.months,
    series,
    (e, _w, month) => events.push({ e, month }),
    mode
  );
  return { series, world: got.world, events };
}

/** The row of recorded project `id`. */
function recordedRow(m: Mini, w: World, id: string): number {
  const p = w.projects;
  for (let r = 0; r < p.n; r++) {
    if (p.origin[r] === ORIGIN_PIPELINE && m.statics.projects[p.src[r]].id === id) return r;
  }
  throw new Error(`no row for ${id}`);
}

describe('the series on the mini money world', () => {
  it('a recorded row waiting at the dataset date is in both from month 0', () => {
    const m = miniMoney({
      [MINI_PROJECTS.permitFiled]: { affordable: { ...miniAffordable()[0] } }
    });
    const r = feedMini(m, 1);
    const row = recordedRow(m, r.world, MINI_PROJECTS.permitFiled);
    expect(r.events.some((v) => v.month === 0 && v.e.kind === 'ready' && v.e.row === row)).toBe(
      true
    );
    const last = r.series.finalThrough();
    const x = extrasOf(r.series);
    expect(x.waiting(r.world, 0, last)[0]).toBe(2);
    expect(x.pipeline(0, last)[0]).toBe(2);
  });

  it('a recorded row loaded in construction with no bond award is in neither', () => {
    const m = miniMoney(
      {
        [MINI_PROJECTS.permitIssued]: {
          stage: 'construction',
          affordable: { ...miniAffordable()[0], cityCommitted: 0, bondAward: null }
        }
      },
      ONLY_RECORDED
    );
    const r = feedMini(m, 1);
    const row = recordedRow(m, r.world, MINI_PROJECTS.permitIssued);
    // The only affordable row: no City call or sponsor's own start in the run.
    const affordable: number[] = [];
    for (let k = 0; k < r.world.projects.n; k++)
      if (r.world.projects.kind[k] === 1) affordable.push(k);
    expect(affordable).toEqual([row]);
    // Loaded ready, in construction.
    expect(r.events.some((v) => v.month === 0 && v.e.kind === 'ready' && v.e.row === row)).toBe(
      true
    );
    const last = r.series.finalThrough();
    const x = extrasOf(r.series);
    expect(x.waiting(r.world, 0, last).every((v) => v === 0)).toBe(true);
    expect(x.pipeline(0, last).every((v) => v === 0)).toBe(true);
  });

  it('a row loaded in construction adds nothing to funded homes; one loaded awarded and built in the run adds its homes', () => {
    const award = miniAffordable()[1];
    const m = miniMoney({
      [MINI_PROJECTS.permitIssued]: {
        stage: 'construction',
        affordable: { ...award, cityCommitted: 0 }
      },
      [MINI_PROJECTS.permitFiled]: { affordable: { ...award } }
    });
    const r = feedMini(m, 1);
    const p = r.world.projects;
    const built = recordedRow(m, r.world, MINI_PROJECTS.permitIssued);
    const later = recordedRow(m, r.world, MINI_PROJECTS.permitFiled);
    const H = horizonOf(m.score);
    const doneOf = (row: number) =>
      r.events.find((v) => v.e.kind === 'end' && v.e.how === 'complete' && v.e.row === row)?.e.day;
    const doneBuilt = doneOf(built);
    const doneLater = doneOf(later);
    // The precondition: both complete inside the horizon.
    expect(doneBuilt).toBeDefined();
    expect(doneLater).toBeDefined();
    expect(doneBuilt!).toBeLessThanOrEqual(H);
    expect(doneLater!).toBeLessThanOrEqual(H);
    expect(p.funded[built]).toBe(1);
    expect(p.funded[later]).toBe(1);
    const last = r.series.finalThrough();
    const funded = extrasOf(r.series)
      .homes(0, last)
      .map((h) => h.funded);
    /** Net homes of the other funded rows with a closing day completing in calendar month `i`. */
    const others = (i: number, skip: number[]) => {
      let sum = 0;
      for (const { e } of r.events) {
        if (e.kind !== 'end' || e.how !== 'complete' || skip.includes(e.row)) continue;
        if (p.funded[e.row] !== 1 || p.closing[e.row] === NO_DAY) continue;
        if (calOf(m.score, e.day) === i) sum += p.units[e.row] - p.existing[e.row];
      }
      return sum;
    };
    const step = (i: number) => funded[i] - (i > 0 ? funded[i - 1] : 0);
    const ib = calOf(m.score, doneBuilt!);
    const il = calOf(m.score, doneLater!);
    expect(step(ib)).toBe(others(ib, [built, later]) + (ib === il ? 1 : 0));
    // permitFiled: 2 homes, 1 existing.
    expect(step(il)).toBe(others(il, [built, later]) + 1);
  });

  it('live, buffered and after feeds give equal data', () => {
    const m = miniMoney();
    let some = 0;
    for (const seed of [1, 2, 3]) {
      const summed = (r: Fed) => {
        const last = r.series.finalThrough();
        r.series.rows(0, last);
        return r.series.data();
      };
      const live = feedMini(m, seed, 'live');
      const d = summed(live);
      for (const mode of ['buffered', 'after'] as const) {
        expect(summed(feedMini(m, seed, mode))).toEqual(d);
      }
      // Not degenerate: rounds, waiting and pipeline homes filed.
      const x = extrasOf(live.series);
      const last = live.series.finalThrough();
      if (
        Object.keys(x.rounds(0, last)).length > 0 &&
        x.waiting(live.world, 0, last).some((v) => v > 0) &&
        x.pipeline(0, last).some((v) => v > 0)
      )
        some++;
    }
    expect(some).toBeGreaterThan(0);
  });

  it('a restored money series stepped on equals one never stopped', () => {
    const m = miniMoney({
      [MINI_PROJECTS.permitFiled]: { affordable: { ...miniAffordable()[0] } }
    });
    const ref = feedMini(m, 2);
    const w = ref.world;
    const mid = 40;
    let into = createWorldSeries(m.score);
    let at = 0;
    for (let month = 0; month <= m.months; month++) {
      for (; at < ref.events.length && ref.events[at].month === month; at++) {
        into.add(ref.events[at].e, w, m.statics);
      }
      if (month > 0) into.stepped(month);
      if (month === mid) into = createWorldSeries(m.score, structuredClone(into.data()));
    }
    const last = ref.series.finalThrough();
    expect(into.finalThrough()).toBe(last);
    const a = extrasOf(ref.series);
    const b = extrasOf(into);
    expect(b.waiting(w, 0, last)).toEqual(a.waiting(w, 0, last));
    expect(b.pipeline(0, last)).toEqual(a.pipeline(0, last));
    expect(b.rounds(0, last)).toEqual(a.rounds(0, last));
    expect(b.homes(0, last)).toEqual(a.homes(0, last));
    expect(Object.keys(a.rounds(0, last)).length).toBeGreaterThan(0);
    ref.series.rows(0, last);
    into.rows(0, last);
    expect(into.data()).toEqual(ref.series.data());
  });
});

describe('a series saved before money', () => {
  let score: ScoreStatics;
  beforeAll(() => {
    score = testStatics(input, 24);
  });
  it('saved money columns that do not match are rejected', () => {
    const d = createWorldSeries(score).data();
    const bad = { ...d, roundPools: ['x'] };
    expect(() => createWorldSeries(score, bad)).toThrow(/money does not match/);
  });
});
