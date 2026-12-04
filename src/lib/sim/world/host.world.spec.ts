// The worker carries the world setting (outlook-engine Task 2, K3): the runner compiles the plan,
// the comparison and the twin on the applied input, answers a world that resolves differently with
// one compiled and one refill from 0, rejects one that does not resolve as bad-request while the
// timelines in use keep filling, and the host passes `world` on openTimeline and setPolicy.
// Fixture-0 with a second named outlook, a fake clock.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { ParcelId } from '$lib/data/parcel';
import { generate, generateForUnits, type GeneratedBuilding } from '$lib/generator';
import { todayHolds, type Outlook } from '$lib/sim/choice/types';
import { createLru } from '$lib/sim/lru';
import { loadSimInput, simInputUrls, type SimInputUrls } from '$lib/sim/world/input/load';
import type { TimelineHostRequest, TimelineHostResponse } from '$lib/sim/timeline-protocol';
import { DEFAULT_POLICY4, type Policy, type SimPolicy4 } from '$lib/timeline/policy4';
import type { WorldSetting } from '$lib/timeline/world-setting';
import type { Day } from '$lib/timelapse/time';
import { createTimelineHost } from './host';
import { applyOutlook } from './input/outlook';
import { monthFirstDay } from './months';
import type { PolicyTimeline } from './policy/frame';
import { span, timingSet } from './policy/test/fixtures';
import { viewOf, type ScoreStatics, type SeriesChunk, type TimelineView } from './score';
import { createChunkSet, loadDataset, type Dataset, type DatasetDeps } from './runner/dataset';
import { createRunner, type Runner } from './runner/runner';
import { datasetFetch, fakeClock, type MapFetch } from './runner/test/harness';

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
const MONTHS = 130;
const DEARER: WorldSetting = { kind: 'named', outlook: 'dearer' };

type Msg = TimelineHostResponse;
type Of<T extends Msg['type']> = Extract<Msg, { type: T }>;

let ds: Dataset;
let asOf: Day;
const m = (k: number) => monthFirstDay(asOf, k);

/** The fixture's load with an outlook set: today-holds (the default) and dearer. */
function loadWithOutlooks(f: Pick<MapFetch, 'fetch' | 'fetchBytes'>) {
  return async (urls: SimInputUrls) => {
    const l = await loadSimInput(
      {
        fetch: f.fetch,
        fetchBytes: f.fetchBytes,
        setTimeout: (fn, ms) => setTimeout(fn, ms),
        retryDelaysMs: [],
        warn: () => {}
      },
      urls,
      () => false,
      { cars: true }
    );
    if ('code' in l) return l;
    const at = l.fzp.asOf;
    const hold = todayHolds(at);
    const dearer: Outlook = {
      id: 'dearer',
      label: 'Dearer',
      line: 'Soft costs half again from year 2.',
      changes: [{ ...hold.changes[0], what: 'soft-costs', from: monthFirstDay(at, 13), to: 1.5 }]
    };
    const calibration = {
      ...l.fzp.calibration,
      outlooks: { default: 'today-holds', outlooks: [hold, dearer] }
    };
    return { ...l, fzp: { ...l.fzp, calibration } };
  };
}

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
    onChunksReport: () => {},
    load: loadWithOutlooks(f)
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
  asOf = ds.loaded.fzp.asOf;
});

// --- documents ---

