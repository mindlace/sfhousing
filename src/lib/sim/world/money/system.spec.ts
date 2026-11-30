// The money system with its real pieces: the release visit on hand rows (no affordable model, so
// the seven pieces before it act on nothing), and a whole-run month on a world and on its clone.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { STAGE_ORDER } from '$lib/timelapse/types';
import type { Day } from '$lib/timelapse/time';
import { MINI_AS_OF, MINI_PROJECTS } from '../fixtures/mini-projects';
import { FIXTURE_PROVENANCE, miniAffordable } from '../fixtures/money-mini';
import { emptyWorld } from '../columns';
import { monthFirstDay } from '../months';
import { staticsOf } from '../statics';
import { affordableInput } from '../test/money';
import { runWorld } from '../test/run';
import {
  BACKING_CITY,
  FIN_BUILDING,
  FIN_COMMITTED,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_SIM,
  type LedgerEvent,
  type StepCtx,
  type StepSink,
  type World,
  type WorldEvent
} from '../types';
import { withMoney } from '../world';
import { createMoneySystem } from './system';
import { CALL, JULY, WIDE, cityModel, cityTimeline, cityWorld } from './test/city';
import { handFinance } from './test/hand';
import { CITY_BOND, CITY_GR, roundFinance } from './test/rounds';
import { MONEY_MONTHS, moneyCtx, moneyTimeline, recordingCtx, waitingRow } from './test/system';
import { miniDoc } from '../policy/test/fixtures';
import type { FinanceIndex } from '../rules/funding';

const MONTH = 4;

/** A hand City world at MONTH with no affordable model, its ctx recording releases. */
function quiet() {
  const b = cityWorld(handFinance(), { model: null, month: MONTH });
  const rec = recordingCtx(b.ctx);
  return { world: b.world, ctx: rec.ctx, released: rec.released };
}

describe('the release visit', () => {
  it('releases on the closing day when the permit was issued earlier', () => {
    const { world, ctx, released } = quiet();
    const row = waitingRow(world, { issued: ctx.firstDay - 40, closing: ctx.firstDay + 9 });
    createMoneySystem().month(ctx);
    expect(released).toEqual([{ row, day: ctx.firstDay + 9 }]);
  });

  it('releases on the permit day when it is later than the closing day', () => {
    const { world, ctx, released } = quiet();
    const row = waitingRow(world, { issued: ctx.firstDay + 5, closing: ctx.firstDay - 20 });
    createMoneySystem().month(ctx);
    expect(released).toEqual([{ row, day: ctx.firstDay + 5 }]);
  });

  it('never releases before the month first day', () => {
    const { world, ctx, released } = quiet();
    const row = waitingRow(world, { issued: ctx.firstDay - 12, closing: ctx.firstDay - 2 });
    createMoneySystem().month(ctx);
    expect(released).toEqual([{ row, day: ctx.firstDay }]);
  });

  it('a closing day on the month last day releases that day', () => {
    const on = quiet();
    const row = waitingRow(on.world, { issued: on.ctx.firstDay - 3, closing: on.ctx.lastDay });
    createMoneySystem().month(on.ctx);
    expect(on.released).toEqual([{ row, day: on.ctx.lastDay }]);

    const after = quiet();
    waitingRow(after.world, { issued: after.ctx.firstDay - 3, closing: after.ctx.lastDay + 1 });
    createMoneySystem().month(after.ctx);
    expect(after.released).toEqual([]);
  });

  // A guard on the max() rule only: a loaded awarded row always has a closing day (pipeline.ts
  // clamps it to asOf at least), so this case does not arise from a dataset.
  it('a recorded award with no closing day releases on its permit or the first day', () => {
    const { world, ctx, released } = quiet();
    const row = waitingRow(world, { issued: ctx.firstDay - 3, closing: NO_DAY });
    createMoneySystem().month(ctx);
    expect(released).toEqual([{ row, day: ctx.firstDay }]);
  });

  it('only awarded rows at permitIssued are visited, in row order', () => {
    const { world, ctx, released } = quiet();
    const issued = ctx.firstDay - 10;
    const closing = ctx.firstDay + 2;
    for (const fin of [FIN_SEEKING, FIN_COMMITTED, FIN_BUILDING]) {
      waitingRow(world, { issued, closing, fin });
    }
    const early = waitingRow(world, { issued, closing });
    world.projects.stage[early] = STAGE_ORDER.indexOf('permitFiled');
    const a = waitingRow(world, { issued, closing });
    const b = waitingRow(world, { issued, closing: closing + 1 });
    createMoneySystem().month(ctx);
    expect(released).toEqual([
      { row: a, day: closing },
      { row: b, day: closing + 1 }
    ]);
  });
});

// A recorded award at permitIssued whose closing day falls just after the City's site call, so
// the stepped month holds a real release beside the pieces' own work.
const AWARD: Day = MINI_AS_OF - 30;
const RELEASE: Day = JULY + 2;
const MODEL = cityModel({
  call: WIDE.call,
  closingDays: { days: [RELEASE - AWARD], provenance: structuredClone(FIXTURE_PROVENANCE) }
});
const RUN_INPUT = affordableInput({
  model: MODEL,
  projects: {
    [MINI_PROJECTS.permitIssued]: { affordable: { ...miniAffordable()[1], bondAward: AWARD } }
  }
});
const RUN_STATICS = staticsOf(RUN_INPUT);
const SEED = 1;

/** A sink keeping every world event and ledger event. */
function keep(): StepSink & { events: WorldEvent[]; booked: LedgerEvent[] } {
  const events: WorldEvent[] = [];
  const booked: LedgerEvent[] = [];
  return { events, booked, event: (e) => events.push(e), ledger: (e) => booked.push(e) };
}

