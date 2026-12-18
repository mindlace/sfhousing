// What the history page's panel shows, held over every state the page can reach (panel-state.ts,
// ruling R91). The test keeps its own world: the workers as they behave, the requests sent and not
// answered, the playhead and the headline. It never reads "on its way" from the function's facts.
// A breadth-first walk visits every state from the page's start and holds the rules at each; a
// seeded random walk from every kind of first load must reach every kind of state the walk finds.
// No clock.
import { describe, expect, it } from 'vitest';
import {
  panelStart,
  panelStep,
  type PanelEvent,
  type PanelFacts,
  type PanelStep
} from './panel-state';

/** A small seeded generator (mulberry32). */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type View = { project: string; day: number };
const PROJECTS = ['A', 'B'];
const DAYS = [10, 20, 30];

interface Request {
  worker: number;
  project: string;
  day: number;
}

/** What the page and its workers have done, as the test sees it. */
interface World {
  facts: PanelFacts<View>;
  out: PanelStep<View>;
  /** The current worker: loading its file, ready, or gone (its file failed, or it crashed). */
  worker: { id: number; status: 'loading' | 'ready' | 'gone'; headlineDue: boolean } | null;
  nextWorker: number;
  /** Requests sent to the current worker and not answered. */
  pending: Request[];
  /** The headline's table: waiting, in, or failed (the notice shows). */
  headline: 'waiting' | 'in' | 'failed';
  day: number;
  playing: boolean;
}

/** One thing that can happen next: a worker message, an answer, a press or the playhead. */
type Move =
  | { kind: 'feed' | 'loadFails' | 'crash' | 'play' | 'pause' | 'close' | 'retryPanel' }
  | { kind: 'retryPage' | 'oldMessage' }
  | { kind: 'headline'; ok: boolean }
  | { kind: 'answer'; index: number; view: boolean }
  | { kind: 'open'; project: string }
  | { kind: 'move'; day: number };

/** Requests to the current worker the walk lets wait at once: more than a correct page sends. */
const MOST_ASKED = 3;

/** The random walks: how many, and the most moves in one. */
const RUNS = 20000;
const MOST_STEPS = 24;

const STARTS = new Set(['open', 'retryPanel', 'retryPage']);

/** The requests for `project` on their way to the current worker, one that answers. */
function onItsWay(w: World, project: string): Request[] {
  const c = w.worker;
  if (c?.status !== 'ready') return [];
  return w.pending.filter((r) => r.worker === c.id && r.project === project);
}

/** Every move the page can make from here: the visible buttons only, the workers as they act. */
function movesFrom(w: World): Move[] {
  const moves: Move[] = [];
  const c = w.worker;
  if (c?.status === 'loading') moves.push({ kind: 'feed' }, { kind: 'loadFails' });
  if (c?.status === 'ready' && c.headlineDue)
    moves.push({ kind: 'headline', ok: true }, { kind: 'headline', ok: false });
  if (c && c.status !== 'gone') moves.push({ kind: 'crash' });
  w.pending.forEach((r, index) => {
    // A crashed worker answers nothing but null.
    if (c?.status !== 'gone') moves.push({ kind: 'answer', index, view: true });
    moves.push({ kind: 'answer', index, view: false });
  });
  for (const project of PROJECTS) moves.push({ kind: 'open', project });
  if (w.facts.wanted) moves.push({ kind: 'close' });
  if (w.out.show === 'failed') moves.push({ kind: 'retryPanel' });
  // The notice's Retry; a manifest's failure shows it too, so it may come at any time.
  moves.push({ kind: 'retryPage' });
  for (const day of DAYS) if (day !== w.day) moves.push({ kind: 'move', day });
  moves.push({ kind: w.playing ? 'pause' : 'play' });
  moves.push({ kind: 'oldMessage' });
  return moves;
}

/** Sends one event to the function, holds the rules, and does its act as the page would. */
function send(w: World, e: PanelEvent<View>): void {
  const before = w.out;
  const r = panelStep(w.facts, e);
  w.facts = r.facts;
  w.out = r;
  if (r.act.kind === 'ask')
    w.pending.push({ worker: r.act.worker, project: r.act.project, day: r.act.day });
  check(w, before, e, r);
  if (r.act.kind === 'start') {
    const id = w.nextWorker++;
    // A replaced worker never answers, or its answer is dropped by the page's own client check:
    // the old messages move stands for those.
    w.pending = [];
    w.worker = { id, status: 'loading', headlineDue: false };
    send(w, { type: 'started', worker: id });
  }
}

/** The headline failed: the notice shows until a headline comes or Retry hides it. */
function headlineFails(w: World): void {
  if (w.headline !== 'in') w.headline = 'failed';
}

