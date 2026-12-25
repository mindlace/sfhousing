// The record check (building-choice spec, Acceptance): the lines it gives a simulated statistic
// against a record target, its exit, the statistics of simulated starts, and one run on fixture-0.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { RecordTargets, Target } from '../pipeline/lib/building-records';
import type { ProjectHistory } from '../src/lib/timelapse/types';
import { isoToDay } from '../pipeline/project-records/multiphase';
import { recordTargets } from '../pipeline/lib/building-records';
import { addressFiles } from '../pipeline/lib/content-address';
import { LIVE_CAL } from '../pipeline/lib/fzp-cal/config';
import { heightTimeDiagnostics } from '../pipeline/lib/fzp-cal/height-time';
import { shippedStep } from '../pipeline/lib/fzp-cal/shipped-step';
import {
  acceptMisses,
  checkLines,
  emptySimStats,
  formatLine,
  inLimitHeightRatio,
  main,
  openWorlds,
  RECORD_MONTHS,
  recordCallSitesOf,
  recordExit,
  reportText,
  simProjectsOf,
  simStats,
  stageMonthTargets,
  standingRunOf,
  type CheckLine,
  type SimProject,
  type SimStats
} from './record-check';
import { applyOutlook } from '../src/lib/sim/world/input/outlook';
import { DEFAULT_POLICY4 } from '../src/lib/timeline/policy4';
import { fundingPresets } from '../src/lib/sim-page/funding-presets';
import { manifestFiles } from '../src/lib/data/manifest';
import { toContentForm } from './content-form';
import { docFor } from './money-monotone';
import { ACCEPTED_MISSES } from './record-check-accepted';
import { cpSync } from 'node:fs';
import { beforeAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { CATALOGUE } from '../src/lib/game/catalogue/rounds';
import { catalogueDoc } from '../src/lib/game/offer';
import { openEngine, type Engine } from './lib/engine-runner';
import type { Worlds } from './record-check';
import { bonusEnvelope, priceStepOf } from '../src/lib/sim/choice/bonus';
import { capFrom } from '../src/lib/sim/choice/choose';
import { bonusModel, limitedTo, withBonus } from '../src/lib/sim/world/fixtures/bonus-fixture';
import { precomputeOf } from '../src/lib/sim/world/input/build';
import { staticsOf } from '../src/lib/sim/world/statics';
import { miniInput } from '../src/lib/sim/world/test/mini';
import { horizonMonth, runWorld, SEEDS } from '../src/lib/sim/world/test/run';
import { frameOf, oneFrame } from '../src/lib/sim/world/test/timeline';
import { BACKING_CITY, NO_DAY, ORIGIN_SIM } from '../src/lib/sim/world/types';
import { STAGE_ORDER } from '../src/lib/timelapse/types';
import { pushRev } from '../src/lib/sim/world/columns';
import { LIMIT_BUCKETS, PROJECT_MIN_HOMES } from '../pipeline/lib/building-records';
import { MONTH_DAYS } from '../src/lib/timelapse/time';

// Seams for the money option's narrowing: `tiersError` makes the series' tiers throw, and
// `noFinance` gives the score statics no tier baseline (a dataset without finance). Both pass
// through when unset.
const moneySeam = vi.hoisted(() => ({ tiersError: null as Error | null, noFinance: false }));
vi.mock('../src/lib/sim/world/score/series', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/sim/world/score/series')>();
  return {
    ...real,
    extrasOf: (...a: Parameters<typeof real.extrasOf>) => {
      const e = real.extrasOf(...a);
      const err = moneySeam.tiersError;
      return err === null
        ? e
        : {
            ...e,
            tiers: () => {
              throw err;
            }
          };
    }
  };
});
vi.mock('../src/lib/sim/world/score', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/sim/world/score')>();
  return {
    ...real,
    scoreStaticsOf: (...a: Parameters<typeof real.scoreStaticsOf>) => {
      const s = real.scoreStaticsOf(...a);
      return moneySeam.noFinance ? { ...s, tierBaseline: null } : s;
    }
  };
});
afterEach(() => {
  moneySeam.tiersError = null;
  moneySeam.noFinance = false;
});

const compiled = vi.hoisted(() => ({ inputs: [] as unknown[] }));
vi.mock('../src/lib/sim/world/policy/compile', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/sim/world/policy/compile')>();
  return {
    ...real,
    compileTimeline: (...a: Parameters<typeof real.compileTimeline>) => {
      compiled.inputs.push(a[2].input);
      return real.compileTimeline(...a);
    }
  };
});
const funding = vi.hoisted(() => ({ lines: [] as unknown[], runs: [] as unknown[] }));
vi.mock('./lib/funding-checks', () => ({
  fundingCheckLines: (run: unknown) => {
    funding.runs.push(run);
    return funding.lines;
  }
}));
afterEach(() => {
  funding.lines = [];
  funding.runs = [];
});

const FIXTURE = 'e2e/fixtures/data/fixture-0';
/** Enough for one 120-month run of the fixture; a test argument, not a wait. */
const RUN_MS = 300_000;

const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

const target = (stat: number, n: number, tol: number): Target => ({
  stat,
  n,
  se: tol / 2,
  tol,
  checked: n >= 30
});

/** Record targets with every check present: n 100 unless a test changes one. */
function targets(): RecordTargets {
  const bands = [4, 7, 12, 20, 999];
  return {
    schema: 1,
    asOf: 20_000,
    window: ['2016-01-01', '2026-01-01'],
    heightRatio: [4, 6, 8, 12, 999].map((upTo) => ({
      upTo,
      mean: target(0.72, 100, 0.1),
      nearLimit: target(0.5, 100, 0.1),
      overLimit: 0
    })),
    constructionType: {
      byBand: bands.map((upTo) => ({ upTo, n: 100, V: 50, III: 20, I: 30, other: 0 })),
      maxStories: { V: 6, III: 8 },
      recordsOver: { V: 0, III: 0 },
      typeIShare8to12: target(0.9, 142, 0.05)
    },
    stageMonths: {
      permitIssued: bands.map((upTo) => ({ upTo, ...target(6, 100, 2) })),
      construction: bands.map((upTo) => ({ upTo, ...target(25, 100, 3) }))
    },
    homesPerProject: bands.map((upTo) => ({ upTo, ...target(50, 100, 10) })),
    largeLotTypeI: target(0.6, 40, 0.15),
    cohort: {
      affordable: { mean: 1.2, n: 38, se: 0.1 },
      private: { mean: 1, n: 400, se: 0.03 },
      diff: 0.2,
      se: 0.1
    },
    overLimit: []
  };
}

/** Simulated statistics that meet every target of `targets()`. */
function meeting(): SimStats {
  const s = emptySimStats();
  for (const b of s.heightRatio) Object.assign(b, { n: 200, mean: 0.72, nearLimit: 0.5 });
  for (const b of s.typeByBand) Object.assign(b, { n: 100, V: 50, III: 20, I: 30 });
  s.typeI8to12 = { n: 100, k: 90 };
  for (const b of s.stageMonths.permitIssued) Object.assign(b, { n: 100, median: 6 });
  for (const b of s.stageMonths.construction) Object.assign(b, { n: 100, median: 25 });
  for (const b of s.stageMonths.issuedToComplete) Object.assign(b, { n: 100, median: 31 });
  for (const b of s.homesPerProject) Object.assign(b, { n: 100, median: 50 });
  s.largeLotTypeI = { n: 50, k: 30 };
  s.cohort = { affordable: { n: 10, mean: 1.1 }, private: { n: 300, mean: 0.9 } };
  return s;
}

const line = (lines: CheckLine[], check: string): CheckLine => {
  const l = lines.find((x) => x.check === check);
  if (l === undefined) throw new Error(`no line ${check}`);
  return l;
};

describe('checkLines', () => {
  it('passes every check the simulation meets, and gives one line per check', () => {
    const lines = checkLines(targets(), meeting());
    expect(lines.filter((l) => l.status === 'miss')).toEqual([]);
    expect(lines.filter((l) => l.status === 'pass').length).toBeGreaterThan(20);
    expect(new Set(lines.map((l) => l.check)).size).toBe(lines.length);
    expect(recordExit(lines)).toBe(0);
  });

  it('passes a sim mean of 0.80 against a target of 0.72 ± 0.10', () => {
    const sim = meeting();
    sim.heightRatio[1].mean = 0.8;
    const l = line(checkLines(targets(), sim), 'height ÷ limit ≤ 6: mean');
    expect(l).toMatchObject({
      status: 'pass',
      sim: 0.8,
      target: 0.72,
      tol: 0.1,
      n: 100,
      simN: 200
    });
  });

  it('misses a mean outside the tolerance', () => {
    const sim = meeting();
    sim.heightRatio[1].mean = 0.83;
    expect(line(checkLines(targets(), sim), 'height ÷ limit ≤ 6: mean').status).toBe('miss');
  });

  it('misses a Type V start above 6 stories whatever the n', () => {
    const sim = meeting();
    sim.over.V = 1;
    for (const b of sim.typeByBand) b.n = 1;
    const lines = checkLines(targets(), sim);
    expect(line(lines, 'Type V above 6 stories')).toMatchObject({ status: 'miss', sim: 1 });
    expect(line(lines, 'Type III above 8 stories').status).toBe('pass');
    expect(recordExit(lines)).toBe(1);
  });

  it('reports a bucket whose records number fewer than 30, whatever the simulation', () => {
    const t = targets();
    t.heightRatio[3].mean = target(1.1, 11, 0.1);
    t.heightRatio[3].nearLimit = target(0.36, 11, 0.29);
    const sim = meeting();
    sim.heightRatio[3].mean = 3;
    const lines = checkLines(t, sim);
    expect(line(lines, 'height ÷ limit ≤ 12: mean')).toMatchObject({ status: 'report', n: 11 });
    expect(recordExit(lines)).toBe(0);
  });

  it('misses a checked target the simulation has no project for', () => {
    const sim = meeting();
    sim.homesPerProject[2].n = 0;
    expect(line(checkLines(targets(), sim), 'homes per project ≤ 12 stories').status).toBe('miss');
  });

  it('reports the type shares by band, the summed stages and the cohort', () => {
    const lines = checkLines(targets(), meeting());
    expect(line(lines, 'Type I share ≤ 7 stories')).toMatchObject({
      status: 'report',
      sim: 0.3,
      target: 0.3
    });
    expect(line(lines, 'issued to completion ≤ 4 stories (months)')).toMatchObject({
      status: 'report',
      sim: 31,
      target: 28.4,
      n: null
    });
    expect(line(lines, 'height ÷ limit, affordable − private').status).toBe('report');
  });
});

