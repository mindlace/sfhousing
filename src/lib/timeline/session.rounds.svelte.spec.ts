// TimelineSession and the document's round setting: reconciled, kept beside the policy and passed
// with every open and setPolicy; a rejected setting is undone to the last accepted pair.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Manifest } from '$lib/data/manifest';
import { dayFromUtc, utcParts } from '$lib/fzp/time';
import type { TimelineClientEvents } from '$lib/sim/timeline-client';
import type { TimelineErrorCode } from '$lib/sim/timeline-protocol';
import { monthFirstDay } from '$lib/sim/world/months';
import type { ScoreStatics } from '$lib/sim/world/score/types';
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
import { roundsCalibration } from './test/rounds';
import type { WorldSetting } from './world-setting';

const cal = { ...roundsCalibration() };
const asOf = cal.asOf;
const LAST = 23;
const MANIFEST = { datasetVersion: 'fixture-0' } as unknown as Manifest;
const { y, m } = utcParts(asOf);
const MONTHS: Day[] = Array.from({ length: LAST + 1 }, (_, i) => dayFromUtc(y, m + i, 1));
const STATICS: ScoreStatics = { ...baseStatics({ lastIndex: LAST }), asOf, months: MONTHS };

const r1 = 'crunch-2021';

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

/** A fresh session: opened with doc1 and no setting, compiled and filled at rev 1. */
function opened(): void {
  s.open(doc1, {});
  compile(1);
  fillThroughPlayhead(1);
}

function freshSession(): TimelineSession {
  return new TimelineSession({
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
}

describe('TimelineSession and the round setting', () => {
  it('opens with the setting it is given, and with no rounds key when absent', () => {
    s.open(doc1, {}, undefined, r1);
    expect(client.opens[0][4]).toBe(r1);
    expect(s.rounds).toBe(r1);
    expect(s.acceptedRounds).toBe(r1);
    s.dispose();
    const fresh = freshSession();
    fresh.open(doc1, {});
    expect(client.opens[0][4]).toBeUndefined();
    expect(fresh.acceptedRounds).toBeUndefined();
    fresh.dispose();
  });

  it('a new setting goes out at once with the last pair; an edit until its refill', () => {
    opened();
    expect(s.setRounds(r1)).toBe(true);
    expect(client.sets).toEqual([[doc1, {}, undefined, r1]]);
    expect(s.pending).toBe(true);
    expect(s.acceptedRounds).toBe(r1);
    refill(2, 0);
    fillThroughPlayhead(2);
    expect(s.pending).toBe(false);
    expect(s.setRounds(r1)).toBe(false);
    expect(client.sets).toHaveLength(1);
    s.send(doc2, {});
    expect(client.sets.at(-1)).toEqual([doc2, {}, undefined, r1]);
  });

  it('with lots unresolved the setting waits for the next send', () => {
    s.open(withPaint, null);
    expect(s.setRounds(r1)).toBe(false);
    expect(client.sets).toEqual([]);
    expect(s.pending).toBe(true);
    s.send(withPaint, lots);
    expect(client.sets).toEqual([[withPaint, lots, undefined, r1]]);
  });

  it('one step that changes policy and setting posts one setPolicy with both', () => {
    opened();
    s.edited();
    expect(s.setRounds(r1)).toBe(false);
    expect(client.sets).toEqual([]);
    s.send(doc2, {});
    expect(client.sets).toEqual([[doc2, {}, undefined, r1]]);
  });

  it('a rejected setting is undone to the last accepted pair', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    opened();
    s.setRounds(r1);
    error(2, 'bad-request');
    expect(undoTo).toHaveBeenCalledWith(doc1, undefined, undefined);
    expect(s.acceptedRounds).toBeUndefined();
    expect(s.notices).toContainEqual({ id: 'not-applied' });
    // the page's undo takes the setting back: nothing more goes out
    expect(s.setRounds(undefined)).toBe(false);
    expect(client.sets).toHaveLength(1);
  });

  it('a rejected setting after an accepted one is undone to that one', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    s.open(doc1, {}, undefined, 'today-holds');
    compile(1);
    fillThroughPlayhead(1);
    s.setRounds(r1);
    error(2, 'bad-request');
    expect(undoTo).toHaveBeenCalledWith(doc1, undefined, 'today-holds');
  });

  it('a setting the dataset lacks is reconciled to absent and warned once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    s.open(doc1, {}, undefined, 'gone');
    expect(client.opens[0][4]).toBeUndefined();
    expect(s.rounds).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'timeline: a round setting reached the session unreconciled; sent reconciled'
    );
    compile(1);
    fillThroughPlayhead(1);
    s.setRounds('gone');
    expect(client.sets).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a crash restart re-opens with the setting in force and sends nothing more', () => {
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
    expect(real.setRounds(r1)).toBe(true);
    worker().emit(refillMsg(2, 0));
    worker().crash();
    real.retry({ id: 'crash', retry: 'restart' });
    expect(workers).toHaveLength(2);
    expect(worker().lastOf('openTimeline')!.rounds).toBe(r1);
    expect(worker().all('setPolicy')).toEqual([]);
    expect(real.acceptedRounds).toBe(r1);
    real.dispose();
  });
});
