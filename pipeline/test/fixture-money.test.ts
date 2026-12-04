// fixture-0's public money: the affordable cases its projects carry (D1) and what a run under its
// own rounds model holds. These test the fixture's data: if one fails, look at the fixture's mini
// sources (project-records for the projects, round-records for the rounds), not the engine.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { decodeOptionPayload } from '../../src/lib/data/option-table';
import { decodePolicyPayload } from '../../src/lib/data/policy-codec';
import { decodeScenarioPayload } from '../../src/lib/data/scenario-codec';
import { buildSimInput } from '../../src/lib/sim/world/input/build';
import type { CompileCtx } from '../../src/lib/sim/world/policy/compile';
import type { PolicyTimeline } from '../../src/lib/sim/world/policy/frame';
import { moneyRun, moneyTimeline } from '../../src/lib/sim/world/money/test/system';
import { horizonMonth } from '../../src/lib/sim/world/test/run';
import { STEP_AWARD, type World } from '../../src/lib/sim/world/types';
import { DEFAULT_POLICY4 } from '../../src/lib/timeline/policy4';
import { parseCalibration } from '../../src/lib/timelapse/model';
import { parseProjectsFile } from '../../src/lib/timelapse/projects';

const DIR = join(__dirname, '../../e2e/fixtures/data/fixture-0/scenarios/fzp');
const json = (name: string): unknown => JSON.parse(readFileSync(join(DIR, name), 'utf8'));
const inflated = (name: string) => inflateRawSync(readFileSync(join(DIR, name)));

const projects = parseProjectsFile(json('projects.json')).projects;
const calibration = parseCalibration(json('calibration.json'));

/** fixture-0's compile context, its window running to the horizon. */
function fixtureCtx(): CompileCtx {
  const parcels = decodeScenarioPayload(inflated('parcels.bin'));
  const options = decodeOptionPayload(inflated('options.bin'));
  const input = buildSimInput({
    parcels,
    projects: parseProjectsFile(json('projects.json')),
    calibration,
    options
  });
  return {
    input,
    layers: { parcels, policy: decodePolicyPayload(inflated('policy.bin'), parcels), options },
    windowMonths: horizonMonth(input.asOf),
    now: () => 0
  };
}

type Run = ReturnType<typeof moneyRun> & { timeline: PolicyTimeline };
const runs = new Map<number, Run>();

/** The default document run on fixture-0 under seed `seed` through the horizon (once per seed). */
function runOf(seed: number): Run {
  let r = runs.get(seed);
  if (!r) {
    const ctx = fixtureCtx();
    const timeline = moneyTimeline(DEFAULT_POLICY4, ctx);
    r = { ...moneyRun(ctx, timeline, seed, horizonMonth(ctx.input.asOf)), timeline };
    runs.set(seed, r);
  }
  return r;
}

