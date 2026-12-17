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
  /** The requests sent to the current worker and not yet answered. */
  asked: { project: string; day: Day }[];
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
  asked: []
});

/** The kept answer when it is of the wanted project, else null. */
const shownOf = <View>(f: PanelFacts<View>) =>
  f.wanted && f.shown?.project === f.wanted.project ? f.shown : null;

/** The facts after an event. Messages of a worker that is not the current one count for nothing. */
function after<View>(f: PanelFacts<View>, e: PanelEvent<View>): PanelFacts<View> {
  const current = 'worker' in e && e.worker === f.worker?.id;
  const gone = (): PanelFacts<View> => ({
    ...f,
    worker: { id: f.worker!.id, status: 'gone' },
    headline: f.headline === 'in' ? 'in' : 'failed',
    asked: []
  });
  switch (e.type) {
    case 'started':
      return { ...f, worker: { id: e.worker, status: 'loading' }, asked: [] };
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
      const i = f.asked.findIndex((a) => a.project === e.project && a.day === e.day);
      if (!current || f.worker!.status !== 'ready' || i < 0) return f;
      const asked = f.asked.filter((_, j) => j !== i);
      // An answer for the wanted day is kept. One for a day the playhead passed is kept while the
      // wanted day has none, so the panel follows a drag; a null one for such a day is dropped.
      const want = f.wanted;
      const atWanted = shownOf(f)?.day === want?.day;
      const kept =
        want?.project === e.project && (e.day === want.day || (e.view !== null && !atWanted));
      return {
        ...f,
        asked,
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

/** A request for the wanted project is with a worker that answers: one at a time. */
const onItsWay = <View>(f: PanelFacts<View>): boolean =>
  f.worker?.status === 'ready' && f.asked.some((a) => a.project === f.wanted?.project);

/** One event: the new facts, what the panel shows, and what the page does next. */
export function panelStep<View>(facts: PanelFacts<View>, e: PanelEvent<View>): PanelStep<View> {
  let f = after(facts, e);
  const want = f.wanted;
  const shown = shownOf(f);
  let act: PanelAct = { kind: 'none' };
  if (e.type === 'retryPage' && facts.headline === 'failed') act = { kind: 'start' };
  else if (want && !onItsWay(f) && (!shown || (shown.view !== null && shown.day !== want.day))) {
    // Nothing yet, or a view of another day: ask a worker that answers. A failure waits for Retry.
    // Start a worker only for an open or a Retry, never for the playhead.
    const opened = e.type === 'open' || e.type === 'retryPanel';
    if (f.worker?.status === 'ready') act = { kind: 'ask', worker: f.worker.id, ...want };
    else if (f.worker?.status !== 'loading' && opened) act = { kind: 'start' };
  }
  if (act.kind === 'ask')
    f = { ...f, asked: [...f.asked, { project: want!.project, day: want!.day }] };
  const coming = onItsWay(f) || f.worker?.status === 'loading';
  const view = shown?.view ?? null;
  const show = !want
    ? 'none'
    : view !== null && (shown!.day === want.day || coming)
      ? 'ready'
      : !shown && coming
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