/** A completed permit-only history first recorded in 2018 at `stories` on a limit of `base`. */
function hist(id: string, stories: number, base: number): ProjectHistory {
  const issued = isoToDay('2018-03-01');
  return {
    id,
    pathway: 'permitOnly',
    parcelIds: [],
    entered: {
      permitFiled: isoToDay('2017-06-01'),
      permitIssued: issued,
      construction: issued + 100,
      complete: issued + 800
    },
    end: { kind: 'complete', day: issued + 800 },
    unitsAt: { permitFiled: 20 },
    existingUnits: 0,
    storiesProposed: stories,
    baseStoriesAtFiling: base,
    sources: [],
    quality: [],
    planningProposed: null
  } as ProjectHistory;
}

describe('the height ÷ limit checks on records at or under their limit', () => {
  // Base 4: 30 at 4 stories, 10 at 3, and 20 over their limit at 6 (density bonus).
  const hs = [
    ...Array.from({ length: 30 }, (_, i) => hist(`A${i}`, 4, 4)),
    ...Array.from({ length: 10 }, (_, i) => hist(`B${i}`, 3, 4)),
    ...Array.from({ length: 20 }, (_, i) => hist(`C${i}`, 6, 4))
  ];
  const inLimit = inLimitHeightRatio(hs, isoToDay('2026-09-30'));

  it('leaves out every record built over its limit', () => {
    const b = inLimit.find((x) => x.upTo === 4)!;
    expect(b.mean.n).toBe(40);
    expect(b.mean.stat).toBeCloseTo((30 + 10 * 0.75) / 40, 9);
    expect(b.nearLimit.stat).toBe(0.75);
    expect(b.overLimit).toBe(0);
  });

  it('judges height on all records and reports the in-limit lines and the share over the limit', () => {
    const t = targets();
    // all records: mean 1.3 with 25 of 100 over their limit
    for (const b of t.heightRatio) Object.assign(b, { mean: target(1.3, 100, 0.1), overLimit: 25 });
    const within = targets().heightRatio; // mean 0.72, as meeting() simulates
    const lines = checkLines(t, meeting(), within);
    expect(line(lines, 'height ÷ limit ≤ 6: mean')).toMatchObject({
      status: 'miss',
      target: 1.3,
      n: 100
    });
    expect(line(lines, 'height ÷ limit ≤ 6: share ≥ 0.9').status).toBe('pass');
    expect(line(lines, 'height ÷ limit ≤ 6, records within their limit: mean')).toMatchObject({
      status: 'report',
      sim: 0.72,
      simN: 200,
      target: 0.72,
      n: 100
    });
    expect(
      line(lines, 'height ÷ limit ≤ 6, records within their limit: share ≥ 0.9')
    ).toMatchObject({ status: 'report', sim: 0.5, target: 0.5 });
    expect(line(lines, 'height ÷ limit ≤ 6: records over their limit')).toMatchObject({
      status: 'report',
      sim: null,
      target: 0.25,
      n: 100
    });
    // without the in-limit targets there are no in-limit lines
    const bare = checkLines(t, meeting());
    expect(bare.some((l) => l.check.includes('records within their limit'))).toBe(false);
    expect(line(bare, 'height ÷ limit ≤ 6: mean').status).toBe('miss');
  });
});

describe('the over-limit checks', () => {
  const overTarget = (shareN: number): RecordTargets['overLimit'] => [
    { upTo: 6, share: target(0.3, shareN, 0.14), ratio: target(1.3, 40, 0.1) }
  ];

  it('passes the share of starts over the limit and their median ratio within tolerance', () => {
    const t = targets();
    t.overLimit = overTarget(40);
    const sim = meeting();
    sim.overLimit[1] = { upTo: 6, n: 10, share: 0.3, overN: 3, ratio: 8 / 6, ratioSe: 0 };
    const lines = checkLines(t, sim);
    expect(line(lines, 'over limit ≤ 6: share of starts')).toMatchObject({
      status: 'pass',
      sim: 0.3,
      simN: 10,
      target: 0.3,
      n: 40
    });
    // two standard errors of the difference: the target's SE 0.07 and the 10 starts' sampling
    expect(line(lines, 'over limit ≤ 6: share of starts').tol).toBeCloseTo(
      2 * Math.sqrt(0.07 ** 2 + (0.3 * 0.7) / 10),
      12
    );
    expect(line(lines, 'over limit ≤ 6: median stories ÷ limit')).toMatchObject({
      status: 'pass',
      sim: 8 / 6,
      simN: 3,
      target: 1.3,
      n: 40
    });
    expect(recordExit(lines)).toBe(0);
  });

  it('reports a share target of fewer than 30 records', () => {
    const t = targets();
    t.overLimit = overTarget(20);
    const sim = meeting();
    sim.overLimit[1] = { upTo: 6, n: 10, share: 0.9, overN: 9, ratio: 8 / 6, ratioSe: 0 };
    const l = line(checkLines(t, sim), 'over limit ≤ 6: share of starts');
    expect(l).toMatchObject({ status: 'report', n: 20 });
  });
});

describe('the share lines: two standard errors of the difference', () => {
  // target 0.4 with standard error 0.05 over 20 starts: the old tolerance 2 × 0.05 = 0.1, the new
  // 2 × √(0.05² + 0.4 × 0.6 ÷ 20) ≈ 0.241; one start is 0.05 of the share
  const TOL = 2 * Math.sqrt(0.05 ** 2 + (0.4 * 0.6) / 20);
  const withShares = (sim: number) => {
    const t = targets();
    t.heightRatio[1].nearLimit = target(0.4, 100, 0.1);
    t.overLimit = [{ upTo: 6, share: target(0.4, 100, 0.1), ratio: target(1.3, 40, 0.1) }];
    const s = meeting();
    s.heightRatio[1] = { upTo: 6, n: 20, mean: 0.72, nearLimit: sim };
    s.overLimit[1] = {
      upTo: 6,
      n: 20,
      share: sim,
      overN: Math.round(sim * 20),
      ratio: 1.3,
      ratioSe: 0
    };
    const lines = checkLines(t, s);
    return [
      line(lines, 'height ÷ limit ≤ 6: share ≥ 0.9'),
      line(lines, 'over limit ≤ 6: share of starts')
    ];
  };

  it('a target of 0.4 (SE 0.05) over 20 starts has tolerance 2 × √(0.05² + 0.4 × 0.6 ÷ 20)', () => {
    for (const l of withShares(0.4)) {
      expect(l.status).toBe('pass');
      expect(l.tol).toBeCloseTo(TOL, 12);
    }
  });

  it('passes a share one start beyond the old bound (0.55 against 0.4 ± 0.1)', () => {
    expect(0.55 - 0.4).toBeGreaterThan(0.1);
    for (const l of withShares(0.55)) expect(l.status).toBe('pass');
  });

  it('still misses a share beyond the new bound (0.65 against 0.4 ± 0.241)', () => {
    expect(0.65 - 0.4).toBeGreaterThan(TOL);
    for (const l of withShares(0.65)) expect(l.status).toBe('miss');
  });
});

describe('the median lines: two standard errors of the difference', () => {
  // 81 values, R type 7: the 25th percentile is value 20 and the 75th value 60, so with a step of
  // 27/40 the IQR is 27; the median (value 40) is base + 27
  const STEP = 27 / 40;
  const values = (base: number) => Array.from({ length: 81 }, (_, k) => base + k * STEP);
  // target tolerance 8 (SE 4); simulated SE 1.25 × 27 ÷ (1.35 × 9)
  const TOL = 2 * Math.sqrt(4 ** 2 + ((1.25 * 27) / (1.35 * 9)) ** 2);
  const from = 0;
  const to = 100_000;
  const project = (o: Partial<SimProject>): SimProject => ({
    start: 100,
    stories: 5,
    limit: 5,
    row: 0,
    bonusRoom: false,
    localProgramBarred: false,
    envelopeStories: null,
    callSite: false,
    type: 'V',
    units: 20,
    lotAreaM2: 500,
    affordable: false,
    issued: 200,
    construction: null,
    complete: null,
    exit: null,
    ...o
  });
  /** The homes-per-project ≤ 7 line of these unit counts against a target of `stat` ± 8. */
  const homesLine = (units: number[], stat: number) => {
    const t = targets();
    t.homesPerProject[1] = { upTo: 7, ...target(stat, 100, 8) };
    const s = simStats(
      units.map((u) => project({ units: u })),
      [from, to]
    );
    return line(checkLines(t, s), 'homes per project ≤ 7 stories');
  };

  it('a target of tolerance 8 over 81 starts of IQR 27 has tolerance about 9.740', () => {
    expect(TOL).toBeCloseTo(9.74, 3);
    const l = homesLine(values(10), 37);
    expect(l).toMatchObject({ status: 'pass', sim: 37, simN: 81, target: 37 });
    expect(l.tol).toBeCloseTo(TOL, 12);
  });

  it('passes a median 9.5 off: a miss under the target-only 8, within 9.740', () => {
    expect(homesLine(values(10), 37 + 9.5).status).toBe('pass');
  });

  it('still misses a median beyond the combined tolerance (10 off)', () => {
    expect(homesLine(values(10), 37 + 10).status).toBe('miss');
  });

  it('takes se_s 0 with fewer than two simulated values', () => {
    const l = homesLine([37], 45);
    expect(l.tol).toBe(8);
    expect(l.status).toBe('pass');
    expect(homesLine([37], 45.1).status).toBe('miss');
  });

  it('a stage line takes the formula over its completed simulated spells only', () => {
    const t = targets();
    t.stageMonths.permitIssued[1] = { upTo: 7, ...target(31, 100, 8) };
    const done = values(4).map((months) =>
      project({ construction: 200 + Math.round(months * MONTH_DAYS * 1e6) / 1e6 })
    );
    // unfinished spells: counted in the Kaplan-Meier median, not in the spread
    const open = [1, 2, 3].map(() => project({}));
    const s = simStats([...done, ...open], [from, to]);
    const sim = s.stageMonths.permitIssued[1];
    expect(sim.n).toBe(81);
    expect(sim.unfinished).toBe(3);
    expect(sim.se).toBeCloseTo((1.25 * 27) / (1.35 * 9), 6);
    const l = line(checkLines(t, s), 'permit issued to construction ≤ 7 stories (months)');
    expect(l.tol).toBeCloseTo(TOL, 6);
  });
});

