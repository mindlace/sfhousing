// The funded month's cost bars (checks spec, Speed; rulings closing-36 and checks-2): on the
// 150k-lot bench city (`benchInput`) holding ROWS recorded affordable rows, two bars on two things.
// - The heaviest month: no world's step of it takes more than HEAVY_BAR_MS, the host's task bar
//   (host.perf.spec.ts' SLICE_BAR_MS: no task of the host over 50 ms; one world-month is stepped
//   inside one task).
// - The eleven months after it: the mean over worlds and months at most BAR_US, the deleted
//   funding/funded-month.perf.spec.ts bar, which was always a mean over a run of months. They are
//   timed on a second set of worlds, the same input with one value changed, own.perYear 0 (QUIET),
//   so no sponsor's project arises in them: the heaviest month needs a sponsor's arrival on every
//   seed and takes 48 a year for it, at which nearly every later month holds one too. The second
//   set is stepped untimed through the heaviest month, its July site call included; every world
//   and every month then counts. The untimed `guard:` case asserts what those months are.
// The heavy month is the one holding the first bond and credit round: every recorded row applies
// to a round of it (a committed or sponsor's own row to the bond round, an uncommitted City-backed
// row to the AHSC round), the City's site call (1 July) is held in it, a sponsor's own project
// arrives in it and the City commits a gap in it, so the site call and the arrival look over the
// bench city's free lots (M9). The untimed `guard:` cases prove the month holds what it claims, on
// every seed; the timed cases run only on
// a quiet machine (`npm run test:perf`), never as evidence elsewhere. p50, p90 and max are printed
// beside the mean, with each money hook's share, unasserted.
//
// Test values, every one tier 4 (the test's own, not data; checks spec, Speed, ruling checks-12-1):
// - SEEDS, ROWS, BAR_US and HEAVY_BAR_MS (the two bars, from their sources above);
// - julyRounds: miniRoundsModel() with the bond and credit round on 15 July and the AHSC round on
//   1 July each year, and the bond round with no cap (at $30M the bond asks of four bench projects
//   of 175 to 192 homes were over it, so they sent no 'round');
// - busyModel: miniAffordableModel() with own.perYear OWN_PER_YEAR, 48 (at 24 seed 6 had no
//   sponsor's arrival in the month);
// - CITY_INFLOW: each City pool's yearly inflow, $1B, leaving room after the recorded commitments
//   for the site call and the month's commitments (miniFinance's $20M is held many times over).
//   At $1B the call's target sits far above the City's pipeline, so the call buys its cap of 255
//   sites on every seed: the timed month carries the site call at its cap. The inflow is not
//   lowered to lighten the month, which would pick a test value by its effect on a time;
// - CITY_READY: a City-backed record that is ready, holds no commitment and holds a State Prop 1
//   award, so its bundle is covered only once it wins the month's AHSC round, and it is committed
//   at the month's end, not before;
// - recordOf: the first ROWS bench projects with no phases and a stage from entitled to
//   permitIssued, each with a unique id, laid in runs of LAID_CYCLE (20): mini record 0, mini
//   record 3, six sponsor's own (record 2), two CITY_READY, ten sponsor's own. Mostly sponsors'
//   own, so the City's pipeline sits below the call's target. Mini record 1 is not laid: it is
//   loaded bond-awarded and applies to no round;
// - MONTH: the model month holding the first 15 July at least leadDays after asOf (month 9).
import { describe, expect, it } from 'vitest';
import type { AffordableInFlight } from '$lib/timelapse/projects';
import type { Day } from '$lib/timelapse/time';
import { DEFAULT_POLICY4 } from '$lib/timeline/policy4';
import { STAGE_ORDER, type AffordableModel, type RoundsModel } from '$lib/timelapse/types';
import { dayOf } from '../dates';
import {
  miniAffordable,
  miniAffordableModel,
  miniFinance,
  miniRoundsModel
} from '../fixtures/money-mini';
import type { SimInput } from '../input/types';
import { monthOfDay } from '../months';
import type { FinanceFrame, PolicyFrame, PolicyTimeline } from '../policy/frame';
import { staticsOf, type Statics } from '../statics';
import { benchInput } from '../test/cities.node';
import { frameOf } from '../test/timeline';
import {
  BACKING_CITY,
  BACKING_OWN,
  FIN_SEEKING,
  NO_DAY,
  ORIGIN_PIPELINE,
  ORIGIN_SIM,
  type Due,
  type MoneySystem,
  type StepSink,
  type World,
  type WorldEvent
} from '../types';
import { withMoney } from '../world';
import { createMoneySystem } from './system';
import { moneyCtx, moneyTimeline } from './test/system';

