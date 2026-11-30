// TimelineSession and the document's world setting (K3; spec §The session): it is reconciled,
// kept beside the policy and passed with every open and setPolicy; a rejected world is undone.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Manifest } from '$lib/data/manifest';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import miniCalibrationJson from '$lib/sim/world/fixtures/mini-calibration.json';
import type { TimelineClientEvents } from '$lib/sim/timeline-client';
import type { TimelineErrorCode } from '$lib/sim/timeline-protocol';
import { monthFirstDay } from '$lib/sim/world/months';
import type { ScoreStatics } from '$lib/sim/world/score/types';
import { parseCalibration } from '$lib/timelapse/model';
import type { Day } from '$lib/timelapse/time';
import { DEFAULT_POLICY4, queriesOf4, type Policy, type SimPolicy4 } from './policy4';
import { TimelineSession, type SessionClient, type SessionDeps } from './session.svelte';
import {
  FakeTimelineWorker,
  compiledMsg,
  errorMsg,
  filledMsg,
  refillMsg
} from './test/fake-timeline-worker';
import { statics as baseStatics } from './test/fixtures';
import { outlookCalibration } from './test/outlooks';
import type { WorldSetting } from './world-setting';

const cal = outlookCalibration(parseCalibration(structuredClone(miniCalibrationJson) as unknown));
const asOf = cal.asOf;
const LAST = 23;
const MANIFEST = { datasetVersion: 'fixture-0' } as unknown as Manifest;
const { y, m } = utcParts(asOf);
const MONTHS: Day[] = Array.from({ length: LAST + 1 }, (_, i) => dayFromUtc(y, m + i, 1));
const STATICS: ScoreStatics = { ...baseStatics({ lastIndex: LAST }), asOf, months: MONTHS };

const named = (outlook: string): WorldSetting => ({ kind: 'named', outlook });
const w1 = named('tariffs-end');

const protect = (years: number): Policy => ({
  id: 'a',
  label: 'a',
  preset: null,
  on: true,
  where: { tag: 'painted' },
  spans: [{ from: monthFirstDay(asOf, 2), to: null, what: { tag: 'protect', years } }]
});
const painted: Policy = {
  id: 'paint',
  label: 'paint',
  preset: null,
  on: true,
  where: { tag: 'painted' },
  spans: [
    {
      from: monthFirstDay(asOf, 2),
      to: null,
      what: {
        tag: 'brushes',
        brushes: [
          {
            id: 'b1',
            kind: 'paint',
            strokes: [{ path: [[-122.4, 37.7]], radiusM: 50 }],
            stories: 5
          }
        ]
      }
    }
  ]
};
const mk = (...zoning: Policy[]): SimPolicy4 => ({
  schema: 4,
  kinds: { zoning, permitting: [], money: [] }
});
const doc1 = DEFAULT_POLICY4;
const doc2 = mk(protect(5));
const withPaint = mk(protect(5), painted);
const lots = Object.fromEntries(queriesOf4(withPaint).map((q) => [q.key, ['p1', 'p2']]));

/** Records each call's argument list; revs count up (a restart's re-open takes one too). */
class FakeClient implements SessionClient {
  opens: unknown[][] = [];
  sets: unknown[][] = [];
  rev = 0;
  open(...args: Parameters<SessionClient['open']>): number {
    this.opens.push(args);
    return ++this.rev;
  }
  setPolicy(...args: Parameters<SessionClient['setPolicy']>): number {
    this.sets.push(args);
    return ++this.rev;
  }
  viewMonth(): void {}
  resyncMap(): void {}
  retryChunks(): void {}
  restart(): void {
    this.rev += 1;
  }
  dispose(): void {}
}

let client: FakeClient;
let events: TimelineClientEvents;
let undoTo: ReturnType<
  typeof vi.fn<(p: SimPolicy4, w: WorldSetting | undefined, r: string | undefined) => void>
>;
let s: TimelineSession;

const compile = (rev: number) => events.onCompiled!(compiledMsg(rev, STATICS, 0));
const fill = (rev: number, from: number, n: number) => events.onFilled!(filledMsg(rev, from, n));
const refill = (rev: number, from: number) => events.onRefill!(refillMsg(rev, from));
const error = (rev: number, code: TimelineErrorCode) => events.onError!(errorMsg(rev, code));
const crash = () => events.onCrash!(new Event('error'));
const fillThroughPlayhead = (rev: number) => fill(rev, 0, LAST + 1);

beforeEach(() => {
  undoTo = vi.fn<(p: SimPolicy4, w: WorldSetting | undefined, r: string | undefined) => void>();
  const deps: SessionDeps = {
    manifest: MANIFEST,
    calibration: cal,
    undoTo,
    createWorker: () => new FakeTimelineWorker(),
    createClient: (_worker, ev) => {
      events = ev;
      client = new FakeClient();
      return client;
    },
    now: () => 0,
    setTimeout: (() => 0) as unknown as typeof setTimeout,
    clearTimeout: (() => {}) as unknown as typeof clearTimeout
  };
  s = new TimelineSession(deps);
});

afterEach(() => {
  s.dispose();
  vi.restoreAllMocks();
});

/** A fresh session: opened with doc1 and no world, compiled and filled at rev 1. */
function opened(): void {
  s.open(doc1, {});
  compile(1);
  fillThroughPlayhead(1);
}

