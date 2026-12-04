// The worker carries the round setting (money-system E2): the runner puts it in the input in force
// after the world setting, answers another setting as a changed world, the setting in force as an
// ordinary edit, and refuses a setting the data does not list at `rounds` while the timelines in
// use keep filling; the host passes `rounds` on openTimeline and setPolicy. Fixture-0 with the
// test rounds overlay (`datasetFetch`), a fake clock.
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ParcelId } from '$lib/data/parcel';
import { generate, generateForUnits, type GeneratedBuilding } from '$lib/generator';
import { createLru } from '$lib/sim/lru';
import { simInputUrls } from '$lib/sim/world/input/load';
import type { TimelineHostRequest, TimelineHostResponse } from '$lib/sim/timeline-protocol';
import { DEFAULT_POLICY4, type SimPolicy4 } from '$lib/timeline/policy4';
import { createTimelineHost } from './host';
import type { PolicyFrame, PolicyTimeline } from './policy/frame';
import { span, timingSet } from './policy/test/fixtures';
import { createChunkSet, loadDataset, type Dataset, type DatasetDeps } from './runner/dataset';
import { createRunner, type Runner } from './runner/runner';
import { datasetFetch, fakeClock } from './runner/test/harness';

// Every runner the host creates, so the host test can read what it opened on.
const made = vi.hoisted(() => ({ runners: [] as unknown[] }));
vi.mock('./runner/runner', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./runner/runner')>();
  return {
    ...mod,
    createRunner: (deps: Parameters<typeof mod.createRunner>[0]) => {
      const r = mod.createRunner(deps);
      made.runners.push(r);
      return r;
    }
  };
});

const FIXTURE = 'e2e/fixtures/data/fixture-0';
const MONTHS = 40;
const temps: string[] = [];
afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
const CRUNCH = 'crunch-2021';
const FEDERAL = 'federal-tax-credits';

type Msg = TimelineHostResponse;
type Of<T extends Msg['type']> = Extract<Msg, { type: T }>;

let ds: Dataset;

beforeAll(async () => {
  const f = datasetFetch(FIXTURE);
  const deps: DatasetDeps = {
    fetch: f.fetch,
    fetchBytes: f.fetchBytes,
    later: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    now: () => 0,
    warn: () => {},
    retryDelaysMs: [],
    maxConcurrent: 4,
    stopped: () => false,
    onChunk: () => {},
    onChunksReport: () => {}
  };
  const r = await loadDataset(
    f.manifest,
    simInputUrls(f.manifest)!,
    createChunkSet(f.manifest, deps),
    deps,
    createLru<string, GeneratedBuilding | null>(1000),
    { gen: generate, genForUnits: generateForUnits, logOnce: () => {} }
  );
  if ('code' in r) throw new Error(`load failed: ${r.code} ${r.message}`);
  ds = r;
  ds.chunks.want(f.manifest.chunks.map((c) => c.cellId));
  for (let k = 0; k < 200 && ds.chunks.byCell.size < f.manifest.chunks.length; k++)
    await new Promise((res) => setImmediate(res));
  expect(ds.chunks.byCell.size).toBe(f.manifest.chunks.length);
  expect(ds.loaded.fzp.finance?.roundSetting).toBe('today-holds');
});

/** The default document plus observed permitting from month 1 (as host.world.spec.ts). */
function baseDoc(): SimPolicy4 {
  const doc: SimPolicy4 = structuredClone(DEFAULT_POLICY4);
  const asOf = ds.loaded.fzp.asOf;
  doc.kinds.permitting.push({
    id: 'observed',
    label: 'observed',
    preset: null,
    on: true,
    where: { tag: 'routes' },
    spans: [span(asOf, 1, null, { tag: 'timing', set: timingSet() })]
  });
  return doc;
}

const NO_LOTS: Record<string, ParcelId[]> = {};

// --- the runner, driven by a fake clock ---

function makeRunner(tickMs = 0.1) {
  const clock = fakeClock();
  const posts: Msg[] = [];
  const now = () => {
    clock.tick(tickMs);
    return clock.now();
  };
  const runner: Runner = createRunner({
    dataset: ds,
    post: (msg) => posts.push(msg),
    now,
    later: (fn, ms) => clock.setTimeout(fn, ms),
    warn: () => {},
    logOnce: () => {}
  });
  const of = <T extends Msg['type']>(type: T, from = 0): Of<T>[] =>
    posts.slice(from).flatMap((x) => (x.type === type ? [x as Of<T>] : []));
  const at = <T extends Msg['type']>(type: T, rev: number): Of<T>[] =>
    of(type).filter((x) => 'rev' in x && x.rev === rev);
  const run = (pred: () => boolean) => clock.runUntil(pred, 50_000);
  /** Filled through the last month at `rev`. */
  const full = (rev: number) => () => {
    const c = of('compiled').at(-1);
    const f = of('filled').at(-1);
    return !!c && c.rev === rev && !!f && f.rev === rev && f.through === c.statics.lastIndex;
  };
  const errors = () => of('error');
  return { clock, runner, posts, of, at, run, full, errors };
}