/** The day one calendar year after `day` (UTC; 29 February to 28 February). */
function yearAfter(day: number): number {
  const d = new Date(day * 86_400_000);
  const y = d.getUTCFullYear() + 1;
  const m = d.getUTCMonth();
  const date = Math.min(d.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
  return Date.UTC(y, m, date) / 86_400_000;
}

/** A yearly inflow's last arrival: the last anniversary of `from` on or before `to`. */
function lastArrival(from: number, to: number | null): number {
  if (to === null) return Infinity;
  let day = from;
  while (yearAfter(day) <= to) day = yearAfter(day);
  return day;
}

/** The pool whose round closes a project's financing: the bond and credit round. */
const closingPool = (): string => calibration.rounds!.programmes.find((p) => p.closes)!.pool;

/** The id of the baseline programme of pool `pool`. */
const programmeOf = (pool: string): string =>
  calibration.baselineFunding!.programmes.find((p) => p.pool === pool)!.id;

/** The row's `programmes` just after its `what` step on `day`; null when it has none. */
function programmesAt(world: World, row: number, day: number, what: number): string[] | null {
  const s = world.steps;
  for (let k = 0; k < s.n; k++) {
    if (s.row[k] === row && s.day[k] === day && s.what[k] === what) {
      return s.programmes[k] === '' ? [] : s.programmes[k].split(',');
    }
  }
  return null;
}

describe('fixture-0 money', () => {
  it('carries a City-backed project waiting for money', () => {
    const waiting = projects.filter(
      (p) =>
        p.affordable?.cityBacked === true &&
        p.affordable.awarded.length === 0 &&
        p.affordable.bondAward === null &&
        p.stage !== 'construction'
    );
    expect(waiting.length).toBeGreaterThan(0);
  });

  it('carries a project already awarded', () => {
    const pool = closingPool();
    const awarded = projects.filter(
      (p) => p.affordable?.bondAward != null && p.affordable.awarded.includes(pool)
    );
    expect(awarded.length).toBeGreaterThan(0);
  });

  it("carries a sponsor's own project", () => {
    const own = projects.filter(
      (p) =>
        p.affordable?.origin === 'own' &&
        p.affordable.cityBacked === false &&
        p.affordable.cityCommitted === 0 &&
        p.affordable.cityPaid === 0
    );
    expect(own.length).toBeGreaterThan(0);
  });

  it('carries a site with an affordable phase', () => {
    const sites = projects.filter(
      (p) => p.affordable == null && (p.phases ?? []).some((ph) => ph.affordable === true)
    );
    expect(sites.length).toBeGreaterThan(0);
  });

  it('runs public money with an award in its first years', () => {
    const { rec, ledger } = runOf(1);
    const early = rec.events.filter((e) => e.kind === 'award' && e.month <= 36);
    expect(early.length).toBeGreaterThan(0);
    expect(ledger.some((e) => e.kind === 'commit')).toBe(true);
  });

  it('books State credits to some bond winners and not others', () => {
    const { rec, world } = runOf(1);
    const rider = programmeOf(
      calibration.rounds!.programmes.find(
        (p) => p.rides?.how === 'with' && p.rides.on === closingPool()
      )!.pool
    );
    const held = rec.events
      .filter((e) => e.kind === 'award')
      .map((e) => programmesAt(world, e.row, e.day, STEP_AWARD)!.includes(rider));
    expect(held).toContain(true);
    expect(held).toContain(false);
  });

  it('holds a housing-programme round paid by the stream behind once the first has ended', () => {
    const { timeline, ledger } = runOf(1);
    const behind = calibration.rounds!.programmes.find((p) => p.rides?.how === 'behind')!;
    const first = behind.rides!.on;
    // The first stream's last money: a pool's money at a round is its inflows in the twelve
    // months up to the round's day, so a round a year or more after it is not reached.
    const lastPaid = Math.max(
      ...calibration
        .baselineFunding!.pools.find((p) => p.id === first)!
        .inflows.filter((f) => (f.kind === 'once' ? f.dollars : f.dollarsPerYear) > 0)
        .map((f) => (f.kind === 'yearly' ? lastArrival(f.from, f.to) : f.day))
    );
    expect(Number.isFinite(lastPaid)).toBe(true);
    const held: { day: number; pays: string }[] = [];
    for (let m = 1; m <= timeline.readyThrough(); m++) {
      const fin = timeline.frameAt(m).finance;
      for (const r of fin?.rounds ?? []) {
        if (fin!.pools[r.pool].id !== first) continue;
        if (held.some((h) => h.day === r.day)) continue;
        held.push({ day: r.day, pays: fin!.pools[r.pays].id });
      }
    }
    const unreached = held.filter((h) => h.day >= yearAfter(lastPaid));
    expect(unreached.length).toBeGreaterThan(0);
    const june = unreached[0]!;
    expect(new Date(june.day * 86_400_000).getUTCMonth()).toBe(5);
    expect(june.pays).toBe(behind.pool);
    // The rounds the first stream's money reaches are paid by it.
    for (const h of held.filter((x) => x.day > lastPaid && x.day < yearAfter(lastPaid))) {
      expect(h.pays).toBe(first);
    }
    // No project applies to the programme in those years: no money of the stream behind moves.
    expect(ledger.filter((e) => e.pool === behind.pool)).toEqual([]);
  });
});