describe('TimelineSession and the world setting', () => {
  it('opens with the world it is given, and with none when absent', () => {
    s.open(doc1, {}, w1);
    expect(client.opens[0][3]).toEqual(w1);
    expect(s.acceptedWorld).toEqual(w1);
    s.dispose();
    const fresh = new TimelineSession({
      manifest: MANIFEST,
      calibration: cal,
      undoTo,
      createWorker: () => new FakeTimelineWorker(),
      createClient: (_w, ev) => {
        events = ev;
        client = new FakeClient();
        return client;
      },
      now: () => 0,
      setTimeout: (() => 0) as unknown as typeof setTimeout,
      clearTimeout: (() => {}) as unknown as typeof clearTimeout
    });
    fresh.open(doc1, {});
    expect(client.opens[0][3]).toBeUndefined();
    expect(fresh.acceptedWorld).toBeUndefined();
    fresh.dispose();
  });

  it('a new world goes out at once with the last pair; an edit until its refill', () => {
    opened();
    expect(s.setWorld(w1)).toBe(true);
    expect(client.sets).toEqual([[doc1, {}, w1, undefined]]);
    expect(s.pending).toBe(true);
    expect(s.acceptedWorld).toEqual(w1);
    refill(2, 0);
    fillThroughPlayhead(2);
    expect(s.pending).toBe(false);
    // the same world again: nothing goes out
    expect(s.setWorld(w1)).toBe(false);
    expect(client.sets).toHaveLength(1);
    // every later send carries it
    s.send(doc2, {});
    expect(client.sets.at(-1)).toEqual([doc2, {}, w1, undefined]);
  });

  it('with lots unresolved the world waits for the next send', () => {
    s.open(withPaint, null);
    expect(s.setWorld(w1)).toBe(false);
    expect(client.sets).toEqual([]);
    expect(s.pending).toBe(true);
    s.send(withPaint, lots);
    expect(client.sets).toEqual([[withPaint, lots, w1, undefined]]);
  });

  it('a rejected world is undone to the last accepted pair', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    opened();
    s.setWorld(w1);
    error(2, 'bad-request');
    expect(undoTo).toHaveBeenCalledWith(doc1, undefined, undefined);
    expect(s.acceptedWorld).toBeUndefined();
    expect(s.notices).toContainEqual({ id: 'not-applied' });
    // the page's undo brings the world back: nothing more goes out
    expect(s.setWorld(undefined)).toBe(false);
    expect(client.sets).toHaveLength(1);
  });

  it('a world the dataset lacks is reconciled to absent and warned once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    opened();
    expect(s.setWorld(named('gone'))).toBe(false);
    expect(client.sets).toEqual([]);
    expect(s.acceptedWorld).toBeUndefined();
    s.setWorld(named('gone'));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a crash restart re-opens with the world and sends nothing more', () => {
    s.open(doc1, {}, w1);
    compile(1);
    fillThroughPlayhead(1);
    crash();
    s.retry({ id: 'crash', retry: 'restart' });
    expect(s.acceptedWorld).toEqual(w1);
    expect(client.sets).toEqual([]);
  });

  it('a Retry after an error re-opens with the world', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    opened();
    s.setWorld(w1);
    refill(2, 0);
    error(2, 'timeline');
    s.retry({ id: 'error', text: 'Part of the simulation stopped.', retry: 'open' });
    expect(client.opens.at(-1)).toEqual([MANIFEST, doc1, {}, w1, undefined]);
  });
});

describe('TimelineSession and the world setting: pairs and re-opens', () => {
  it('an outlook change after a policy edit whose lots are unresolved waits for its send', () => {
    opened();
    s.edited(); // a policy edit: its brush query has not resolved
    expect(s.setWorld(w1)).toBe(false);
    expect(client.sets).toEqual([]);
    expect(s.pending).toBe(true);
    s.send(withPaint, lots);
    expect(client.sets).toEqual([[withPaint, lots, w1, undefined]]);
  });

  it('a crash restart after an outlook change re-opens with the world in force', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const workers: FakeTimelineWorker[] = [];
    const real = new TimelineSession({
      manifest: MANIFEST,
      calibration: cal,
      undoTo,
      createWorker: () => {
        const f = new FakeTimelineWorker();
        workers.push(f);
        return f;
      },
      now: () => 0,
      setTimeout: (() => 0) as unknown as typeof setTimeout,
      clearTimeout: (() => {}) as unknown as typeof clearTimeout
    });
    const worker = () => workers[workers.length - 1];
    real.open(doc1, {});
    worker().emit(compiledMsg(1, STATICS, 0));
    worker().emit(filledMsg(1, 0, LAST + 1));
    expect(real.setWorld(w1)).toBe(true);
    worker().emit(refillMsg(2, 0));
    worker().crash();
    real.retry({ id: 'crash', retry: 'restart' });
    expect(workers).toHaveLength(2);
    expect(worker().lastOf('openTimeline')!.world).toEqual(w1);
    expect(worker().all('setPolicy')).toEqual([]);
    expect(real.acceptedWorld).toEqual(w1);
    // Retry after an error re-opens with it too.
    worker().emit(compiledMsg(3, STATICS, 0));
    worker().emit(errorMsg(3, 'timeline'));
    real.retry({ id: 'error', text: "The simulation couldn't load.", retry: 'open' });
    expect(worker().all('openTimeline')).toHaveLength(2);
    expect(worker().lastOf('openTimeline')!.world).toEqual(w1);
    real.dispose();
  });
});
