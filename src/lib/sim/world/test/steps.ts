// Test support for `World.steps`: whole money runs whose sink keeps each event with the row's
// `programmes` and `lost` as they are when it is sent, and the log read as plain entries.
import type { CompileCtx } from '../policy/compile';
import type { PolicyTimeline } from '../policy/frame';
import { staticsOf, type Statics } from '../statics';
import { createMoneySystem } from '../money/system';
import type { MoneySteps, StepSink, World, WorldEvent } from '../types';
import { withMoney } from '../world';

/** The money world's three: create, step, planDue. */
export const MONEY_WORLD = withMoney(createMoneySystem());

/** An event with its month and the row's `programmes` and `lost` as they were when it was sent. */
export type Seen = { e: WorldEvent; month: number; programmes: string; lost: number };

/** A sink that keeps each event with the row's columns as they are when it arrives. */
export class Snapshots implements StepSink {
  world: World | null = null;
  month = 0;
  seen: Seen[] = [];
  event(e: WorldEvent): void {
    const p = this.world?.projects;
    this.seen.push({
      e,
      month: this.month,
      programmes: p ? p.programmes[e.row] : '',
      lost: p ? p.lost[e.row] : 0
    });
  }
}

/**
 * `ctx`'s input created and stepped through `through` on `timeline` under the money world, the
 * events kept by `Snapshots` (those of `createWorld` without columns: the world is not yet made).
 * `loaded` is the rows' `fin`, `lost` and `programmes` just after `createWorld`.
 */
export function snapshotRun(
  ctx: CompileCtx,
  timeline: PolicyTimeline,
  seed: number,
  through: number
): {
  world: World;
  statics: Statics;
  seen: Seen[];
  loaded: { n: number; fin: Uint8Array; lost: Uint8Array; programmes: string[] };
} {
  const statics = staticsOf(ctx.input);
  const out = new Snapshots();
  const world = MONEY_WORLD.createWorld(statics, timeline, seed, out);
  const p = world.projects;
  const loaded = {
    n: p.n,
    fin: p.fin.slice(0, p.n),
    lost: p.lost.slice(0, p.n),
    programmes: p.programmes.slice(0, p.n)
  };
  out.world = world;
  const due = MONEY_WORLD.planDue(world, statics, timeline, seed, through);
  for (let m = 1; m <= through; m++) {
    out.month = m;
    MONEY_WORLD.step(world, due, statics, timeline, seed, out);
  }
  return { world, statics, seen: out.seen, loaded };
}

/** One entry of the log as a plain object. */
export type StepEntry = {
  row: number;
  day: number;
  what: number;
  pool: string;
  won: number;
  programmes: string;
  lost: number;
};

/** The log's entries in order. */
export function stepEntries(s: MoneySteps): StepEntry[] {
  return Array.from({ length: s.n }, (_, i) => ({
    row: s.row[i],
    day: s.day[i],
    what: s.what[i],
    pool: s.pool[i],
    won: s.won[i],
    programmes: s.programmes[i],
    lost: s.lost[i]
  }));
}