function play(w: World, m: Move): void {
  const c = w.worker!;
  switch (m.kind) {
    case 'feed':
      c.status = 'ready';
      c.headlineDue = true;
      return send(w, { type: 'feed', worker: c.id });
    case 'loadFails':
      c.status = 'gone';
      headlineFails(w);
      return send(w, { type: 'failed', worker: c.id });
    case 'headline':
      c.headlineDue = false;
      if (m.ok) w.headline = 'in';
      else headlineFails(w);
      return send(
        w,
        m.ok ? { type: 'headline', worker: c.id, ok: true } : { type: 'failed', worker: c.id }
      );
    case 'crash':
      if (c.status === 'loading' || c.headlineDue) headlineFails(w);
      c.status = 'gone';
      c.headlineDue = false;
      return send(w, { type: 'crash', worker: c.id });
    case 'answer': {
      const [r] = w.pending.splice(m.index, 1);
      const view = m.view ? { project: r.project, day: r.day } : null;
      return send(w, { type: 'answer', ...r, view });
    }
    case 'open':
      return send(w, { type: 'open', project: m.project, day: w.day });
    case 'close':
      return send(w, { type: 'close' });
    case 'retryPanel':
      return send(w, { type: 'retryPanel' });
    case 'retryPage':
      if (w.headline === 'failed') w.headline = 'waiting';
      return send(w, { type: 'retryPage' });
    case 'oldMessage':
      // A replaced worker's crash and answer: the function drops both.
      send(w, { type: 'crash', worker: 0 });
      return send(w, {
        type: 'answer',
        worker: 0,
        project: 'A',
        day: w.day,
        view: { project: 'A', day: w.day }
      });
    case 'play':
      w.playing = true;
      return;
    case 'move':
      w.day = m.day;
      return follow(w);
    case 'pause':
      w.playing = false;
      return follow(w);
  }
}

/** The page's effect: a paused playhead off the wanted day sends the day. */
function follow(w: World): void {
  const wanted = w.facts.wanted;
  if (!w.playing && wanted && wanted.day !== w.day) send(w, { type: 'day', day: w.day });
}

/** A rule that must hold; checked without `expect` on the way, so the walk stays fast. */
function rule(holds: boolean, name: string, w: World, e: PanelEvent<View>): void {
  if (!holds) expect.fail(`${name}, after ${JSON.stringify(e)} in ${JSON.stringify(w.facts)}`);
}

const sameView = (a: View | null, b: View | null) => a?.project === b?.project && a?.day === b?.day;

/** The rules after every event, judged by the test's own world. */
function check(w: World, before: PanelStep<View>, e: PanelEvent<View>, r: PanelStep<View>): void {
  const want = r.facts.wanted;
  const c = w.worker;
  const coming = want ? onItsWay(w, want.project).length : 0;
  const onItsWayOrLoading = coming > 0 || c?.status === 'loading';
  const holds = (ok: boolean, name: string) => rule(ok, name, w, e);
  holds(want !== null || r.show === 'none', 'nothing wanted, nothing shown');
  holds(r.show === 'ready' || r.view === null, 'a view only when ready');
  if (r.show === 'ready') {
    holds(r.view?.project === want!.project, 'ready for the wanted project');
    if (r.view!.day !== want!.day)
      holds(onItsWayOrLoading, 'another day only while the wanted is coming');
  }
  if (r.show === 'loading') holds(onItsWayOrLoading, 'loading only while on its way');
  holds(coming <= 1, 'one request for the wanted project at a time');
  if (r.act.kind === 'ask') {
    holds(r.act.worker === c?.id, 'asks the current worker');
    holds(c?.status === 'ready', 'asks a worker that answers');
  }
  if (r.act.kind === 'start') {
    holds(STARTS.has(e.type), 'started by an open or a Retry');
    if (e.type !== 'retryPage') holds(c?.status === 'gone', 'a worker that answers is kept');
  }
  holds(r.notice === (w.headline === 'failed'), 'the notice shows while the headline failed');
  if (e.type === 'day' && before.show !== 'loading')
    holds(r.show !== 'loading', 'a day moved never loads');
  if (e.type === 'answer' && before.show === 'ready' && before.view!.day === want?.day)
    holds(sameView(r.view, before.view), 'an answer never replaces the wanted day');
  // A worker that cannot make a day the playhead has passed leaves a ready panel as it was: the
  // wanted day's own answer is still to come.
  if (e.type === 'answer' && e.view === null && e.day !== want?.day && before.show === 'ready')
    holds(
      r.show === 'ready' && sameView(r.view, before.view),
      'a null answer for a passed day never fails a ready panel'
    );
}

/** From here the workers behave and the reader presses what shows, until all is quiet. */
function settle(w: World): void {
  if (!w.facts.wanted) play(w, { kind: 'open', project: 'A' });
  for (let i = 0; i < 20; i++) {
    const c = w.worker;
    if (c?.status === 'loading') play(w, { kind: 'feed' });
    else if (c?.status === 'ready' && c.headlineDue) play(w, { kind: 'headline', ok: true });
    else if (w.pending.length > 0) {
      play(w, { kind: 'answer', index: 0, view: c?.status !== 'gone' });
    } else if (w.playing) play(w, { kind: 'pause' });
    else if (w.headline === 'failed') play(w, { kind: 'retryPage' });
    else if (w.out.show === 'failed') play(w, { kind: 'retryPanel' });
    else return;
  }
}

function clone(w: World): World {
  return structuredClone(w);
}