describe('Local Program lots in the height ÷ limit lines', () => {
  const base = {
    row: 0,
    start: 100,
    units: 10,
    bonusRoom: false,
    localProgramBarred: false,
    envelopeStories: null,
    callSite: false,
    type: 'V' as const,
    lotAreaM2: 300,
    affordable: false,
    issued: null,
    construction: null,
    complete: null,
    exit: null
  };
  const projects: SimProject[] = [
    { ...base, stories: 6, limit: 6 },
    { ...base, stories: 3, limit: 6 },
    { ...base, stories: 2, limit: 6, localProgramBarred: true },
    { ...base, stories: 6, limit: 6, localProgramBarred: true }
  ];

  it('leaves a barred start out of the mean and the share and prints it on its own line', () => {
    const s = simStats(projects, [0, 1000]);
    expect(s.heightRatio[1]).toEqual({ upTo: 6, n: 2, mean: 0.75, nearLimit: 0.5 });
    expect(s.localProgram[1]).toEqual({ upTo: 6, n: 2, mean: 2 / 3, nearLimit: 0.5 });
    expect(s.localProgram[0]).toEqual({ upTo: 4, n: 0, mean: 0, nearLimit: 0 });
    const lines = checkLines(targets(), s);
    expect(line(lines, 'height ÷ limit ≤ 6: mean')).toMatchObject({ sim: 0.75, simN: 2 });
    expect(line(lines, 'Local Program lots: height ÷ limit ≤ 6: mean')).toMatchObject({
      status: 'report',
      sim: 2 / 3,
      simN: 2,
      target: null
    });
    expect(line(lines, 'Local Program lots: height ÷ limit ≤ 6: share ≥ 0.9')).toMatchObject({
      status: 'report',
      sim: 0.5,
      simN: 2
    });
    expect(line(lines, 'Local Program lots: height ÷ limit ≤ 4: mean')).toMatchObject({
      sim: null,
      simN: 0
    });
  });
});

describe('recordExit', () => {
  it('is 1 with any miss and 0 with passes and reports only', () => {
    const l = (status: CheckLine['status']): CheckLine => ({
      check: status,
      status,
      sim: 0,
      simN: 0,
      target: 0,
      tol: 0,
      n: 0
    });
    expect(recordExit([l('pass'), l('report')])).toBe(0);
    expect(recordExit([l('pass'), l('miss'), l('report')])).toBe(1);
  });
});

describe('accepted misses', () => {
  const l = (check: string, status: CheckLine['status']): CheckLine => ({
    check,
    status,
    sim: 1,
    simN: 50,
    target: 2,
    tol: 0.1,
    n: 100
  });
  const accepted = new Set(['A']);

  it('marks a listed miss accepted and leaves an unlisted miss and a listed pass alone', () => {
    const lines = acceptMisses([l('A', 'miss'), l('B', 'miss'), l('C', 'pass')], accepted);
    expect(lines.map((x) => x.status)).toEqual(['accepted', 'miss', 'pass']);
    expect(acceptMisses([l('A', 'pass')], accepted)[0].status).toBe('pass');
  });

  it('exits 0 when only accepted lines miss and 1 on any other miss', () => {
    expect(recordExit(acceptMisses([l('A', 'miss'), l('C', 'pass')], accepted))).toBe(0);
    expect(recordExit(acceptMisses([l('A', 'miss'), l('B', 'miss')], accepted))).toBe(1);
  });

  it('prints an accepted miss distinctly', () => {
    const [a] = acceptMisses([l('A', 'miss')], accepted);
    expect(formatLine(a)).toMatch(/^accepted A: sim 1 \(n 50\), records 2 ± 0\.100 \(n 100\)$/);
    expect(formatLine(l('B', 'miss'))).toMatch(/^miss {5}B:/);
  });

  it('lists each owner-accepted line once, by a key the check gives, with its ruling', () => {
    // Every bucket's over-limit lines too, which `targets()` leaves out.
    const t: RecordTargets = {
      ...targets(),
      overLimit: [4, 6, 8, 12, 999].map((upTo) => ({
        upTo,
        share: target(0.3, 100, 0.1),
        ratio: target(1.3, 40, 0.1)
      }))
    };
    const keys = new Set(checkLines(t, meeting()).map((x) => x.check));
    const listed = ACCEPTED_MISSES.map((m) => m.check);
    expect(new Set(listed).size).toBe(listed.length);
    for (const m of ACCEPTED_MISSES) {
      expect(keys, m.check).toContain(m.check);
      expect(m.ruling).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(m.dataset).toMatch(/^\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/);
    }
  });
});

