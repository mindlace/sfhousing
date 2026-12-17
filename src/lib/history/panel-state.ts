/**
 * What the history page's panel shows, and what the page does next (docs/dev/history-page.md, "The
 * panel and the worker"; ruling R91). Pure: the page turns each worker message and each press into
 * one event, calls `panelStep`, shows what it says and does its one act. No other flags.
 */
import type { Day } from './days';

export interface PanelFacts<View> {
  /** The current worker: loading its file, ready to answer panels, or gone. */
  worker: { id: number; status: 'loading' | 'ready' | 'gone' } | null;
  /** The headline's table: waiting, in, or failed (the page's notice). */
  headline: 'waiting' | 'in' | 'failed';
  /** The panel the reader wants: a project at a day. */
  wanted: { project: string; day: Day } | null;
  /** The last answer kept: a view of a project at a day, or null where it could not be made. */
  shown: { project: string; day: Day; view: View | null } | null;
  /** The request on its way. */
  asked: { worker: number; project: string; day: Day } | null;
}

export type PanelEvent<View> =
  | { type: 'started' | 'feed' | 'failed' | 'crash'; worker: number }
  | { type: 'headline'; worker: number; ok: boolean }
  | { type: 'answer'; worker: number; project: string; day: Day; view: View | null }
  | { type: 'open'; project: string; day: Day }
  | { type: 'day'; day: Day }
  | { type: 'close' | 'retryPanel' | 'retryPage' | 'left' };

export type PanelAct =
  { kind: 'none' } | { kind: 'start' } | { kind: 'ask'; worker: number; project: string; day: Day };

export interface PanelStep<View> {
  facts: PanelFacts<View>;
  show: 'none' | 'loading' | 'ready' | 'failed';
  /** The view shown when `show` is ready, else null. */
  view: View | null;
  /** The page's load failed: its notice with Retry. */
  notice: boolean;
  act: PanelAct;
}

export const panelStart = <View>(): PanelFacts<View> => ({
  worker: null,
  headline: 'waiting',
  wanted: null,
  shown: null,
  asked: null
});

/** The facts after an event. Messages of a worker that is not the current one count for nothing. */
function after<View>(f: PanelFacts<View>, e: PanelEvent<View>): PanelFacts<View> {
  const current = 'worker' in e && e.worker === f.worker?.id;
  const gone = (): PanelFacts<View> => ({
    ...f,
    worker: { id: f.worker!.id, status: 'gone' },
    headline: f.headline === 'in' ? 'in' : 'failed'
  });
  switch (e.type) {
    case 'started':
      return { ...f, worker: { id: e.worker, status: 'loading' }, asked: null };
    case 'feed':
      return current && f.worker!.status === 'loading'
        ? { ...f, worker: { id: e.worker, status: 'ready' } }
        : f;
    case 'headline':
      if (!current || f.headline === 'in') return f;
      return { ...f, headline: e.ok ? 'in' : 'failed' };
    case 'failed':
      // Before its feed the file failed; after it only the headline did, and it still answers.
      if (!current) return f;
      if (f.worker!.status !== 'ready') return gone();
      return f.headline === 'in' ? f : { ...f, headline: 'failed' };
    case 'crash':
      return current ? gone() : f;
    case 'answer': {
      const a = f.asked;
      const mine =
        current && f.worker!.status === 'ready' && a?.project === e.project && a.day === e.day;
      if (!mine) return f;
      const kept = f.wanted?.project === e.project;
      return {
        ...f,
        asked: null,
        shown: kept ? { project: e.project, day: e.day, view: e.view } : f.shown
      };
    }
    case 'open': {
      // A view of the same project stays while its day is asked; a failure is asked again.
      const same = f.shown?.project === e.project && f.shown.view !== null;
      return { ...f, wanted: { project: e.project, day: e.day }, shown: same ? f.shown : null };
    }
    case 'day':
      return f.wanted ? { ...f, wanted: { ...f.wanted, day: e.day } } : f;
    case 'close':
      return { ...f, wanted: null, shown: null };
    case 'retryPanel':
      return f.shown?.view === null ? { ...f, shown: null } : f;
    case 'retryPage':
      return f.headline === 'failed' ? { ...f, headline: 'waiting' } : f;
    case 'left':
      return panelStart();
  }
}

/** The request for the wanted panel is on its way to a worker that answers. */
const askedFor = <View>(f: PanelFacts<View>): boolean =>
  !!f.wanted &&
  f.worker?.status === 'ready' &&
  f.asked?.worker === f.worker.id &&
  f.asked.project === f.wanted.project &&
  f.asked.day === f.wanted.day;

/** One event: the new facts, what the panel shows, and what the page does next. */
export function panelStep<View>(facts: PanelFacts<View>, e: PanelEvent<View>): PanelStep<View> {
  let f = after(facts, e);
  const want = f.wanted;
  let act: PanelAct = { kind: 'none' };
  if (e.type === 'retryPage' && facts.headline === 'failed') act = { kind: 'start' };
  else if (want && !(f.shown?.project === want.project && f.shown.day === want.day)) {
    // Not yet answered for this project and day: ask a worker that answers, unless asked; start
    // one only for an open or a Retry, never for the playhead.
    const opened = e.type === 'open' || e.type === 'retryPanel';
    if (f.worker?.status === 'ready' && !askedFor(f))
      act = { kind: 'ask', worker: f.worker.id, ...want };
    else if (f.worker?.status !== 'ready' && f.worker?.status !== 'loading' && opened)
      act = { kind: 'start' };
  }
  if (act.kind === 'ask') f = { ...f, asked: { worker: act.worker, ...want! } };
  const shown = want && f.shown?.project === want.project ? f.shown : null;
  const view = shown?.view ?? null;
  const show = !want
    ? 'none'
    : view !== null && (shown!.day === want.day || askedFor(f))
      ? 'ready'
      : askedFor(f) || f.worker?.status === 'loading'
        ? 'loading'
        : 'failed';
  return {
    facts: f,
    show,
    view: show === 'ready' ? view : null,
    notice: f.headline === 'failed',
    act
  };
}