describe('the system keeps no state of its own', () => {
  it('a month on a world and on its clone ends equal, with real releases', () => {
    const first = monthFirstDay(RUN_INPUT.asOf, 1);
    const fin = roundFinance({
      arrivals: [CITY_GR, CITY_BOND].map((pool) => ({ pool, day: first, dollars: 100_000_000 }))
    });
    const tl = cityTimeline(RUN_INPUT, fin);
    const system = createMoneySystem();
    const m = withMoney(system);
    const world = runWorld(RUN_STATICS, tl, SEED, CALL - 1, undefined, {
      create: m.createWorld,
      step: m.step,
      plan: m.planDue
    });
    const clone = structuredClone(world);
    const other = structuredClone(world);

    const stepOn = (w: World, step: typeof m.step) => {
      const out = keep();
      step(w, m.planDue(w, RUN_STATICS, tl, SEED, CALL), RUN_STATICS, tl, SEED, out);
      return out;
    };
    const a = stepOn(world, m.step);
    const b = stepOn(clone, m.step);
    const c = stepOn(other, withMoney(createMoneySystem()).step);

    // The month holds a real release, a site bought by the City's call and the money they move.
    const p = world.projects;
    const released = a.events.filter((e) => e.kind === 'enter' && e.stage === 'construction');
    expect(released.map((e) => e.day)).toContain(RELEASE);
    for (const e of released) expect(p.fin[e.row]).toBe(FIN_BUILDING);
    const bought = a.events.filter(
      (e) =>
        e.kind === 'start' && p.origin[e.row] === ORIGIN_SIM && p.backing[e.row] === BACKING_CITY
    );
    expect(bought.length).toBeGreaterThan(0);
    expect(a.booked.length).toBeGreaterThan(0);

    expect(b.events).toEqual(a.events);
    expect(b.booked).toEqual(a.booked);
    expect(clone).toEqual(world);
    expect(c.events).toEqual(a.events);
    expect(c.booked).toEqual(a.booked);
    expect(other).toEqual(world);
  });
});

describe('the funding line is gone', () => {
  const ROOT = process.cwd();
  const WORLD = join(ROOT, 'src', 'lib', 'sim', 'world');
  const FUNDING = join(WORLD, 'funding') + sep;
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.(ts|svelte)$/.test(name) ? [path] : [];
    });

  it('no source file imports world/funding', () => {
    const hits: string[] = [];
    for (const file of [...sources(join(ROOT, 'src')), ...sources(join(ROOT, 'scripts'))]) {
      const text = readFileSync(file, 'utf8');
      for (const [, spec] of text.matchAll(/from ['"]([^'"]+)['"]/g)) {
        const aliased = /world\/funding\//.test(spec);
        // A relative import lands in world/funding/ when it resolves there from the file's folder.
        const landed =
          spec.startsWith('.') && (resolve(dirname(file), spec) + sep).startsWith(FUNDING);
        if (aliased || landed) hits.push(`${relative(ROOT, file)}: ${spec}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it('the world has no line and no displacement table', () => {
    const world = emptyWorld(0);
    expect(Object.keys(world)).not.toContain('line');
    expect(Object.keys(world.projects)).not.toContain('dispN');
    expectTypeOf<World>().not.toHaveProperty('line');
    expectTypeOf<StepCtx>().not.toHaveProperty('displace');
  });
});

describe("the line's rules and fields are gone", () => {
  const ROOT = process.cwd();
  const FUNDING = join(ROOT, 'src', 'lib', 'sim', 'world', 'rules', 'funding');
  const SKIP = new Set(['node_modules', 'out', '.cache']);
  const sources = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      if (SKIP.has(name)) return [];
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return sources(path);
      return /\.(ts|svelte)$/.test(name) ? [path] : [];
    });

  it('every import of rules/funding resolves', async () => {
    const values = new Set(Object.keys(await import('../rules/funding')));
    const types = new Set(['FinanceIndex']);
    const missing: string[] = [];
    let imports = 0;
    const files = ['src', 'scripts', 'pipeline'].flatMap((d) => sources(join(ROOT, d)));
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      for (const [, only, names, spec] of text.matchAll(
        /import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g
      )) {
        const aliased = /world\/rules\/funding$/.test(spec);
        const landed = spec.startsWith('.') && resolve(dirname(file), spec) === FUNDING;
        if (!aliased && !landed) continue;
        for (const raw of names.split(',')) {
          const part = raw.trim();
          if (part === '') continue;
          const isType = only !== undefined || part.startsWith('type ');
          const name = part.replace(/^type\s+/, '').split(/\s+as\s+/)[0];
          imports++;
          if (!(isType ? types.has(name) || values.has(name) : values.has(name)))
            missing.push(`${relative(ROOT, file)}: ${name}`);
        }
      }
    }
    expect(missing).toEqual([]);
    expect(imports).toBeGreaterThan(10);
    expectTypeOf<FinanceIndex>().toHaveProperty('price');
    expectTypeOf<FinanceIndex>().toHaveProperty('offSpans');
  });

  it('no frame has slope, lapses or rosterHomes', () => {
    const timeline = moneyTimeline(miniDoc(), moneyCtx());
    let seen = 0;
    for (let month = 1; month <= MONEY_MONTHS; month++) {
      const finance = timeline.frameAt(month).finance;
      if (finance === null) continue;
      seen++;
      for (const key of ['slope', 'lapses', 'rosterHomes'])
        expect(Object.keys(finance), `month ${month}`).not.toContain(key);
    }
    expect(seen).toBe(MONEY_MONTHS);
  });
});