describe('standing conditions read in code (closing-29)', () => {
  const from = 1000;
  const to = 5000;
  const window: [number, number] = [from, to];
  // A row of the run: a market start issued in the window, no bonus.
  const row = (o: Partial<SimProject>): SimProject => ({
    row: 0,
    start: 1100,
    stories: 10,
    limit: 10,
    bonusRoom: false,
    localProgramBarred: false,
    envelopeStories: null,
    callSite: false,
    type: 'III',
    units: 60,
    lotAreaM2: 500,
    affordable: false,
    issued: 1200,
    construction: null,
    complete: null,
    exit: null,
    ...o
  });
  const line = (o: Partial<CheckLine> & Pick<CheckLine, 'check'>): CheckLine => ({
    status: 'miss',
    sim: 1,
    simN: 20,
    target: 2,
    tol: 0.1,
    n: 50,
    ...o
  });
  const textOf = (lines: CheckLine[]) => reportText(lines).join('\n');

  describe('closing-27: homes per project ≤ 12 stories', () => {
    const HPP = 'homes per project ≤ 12 stories';
    // floor 101 − 27 = 74
    const hpp = (o: Partial<CheckLine> = {}) =>
      line({ check: HPP, sim: 66, simN: 22, target: 101, tol: 27, n: 54, ...o });
    // The record's call sites with stories: 6 of 10 at 8 to 12 stories, median 131.5 there.
    const recordSites = [
      ...[100, 120, 130, 133, 140, 200].map((homes) => ({ stories: 10, homes })),
      ...[80, 90, 95, 300].map((homes) => ({ stories: 5, homes }))
    ];
    // Market rows of the band at 60, 62 and 65 homes (median 62); a market row at 4 stories and
    // an affordable row of the band that the market part leaves out.
    const market = [60, 62, 65].map((units, i) => row({ row: i, units }));
    const others = [
      row({ row: 3, units: 300, stories: 4, limit: 4 }),
      row({ row: 4, units: 400, affordable: true })
    ];
    // The run's call sites of the ten years: 1 of 4 in the band (share 0.25), and one bought
    // after the window, which is no site of the ten years.
    const sites = [
      row({ row: 10, affordable: true, callSite: true, units: 90 }),
      ...[11, 12, 13].map((r) =>
        row({ row: r, affordable: true, callSite: true, stories: 5, limit: 5, units: 120 })
      ),
      row({ row: 14, affordable: true, callSite: true, units: 50, start: to + 1, issued: to + 2 })
    ];
    const run = (o: Partial<Parameters<typeof standingRunOf>[0]> = {}) =>
      standingRunOf({
        projects: [...market, ...others, ...sites],
        window,
        siteDraw: null,
        recordCallSites: recordSites,
        ...o
      });

    it('holds: the line prints accepted, with both parts read', () => {
      const lines = acceptMisses([hpp()], ACCEPTED_MISSES, run());
      expect(lines[0].status).toBe('accepted');
      const text = textOf(lines);
      expect(text).toMatch(/^accepted homes per project ≤ 12 stories: sim 66/m);
      expect(text).toMatch(/market rows of the band: median 62 \(n 3\), under the floor 74/);
      expect(text).toMatch(/siteDraw null/);
      expect(text).toMatch(
        /call sites in the band: run 1 of 4 \(0\.250\), record 6 of 10 \(0\.600\)/
      );
      expect(text).not.toMatch(/owner's question/);
      expect(recordExit(lines)).toBe(0);
    });

    it("holds on the sites' median alone when their share in the band is not fewer", () => {
      // 3 of 4 in the band (0.75 ≥ 0.6), median 90 under 131.5
      const many = [10, 11, 12].map((r) =>
        row({ row: r, affordable: true, callSite: true, units: 90 })
      );
      const r = run({ projects: [...market, ...many, sites[3]] });
      expect(acceptMisses([hpp()], ACCEPTED_MISSES, r)[0].status).toBe('accepted');
    });

    it('the market part fails: a miss with the question note', () => {
      const big = [80, 82, 85].map((units, i) => row({ row: i, units }));
      const lines = acceptMisses([hpp()], ACCEPTED_MISSES, run({ projects: [...big, ...sites] }));
      expect(lines[0].status).toBe('miss');
      const text = textOf(lines);
      expect(text).toMatch(/^miss {5}homes per project ≤ 12 stories/m);
      expect(text).toMatch(
        /needs an owner's question \(closing-27, closing-32\): the market part fails/
      );
      expect(recordExit(lines)).toBe(1);
    });

    it('the City part fails on a fitted site draw: a miss with the question note', () => {
      const fitted = { terms: [], provenance: { tier: 2, source: 'fit' } } as never;
      const lines = acceptMisses([hpp()], ACCEPTED_MISSES, run({ siteDraw: fitted }));
      expect(lines[0].status).toBe('miss');
      expect(textOf(lines)).toMatch(
        /needs an owner's question \(closing-27, closing-32\): the City part fails/
      );
    });

    it("the City part fails when the run's sites are neither fewer nor smaller in the band", () => {
      const big = [10, 11, 12].map((r) =>
        row({ row: r, affordable: true, callSite: true, units: 150 })
      );
      const lines = acceptMisses([hpp()], ACCEPTED_MISSES, run({ projects: [...market, ...big] }));
      expect(lines[0].status).toBe('miss');
      expect(textOf(lines)).toMatch(/the City part fails/);
    });

    it('no call site issued in the ten years: the City part fails and says so', () => {
      const lines = acceptMisses(
        [hpp()],
        ACCEPTED_MISSES,
        run({ projects: [...market, ...others, sites[4]] })
      );
      expect(lines[0].status).toBe('miss');
      const text = textOf(lines);
      expect(text).toMatch(/call sites in the band: run none issued in the window/);
      expect(text).toMatch(
        /needs an owner's question \(closing-27, closing-32\): the City part fails: no call site in the ten/
      );
    });

    it('picks call sites by the permit issued in the window, as the line does', () => {
      // started in the window, issued after it: no site of the line's ten years
      const late = row({ row: 15, affordable: true, callSite: true, units: 90, issued: to + 5 });
      // started before the window, issued in it, at 5 stories: a site of the ten years
      const early = row({
        row: 16,
        affordable: true,
        callSite: true,
        stories: 5,
        limit: 5,
        units: 90,
        start: from - 5
      });
      const lines = acceptMisses(
        [hpp()],
        ACCEPTED_MISSES,
        run({ projects: [...market, ...others, ...sites, late, early] })
      );
      expect(textOf(lines)).toMatch(/call sites in the band: run 1 of 5 \(0\.200\)/);
    });

    it('a line that misses long is no shortfall: a miss with the question note', () => {
      const lines = acceptMisses([hpp({ sim: 140 })], ACCEPTED_MISSES, run());
      expect(lines[0].status).toBe('miss');
      expect(textOf(lines)).toMatch(
        /needs an owner's question \(closing-27, closing-32\): .*not short/
      );
    });

    it('the line passes: it prints the "now passes" note', () => {
      const lines = acceptMisses([hpp({ status: 'pass', sim: 90 })], ACCEPTED_MISSES, run());
      expect(lines[0].status).toBe('pass');
      expect(textOf(lines)).toMatch(/^accepted miss now passes: homes per project ≤ 12 stories$/m);
    });
  });

  describe('closing-28: over limit ≤ 4: median stories ÷ limit', () => {
    const MEDIAN = 'over limit ≤ 4: median stories ÷ limit';
    const med = (o: Partial<CheckLine> = {}) =>
      line({ check: MEDIAN, sim: 1.333, simN: 9, target: 1.5, tol: 0.1, n: 40, ...o });
    // The share lines of the ≤ 4 and the ≤ 6 bucket.
    const shares = (
      four: CheckLine['status'] = 'pass',
      six: CheckLine['status'] = 'pass'
    ): CheckLine[] => [
      line({ check: 'over limit ≤ 4: share of starts', status: four, sim: 0.3, target: 0.3 }),
      line({ check: 'over limit ≤ 6: share of starts', status: six, sim: 0.4, target: 0.4 })
    ];
    // Bonus starts of the bucket (limit 4, bonus room): market rows at 6 of 6 and 5 of 5, an
    // affordable row at 5 of a 7-story envelope (ratio 1.25, under the median).
    const bonus = (o: Partial<SimProject>) =>
      row({ limit: 4, bonusRoom: true, stories: 6, envelopeStories: 6, ...o });
    const marketRows = [bonus({ row: 1 }), bonus({ row: 2, stories: 5, envelopeStories: 5 })];
    const under = bonus({ row: 518, affordable: true, stories: 5, envelopeStories: 7 });
    const run = (projects: SimProject[]) =>
      standingRunOf({ projects, window, siteDraw: null, recordCallSites: [] });

    it('holds: the line prints accepted, naming the row under its envelope', () => {
      const lines = acceptMisses(
        [med(), ...shares()],
        ACCEPTED_MISSES,
        run([...marketRows, under])
      );
      expect(lines[0].status).toBe('accepted');
      const text = textOf(lines);
      expect(text).toMatch(/^accepted over limit ≤ 4: median stories ÷ limit/m);
      expect(text).toMatch(/row 518: 5 of a 7-story envelope/);
      expect(text).not.toMatch(/owner's question/);
    });

    it('holds with the share lines reports', () => {
      const lines = acceptMisses(
        [med(), ...shares('report', 'report')],
        ACCEPTED_MISSES,
        run([...marketRows, under])
      );
      expect(lines[0].status).toBe('accepted');
    });

    it('no affordable row under its envelope at or under the median: a question', () => {
      // at the top of its envelope; and one under it but above the median (7 of 4 = 1.75)
      const top = bonus({ row: 576, affordable: true, stories: 5, envelopeStories: 5 });
      const above = bonus({ row: 600, affordable: true, stories: 7, envelopeStories: 8 });
      const lines = acceptMisses(
        [med(), ...shares()],
        ACCEPTED_MISSES,
        run([...marketRows, top, above])
      );
      expect(lines[0].status).toBe('miss');
      expect(textOf(lines)).toMatch(
        /needs an owner's question \(closing-28\): no affordable row of the bucket/
      );
    });

    it("the bucket's share line misses: a question", () => {
      const lines = acceptMisses(
        [med(), ...shares('miss')],
        ACCEPTED_MISSES,
        run([...marketRows, under])
      );
      expect(lines[0].status).toBe('miss');
      expect(textOf(lines)).toMatch(
        /needs an owner's question \(closing-28\): over limit ≤ 4: share of starts miss/
      );
    });

    it("the ≤ 6 bucket's share line misses: a question", () => {
      const lines = acceptMisses(
        [med(), ...shares('pass', 'miss')],
        ACCEPTED_MISSES,
        run([...marketRows, under])
      );
      expect(lines[0].status).toBe('miss');
      expect(textOf(lines)).toMatch(
        /needs an owner's question \(closing-28\): over limit ≤ 6: share of starts miss/
      );
    });

    it('a bonus start above its envelope: a question', () => {
      const tall = bonus({ row: 9, limit: 6, stories: 9, envelopeStories: 8 });
      const lines = acceptMisses(
        [med(), ...shares()],
        ACCEPTED_MISSES,
        run([...marketRows, under, tall])
      );
      expect(lines[0].status).toBe('miss');
      expect(textOf(lines)).toMatch(/1 bonus start above its envelope's stories/);
    });

    it('the line passes: it prints the "now passes" note', () => {
      const lines = acceptMisses(
        [med({ status: 'pass', sim: 1.45 }), ...shares()],
        ACCEPTED_MISSES,
        run([...marketRows, under])
      );
      expect(lines[0].status).toBe('pass');
      expect(textOf(lines)).toMatch(
        /^accepted miss now passes: over limit ≤ 4: median stories ÷ limit$/m
      );
    });
  });

  it('a condition with no run to read keeps the line a miss, with the question note', () => {
    const l = line({ check: 'homes per project ≤ 12 stories', sim: 60, target: 101, tol: 27 });
    const [out] = acceptMisses([l], ACCEPTED_MISSES);
    expect(out.status).toBe('miss');
    expect(textOf([out])).toMatch(/needs an owner's question \(closing-27, closing-32\): no run/);
  });

  it('reads the record call sites of projects.json with stories on record', () => {
    const p = (id: string, origin: string | null, stories: number | null, units: number) =>
      ({ id, stories, units, ...(origin ? { affordable: { origin } } : {}) }) as never;
    expect(
      recordCallSitesOf([
        p('a', 'call', 10, 130),
        p('b', 'call', null, 90),
        p('c', 'site', 9, 50),
        p('d', null, 9, 50)
      ])
    ).toEqual([{ stories: 10, homes: 130 }]);
  });
});

describe('the accepted list and the money lines', () => {
  it('names no money line', () => {
    expect(ACCEPTED_MISSES.filter((m) => m.check.startsWith('funding:'))).toEqual([]);
  });
});

describe('stage-month targets on the spells the height-time fit uses', () => {
  const asOf = isoToDay('2026-09-30');
  /** A completed permit-only history at 3 stories: issued `issued`, construction `days` long. */
  const built = (id: string, issued: string, days: number): ProjectHistory => {
    const i = isoToDay(issued);
    const fcd = i + 100;
    return {
      ...hist(id, 3, 4),
      pathway: 'permitOnly',
      entered: { permitFiled: i - 200, permitIssued: i, construction: fcd, complete: fcd + days },
      end: { kind: 'complete', day: fcd + days }
    } as ProjectHistory;
  };
  // 40 spells entered 2015-2016 (before the latest ten years) take 900 days; 40 later take 500.
  const hs = [
    ...Array.from({ length: 40 }, (_, i) => built(`E${i}`, '2015-06-01', 900)),
    ...Array.from({ length: 40 }, (_, i) => built(`L${i}`, '2019-06-01', 500))
  ];
  const t = stageMonthTargets(hs, asOf, LIVE_CAL);
  const fit = shippedStep({ histories: hs, permits: [], asOf, cal: LIVE_CAL }).heightTime;

  it("gives the ≤ 4 construction target on the fit's own completed spells", () => {
    // every spell is ≤ 4 stories, so the fit's one band holds exactly the ≤ 4 spells; the fit's
    // headline median is Kaplan-Meier (first length at 0.5 or less), so the target is held to
    // the fit's completed-only median over the same spells
    expect(fit.upTo).toEqual([999]);
    const c4 = t.construction.find((b) => b.upTo === 4)!;
    expect(c4.n).toBe(80);
    const entry = heightTimeDiagnostics(fit)!.merged.find((b) => b.stage === 'construction')!;
    expect(entry.completed).toBe(80);
    expect(entry.unfinished).toBe(0);
    // 40 at 500 days and 40 at 900: the Kaplan-Meier estimate is 0.5 at 500 days, 16.4274 months,
    // the fit's own construction months for that band (the same median on the same spells)
    expect(c4.stat).toBeCloseTo(500 / MONTH_DAYS, 9);
    expect(c4.stat).toBeCloseTo(16.4274, 4);
    expect(c4.stat).toBeCloseTo(fit.steps[0].value.constructionMonths[0], 4);
    // the latest-ten-years selection the calibration writes differs: only the later 40
    const none = {
      index: new Map(),
      lotAreaM2: new Uint32Array(0),
      baseStories: new Uint8Array(0)
    };
    const old = recordTargets(hs, [], none, asOf).stageMonths.construction[0];
    expect(old.n).toBe(40);
  });

  it('gives the same records-side stat and tolerance as the shipped targets on one selection', () => {
    // every spell entered in 2019, inside both windows, with no exit for the purge censor: 40
    // completed (300 to 690 days) and 30 still under construction on the dataset date
    const open = (id: string): ProjectHistory => {
      const h = built(id, '2019-06-01', 0);
      const { permitFiled, permitIssued, construction } = h.entered;
      return {
        ...h,
        entered: { permitFiled, permitIssued, construction },
        end: { kind: 'open', lastObserved: asOf }
      } as ProjectHistory;
    };
    const one = [
      ...Array.from({ length: 40 }, (_, i) => built(`D${i}`, '2019-06-01', 300 + 10 * i)),
      ...Array.from({ length: 30 }, (_, i) => open(`O${i}`))
    ];
    const none = {
      index: new Map(),
      lotAreaM2: new Uint32Array(0),
      baseStories: new Uint8Array(0)
    };
    const shipped = recordTargets(one, [], none, asOf).stageMonths;
    const checked = stageMonthTargets(one, asOf, LIVE_CAL);
    expect(checked).toEqual(shipped);
    const c4 = checked.construction.find((b) => b.upTo === 4)!;
    // n and the tolerance from the 40 completed alone; the median counts the open 30
    expect(c4.n).toBe(40);
    // completions at 300..690 days (fcd 2019-09-09); the 30 open are unfinished at the dataset
    // date (over 7 years), longer than every completion, so they stay at risk throughout: the
    // estimate reaches 0.5 at the 35th of 70 spells, 300 + 340 = 640 days (completed-only: 495)
    expect(c4.stat).toBeCloseTo(640 / MONTH_DAYS, 9);
  });
});

describe('simStats', () => {
  const from = 1000;
  const to = 2000;
  const p = (o: Partial<SimProject>): SimProject => ({
    start: 1100,
    stories: 5,
    limit: 5,
    row: 0,
    bonusRoom: false,
    localProgramBarred: false,
    envelopeStories: null,
    callSite: false,
    type: 'V',
    units: 20,
    lotAreaM2: 500,
    affordable: false,
    issued: 1200,
    construction: 1200 + 6 * MONTH_DAYS,
    complete: 1200 + 30 * MONTH_DAYS,
    exit: null,
    ...o
  });

  it('divides stories by the limit at the start, by limit bucket, uncapped', () => {
    const s = simStats([p({}), p({ stories: 3 }), p({ stories: 6, limit: 4 })], [from, to]);
    expect(s.heightRatio[0]).toMatchObject({ upTo: 4, n: 1, mean: 1.5, nearLimit: 1 });
    expect(s.heightRatio[1]).toMatchObject({ upTo: 6, n: 2, mean: 0.8, nearLimit: 0.5 });
  });

  it('leaves out starts outside the window and counts types of permits issued in it', () => {
    const s = simStats(
      [
        p({ start: 900, issued: 1100 }),
        p({ start: 2100, issued: null }),
        p({ type: 'I', stories: 10, limit: 12, issued: 2100 })
      ],
      [from, to]
    );
    expect(s.heightRatio.reduce((a, b) => a + b.n, 0)).toBe(1);
    expect(s.typeByBand[1]).toMatchObject({ upTo: 7, n: 1, V: 1, III: 0, I: 0 });
    expect(s.typeI8to12).toEqual({ n: 0, k: 0 });
  });

  it('counts Type V above 6 and Type III above 8 among starts', () => {
    const s = simStats(
      [p({ stories: 7, limit: 8 }), p({ type: 'III', stories: 8, limit: 8 })],
      [from, to]
    );
    expect(s.over).toEqual({ V: 1, III: 0 });
  });

  it('times each stage on its own interval; a spell not finished by the window end is unfinished', () => {
    const s = simStats([p({}), p({ complete: null }), p({ complete: 3500 })], [from, 3000]);
    const band = (xs: SimStats['stageMonths']['permitIssued']) => xs[1];
    expect(band(s.stageMonths.permitIssued)).toMatchObject({ n: 3, unfinished: 0 });
    expect(band(s.stageMonths.permitIssued).median).toBeCloseTo(6, 9);
    // one completed at 24 months and two still under way at 3000 (53 months): no median
    expect(band(s.stageMonths.construction)).toMatchObject({ n: 1, unfinished: 2, median: null });
    expect(band(s.stageMonths.issuedToComplete)).toMatchObject({
      n: 1,
      unfinished: 2,
      median: null
    });
    // with the one completion only, the median is its length
    const one = simStats([p({})], [from, 3000]);
    expect(band(one.stageMonths.construction).median).toBeCloseTo(24, 9);
    expect(band(one.stageMonths.issuedToComplete).median).toBeCloseTo(30, 9);
  });

  it('times permit issued on market rows alone; affordable rows apart (K1, ruling closing-15)', () => {
    const market = p({});
    const affordable = p({
      affordable: true,
      construction: 1200 + 30 * MONTH_DAYS,
      complete: 1200 + 54 * MONTH_DAYS
    });
    const s = simStats([market, affordable], [from, 3000]);
    expect(s.stageMonths.permitIssued[1]).toMatchObject({ n: 1, unfinished: 0 });
    expect(s.stageMonths.permitIssued[1].median).toBeCloseTo(6, 9);
    expect(s.stageMonths.issuedToComplete[1]).toMatchObject({ n: 1, unfinished: 0 });
    expect(s.stageMonths.issuedToComplete[1].median).toBeCloseTo(30, 9);
    expect(s.stageMonths.affordablePermitIssued[1]).toMatchObject({ n: 1, unfinished: 0 });
    expect(s.stageMonths.affordablePermitIssued[1].median).toBeCloseTo(30, 9);
    const lines = checkLines(targets(), s);
    const own = line(lines, 'permit issued to construction, affordable ≤ 7 stories (months)');
    expect(own).toMatchObject({ status: 'report', simN: 1, target: null, n: null });
    expect(own.sim).toBeCloseTo(30, 9);
    expect(line(lines, 'permit issued to construction ≤ 7 stories (months)').sim).toBeCloseTo(6, 9);
  });

  describe('Kaplan-Meier stage months (height-time spec, stage targets)', () => {
    const end = 3000;
    const monthDays = MONTH_DAYS;
    /** Spells of `stage` entered so that an open one is 30 months old at `end`. */
    const entered = end - 30 * monthDays;
    const constructionSpell = (months: number | null) =>
      p({
        issued: 1100,
        construction: entered,
        complete: months === null ? null : entered + months * monthDays
      });
    const issuedSpell = (months: number | null) =>
      p({
        issued: entered,
        construction: months === null ? null : entered + months * monthDays,
        complete: null
      });
    const completeSpell = (months: number | null) =>
      p({
        issued: entered,
        construction: entered + 5 * monthDays,
        complete: months === null ? null : entered + months * monthDays
      });
    const many = <T>(count: number, make: () => T): T[] => Array.from({ length: count }, make);

    it('ten completed at 20 months and ten open at 30 at the window end give 20', () => {
      const s = simStats(
        [...many(10, () => constructionSpell(20)), ...many(10, () => constructionSpell(null))],
        [from, end]
      );
      expect(s.stageMonths.construction[1].median).toBeCloseTo(20, 9);
      expect(s.stageMonths.construction[1]).toMatchObject({ n: 10, unfinished: 10 });
      const issued = simStats(
        [...many(10, () => issuedSpell(20)), ...many(10, () => issuedSpell(null))],
        [from, end]
      );
      expect(issued.stageMonths.permitIssued[1].median).toBeCloseTo(20, 9);
      expect(issued.stageMonths.permitIssued[1].n).toBe(10);
      const complete = simStats(
        [...many(10, () => completeSpell(20)), ...many(10, () => completeSpell(null))],
        [from, end]
      );
      expect(complete.stageMonths.issuedToComplete[1].median).toBeCloseTo(20, 9);
      expect(complete.stageMonths.issuedToComplete[1].n).toBe(10);
    });

    it('six at 20, six at 40 and eight open at 30 give 40, not the completed-only 30', () => {
      // the completed twelve entered 50 months before the window end, the open eight 30 months
      const early = end - 50 * monthDays;
      const doneAt = (months: number) =>
        p({ issued: 1100, construction: early, complete: early + months * monthDays });
      const s = simStats(
        [
          ...many(6, () => doneAt(20)),
          ...many(6, () => doneAt(40)),
          ...many(8, () => constructionSpell(null))
        ],
        [from, end]
      );
      expect(s.stageMonths.construction[1]).toMatchObject({ n: 12, unfinished: 8 });
      expect(s.stageMonths.construction[1].median).toBeCloseTo(40, 9);
    });

    it('a row that exits 6 months into construction is unfinished at 6 months, not at the end', () => {
      const exited = () =>
        p({ issued: 1100, construction: entered, complete: null, exit: entered + 6 * monthDays });
      // two done at 10, two exiting at 6, one done at 20: cut at 6 the exits leave 3 at risk at 10
      // (2 events, estimate 1/3): median 10; at risk to the window end (30 months) they would leave
      // 5 at risk at 10 (estimate 0.6) and make the median 20
      const s = simStats(
        [...many(2, () => constructionSpell(10)), ...many(2, exited), constructionSpell(20)],
        [from, end]
      );
      expect(s.stageMonths.construction[1]).toMatchObject({ n: 3, unfinished: 2 });
      expect(s.stageMonths.construction[1].median).toBeCloseTo(10, 9);
    });

    it('an exit ends the issued-to-completion and permit spells at the exit day too', () => {
      const exitAt = (months: number) =>
        p({
          issued: entered,
          construction: null,
          complete: null,
          exit: entered + months * monthDays
        });
      const doneIn = (months: number) =>
        p({
          issued: entered,
          construction: entered + months * monthDays,
          complete: entered + months * monthDays
        });
      const s = simStats(
        [...many(2, () => doneIn(10)), ...many(2, () => exitAt(6)), doneIn(20)],
        [from, end]
      );
      expect(s.stageMonths.permitIssued[1].median).toBeCloseTo(10, 9);
      expect(s.stageMonths.issuedToComplete[1].median).toBeCloseTo(10, 9);
      expect(s.stageMonths.issuedToComplete[1]).toMatchObject({ n: 3, unfinished: 2 });
    });

    it('an exit before a stage is entered gives no spell in that stage', () => {
      // a row whose exit day falls before its construction entry has no construction spell
      const s = simStats(
        [
          p({
            issued: entered,
            construction: entered + 12 * monthDays,
            complete: null,
            exit: entered + 6 * monthDays
          })
        ],
        [from, end]
      );
      expect(s.stageMonths.construction[1]).toMatchObject({ n: 0, unfinished: 0 });
      expect(s.stageMonths.issuedToComplete[1]).toMatchObject({ n: 0, unfinished: 1 });
    });

    it('nine completed at 20 and eleven open at 30 have no median', () => {
      const s = simStats(
        [...many(9, () => constructionSpell(20)), ...many(11, () => constructionSpell(null))],
        [from, end]
      );
      expect(s.stageMonths.construction[1]).toMatchObject({ n: 9, unfinished: 11, median: null });
    });

    it('a side that never reaches 0.5 prints "no median" and its line is a report', () => {
      const sim = meeting();
      sim.stageMonths.construction[0] = { upTo: 4, n: 9, unfinished: 11, median: null, se: 0 };
      const lines = checkLines(targets(), sim);
      const l = line(lines, 'construction to completion ≤ 4 stories (months)');
      expect(l).toMatchObject({ status: 'report', sim: null, simN: 9, target: 25 });
      expect(formatLine(l)).toMatch(/sim no median \(n 9\), records 25/);
      expect(recordExit(lines)).toBe(0);
    });

    it('a records band with no median prints "no median" and its line is a report', () => {
      const t = targets();
      t.stageMonths.permitIssued[2] = {
        ...t.stageMonths.permitIssued[2],
        stat: null,
        checked: false
      };
      const sim = meeting();
      sim.stageMonths.permitIssued[2].median = 40;
      const lines = checkLines(t, sim);
      const l = line(lines, 'permit issued to construction ≤ 12 stories (months)');
      expect(l).toMatchObject({ status: 'report', sim: 40, target: null, n: 100 });
      expect(formatLine(l)).toMatch(/records no median/);
      expect(recordExit(lines)).toBe(0);
    });

    it('issued to completion with no median prints "no median"', () => {
      const sim = meeting();
      sim.stageMonths.issuedToComplete[0] = { upTo: 4, n: 2, unfinished: 5, median: null, se: 0 };
      const l = line(checkLines(targets(), sim), 'issued to completion ≤ 4 stories (months)');
      expect(l).toMatchObject({ status: 'report', sim: null, simN: 2 });
      expect(formatLine(l)).toMatch(/sim no median/);
    });

    it('still misses a checked stage target the simulation has no spell for', () => {
      const sim = meeting();
      sim.stageMonths.construction[1] = { upTo: 7, n: 0, unfinished: 0, median: null, se: 0 };
      const l = line(checkLines(targets(), sim), 'construction to completion ≤ 7 stories (months)');
      expect(l.status).toBe('miss');
      expect(formatLine(l)).toMatch(/sim none/);
    });
  });

  it('takes large lots with a limit of 13 or more, and homes of projects of 10 or more', () => {
    const s = simStats(
      [
        p({ type: 'I', stories: 20, limit: 20, lotAreaM2: 2000, units: 300 }),
        p({ type: 'I', stories: 10, limit: 20, lotAreaM2: 2000, units: 100 }),
        p({ lotAreaM2: 2000, units: 8 })
      ],
      [from, to]
    );
    expect(s.largeLotTypeI).toEqual({ n: 2, k: 1 });
    expect(s.homesPerProject[3]).toMatchObject({ upTo: 20, n: 1, median: 300 });
    expect(s.homesPerProject[1].n).toBe(0);
  });

  it('takes the share and median ratio over the limit on starts with bonus room', () => {
    const roomy = (stories: number) => p({ stories, limit: 6, bonusRoom: true });
    const s = simStats(
      [
        ...Array.from({ length: 7 }, () => roomy(6)),
        roomy(8),
        roomy(9),
        roomy(8),
        p({ stories: 9, limit: 6 }),
        p({ stories: 8, limit: 5 })
      ],
      [from, to]
    );
    expect(s.overLimit[1]).toMatchObject({ upTo: 6, n: 10, share: 0.3, overN: 3, ratio: 8 / 6 });
    expect(s.overLimit[0]).toEqual({ upTo: 4, n: 0, share: 0, overN: 0, ratio: 0, ratioSe: 0 });
    expect(s.overLimit.map((b) => b.upTo)).toEqual([4, 6, 8, 12, 999]);
  });
});

describe('simProjectsOf: the size as the run leaves it', () => {
  it("reads a revised row at its last revision's homes and stories; else the start size", () => {
    const input = miniInput();
    const statics = staticsOf(input);
    const timeline = oneFrame(frameOf(input));
    const w = runWorld(statics, timeline, SEEDS[0], horizonMonth(input.asOf));
    const p = w.projects;
    const stages = STAGE_ORDER.length;
    const issuedAt = STAGE_ORDER.indexOf('permitIssued');
    // the rows simProjectsOf reads, in its order
    const read: number[] = [];
    for (let r = 0; r < p.n; r++)
      if (p.origin[r] === ORIGIN_SIM && Number.isFinite(p.stories[r])) read.push(r);
    // the first row issued (so homes per project counts it), then any two others
    const rows: number[] = [];
    for (const r of read) {
      if (rows.length === 3) break;
      if (rows.length === 0 && p.entered[r * stages + issuedAt] === NO_DAY) continue;
      rows.push(r);
    }
    expect(rows).toHaveLength(3);
    const [revised, unrevised, noStories] = rows;
    const start = (r: number) => ({ units: p.units[r], stories: p.stories[r] });
    const before = rows.map(start);
    const later = (r: number) => (p.revLast[r] >= 0 ? p.revDay[p.revLast[r]] + 1 : input.asOf + 1);
    // revised: more homes (past the homes-per-project floor) and one more story
    const units = Math.max(p.units[revised] + 7, PROJECT_MIN_HOMES + 3);
    const stories = p.stories[revised] + 1;
    pushRev(p, revised, later(revised), units, stories);
    // no revision at all
    p.revLast[unrevised] = -1;
    // a revision that states no stories
    pushRev(p, noStories, later(noStories), p.units[noStories] + 5, null);
    const sims = simProjectsOf(w, input.parcels, timeline, statics);
    expect(sims).toHaveLength(read.length);
    const simOf = (r: number) => sims[read.indexOf(r)];
    expect(simOf(revised)).toMatchObject({ units, stories });
    expect(simOf(unrevised)).toMatchObject(before[1]);
    expect(simOf(noStories)).toMatchObject(before[2]);
    // homes per project and height ÷ limit read the revised size
    const one = simOf(revised);
    const all: [number, number] = [-Infinity, Infinity];
    const stats = simStats([one], all);
    expect(stats.homesPerProject.find((b) => b.n === 1)!.median).toBe(units);
    const bucket = LIMIT_BUCKETS.findIndex((upTo) => one.limit <= upTo);
    expect(stats.heightRatio[bucket].mean).toBeCloseTo(stories / one.limit, 12);
  });
});

describe('simProjectsOf', () => {
  const input = miniInput();
  const t = input.options;
  const m = bonusModel({ takeUp: 1, localProgramStacks: true });

  /**
   * The first mini lot above 5 stories whose envelope at a 5-story limit opens; with `lp`, only a
   * lot the dataset marks Local Program (1) or not (0).
   */
  function bonusLot(lp?: 0 | 1): number {
    const pre = precomputeOf(input);
    const prices = priceStepOf(pre.choice, pre.choiceStep);
    for (const lot of pre.candidates) {
      const cap = capFrom(input.parcels.fzpCap[lot]);
      const existing = input.parcels.existingUnits[lot];
      if (input.parcels.envelopeStories[lot] <= 5) continue;
      if (lp !== undefined && input.parcels.localProgram[lot] !== lp) continue;
      const env = bonusEnvelope(t, lot, 5, cap, existing, m.room.market, m.storyRoom, prices, null);
      if (env !== null) return lot;
    }
    throw new Error('no mini lot opens a bonus at 5 stories');
  }

  it('counts toward the over-limit share a start on an open lot, not one the Local Program closes', () => {
    const noStack = bonusModel({ takeUp: 1, localProgramStacks: false });
    const closed = bonusLot(1);
    const open = bonusLot(0);
    const inp = limitedTo(limitedTo(withBonus(input, noStack), closed, 5), open, 5);
    const statics = staticsOf(inp);
    // a hand-built frame: the plan owns every limit, so the Local Program lot is closed
    const timeline = oneFrame(frameOf(inp));
    const counted = { closed: 0, open: 0 };
    for (const seed of SEEDS) {
      const w = runWorld(statics, timeline, seed, horizonMonth(inp.asOf));
      const sims = simProjectsOf(w, inp.parcels, timeline, statics);
      const p = w.projects;
      let k = 0;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM) continue;
        const s = sims[k++];
        if (p.src[r] === closed) {
          expect(s.limit).toBe(5);
          expect(s.bonusRoom).toBe(false);
          expect(s.localProgramBarred).toBe(true);
          expect(p.limitStories[r]).toBe(0);
          counted.closed++;
        }
        if (p.src[r] === open && p.existing[r] === inp.parcels.existingUnits[open]) {
          expect(s.limit).toBe(5);
          expect(s.bonusRoom).toBe(true);
          expect(s.localProgramBarred).toBe(false);
          counted.open++;
        }
      }
      // the closed lot's starts leave the over-limit share's n, the open lot's enter it
      const window: [number, number] = [-Infinity, Infinity];
      const roomy = sims.filter((s) => s.bonusRoom && s.limit > 4 && s.limit <= 6).length;
      expect(simStats(sims, window).overLimit[1].n).toBe(roomy);
    }
    expect(counted.closed).toBeGreaterThan(0);
    expect(counted.open).toBeGreaterThan(0);
  });

  it('an affordable start on a near-transit lot whose ordinary envelope is null has room', () => {
    // story room 0: the ordinary envelope reaches only the limit (null), the near-transit one 3 more
    const lots = input.parcels.count;
    const all = Array.from({ length: lots }, (_, i) => i);
    const near = bonusModel({
      takeUp: 0,
      localProgramStacks: true,
      storyRoom: 0,
      nearTransit: { addedStories: 3, rows: all, count: lots }
    });
    const off = bonusModel({ takeUp: 0, localProgramStacks: true, storyRoom: 0 });
    const pre = precomputeOf(input);
    const prices = priceStepOf(pre.choice, pre.choiceStep);
    let opened = 0;
    for (const seed of SEEDS.slice(0, 4)) {
      const inp = withBonus(input, near);
      const statics = staticsOf(inp);
      const timeline = oneFrame(frameOf(inp));
      const w = runWorld(statics, timeline, seed, horizonMonth(inp.asOf));
      const p = w.projects;
      const read: number[] = [];
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM || !Number.isFinite(p.stories[r])) continue;
        p.kind[r] = 1;
        read.push(r);
      }
      const sims = simProjectsOf(w, inp.parcels, timeline, statics);
      const offInp = withBonus(input, off);
      const offTimeline = oneFrame(frameOf(offInp));
      const offSims = simProjectsOf(w, offInp.parcels, offTimeline, staticsOf(offInp));
      expect(sims).toHaveLength(read.length);
      read.forEach((r, k) => {
        const lot = p.src[r];
        const envelopeOf = (added: number | null) =>
          bonusEnvelope(
            t,
            lot,
            sims[k].limit,
            capFrom(input.parcels.fzpCap[lot]),
            p.existing[r],
            near.room.affordable,
            near.storyRoom,
            prices,
            added
          );
        const nearEnv = envelopeOf(3);
        expect(sims[k].affordable).toBe(true);
        expect(sims[k].bonusRoom).toBe(nearEnv !== null);
        expect(sims[k].envelopeStories).toBe(nearEnv?.stories ?? null);
        expect(sims[k].row).toBe(r);
        expect(sims[k].callSite).toBe(p.backing[r] === BACKING_CITY);
        expect(offSims[k].bonusRoom).toBe(envelopeOf(null) !== null);
        if (envelopeOf(null) === null && nearEnv !== null) {
          expect(offSims[k].bonusRoom).toBe(false);
          opened++;
        }
      });
    }
    expect(opened).toBeGreaterThan(0);
  });

  it("gives a bonus start its lot's limit and a start without the bonus its env", () => {
    const lot = bonusLot();
    const inp = limitedTo(withBonus(input, m), lot, 5);
    let bonus = 0;
    let plain = 0;
    for (const seed of SEEDS) {
      const statics = staticsOf(inp);
      const timeline = oneFrame(frameOf(inp));
      const w = runWorld(statics, timeline, seed, horizonMonth(inp.asOf));
      const sims = simProjectsOf(w, inp.parcels, timeline, statics);
      const p = w.projects;
      let k = 0;
      for (let r = 0; r < p.n; r++) {
        if (p.origin[r] !== ORIGIN_SIM) continue;
        const s = sims[k++];
        if (p.limitStories[r] > 0) {
          expect(s.limit).toBe(p.limitStories[r]);
          // started above its limit; read at its last revision, which a resize may have shrunk
          expect(p.stories[r]).toBeGreaterThan(s.limit);
          expect(s.stories).toBe(p.revStories[p.revLast[r]]);
          expect(s.bonusRoom).toBe(true);
          if (p.src[r] === lot) {
            expect(s.limit).toBe(5);
            bonus++;
          }
        } else {
          expect(s.limit).toBe(p.env[r]);
          plain++;
        }
      }
      expect(k).toBe(sims.length);
    }
    expect(bonus).toBeGreaterThan(0);
    expect(plain).toBeGreaterThan(0);
  });
});