const NOWHERE: StepSink = { event() {} };
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];
const ROWS = 400;
/** The mean over worlds and months of the later months: the deleted funding/funded-month.perf.spec.ts bar. */
const BAR_US = 250;
/** The host's task bar, host.perf.spec.ts' SLICE_BAR_MS: no task over 50 ms. */
const HEAVY_BAR_MS = 50;
/** The months after MONTH that the later-months case steps (the next 1 July is MONTH + 12). */
const AFTER = 11;

const BOND = 'federal-tax-credits';
const AHSC = 'state-ahsc';

/** miniRoundsModel() with the bond and credit and AHSC rounds held on 15 and 1 July each year, the bond round with no cap. */
function julyRounds(): RoundsModel {
  const m = miniRoundsModel();
  return {
    ...m,
    programmes: m.programmes.map((g) =>
      g.pool === BOND
        ? { ...g, yearly: [{ month: 7, day: 15 }], caps: [{ from: 0, dollars: null }] }
        : g.pool === AHSC
          ? { ...g, yearly: [{ month: 7, day: 1 }] }
          : g
    )
  };
}

/** miniAffordableModel() with own.perYear `perYear`; OWN_PER_YEAR makes every seed's month hold a sponsor's arrival. */
function busyModel(perYear: number = OWN_PER_YEAR): AffordableModel {
  const m = miniAffordableModel();
  return { ...m, own: { ...m.own, perYear } };
}

/** The one changed value of the second set of worlds: no sponsor's project arises in its months. */
const QUIET = 0;

const OWN_PER_YEAR = 48;
/** Each City pool's yearly inflow. */
const CITY_INFLOW = 1_000_000_000;
const CITY_POOLS = new Set(['city-general', 'city-bond']);

/** A City-backed record that is ready, holds no commitment and holds a State Prop 1 award (test-local). */
const CITY_READY: AffordableInFlight = {
  origin: 'call',
  cityBacked: true,
  cityCommitted: 0,
  cityPaid: 0,
  awarded: ['state-prop-1-2026'],
  bondAward: null,
  lost: 0,
  site: null
};

/** The record laid on the i-th row: by its place in each run of LAID_CYCLE rows. */
const LAID_CYCLE = 20;
function recordOf(i: number): AffordableInFlight {
  const records = miniAffordable();
  const k = i % LAID_CYCLE;
  if (k === 0) return records[0];
  if (k === 1) return records[3];
  // Places 8 and 9: no bench project this large (the four of 175 to 192 homes) falls on them, so
  // every CITY_READY row's AHSC ask is under that round's cap.
  if (k === 8 || k === 9) return CITY_READY;
  return records[2];
}

/** miniFinance() with julyRounds() and each City pool's inflow CITY_INFLOW a year. */
function benchFinance(asOf: Day): NonNullable<SimInput['finance']> {
  const f = miniFinance(asOf);
  return {
    ...f,
    pools: f.pools.map((p) =>
      CITY_POOLS.has(p.id)
        ? {
            ...p,
            inflows: [{ kind: 'yearly', from: asOf, to: null, dollarsPerYear: CITY_INFLOW }]
          }
        : p
    ),
    rounds: julyRounds()
  };
}

const ENTITLED = STAGE_ORDER.indexOf('entitled');
const PERMIT_ISSUED = STAGE_ORDER.indexOf('permitIssued');

const fundedInputs = new Map<number, SimInput>();