/** The default document plus observed permitting from month 1 (as host.edit.spec.ts). */
function baseDoc(): SimPolicy4 {
  const doc: SimPolicy4 = structuredClone(DEFAULT_POLICY4);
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

const protect = (from: number, years: number): Policy => ({
  id: `newer-${years}-${from}`,
  label: 'newer',
  preset: null,
  on: true,
  where: { tag: 'category', category: 'newerThan' },
  spans: [span(asOf, from, null, { tag: 'protect', years })]
});

function withZoning(doc: SimPolicy4, ...ps: Policy[]): SimPolicy4 {
  const out = structuredClone(doc);
  out.kinds.zoning.push(...ps);
  return out;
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

/** Each frame of both sides' timelines in use. */
function framesInUse(runner: Runner) {
  const ts = runner.internals().timelines;
  expect(ts.every((t) => t !== null)).toBe(true);
  return (ts as PolicyTimeline[]).flatMap((t) =>
    Array.from({ length: t.readyThrough() }, (_, k) => t.frameAt(k + 1))
  );
}

/** Trims a chunk to the months before `n`, or null when it starts at or after `n`. */
function before(c: SeriesChunk, n: number): SeriesChunk | null {
  if (c.from >= n) return null;
  const k = n - c.from;
  return {
    from: c.from,
    rows: c.rows.slice(0, k),
    planEffect: c.planEffect.slice(0, k),
    money: c.money ? c.money.slice(0, k) : null,
    tiers: c.tiers ? c.tiers.slice(0, k) : null,
    cars: c.cars ? c.cars.slice(0, k) : null,
    waiting: c.waiting ? c.waiting.slice(0, k) : null,
    pipeline: c.pipeline ? c.pipeline.slice(0, k) : null
  };
}

/** What a client that applies every `filled` and `refill` in order holds. */
function viewFrom(posts: Msg[]): TimelineView {
  let chunks: SeriesChunk[] = [];
  let statics: ScoreStatics | null = null;
  for (const x of posts) {
    if (x.type === 'compiled') statics = x.statics;
    else if (x.type === 'filled') chunks.push(x.series);
    else if (x.type === 'refill')
      chunks = chunks.flatMap((c) => {
        const t = before(c, x.from);
        return t ? [t] : [];
      });
  }
  return viewOf(chunks, statics!);
}

/** The view of a fresh runner opened on `world` alone. */
async function fresh(doc: SimPolicy4, world?: WorldSetting): Promise<TimelineView> {
  const r = makeRunner();
  r.runner.open(1, doc, NO_LOTS, MONTHS, false, world);
  await r.run(r.full(1));
  expect(r.errors()).toEqual([]);
  r.runner.dispose();
  return viewFrom(r.posts);
}

/** A runner opened on `world` and filled part way (1 ms per clock read). */
async function partFilled(world?: WorldSetting, doc = baseDoc()) {
  const r = makeRunner(1);
  r.runner.open(1, doc, NO_LOTS, MONTHS, false, world);
  await r.run(() => r.of('filled').length > 0);
  expect(r.of('filled').length).toBeGreaterThan(0);
  return r;
}

describe('the runner and the world setting', () => {
  it('a changed world is one compiled and one refill from 0', async () => {
    const r = await partFilled();
    expect(r.runner.internals().outlook).toBe('today-holds');
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, DEARER);
    await r.run(r.full(2));
    expect(r.errors()).toEqual([]);
    expect(r.at('compiled', 2)).toHaveLength(1);
    expect(r.at('refill', 2)).toEqual([{ type: 'refill', rev: 2, from: 0 }]);
    const applied = applyOutlook(ds.loaded.fzp, DEARER);
    expect(applied.calibration).not.toBe(ds.loaded.fzp.calibration);
    const frames = framesInUse(r.runner);
    expect(frames.length).toBe(2 * MONTHS);
    expect(frames.every((f) => f.calibration === applied.calibration)).toBe(true);
    expect(r.runner.internals().outlook).toBe('dearer');
    r.runner.dispose();
  });

  it('an unchanged world is an ordinary edit', async () => {
    const r = await partFilled();
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, DEARER);
    await r.run(r.full(2));
    r.runner.setPolicy(3, baseDoc(), NO_LOTS, DEARER);
    // every month is posted already: the refill withdraws nothing and no filled follows
    await r.run(() => r.at('refill', 3).length > 0);
    expect(r.errors()).toEqual([]);
    expect(r.at('compiled', 3)).toHaveLength(1);
    const refills = r.at('refill', 3);
    expect(refills).toHaveLength(1);
    expect(refills[0].from).toBeGreaterThan(0);
    expect(r.runner.internals().outlook).toBe('dearer');
    r.runner.dispose();
  });

  it('a bad world is bad-request and the timelines keep filling', async () => {
    const r = await partFilled();
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, DEARER);
    await r.run(() => r.at('refill', 2).length > 0);
    r.runner.setPolicy(3, baseDoc(), NO_LOTS, DEARER);
    await r.run(() => r.at('refill', 3).length > 0);
    expect(r.full(3)()).toBe(false);

    const bad: [number, WorldSetting, RegExp][] = [
      [4, { kind: 'named', outlook: 'nope' }, /world\.outlook.*nope/],
      [
        5,
        { kind: 'custom', changes: [{ what: 'value', from: m(13), to: NaN }] },
        /world\.changes\[0\]\.to/
      ],
      // Review Focus 1: malformed settings are rejected at their path too
      [6, 'dearer' as unknown as WorldSetting, /world: must be an object/],
      [7, { kind: 'other' } as unknown as WorldSetting, /world\.kind/],
      [8, { kind: 'custom', changes: 5 } as unknown as WorldSetting, /world\.changes: must be/]
    ];
    for (const [rev, world, message] of bad) {
      const k = r.posts.length;
      r.runner.setPolicy(rev, baseDoc(), NO_LOTS, world);
      const errs = r.of('error', k);
      expect(errs).toHaveLength(1);
      expect(errs[0]).toMatchObject({ rev, code: 'bad-request' });
      expect(errs[0].message).toMatch(message);
      expect(r.runner.internals().outlook).toBe('dearer');
      expect(r.runner.internals().pending).toBeNull();
      // the timelines in use keep filling at rev 3
      const k2 = r.posts.length;
      await r.run(() => r.of('filled', k2).length > 0);
      expect(r.of('filled', k2).every((f) => f.rev === 3)).toBe(true);
    }
    await r.run(r.full(3));
    expect(r.of('error').map((e) => e.rev)).toEqual([4, 5, 6, 7, 8]);
    r.runner.dispose();
  });

  it('a world that does not resolve on open rejects the open; a later setPolicy opens', async () => {
    const r = makeRunner();
    r.runner.open(1, baseDoc(), NO_LOTS, MONTHS, false, { kind: 'named', outlook: 'nope' });
    expect(r.errors()).toHaveLength(1);
    expect(r.errors()[0]).toMatchObject({ rev: 1, code: 'bad-request' });
    expect(r.errors()[0].message).toMatch(/world\.outlook/);
    expect(r.runner.internals().outlook).toBeNull();
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, DEARER);
    await r.run(r.full(2));
    expect(r.errors()).toHaveLength(1);
    expect(r.runner.internals().outlook).toBe('dearer');
    expect(r.at('refill', 2)).toEqual([{ type: 'refill', rev: 2, from: 0 }]);
    r.runner.dispose();
  });

  it('no world after a named one is the default', async () => {
    const r = await partFilled(DEARER);
    expect(r.runner.internals().outlook).toBe('dearer');
    r.runner.setPolicy(2, baseDoc(), NO_LOTS);
    await r.run(r.full(2));
    expect(r.errors()).toEqual([]);
    expect(r.at('compiled', 2)).toHaveLength(1);
    expect(r.at('refill', 2)).toEqual([{ type: 'refill', rev: 2, from: 0 }]);
    // the fixture has a market model, so the default (today-holds) is an applied input too
    const byDefault = applyOutlook(ds.loaded.fzp, undefined);
    expect(byDefault.calibration).not.toBe(applyOutlook(ds.loaded.fzp, DEARER).calibration);
    expect(framesInUse(r.runner).every((f) => f.calibration === byDefault.calibration)).toBe(true);
    expect(r.runner.internals().outlook).toBe('today-holds');
    r.runner.dispose();
  });

  it('both sides compile on the applied input', async () => {
    const r = makeRunner();
    // zoning in force: the comparison is the default document on the plan
    r.runner.open(1, withZoning(baseDoc(), protect(1, 41)), NO_LOTS, MONTHS, false, DEARER);
    await r.run(r.full(1));
    expect(r.errors()).toEqual([]);
    const applied = applyOutlook(ds.loaded.fzp, DEARER);
    const { plan, comp } = r.runner.ensembles();
    for (const e of [plan!, comp!])
      for (const month of [1, 6, 12, 13, 20, 60]) {
        expect(e.timeline.frameAt(month).view.pre.choice.m).toBe(applied.calibration.choice);
      }
    r.runner.dispose();
  });

  it('two outlooks in one worker give each its own results', async () => {
    const r = makeRunner();
    r.runner.open(1, baseDoc(), NO_LOTS, MONTHS, false, DEARER);
    await r.run(r.full(1));
    const dearerView = viewFrom(r.posts);
    r.runner.setPolicy(2, baseDoc(), NO_LOTS);
    await r.run(r.full(2));
    expect(r.errors()).toEqual([]);
    const defaultView = viewFrom(r.posts);
    expect(dearerView).toEqual(await fresh(baseDoc(), DEARER));
    expect(defaultView).toEqual(await fresh(baseDoc()));
    expect(dearerView).not.toEqual(defaultView);
    r.runner.dispose();
  });

  it('a world edit superseded by one back to the world in force is an ordinary edit', async () => {
    const r = await partFilled();
    const k = r.posts.length;
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, DEARER);
    r.runner.setPolicy(3, baseDoc(), NO_LOTS);
    await r.run(r.full(3));
    expect(r.errors()).toEqual([]);
    expect(r.of('refill', k).map((x) => x.rev)).toEqual([3]);
    expect(r.at('refill', 3)[0].from).toBeGreaterThan(0);
    const byDefault = applyOutlook(ds.loaded.fzp, undefined);
    expect(framesInUse(r.runner).every((f) => f.calibration === byDefault.calibration)).toBe(true);
    expect(r.runner.internals().outlook).toBe('today-holds');
    r.runner.dispose();
  });

  it('the memo evicting the world in force does not restart it', async () => {
    const r = await partFilled(DEARER);
    const inForce = r.runner.internals().timelines[0]!.frameAt(1).calibration;
    for (const to of [1.1, 1.2, 1.3, 1.4]) {
      applyOutlook(ds.loaded.fzp, {
        kind: 'custom',
        changes: [{ what: 'value', from: m(13), to }]
      });
    }
    // evicted: a fresh application is another object
    expect(applyOutlook(ds.loaded.fzp, DEARER).calibration).not.toBe(inForce);
    r.runner.setPolicy(2, baseDoc(), NO_LOTS, DEARER);
    await r.run(r.full(2));
    expect(r.errors()).toEqual([]);
    const refills = r.at('refill', 2);
    expect(refills).toHaveLength(1);
    expect(refills[0].from).toBeGreaterThan(0);
    expect(framesInUse(r.runner).every((f) => f.calibration === inForce)).toBe(true);
    r.runner.dispose();
  });
});