describe('main', () => {
  it(
    'runs current law on a dataset and prints a line per check, with --json',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'record-check-'));
      temps.push(dir);
      const file = join(dir, 'record-targets.json');
      writeFileSync(file, JSON.stringify(targets()));
      const histories = join(dir, 'project-histories.json');
      writeFileSync(
        histories,
        JSON.stringify({ schema: 1, asOf: 20_000, histories: [hist('H1', 3, 4)] })
      );
      const out: string[] = [];
      const err: string[] = [];
      const code = await main([FIXTURE, '--targets', file, '--histories', histories, '--json'], {
        out: (l) => out.push(l),
        err: (l) => err.push(l)
      });
      expect(err).toEqual([]);
      expect([0, 1]).toContain(code);
      const json = JSON.parse(out.join('\n'));
      expect(json.datasetVersion).toBe('fixture-0');
      expect(json.months).toBe(120);
      expect(json.lines.length).toBeGreaterThan(20);
      // Not vacuous: the fixture city starts projects in its first ten years.
      expect(
        json.sim.heightRatio.reduce((a: number, b: { n: number }) => a + b.n, 0)
      ).toBeGreaterThan(0);
      expect(code).toBe(recordExit(json.lines));
      // the height ÷ limit check is on every record; the in-limit histories (one) report
      expect(
        json.lines.find((l: CheckLine) => l.check === 'height ÷ limit ≤ 4: mean')
      ).toMatchObject({ target: 0.72, n: 100 });
      expect(
        json.lines.find(
          (l: CheckLine) => l.check === 'height ÷ limit ≤ 4, records within their limit: mean'
        )
      ).toMatchObject({ status: 'report', target: 0.75, n: 1 });
    },
    RUN_MS
  );

  it('refuses without a dataset directory, or with targets it cannot read', async () => {
    const err: string[] = [];
    const io = { out: () => {}, err: (l: string) => err.push(l) };
    expect(await main([], io)).toBe(2);
    expect(await main([FIXTURE, '--targets', '/nonexistent/record-targets.json'], io)).toBe(2);
    expect(err[0]).toMatch(/^record-check: usage/);
    expect(err[1]).toMatch(/^record-check: no record targets at /);
    const t = join(mkdtempSync(join(tmpdir(), 'record-check-')), 'record-targets.json');
    temps.push(join(t, '..'));
    writeFileSync(t, JSON.stringify(targets()));
    expect(await main([FIXTURE, '--targets', t, '--histories', '/nonexistent/h.json'], io)).toBe(2);
    expect(err[2]).toMatch(/^record-check: no project histories at /);
    const h = join(t, '..', 'project-histories.json');
    writeFileSync(h, JSON.stringify({ schema: 1, asOf: 20_001, histories: [] }));
    expect(await main([FIXTURE, '--targets', t, '--histories', h], io)).toBe(2);
    expect(err[3]).toBe(
      `record-check: asOf differs: targets ${t} 20000, histories ${h} 20001 (not one build)`
    );
  });
});