/** benchInput() with the records of recordOf laid in turn on ROWS of its projects, own.perYear `perYear`. */
function fundedMonthInput(perYear: number = OWN_PER_YEAR): SimInput {
  const cached = fundedInputs.get(perYear);
  if (cached) return cached;
  const base = benchInput();
  let laid = 0;
  const projects = base.projects.map((p) => {
    if (laid >= ROWS || p.phases !== null) return p;
    const stage = STAGE_ORDER.indexOf(p.stage);
    if (stage < ENTITLED || stage > PERMIT_ISSUED) return p;
    const i = laid++;
    return { ...p, id: `${p.id}:funded-${i}`, affordable: structuredClone(recordOf(i)) };
  });
  if (laid < ROWS) throw new Error(`fundedMonthInput: only ${laid} bench projects qualify`);
  const input = {
    ...base,
    calibration: { ...base.calibration, affordable: busyModel(perYear) },
    projects,
    finance: benchFinance(base.asOf)
  };
  fundedInputs.set(perYear, input);
  return input;
}

/** The bench input's frames carrying the finance frames of moneyTimeline(DEFAULT_POLICY4, moneyCtx(...)), month by month. */
function benchMoneyTimeline(input: SimInput): PolicyTimeline {
  const mini = moneyTimeline(
    DEFAULT_POLICY4,
    moneyCtx({ model: input.calibration.affordable!, finance: input.finance! })
  );
  // No compile context exists for the bench city; the two inputs share asOf, so the mini
  // timeline's finance frames are the bench city's month by month.
  if (mini.frameAt(1).finance === null) throw new Error('benchMoneyTimeline: no finance');
  const frames = new Map<FinanceFrame | null, PolicyFrame>();
  const frameAt = (month: number): PolicyFrame => {
    const m = mini.frameAt(month);
    let f = frames.get(m.finance);
    if (!f) {
      f = frameOf(input, { id: m.id, finance: m.finance });
      frames.set(m.finance, f);
    }
    return f;
  };
  return {
    frameAt,
    // The view, market and speeds are the bench input's in every frame: a change is money only.
    changes: () => mini.changes().filter((m) => frameAt(m).id !== frameAt(m - 1).id),
    touched: () => new Int32Array(0),
    readyThrough: () => mini.readyThrough()
  };
}

const ASOF = benchInput().asOf;
const LEAD_DAYS = julyRounds().programmes.find((g) => g.pool === BOND)!.leadDays;
const yearOf = (day: Day) => new Date(day * 86_400_000).getUTCFullYear();

/** The first 15 July at least LEAD_DAYS after asOf, and the 1 July of its year. */
const BOND_DAY: Day = (() => {
  for (let y = yearOf(ASOF); ; y++) {
    const d = dayOf(y, 7, 15);
    if (d >= ASOF + LEAD_DAYS) return d;
  }
})();
const JULY_FIRST: Day = dayOf(yearOf(BOND_DAY), 7, 1);

/** The month holding the first 15 July at least leadDays after asOf. */
const MONTH: number = monthOfDay(ASOF, BOND_DAY);

interface Warm {
  core: ReturnType<typeof withMoney>;
  worlds: World[];
  dues: Due[];
  statics: Statics;
  timeline: PolicyTimeline;
}

/**
 * One world per seed under withMoney(system ?? createMoneySystem()), planned through `planThrough`,
 * stepped untimed to MONTH - 1, on fundedMonthInput(perYear).
 */
function warmWorlds(
  system?: MoneySystem,
  perYear: number = OWN_PER_YEAR,
  planThrough: number = MONTH
): Warm {
  const input = fundedMonthInput(perYear);
  const statics = staticsOf(input);
  const timeline = benchMoneyTimeline(input);
  const core = withMoney(system ?? createMoneySystem());
  const worlds: World[] = [];
  const dues: Due[] = [];
  for (const seed of SEEDS) {
    const w = core.createWorld(statics, timeline, seed, NOWHERE);
    dues.push(core.planDue(w, statics, timeline, seed, planThrough));
    worlds.push(w);
  }
  for (let m = 1; m < MONTH; m++)
    for (let i = 0; i < SEEDS.length; i++)
      core.step(worlds[i], dues[i], statics, timeline, SEEDS[i], NOWHERE);
  return { core, worlds, dues, statics, timeline };
}