/** The state's kind: the worker, the headline, what the panel shows and what is on its way. */
function kindOf(w: World): string {
  const want = w.facts.wanted;
  const view = w.out.view;
  const coming = want ? onItsWay(w, want.project).length : 0;
  const others = w.pending.filter((r) => r.worker === w.worker?.id && r.project !== want?.project);
  return [
    w.worker?.status ?? 'none',
    w.headline,
    w.out.show,
    view === null ? '-' : view.day === want!.day ? 'day' : 'other day',
    coming,
    others.length > 0
  ].join('/');
}

/** The full state, worker ids as current or old, for the walk to know where it has been. */
function keyOf(w: World): string {
  const id = (n: number) => (n === w.worker?.id ? 'current' : 'old');
  const facts = JSON.stringify(w.facts, (k, v) =>
    (k === 'worker' || k === 'id') && typeof v === 'number' ? id(v) : v
  );
  const pending = w.pending.map((r) => `${r.project}:${r.day}`).sort();
  const worker = w.worker && [w.worker.status, w.worker.headlineDue];
  return JSON.stringify([facts, worker, pending, w.headline, w.day, w.playing]);
}

function fresh(): World {
  const facts = panelStart<View>();
  return {
    facts,
    out: panelStep(facts, { type: 'left' }),
    worker: null,
    nextWorker: 1,
    pending: [],
    headline: 'waiting',
    day: 30,
    playing: false
  };
}

/** The page's mount: the first worker starts. */
function mounted(): World {
  const w = fresh();
  const id = w.nextWorker++;
  w.worker = { id, status: 'loading', headlineDue: false };
  send(w, { type: 'started', worker: id });
  return w;
}

/** Every kind of first load: the headline waiting, failed and in; the worker loading, ready, gone. */
function firstLoads(): World[] {
  const after = (...moves: Move[]) => {
    const w = mounted();
    for (const m of moves) play(w, m);
    return w;
  };
  return [
    after(),
    after({ kind: 'feed' }),
    after({ kind: 'feed' }, { kind: 'headline', ok: true }),
    after({ kind: 'feed' }, { kind: 'headline', ok: false }),
    after({ kind: 'loadFails' }),
    after({ kind: 'crash' }),
    after({ kind: 'feed' }, { kind: 'headline', ok: true }, { kind: 'crash' })
  ];
}

/** The breadth-first walk: every state reached from the page's mount, each held to the rules. */
function walk(): { states: number; kinds: Set<string> } {
  const start = mounted();
  const seen = new Set([keyOf(start)]);
  const kinds = new Set([kindOf(start)]);
  let frontier = [start];
  while (frontier.length > 0) {
    const next: World[] = [];
    for (const w of frontier) {
      ends(w);
      // A function that asks without end would make the walk endless; the rules have failed by then.
      if (w.pending.filter((r) => r.worker === w.worker?.id).length > MOST_ASKED) continue;
      for (const m of movesFrom(w)) {
        const n = clone(w);
        play(n, m);
        const key = keyOf(n);
        if (seen.has(key)) continue;
        seen.add(key);
        kinds.add(kindOf(n));
        next.push(n);
      }
    }
    frontier = next;
  }
  return { states: seen.size, kinds };
}

/** From here, the workers behaving and the visible buttons pressed end on a ready panel. */
function ends(w: World): void {
  const n = clone(w);
  settle(n);
  const end = { type: 'left' } as const;
  rule(n.out.show === 'ready', 'the visible buttons end ready', n, end);
  const atPlayhead = { project: n.facts.wanted!.project, day: n.day };
  rule(sameView(n.out.view, atPlayhead), 'of the wanted project at the playhead', n, end);
}

describe('panelStep', () => {
  let found: ReturnType<typeof walk> | undefined;
  const walked = () => (found ??= walk());

  it('holds the rules in every state the page can reach, and each ends ready', () => {
    expect(walked().states).toBeGreaterThan(1000);
  });

  it('random sequences from every kind of first load reach every kind of state', () => {
    const next = random(91);
    const reached = new Set<string>();
    const starts = firstLoads();
    for (let run = 0; run < RUNS; run++) {
      const w = clone(starts[run % starts.length]);
      reached.add(kindOf(w));
      const steps = 1 + Math.floor(next() * MOST_STEPS);
      for (let i = 0; i < steps; i++) {
        const moves = movesFrom(w);
        play(w, moves[Math.floor(next() * moves.length)]);
        reached.add(kindOf(w));
      }
      ends(w);
    }
    const { kinds } = walked();
    const missed = [...kinds].filter((k) => !reached.has(k));
    expect(missed, 'kinds of state the walk reaches').toEqual([]);
    expect(reached.size).toBe(kinds.size);
  });

  it('leaves nothing after the page is left', () => {
    const w = mounted();
    play(w, { kind: 'feed' });
    play(w, { kind: 'open', project: 'A' });
    send(w, { type: 'left' });
    expect(w.out.show).toBe('none');
    expect(w.out.act.kind).toBe('none');
    expect(w.facts.worker).toBeNull();
  });
});