describe('main on a published version', () => {
  it(
    'record-check finds its files under checks/ for an older version',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'record-check-version-'));
      temps.push(dir);
      cpSync(FIXTURE, dir, { recursive: true });
      const checks = join(dir, 'checks');
      mkdirSync(checks);
      const t = join(checks, 'record-targets.json');
      const h = join(checks, 'project-histories.json');
      writeFileSync(t, JSON.stringify(targets()));
      writeFileSync(h, JSON.stringify({ schema: 1, asOf: 20_000, histories: [hist('H1', 3, 4)] }));
      const run = async (argv: string[]) => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l) });
        return { code, out, err };
      };
      const server = await serveDataset(dir, 'fixture-0');
      try {
        const pub = await run(['--version', 'fixture-0', '--from', `${server.origin}/`]);
        expect(pub.err).toEqual([]);
        expect(pub.out.length).toBeGreaterThan(20);
        expect(pub).toEqual(await run([FIXTURE, '--targets', t, '--histories', h]));
      } finally {
        await server.close();
      }
    },
    RUN_MS
  );

  describe('that names its groups', () => {
    const KEY = '0123456789abcdef';
    const listUrl = `/data/groups/simulation/${KEY}.json`;
    /** fixture-0 with the keys, and its simulation's list and check files at their addresses. */
    const published = async () => {
      const dir = mkdtempSync(join(tmpdir(), 'record-check-groups-'));
      temps.push(dir);
      cpSync(FIXTURE, dir, { recursive: true });
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as object;
      const groups = { simulation: KEY, map: 'fedcba9876543210' };
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, groups }));
      const t = join(dir, 'record-targets.json');
      const h = join(dir, 'project-histories.json');
      writeFileSync(t, JSON.stringify(targets()));
      writeFileSync(h, JSON.stringify({ schema: 1, asOf: 20_000, histories: [hist('H1', 3, 4)] }));
      const checkFiles = await addressFiles(dir, ['project-histories.json', 'record-targets.json']);
      const list = {
        schema: 1,
        group: 'simulation',
        key: KEY,
        files: await addressFiles(dir, ['transit.json']),
        checkFiles,
        part: {
          counts: {},
          warnings: [],
          sharedWarnings: 0,
          timings: {},
          wrote: {},
          chunks: [],
          reencodeIdentical: true,
          checks: []
        },
        packages: { node: '24.0.0', platform: 'darwin-arm64' }
      };
      const objects: Record<string, string> = { [listUrl]: JSON.stringify(list) };
      for (const f of checkFiles) objects[f.url] = readFileSync(join(dir, f.name), 'utf8');
      return { dir, t, h, objects, checkFiles };
    };
    const run = async (argv: string[]) => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l) });
      return { code, out, err };
    };

    it(
      'record-check finds its files through the group list',
      async () => {
        const { dir, t, h, objects } = await published();
        const server = await serveDataset(dir, 'fixture-0', new Set(), objects);
        try {
          const pub = await run(['--version', 'fixture-0', '--from', `${server.origin}/`]);
          expect(pub.err).toEqual([]);
          expect(pub.out.length).toBeGreaterThan(20);
          expect(pub).toEqual(await run([dir, '--targets', t, '--histories', h]));
        } finally {
          await server.close();
        }
      },
      RUN_MS
    );

    it('says so, exit 2, when its list or a file of it is not there', async () => {
      const { dir, objects, checkFiles } = await published();
      const [histories] = checkFiles;
      for (const [missing, why] of [
        [listUrl, 'is not published'],
        [histories.url, 'HTTP 404']
      ]) {
        const { [missing]: _, ...rest } = objects;
        const server = await serveDataset(dir, 'fixture-0', new Set(), rest);
        try {
          const { code, err } = await run(['--version', 'fixture-0', '--from', server.origin]);
          expect(code).toBe(2);
          expect(err).toHaveLength(1);
          expect(err[0]).toContain(`${server.origin}${missing}`);
          expect(err[0]).toContain(why);
        } finally {
          await server.close();
        }
      }
    });
  });

  it('says so, exit 2, when the version was published without them', async () => {
    const server = await serveDataset(FIXTURE, 'fixture-0');
    const err: string[] = [];
    try {
      const argv = ['--version', 'fixture-0', '--from', server.origin];
      expect(await main(argv, { out: () => {}, err: (l) => err.push(l) })).toBe(2);
    } finally {
      await server.close();
    }
    expect(err).toEqual([
      `record-check: no record targets at ${server.origin}/data/fixture-0/checks/record-targets.json (HTTP 404)`
    ]);
  });
});