/** The plan side's timeline in use. */
function planTimeline(runner: Runner): PolicyTimeline {
  const t = runner.internals().timelines[0];
  expect(t).not.toBeNull();
  return t!;
}

/** The plan side's frame ids, months 1 to `through`. */
function idsThrough(runner: Runner, through: number): number[] {
  const t = planTimeline(runner);
  expect(t.readyThrough()).toBeGreaterThanOrEqual(through);
  return Array.from({ length: through }, (_, k) => t.frameAt(k + 1).id);
}

/** The federal round of a frame, or undefined when the month holds none. */
function federalRound(f: PolicyFrame) {
  const fin = f.finance;
  return fin?.rounds?.find((r) => fin.pools[r.pool].id === FEDERAL);
}

/** The first month of the plan's timeline holding a federal round. */
function federalMonth(runner: Runner): number {
  const t = planTimeline(runner);
  for (let m = 1; m <= t.readyThrough(); m++) if (federalRound(t.frameAt(m))) return m;
  throw new Error('no month holds a federal round');
}

/** A runner opened with `rounds` and filled part way (1 ms per clock read). */
async function partFilled(rounds?: string) {
  const r = makeRunner(1);
  r.runner.open(1, baseDoc(), NO_LOTS, MONTHS, false, undefined, rounds);
  await r.run(() => r.of('filled').length > 0);
  expect(r.errors()).toEqual([]);
  expect(r.of('filled').length).toBeGreaterThan(0);
  return r;
}

describe('the runner and the round setting', () => {
  it('a setPolicy naming another setting gives other frame ids and that setting odds', async () => {
    const r = makeRunner();
    r.runner.open(1, baseDoc(), NO_LOTS, MONTHS);
    await r.run(r.full(1));
    expect(r.errors()).toEqual([]);
    expect(r.runner.internals().rounds).toBe('today-holds');
    const month = federalMonth(r.runner);
    const before = planTimeline(r.runner).frameAt(month);
    const odds = federalRound(before)!.odds;
    expect(odds).toBeGreaterThan(0);

    r.runner.setPolicy(2, baseDoc(), NO_LOTS, undefined, CRUNCH);
    await r.run(r.full(2));
    expect(r.errors()).toEqual([]);
    expect(r.at('compiled', 2)).toHaveLength(1);
    expect(r.at('refill', 2)).toEqual([{ type: 'refill', rev: 2, from: 0 }]);
    expect(r.runner.internals().rounds).toBe(CRUNCH);
    const after = planTimeline(r.runner).frameAt(month);
    expect(after.id).not.toBe(before.id);
    const crunch = ds.loaded.fzp.finance!.rounds!.settings.list.find((s) => s.id === CRUNCH)!;
    expect(federalRound(after)!.odds).toBeCloseTo(crunch.multiples[FEDERAL]! * odds, 12);
    r.runner.dispose();
  });

  it('the setting in force changes nothing', async () => {
    const r = await partFilled();
    const through = planTimeline(r.runner).readyThrough();
    const ids = idsThrough(r.runner, through);
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, undefined, 'today-holds');
    await r.run(r.full(2));
    expect(r.errors()).toEqual([]);
    expect(r.at('compiled', 2)).toHaveLength(1);
    const refills = r.at('refill', 2);
    expect(refills).toHaveLength(1);
    // no restore: the refill withdraws only what was not posted
    expect(refills[0].from).toBeGreaterThan(0);
    expect(idsThrough(r.runner, through)).toEqual(ids);
    expect(r.runner.internals().rounds).toBe('today-holds');
    r.runner.dispose();
  });

  it('no key runs the default', async () => {
    const byDefault = makeRunner();
    byDefault.runner.open(1, baseDoc(), NO_LOTS, MONTHS);
    await byDefault.run(byDefault.full(1));
    const ids = idsThrough(byDefault.runner, MONTHS);
    byDefault.runner.dispose();

    const r = await partFilled(CRUNCH);
    expect(r.runner.internals().rounds).toBe(CRUNCH);
    r.runner.setPolicy(2, baseDoc(), NO_LOTS);
    await r.run(r.full(2));
    expect(r.errors()).toEqual([]);
    expect(r.at('refill', 2)).toEqual([{ type: 'refill', rev: 2, from: 0 }]);
    expect(r.runner.internals().rounds).toBe('today-holds');
    expect(idsThrough(r.runner, MONTHS)).toEqual(ids);
    r.runner.dispose();
  });

  it('an unlisted setting is bad-request and the timelines keep filling', async () => {
    const r = await partFilled();
    const k = r.posts.length;
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, undefined, 'nope');
    const errs = r.of('error', k);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toMatchObject({ rev: 2, code: 'bad-request' });
    expect(errs[0].message).toMatch(/rounds.*nope/);
    expect(r.runner.internals().pending).toBeNull();
    expect(r.runner.internals().rounds).toBe('today-holds');
    const k2 = r.posts.length;
    await r.run(() => r.of('filled', k2).length > 0);
    expect(r.of('filled', k2).every((f) => f.rev === 1)).toBe(true);
    await r.run(r.full(1));
    expect(r.errors()).toHaveLength(1);
    r.runner.dispose();
  });

  it('a bad world is refused at world before rounds is read', () => {
    const r = makeRunner();
    r.runner.open(1, baseDoc(), NO_LOTS, MONTHS, false, { kind: 'named', outlook: 'nope' }, 'nope');
    expect(r.errors()).toHaveLength(1);
    expect(r.errors()[0].message).toMatch(/world\.outlook/);
    r.runner.dispose();
  });
});