/** Each recorded affordable row of `world` (pools.ts `holdRecorded`'s set), ascending. */
function recordedRows(world: World, statics: Statics): number[] {
  const p = world.projects;
  const out: number[] = [];
  for (let row = 0; row < p.n; row++) {
    if (p.origin[row] === ORIGIN_PIPELINE && statics.projects[p.src[row]]?.affordable) {
      out.push(row);
    }
  }
  return out;
}

/**
 * The rows the City's site call started: City-backed rows the model made. Before MONTH no call has
 * been held (MONTH holds the first 1 July), so after it these are the month's sites.
 */
function sitesBought(world: World): number {
  const p = world.projects;
  let n = 0;
  for (let row = 0; row < p.n; row++) {
    if (p.origin[row] === ORIGIN_SIM && p.backing[row] === BACKING_CITY) n++;
  }
  return n;
}

interface SeedMonth {
  world: World;
  recorded: number[];
  events: WorldEvent[];
}

let guardRun: { statics: Statics; seeds: SeedMonth[] } | null = null;

/** The warm worlds stepped through MONTH once, each world's events of MONTH kept. Untimed. */
function monthOnce(): { statics: Statics; seeds: SeedMonth[] } {
  if (guardRun) return guardRun;
  const { core, worlds, dues, statics, timeline } = warmWorlds();
  const seeds = worlds.map((world, i) => {
    const events: WorldEvent[] = [];
    core.step(world, dues[i], statics, timeline, SEEDS[i], { event: (e) => void events.push(e) });
    return { world, recorded: recordedRows(world, statics), events };
  });
  guardRun = { statics, seeds };
  return guardRun;
}

/** The second set of worlds (own.perYear QUIET) stepped untimed through MONTH, planned through MONTH + AFTER. */
function quietWorlds(): Warm {
  const warm = warmWorlds(undefined, QUIET, MONTH + AFTER);
  const { core, worlds, dues, statics, timeline } = warm;
  for (let i = 0; i < SEEDS.length; i++)
    core.step(worlds[i], dues[i], statics, timeline, SEEDS[i], NOWHERE);
  return warm;
}

const quantile = (xs: readonly number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};
const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const fmt = (xs: readonly number[]) =>
  `p50 ${quantile(xs, 0.5).toFixed(1)}, p90 ${quantile(xs, 0.9).toFixed(1)}, ` +
  `mean ${mean(xs).toFixed(1)}, max ${Math.max(...xs).toFixed(1)} µs`;

const HOOKS = ['create', 'moneyIn', 'onProjectEvent', 'month'] as const;
type Hook = (typeof HOOKS)[number];

/** The money system with each hook's time added to `spent` (µs). */
function timedSystem(spent: Record<Hook, number>): MoneySystem {
  const f = createMoneySystem() as unknown as Record<string, (...a: unknown[]) => unknown>;
  const out: Record<string, unknown> = { ...f };
  for (const h of HOOKS) {
    const inner = f[h];
    out[h] = (...a: unknown[]) => {
      const t0 = performance.now();
      const r = inner(...a);
      spent[h] += (performance.now() - t0) * 1000;
      return r;
    };
  }
  return out as unknown as MoneySystem;
}

const LONG = 600_000;