/** A host on the fixture with outlooks, its posts, and a loop that waits for `compiled` at a rev. */
function makeHost() {
  const f = datasetFetch(FIXTURE);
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
    warn: () => {},
    load: loadWithOutlooks(f)
  });
  const handle = (req: TimelineHostRequest) => host.handle(req);
  const open = (world?: WorldSetting) =>
    handle({
      type: 'openTimeline',
      rev: 1,
      manifest: f.manifest,
      policy: baseDoc(),
      ...(world === undefined ? {} : { world }),
      lots: {},
      months: 40
    });
  const compiledAt = (rev: number) => posts.some((x) => x.type === 'compiled' && x.rev === rev);
  /** The dataset decode runs on the real event loop: real turns when no timer is pending. */
  const untilCompiled = async (rev: number) => {
    for (let k = 0; k < 20_000 && !compiledAt(rev); k++)
      if (!(await clock.runNext())) await new Promise((res) => setImmediate(res));
    expect(compiledAt(rev)).toBe(true);
    expect(posts.filter((x) => x.type === 'error')).toEqual([]);
    expect(made.runners).toHaveLength(1);
    return made.runners[0] as Runner;
  };
  return { host, handle, open, untilCompiled };
}

describe('the host and the world setting', () => {
  it('openTimeline with a world and a setPolicy before the load with none opens on the default', async () => {
    const h = makeHost();
    h.open(DEARER);
    h.handle({ type: 'setPolicy', rev: 2, policy: baseDoc(), lots: {} });
    const runner = await h.untilCompiled(2);
    expect(runner.internals().outlook).toBe('today-holds');
    // after the load the message's world reaches the runner
    h.handle({ type: 'setPolicy', rev: 3, policy: baseDoc(), lots: {}, world: DEARER });
    await h.untilCompiled(3);
    expect(runner.internals().outlook).toBe('dearer');
    h.host.dispose();
  });

  it("openTimeline's world, or a setPolicy's before the load, is the one opened", async () => {
    const a = makeHost();
    a.open(DEARER);
    expect((await a.untilCompiled(1)).internals().outlook).toBe('dearer');
    a.host.dispose();
    const b = makeHost();
    b.open();
    b.handle({ type: 'setPolicy', rev: 2, policy: baseDoc(), lots: {}, world: DEARER });
    expect((await b.untilCompiled(2)).internals().outlook).toBe('dearer');
    b.host.dispose();
  });
});