// --- the host ---

/** A host on fixture-0 (with the rounds overlay unless `rounds` is false) and its posts. */
function makeHost(opts: { rounds?: boolean; dir?: string } = {}) {
  const f = datasetFetch(opts.dir ?? FIXTURE, opts);
  const clock = fakeClock();
  const posts: Msg[] = [];
  made.runners.length = 0;
  const host = createTimelineHost({
    fetch: f.fetch,
    fetchBytes: f.fetchBytes,
    post: (msg) => posts.push(msg),
    setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
    clearTimeout: (h) => clock.clearTimeout(h),
    now: () => {
      clock.tick(0.1);
      return clock.now();
    },
    retryDelaysMs: [],
    warn: () => {}
  });
  const handle = (req: TimelineHostRequest) => host.handle(req);
  const open = (rounds?: unknown) =>
    handle({
      type: 'openTimeline',
      rev: 1,
      manifest: f.manifest,
      policy: baseDoc(),
      ...(rounds === undefined ? {} : { rounds: rounds as string }),
      lots: {},
      months: MONTHS
    });
  const errors = () => posts.filter((x): x is Of<'error'> => x.type === 'error');
  const seen = (pred: () => boolean) => async () => {
    for (let k = 0; k < 20_000 && !pred(); k++)
      if (!(await clock.runNext())) await new Promise((res) => setImmediate(res));
    expect(pred()).toBe(true);
  };
  const compiledAt = (rev: number) => posts.some((x) => x.type === 'compiled' && x.rev === rev);
  /** The dataset decode runs on the real event loop: real turns when no timer is pending. */
  const untilCompiled = async (rev: number) => {
    await seen(() => compiledAt(rev))();
    expect(errors()).toEqual([]);
    expect(made.runners).toHaveLength(1);
    return made.runners[0] as Runner;
  };
  const untilError = (rev: number) => seen(() => errors().some((e) => e.rev === rev))();
  return { host, handle, open, errors, untilCompiled, untilError };
}

describe('the host and the round setting', () => {
  it('a setPolicy before the load replaces the opening rounds, absent included', async () => {
    const a = makeHost();
    a.open(CRUNCH);
    a.handle({ type: 'setPolicy', rev: 2, policy: baseDoc(), lots: {} });
    const runner = await a.untilCompiled(2);
    expect(runner.internals().rounds).toBe('today-holds');
    // after the load the message's rounds reaches the runner
    a.handle({ type: 'setPolicy', rev: 3, policy: baseDoc(), lots: {}, rounds: CRUNCH });
    await a.untilCompiled(3);
    expect(runner.internals().rounds).toBe(CRUNCH);
    a.host.dispose();

    const b = makeHost();
    b.open();
    b.handle({ type: 'setPolicy', rev: 2, policy: baseDoc(), lots: {}, rounds: CRUNCH });
    expect((await b.untilCompiled(2)).internals().rounds).toBe(CRUNCH);
    b.host.dispose();

    const c = makeHost();
    c.open(CRUNCH);
    expect((await c.untilCompiled(1)).internals().rounds).toBe(CRUNCH);
    c.host.dispose();
  });

  it('a setting on an input with no rounds model is bad-request', async () => {
    // fixture-0 carries its own rounds model: a copy without it (and the affordable model it needs)
    const dir = mkdtempSync(join(tmpdir(), 'host-rounds-none-'));
    temps.push(dir);
    cpSync(FIXTURE, dir, { recursive: true });
    const cal = join(dir, 'scenarios/fzp/calibration.json');
    const json = JSON.parse(readFileSync(cal, 'utf8'));
    delete json.rounds;
    delete json.affordable;
    writeFileSync(cal, JSON.stringify(json));
    const h = makeHost({ rounds: false, dir });
    h.open('today-holds');
    await h.untilError(1);
    expect(h.errors()).toHaveLength(1);
    expect(h.errors()[0]).toMatchObject({ rev: 1, code: 'bad-request' });
    expect(h.errors()[0].message).toMatch(/rounds: no round settings/);
    h.host.dispose();
  });

  it('a rounds that is not a string is bad-request', () => {
    const h = makeHost();
    h.open(5);
    expect(h.errors()).toEqual([
      { type: 'error', rev: 1, code: 'bad-request', message: 'rounds must be a string' }
    ]);
    h.open();
    h.handle({
      type: 'setPolicy',
      rev: 2,
      policy: baseDoc(),
      lots: {},
      rounds: null as unknown as string
    });
    expect(h.errors().at(-1)).toEqual({
      type: 'error',
      rev: 2,
      code: 'bad-request',
      message: 'rounds must be a string'
    });
    h.host.dispose();
  });
});