describe('openWorlds', () => {
  it(
    "with no world setting runs every document on the dataset's own input",
    async () => {
      const w = await openWorlds(FIXTURE);
      const ids = fundingPresets(w.cal)
        .filter((p) => p.available)
        .map((p) => p.id);
      expect(ids.length).toBeGreaterThan(0);
      const doc = docFor(ids.slice(0, 1), w.cal, w.asOf);
      expect(doc.kinds.money.length).toBeGreaterThan(0);
      const created = vi.spyOn(w.ds.core, 'createWorld');
      for (const d of [DEFAULT_POLICY4, doc]) {
        w.run(d, { months: 24 });
        expect(compiled.inputs.at(-1)).toBe(w.ds.loaded.fzp);
        expect(created.mock.calls.at(-1)?.[0]).toBe(w.ds.statics);
      }
      expect(applyOutlook(w.ds.loaded.fzp, undefined)).toBe(w.ds.loaded.fzp);
    },
    RUN_MS
  );
});

describe('main funding lines', () => {
  it(
    'appends the funding lines before the exit code',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'record-check-'));
      temps.push(dir);
      const file = join(dir, 'record-targets.json');
      writeFileSync(file, JSON.stringify(targets()));
      const histories = join(dir, 'project-histories.json');
      writeFileSync(
        histories,
        JSON.stringify({ schema: 1, asOf: 20_000, histories: [hist('H1', 3, 4)] })
      );
      const miss: CheckLine = {
        check: 'funding stub miss',
        status: 'miss',
        sim: 1,
        simN: 1,
        target: 2,
        tol: 0.1,
        n: 1
      };
      funding.lines = [miss];
      const out: string[] = [];
      const code = await main([FIXTURE, '--targets', file, '--histories', histories, '--json'], {
        out: (l) => out.push(l),
        err: () => {}
      });
      const json = JSON.parse(out.join('\n'));
      expect(json.lines.at(-1)).toMatchObject({ check: 'funding stub miss', status: 'miss' });
      expect(code).toBe(1);
    },
    RUN_MS
  );

  it(
    'hands the funding lines the run with its month rows',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'record-check-'));
      temps.push(dir);
      const file = join(dir, 'record-targets.json');
      writeFileSync(file, JSON.stringify(targets()));
      const histories = join(dir, 'project-histories.json');
      writeFileSync(
        histories,
        JSON.stringify({ schema: 1, asOf: 20_000, histories: [hist('H1', 3, 4)] })
      );
      await main([FIXTURE, '--targets', file, '--histories', histories, '--json'], {
        out: () => {},
        err: () => {}
      });
      const run = funding.runs[0] as {
        rows: unknown[];
        months: unknown[];
        ledger?: unknown[];
        events?: { kind: string }[];
        statics?: unknown;
        money?: { pipeline: number[] };
      };
      expect(run.rows.length).toBeGreaterThan(0);
      expect(run.months.length).toBeGreaterThan(0);
      expect(Array.isArray(run.ledger)).toBe(true);
      expect(Array.isArray(run.events)).toBe(true);
      expect(run.events!.some((e) => e.kind === 'start')).toBe(true);
      expect(run.statics).toBeDefined();
      expect(run.money!.pipeline).toHaveLength(run.rows.length);
    },
    RUN_MS
  );
});

// --- the world builders' options (effect audit, §sec-design-runs) ---

/** Enough for one fill of the fixture's window; a test timeout, not a wait. */
const FILL_HOOK_MS = 600_000;

/**
 * A `node:http` server on 127.0.0.1:0 serving `dir` under `/data/<version>/`; a path in `missing`
 * (relative to `dir`) answers 404. `objects` are served at their own paths.
 */
