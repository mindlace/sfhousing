// What the history page's panel shows, held over random sequences of events (panel-state.ts, ruling
// R91). A fixed seed, no clock: after every event the rules hold, and from any state a worker that
// behaves takes Retry to a ready panel of the wanted project and day.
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
type Facts = PanelFacts<View>;
const PROJECTS = ['A', 'B'];
const DAYS = [10, 20, 30];

/** The workers and the requests sent to them: what the page would have done. */
interface World {
  facts: Facts;
  out: PanelStep<View>;
  nextWorker: number;
  /** Every request sent, answered or not: an old worker's may still come back. */
  sent: { worker: number; project: string; day: number }[];
  day: number;
}

const STARTS = new Set(['open', 'retryPanel', 'retryPage']);

/** Applies one event and what it asks for: a start gives a new worker, a request is noted. */
function apply(w: World, e: PanelEvent<View>): void {
  const r = panelStep(w.facts, e);
  check(w.facts, e, r);
  w.facts = r.facts;
  w.out = r;
  if (r.act.kind === 'start') apply(w, { type: 'started', worker: w.nextWorker++ });
  else if (r.act.kind === 'ask')
    w.sent.push({ worker: r.act.worker, project: r.act.project, day: r.act.day });
}

/** The rules after every event. */
function check(before: Facts, e: PanelEvent<View>, r: PanelStep<View>): void {
  const f = r.facts;
  const want = f.wanted;
  const worker = f.worker;
  const asking =
    !!want &&
    worker?.status === 'ready' &&
    f.asked?.worker === worker.id &&
    f.asked.project === want.project &&
    f.asked.day === want.day;
  // Nothing wanted, nothing shown.
  if (!want) expect(r.show, 'nothing wanted, nothing shown').toBe('none');
  // Ready only for the wanted project: its day, or an older day while the newer is asked.
  if (r.show === 'ready') {
    expect(r.view?.project, 'ready for the wanted project').toBe(want!.project);
    if (r.view!.day !== want!.day) expect(asking, 'an older day only while asked').toBe(true);
  } else expect(r.view, 'a view only when ready').toBeNull();
  // Loading only while something is on its way.
  if (r.show === 'loading')
    expect(asking || worker?.status === 'loading', 'loading only while on its way').toBe(true);
  // A worker starts only by an open or a Retry.
  if (r.act.kind === 'start')
    expect(STARTS.has(e.type), 'started by an open or a Retry').toBe(true);
  // A headline failure keeps a worker that answers.
  if (e.type === 'failed' && e.worker === before.worker?.id && before.worker.status === 'ready')
    expect(f.worker?.status, 'a headline failure keeps the worker').toBe('ready');
  // The notice goes when the headline comes.
  if (e.type === 'headline' && e.ok && e.worker === worker?.id)
    expect(r.notice, 'the headline ends the notice').toBe(false);
}

/** Feeds the current worker, then answers every request to it, until nothing is asked. */
function behave(w: World): void {
  for (let i = 0; i < 10; i++) {
    const worker = w.facts.worker;
    if (worker?.status === 'loading') apply(w, { type: 'feed', worker: worker.id });
    const asked = w.facts.asked;
    if (asked && asked.worker === w.facts.worker?.id) {
      apply(w, { type: 'answer', ...asked, view: { project: asked.project, day: asked.day } });
    }
    if (w.out.show === 'ready' || w.out.act.kind === 'none') {
      if (w.facts.worker?.status !== 'loading' && !w.facts.asked) return;
    }
  }
}

function randomEvent(w: World, next: () => number): PanelEvent<View> {
  const pick = <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)];
  const worker = w.facts.worker?.id ?? 0;
  const any = () => (next() < 0.8 ? worker : pick([0, ...w.sent.map((s) => s.worker)]));
  switch (Math.floor(next() * 14)) {
    case 0:
      return { type: 'feed', worker: any() };
    case 1:
      return { type: 'headline', worker: any(), ok: true };
    case 2:
      return { type: 'failed', worker: any() };
    case 3:
      return { type: 'crash', worker: any() };
    case 4:
    case 5: {
      const s = w.sent.length ? pick(w.sent) : { worker, project: 'A', day: 10 };
      const view = next() < 0.7 ? { project: s.project, day: s.day } : null;
      return { type: 'answer', ...s, view };
    }
    case 6:
    case 7:
      return { type: 'open', project: pick(PROJECTS), day: w.day };
    case 8:
      return { type: 'close' };
    case 9:
      return { type: 'retryPanel' };
    case 10:
      return { type: 'retryPage' };
    case 11:
    case 12:
      w.day = pick(DAYS);
      return { type: 'day', day: w.day };
    default:
      return { type: 'left' };
  }
}

/** A loaded page: the first worker fed, its headline in. */
function loaded(): World {
  const w: World = {
    facts: panelStart<View>(),
    out: panelStep(panelStart<View>(), { type: 'close' }),
    nextWorker: 1,
    sent: [],
    day: 30
  };
  apply(w, { type: 'started', worker: w.nextWorker++ });
  apply(w, { type: 'feed', worker: 1 });
  apply(w, { type: 'headline', worker: 1, ok: true });
  return w;
}

describe('panelStep over random events', () => {
  it('keeps the rules after every event, and Retry with a worker that behaves ends ready', () => {
    const next = random(91);
    for (let run = 0; run < 5000; run++) {
      const w = loaded();
      const steps = 1 + Math.floor(next() * 14);
      for (let i = 0; i < steps; i++) {
        const e = randomEvent(w, next);
        if (e.type === 'left') break;
        apply(w, e);
      }
      // From here the worker behaves: open a project if none is wanted, Retry if it failed.
      if (!w.facts.wanted) apply(w, { type: 'open', project: 'A', day: w.day });
      if (w.out.show === 'failed') apply(w, { type: 'retryPanel' });
      behave(w);
      expect(w.out.show, 'Retry with a worker that behaves ends ready').toBe('ready');
      expect(w.out.view, 'of the wanted project and day').toEqual(w.facts.wanted);
    }
  });

  it('leaves nothing after the page is left', () => {
    const w = loaded();
    apply(w, { type: 'open', project: 'A', day: 30 });
    apply(w, { type: 'left' });
    expect(w.out.show).toBe('none');
    expect(w.out.act.kind).toBe('none');
    expect(w.facts.worker).toBeNull();
  });
});