describe('funded month cost, bench city (benchInput, 400 recorded affordable rows)', () => {
  it(
    'guard: 400 affordable rows from the mini records',
    () => {
      const input = fundedMonthInput();
      const statics = staticsOf(input);
      const timeline = benchMoneyTimeline(input);
      const core = withMoney(createMoneySystem());
      const counts = SEEDS.map(
        (seed) => recordedRows(core.createWorld(statics, timeline, seed, NOWHERE), statics).length
      );
      console.log(`guard rows: recorded affordable rows by seed ${counts.join(', ')}`);
      expect(counts).toEqual(SEEDS.map(() => ROWS));
    },
    LONG
  );

  it(
    'guard: every row applies to a round in the month',
    () => {
      const { seeds } = monthOnce();
      const missing = seeds.map(({ recorded, events }) => {
        const applied = new Set(events.filter((e) => e.kind === 'round').map((e) => e.row));
        return recorded.filter((row) => !applied.has(row)).length;
      });
      console.log(
        `guard rounds: month ${MONTH}, recorded rows with no 'round' by seed ${missing.join(', ')}`
      );
      expect(seeds.map((s) => s.recorded.length)).toEqual(SEEDS.map(() => ROWS));
      expect(missing).toEqual(SEEDS.map(() => 0));
    },
    LONG
  );

  it(
    'guard: the month holds a commitment, a site call and a sponsor’s arrival',
    () => {
      const { seeds } = monthOnce();
      const held = seeds.map(({ world, events }) => {
        const backing = world.projects.backing;
        const starts = events.filter((e) => e.kind === 'start');
        return {
          committed: events.filter((e) => e.kind === 'committed').length,
          sites: starts.filter((e) => backing[e.row] === BACKING_CITY && e.day === JULY_FIRST)
            .length,
          own: starts.filter((e) => backing[e.row] === BACKING_OWN).length
        };
      });
      console.log(
        `guard month ${MONTH}: committed / sites on 1 July / own starts by seed ` +
          held.map((h) => `${h.committed}/${h.sites}/${h.own}`).join(', ')
      );
      for (const h of held) {
        expect(h.committed).toBeGreaterThan(0);
        expect(h.sites).toBeGreaterThan(0);
        expect(h.own).toBeGreaterThan(0);
      }
    },
    LONG
  );

  it(
    'guard: the eleven months after hold no site call and no affordable start, and rows still seek money',
    () => {
      const { core, worlds, dues, statics, timeline } = quietWorlds();
      const rows = worlds.map((w) => recordedRows(w, statics).length);
      const sitesAtMonth = worlds.map((w) => sitesBought(w));
      const newSites = worlds.map(() => 0);
      const affordableStarts = worlds.map(() => 0);
      const seeking: number[][] = worlds.map(() => []);
      let samples = 0;
      for (let m = MONTH + 1; m <= MONTH + AFTER; m++) {
        for (let i = 0; i < SEEDS.length; i++) {
          const w = worlds[i];
          const before = sitesBought(w);
          core.step(w, dues[i], statics, timeline, SEEDS[i], {
            event: (e) => {
              if (e.kind === 'start' && w.projects.kind[e.row] === 1) affordableStarts[i]++;
            }
          });
          samples++;
          newSites[i] += sitesBought(w) - before;
          let n = 0;
          // The rows the City's monthly pass (city.ts `seekingRows`) visits.
          const p = w.projects;
          for (let row = 0; row < p.n; row++)
            if (
              p.backing[row] === BACKING_CITY &&
              p.fin[row] === FIN_SEEKING &&
              p.ready[row] !== NO_DAY
            )
              n++;
          seeking[i].push(n);
        }
      }
      console.log(
        `guard quiet months ${MONTH + 1}..${MONTH + AFTER}: samples ${samples}; recorded rows ` +
          `${rows.join(', ')}; sites bought in ${MONTH} ${sitesAtMonth.join(', ')}; new sites ` +
          `${newSites.join(', ')}; affordable starts ${affordableStarts.join(', ')}; rows the City's ` +
          `pass visits (fewest over the months) by seed ${seeking.map((s) => Math.min(...s)).join(', ')}`
      );
      expect(samples).toBe(SEEDS.length * AFTER);
      expect(worlds.every((w) => w.month === MONTH + AFTER)).toBe(true);
      expect(rows).toEqual(SEEDS.map(() => ROWS));
      for (const n of sitesAtMonth) expect(n).toBeGreaterThan(0);
      expect(newSites).toEqual(SEEDS.map(() => 0));
      expect(affordableStarts).toEqual(SEEDS.map(() => 0));
      for (const s of seeking) expect(Math.min(...s)).toBeGreaterThan(0);
    },
    LONG
  );

  it(
    'the heaviest funded month: no world’s step over 50 ms',
    () => {
      const { core, worlds, dues, statics, timeline } = warmWorlds();
      const samples: number[] = [];
      for (let i = 0; i < SEEDS.length; i++) {
        const t0 = performance.now();
        core.step(worlds[i], dues[i], statics, timeline, SEEDS[i], NOWHERE);
        samples.push((performance.now() - t0) * 1000);
      }
      const sites = worlds.map((w) => sitesBought(w));
      console.log(
        `funded month ${MONTH}, bench city, ${ROWS} affordable rows, ${SEEDS.length} worlds: ` +
          `per world-month ${fmt(samples)}; sites the call bought by seed ${sites.join(', ')}`
      );
      expect(worlds.every((w) => w.month === MONTH)).toBe(true);
      expect(samples).toHaveLength(SEEDS.length);
      expect(Math.max(...samples)).toBeLessThanOrEqual(HEAVY_BAR_MS * 1000);
    },
    LONG
  );

  it(
    'the eleven quiet months after it: mean at most 250 µs',
    () => {
      const { core, worlds, dues, statics, timeline } = quietWorlds();
      const samples: number[] = [];
      for (let m = MONTH + 1; m <= MONTH + AFTER; m++) {
        for (let i = 0; i < SEEDS.length; i++) {
          const t0 = performance.now();
          core.step(worlds[i], dues[i], statics, timeline, SEEDS[i], NOWHERE);
          samples.push((performance.now() - t0) * 1000);
        }
      }
      const kinds = new Map<string, number>();
      for (const w of worlds)
        for (let row = 0; row < w.projects.n; row++)
          if (w.projects.kind[row] === 1) {
            const k = `origin ${w.projects.origin[row]} backing ${w.projects.backing[row]}`;
            kinds.set(k, (kinds.get(k) ?? 0) + 1);
          }
      console.log(
        `funded months ${MONTH + 1}..${MONTH + AFTER}, bench city, ${ROWS} affordable rows, ` +
          `${SEEDS.length} worlds, own.perYear ${QUIET}: per world-month ${fmt(samples)}; ` +
          `affordable rows in the worlds by kind: ` +
          [...kinds].map(([k, n]) => `${k} ${n}`).join(', ')
      );
      expect(samples).toHaveLength(SEEDS.length * AFTER);
      expect(mean(samples)).toBeLessThanOrEqual(BAR_US);
    },
    LONG
  );

  it(
    'each hook in the funded month: printed',
    () => {
      const spent = Object.fromEntries(HOOKS.map((h) => [h, 0])) as Record<Hook, number>;
      const { core, worlds, dues, statics, timeline } = warmWorlds(timedSystem(spent));
      const per = Object.fromEntries(HOOKS.map((h) => [h, [] as number[]])) as Record<
        Hook,
        number[]
      >;
      const whole: number[] = [];
      for (let i = 0; i < SEEDS.length; i++) {
        for (const h of HOOKS) spent[h] = 0;
        const t0 = performance.now();
        core.step(worlds[i], dues[i], statics, timeline, SEEDS[i], NOWHERE);
        whole.push((performance.now() - t0) * 1000);
        for (const h of HOOKS) per[h].push(spent[h]);
      }
      const rest = whole.map((w, j) => w - HOOKS.reduce((a, h) => a + per[h][j], 0));
      console.log(
        [
          `funded month ${MONTH} by hook, bench city, ${ROWS} affordable rows (hooks wrapped):`,
          `  step (wrapped)  ${fmt(whole)}`,
          ...HOOKS.map((h) => `  ${h.padEnd(15)} ${fmt(per[h])}`),
          `  core (rest)     ${fmt(rest)}`
        ].join('\n')
      );
      expect(whole).toHaveLength(SEEDS.length);
    },
    LONG
  );
});