async function serveDataset(
  dir: string,
  version: string,
  missing: ReadonlySet<string> = new Set(),
  objects: Readonly<Record<string, string>> = {}
): Promise<{ origin: string; close(): Promise<void> }> {
  const prefix = `/data/${version}/`;
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    if (Object.hasOwn(objects, path)) {
      res.writeHead(200).end(objects[path]);
      return;
    }
    const rel = path.startsWith(prefix) ? path.slice(prefix.length) : null;
    if (rel === null || missing.has(rel)) {
      res.writeHead(404).end();
      return;
    }
    readFile(join(dir, rel)).then(
      (b) => res.writeHead(200).end(b),
      () => res.writeHead(404).end()
    );
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => server.close(() => done()))
  };
}

describe('the world builders with no option', () => {
  it(
    'add no money key, run the plan base, and read a string as a directory',
    async () => {
      const w = await openWorlds(FIXTURE);
      const r = w.run(DEFAULT_POLICY4, { series: true });
      expect(Object.keys(r).sort()).toEqual(['months', 'rows', 'statics', 'timeline', 'world']);
      expect(r.rows.length).toBeGreaterThan(0);
      expect(w.run(DEFAULT_POLICY4, { series: true, base: 'plan' }).rows).toEqual(r.rows);
      expect(w.run(DEFAULT_POLICY4, { series: true, money: true }).rows).toEqual(r.rows);
      const d = await openWorlds({ dir: FIXTURE });
      expect(d.datasetVersion).toBe(w.datasetVersion);
      expect(d.asOf).toBe(w.asOf);
      expect(d.run(DEFAULT_POLICY4, { series: true }).rows).toEqual(r.rows);
    },
    FILL_HOOK_MS
  );
});

describe("the world builders' ledger", () => {
  it(
    'a run asked for its ledger carries commit events; one not asked carries none',
    async () => {
      const w = await openWorlds(FIXTURE);
      const asked = w.run(DEFAULT_POLICY4, { months: RECORD_MONTHS, ledger: true });
      expect(asked.ledger?.some((e) => e.kind === 'commit' && e.dollars > 0)).toBe(true);
      expect(w.run(DEFAULT_POLICY4, { months: RECORD_MONTHS }).ledger).toBeUndefined();
    },
    FILL_HOOK_MS
  );
});

/**
 * The fixture with the City's site call opened to any building size (test values only), so the
 * City buys sites and its pipeline holds homes.
 */
function fixtureWithCityPipeline(): string {
  const dir = mkdtempSync(join(tmpdir(), 'record-check-pipeline-'));
  temps.push(dir);
  cpSync(FIXTURE, dir, { recursive: true });
  const file = join(dir, 'scenarios/fzp/calibration.json');
  const cal = JSON.parse(readFileSync(file, 'utf8')) as {
    affordable: { call: { minHomes: number; maxHomes: number } };
  };
  cal.affordable.call = { ...cal.affordable.call, minHomes: 1, maxHomes: 100_000 };
  writeFileSync(file, JSON.stringify(cal));
  return dir;
}

describe("the world builders' City pipeline", () => {
  it(
    "reads the City's pipeline series the host's view gives, not zeros",
    async () => {
      const dir = fixtureWithCityPipeline();
      const w = await openWorlds(dir);
      const engine = await openEngine({ dir });
      try {
        const r = w.run(DEFAULT_POLICY4, { series: true, money: true });
        const view = await engine.view(DEFAULT_POLICY4);
        expect(r.money!.pipeline).toHaveLength(r.rows.length);
        expect(r.money!.pipeline).toEqual(view.pipelineMoney);
        // Not vacuous: the City's pipeline holds homes.
        expect(Math.max(...r.money!.pipeline)).toBeGreaterThan(0);
      } finally {
        await engine.close();
      }
    },
    FILL_HOOK_MS
  );
});

describe("the world builders' events", () => {
  it(
    'events are collected only when asked',
    async () => {
      const w = await openWorlds(FIXTURE);
      const plain = w.run(DEFAULT_POLICY4, { months: RECORD_MONTHS, series: true });
      expect(plain.events).toBeUndefined();
      expect(plain.statics).toBeDefined();
      const asked = w.run(DEFAULT_POLICY4, { months: RECORD_MONTHS, events: true });
      expect(asked.statics).toBeDefined();
      expect(asked.events?.some((e) => e.kind === 'round')).toBe(true);
    },
    FILL_HOOK_MS
  );
});

describe("the world builders' money and base", () => {
  let worlds: Worlds;
  let engine: Engine;
  beforeAll(async () => {
    const dir = FIXTURE;
    worlds = await openWorlds(dir);
    engine = await openEngine({ dir });
  }, FILL_HOOK_MS);
  afterAll(() => engine?.close());

  it(
    "gives the funded, affordable and waiting homes the host's view gives",
    async () => {
      const moneyKey = CATALOGUE.find((e) => e.kind === 'money')!.key;
      let funded = 0;
      for (const doc of [DEFAULT_POLICY4, catalogueDoc(worlds.cal, [moneyKey])]) {
        const r = worlds.run(doc, { series: true, money: true });
        const view = await engine.view(doc);
        const money = r.money!;
        for (const s of [money.funded, money.affordable, money.waiting, money.pipeline]) {
          expect(s).toHaveLength(r.rows.length);
        }
        expect(money.funded).toEqual(view.money!.fundedHomes);
        expect(money.affordable).toEqual(view.tiers!.map((t) => t.veryLow + t.low + t.moderate));
        expect(money.waiting).toEqual(view.waitingMoney);
        expect(money.pipeline).toEqual(view.pipelineMoney);
        funded += Math.max(...money.funded);
      }
      // Not vacuous: the fixture funds homes.
      expect(funded).toBeGreaterThan(0);
    },
    FILL_HOOK_MS
  );

  it(
    "gives the plan's effect over the pre-plan base the host's view gives",
    async () => {
      const plan = worlds.run(DEFAULT_POLICY4, { series: true });
      const pre = worlds.run(DEFAULT_POLICY4, { series: true, base: 'preFzp' });
      const view = await engine.view(DEFAULT_POLICY4);
      expect(pre.rows).toHaveLength(plan.rows.length);
      const effect = plan.rows.map((x, i) => x.completedNetNew - pre.rows[i].completedNetNew);
      expect(effect).toEqual(view.planEffect.map((p) => p.completedNetNew));
      // Not vacuous: the plan moves homes.
      expect(effect.some((x) => x !== 0)).toBe(true);
    },
    FILL_HOOK_MS
  );
});

describe('the world builders on a published source', () => {
  it(
    'give the rows the directory gives, brush files included',
    async () => {
      const transit = catalogueDoc((await openWorlds(FIXTURE)).cal, ['transit-rail']);
      const dir = await openWorlds(FIXTURE);
      const server = await serveDataset(FIXTURE, 'fixture-0');
      try {
        const pub = await openWorlds({ version: 'fixture-0', origin: server.origin });
        expect(pub.datasetVersion).toBe('fixture-0');
        expect(pub.asOf).toBe(dir.asOf);
        for (const doc of [DEFAULT_POLICY4, transit]) {
          expect(pub.run(doc, { series: true }).rows).toEqual(dir.run(doc, { series: true }).rows);
        }
        // Not vacuous: the transit policy resolves lots that change the homes.
        expect(dir.run(transit, { series: true }).rows).not.toEqual(
          dir.run(DEFAULT_POLICY4, { series: true }).rows
        );
      } finally {
        await server.close();
      }
    },
    FILL_HOOK_MS
  );

  it(
    'runs a dataset stored by content as it runs the same files under readable paths',
    async () => {
      const { manifest, files } = await toContentForm(FIXTURE, 'fixture-1');
      const bodies = new Map(files.map((f) => [`https://o.test/${f.key}`, f.body]));
      const copied = mkdtempSync(join(tmpdir(), 'record-check-content-'));
      temps.push(copied);
      for (const { name, url } of manifestFiles(manifest)) {
        const body = bodies.get(`https://o.test${url}`);
        if (!body) continue;
        mkdirSync(dirname(join(copied, name)), { recursive: true });
        writeFileSync(join(copied, name), body);
      }
      writeFileSync(join(copied, 'manifest.json'), JSON.stringify(manifest));
      vi.stubGlobal('fetch', async (url: string) => {
        const body = bodies.get(url);
        return body ? new Response(new Uint8Array(body)) : new Response(null, { status: 404 });
      });
      try {
        const readable = await openWorlds(FIXTURE);
        const transit = catalogueDoc(readable.cal, ['transit-rail']);
        const want = readable.run(transit, { series: true }).rows;
        for (const src of [{ version: 'fixture-1', origin: 'https://o.test' }, { dir: copied }]) {
          const w = await openWorlds(src);
          expect(w.datasetVersion).toBe('fixture-1');
          expect(w.run(transit, { series: true }).rows).toEqual(want);
        }
      } finally {
        vi.unstubAllGlobals();
      }
    },
    FILL_HOOK_MS
  );

  it(
    'warns as a directory without the file does when a brush file answers 404',
    async () => {
      const tmp = mkdtempSync(join(tmpdir(), 'record-check-pub-'));
      temps.push(tmp);
      cpSync(FIXTURE, tmp, { recursive: true });
      rmSync(join(tmp, 'transit.json'));
      const dirWarns: string[] = [];
      const dir = await openWorlds({ dir: tmp }, { warn: (m) => dirWarns.push(m) });
      const transit = catalogueDoc(dir.cal, ['transit-rail']);
      const dirRows = dir.run(transit, { series: true }).rows;
      const server = await serveDataset(FIXTURE, 'fixture-0', new Set(['transit.json']));
      try {
        const pubWarns: string[] = [];
        const pub = await openWorlds(
          { version: 'fixture-0', origin: server.origin },
          { warn: (m) => pubWarns.push(m) }
        );
        const rows = pub.run(transit, { series: true }).rows;
        expect(pubWarns).toEqual(dirWarns);
        expect(pubWarns.some((m) => m.startsWith('brush '))).toBe(true);
        expect(rows).toEqual(dirRows);
        // No lot: the policy runs as current law.
        expect(rows).toEqual(pub.run(DEFAULT_POLICY4, { series: true }).rows);
      } finally {
        await server.close();
      }
    },
    FILL_HOOK_MS
  );

  it('rejects a version no server answers for', async () => {
    await expect(
      openWorlds({ version: 'fixture-0', origin: 'http://127.0.0.1:9' })
    ).rejects.toThrow(/^no dataset fixture-0 at /);
  });
});

describe("the world builders' money without finance", () => {
  it(
    'reads zeros for a dataset without finance',
    async () => {
      const w = await openWorlds(FIXTURE);
      moneySeam.noFinance = true;
      const r = w.run(DEFAULT_POLICY4, { series: true, money: true });
      const zeros = r.rows.map(() => 0);
      expect(r.money).toEqual({
        funded: zeros,
        affordable: zeros,
        waiting: zeros,
        pipeline: zeros
      });
    },
    FILL_HOOK_MS
  );
});
