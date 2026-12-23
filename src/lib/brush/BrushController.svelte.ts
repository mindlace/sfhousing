import { untrack } from 'svelte';
import { SF_BBOX, project, quantize, type PlanOp } from '$lib/plan';
import { tracked } from '$lib/map/ground/tracked';
import type { SimMapHandle } from '$lib/map/types';
import type { SimClient } from '$lib/sim/client';
import type { DiffResponse, OpStats } from '$lib/sim/protocol';
import type { Editor } from './editor.svelte';
import { newOpId } from './ids';
import { ANNOUNCE_MS, MSG, TOO_LARGE_MS, strokeMessage, sumStats, undoMessage } from './messages';
import { buildOverlayLayers, metersPerPixel, type OverlayCtors } from './overlay';
import { stepRadius } from './radius';
import { createSampler, type BrushTool, type StrokeSampler } from './sampler';
import { actionForKey, canPaint, SPACE_NATIVE } from './shortcuts';
import type { BrushState } from './state.svelte';

export interface ControllerMap {
  // the subset of maplibre Map the controller uses (stubbed in tests)
  getCanvas(): HTMLCanvasElement;
  getCanvasContainer(): HTMLElement;
  getCenter(): { lng: number; lat: number };
  getZoom(): number;
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number };
  on(ev: 'move' | 'moveend' | 'zoom', fn: () => void): void;
  off(ev: 'move' | 'moveend' | 'zoom', fn: () => void): void;
}

export interface BrushControllerDeps {
  handle: Pick<
    SimMapHandle,
    'setPanEnabled' | 'setOverlayLayers' | 'ground' | 'groundAtPixel' | 'groundInSight'
  >;
  map: ControllerMap;
  /**
   * No `preview`: no previews and no preview gating; strokes commit on pointer-up. /sim's preview
   * answers through `previewDone` instead of `onDiff`.
   */
  client: Pick<SimClient, 'commit' | 'undo' | 'prefetch' | 'datasetVersion'> &
    Partial<Pick<SimClient, 'preview' | 'cancelPreview'>>;
  editor: Pick<Editor, 'commit' | 'undo' | 'redo' | 'readOnly'>;
  state: BrushState;
  layers: OverlayCtors; // from loadOverlayCtors()
  raf(cb: () => void): number;
  cancelRaf(h: number): void;
  dark?(): boolean; // default matchMedia('(prefers-color-scheme: dark)')
  win?: Window; // default window (keydown/keyup/blur listeners)
  onCrosshair?(visible: boolean): void;
}

type LngLat = [number, number];

/**
 * One press to its release: one act, in more than one op when it splits. The worker is sent each
 * piece as it ends, to draw it; the plan takes them all on release, as one step.
 */
interface Drag {
  /** The pieces the worker has, in order. */
  sent: PlanOp[];
  /** The worker's answers so far, one a piece. */
  stats: OpStats[];
}

/** The piece of a drag being drawn. */
interface Stroke {
  pointerId: number;
  pointerType: string;
  kind: 'paint' | 'erase';
  stories: number;
  radiusM: number;
  id: string;
  sampler: StrokeSampler;
  sentPreview: boolean;
  lastSent: LngLat[] | null;
  /** The pointer is off the ground, over the sky. */
  inSky: boolean;
  /** The last ground point the stroke took. */
  last: LngLat | null;
}

const MEASURE = import.meta.env.DEV || import.meta.env.VITE_E2E === '1';
const PREFETCH_MIN_ZOOM = 14;
const ZOOM_HINT_PX = 4;
/** The most places looked at along one run between two samples: a ray cast each. */
const RUN_LOOKS_MAX = 16;
/** The most for one pointer event, shared among its coalesced samples. */
const EVENT_LOOKS_MAX = 32;

function defaultDark(): boolean {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;
  } catch {
    return false;
  }
}

function samePath(a: LngLat[], b: LngLat[] | null): boolean {
  if (!b || a.length !== b.length) return false;
  return a.every((p, i) => p[0] === b[i][0] && p[1] === b[i][1]);
}

const metresBetween = (a: LngLat, b: LngLat): number => {
  const [ax, ay] = project(a[0], a[1]);
  const [bx, by] = project(b[0], b[1]);
  return Math.hypot(bx - ax, by - ay);
};

const inBBox = (p: LngLat) =>
  p[0] >= SF_BBOX[0] && p[1] >= SF_BBOX[1] && p[0] <= SF_BBOX[2] && p[1] <= SF_BBOX[3];

/**
 * Turns pointer, touch, pen and keyboard input over the map into brush ops (spec §4.1, §4.3–§4.8):
 * rate-limited previews with at most one in flight, commit through the editor, cancel, undo/redo,
 * the keyboard stamp, the ring overlay, pan mode and viewport prefetch. The ring and the live
 * building previews are the in-stroke feedback; no stroke swath is drawn (partner ruling
 * 2026-10-12). Only the drawn ground is painted: over the sky there is no ring and no point, and
 * a stroke that comes back from it further off than its brush reaches goes on as a second op, as
 * does one that jumps over ground a hill hides. However many ops, a drag counts, cancels and
 * undoes as one.
 */
export class BrushController {
  #d: BrushControllerDeps;
  #win: Window;
  #dark: () => boolean;

  #stroking = $state(false);
  #ring = $state.raw<LngLat | null>(null);
  #zoomTick = $state(0);

  #stroke: Stroke | null = null;
  #drag: Drag | null = null;
  /** The last drag, stamp or press in the plan, until every answer is in and announced. */
  #counting: Drag | null = null;
  #touches = new Set<number>(); // eslint-disable-line svelte/prefer-svelte-reactivity
  #touchBlocked = false;
  #rafHandle: number | null = null;
  #inFlightRev: number | null = null;
  /** A commit or cancelPreview went out after the in-flight preview: its reply no longer gates. */
  #barrierAfterInFlight = false;
  #dirty = false;
  #crosshair = false;
  #lastCommitRev: number | null = null;
  #markedCommitRev: number | null = null;
  #lastPan: boolean | null = null;
  #overlayEmpty = false;
  /** The class of the ring layer deck has; null with none. */
  #ringClass: unknown = null;
  /** The frame in which deck lets a ring that was taken off go. */
  #ringGone: number | null = null;
  #ringsGone = $state(0);
  /** The container point the ring is at: the pointer's last place; null with none over the map. */
  #place: [x: number, y: number] | null = null;
  #groundState: SimMapHandle['ground']['state'] | null = null;
  #disposeEffects: (() => void) | null = null;

  constructor(deps: BrushControllerDeps) {
    this.#d = deps;
    this.#win = deps.win ?? window;
    this.#dark = deps.dark ?? defaultDark;
  }

  get stroking(): boolean {
    return this.#stroking;
  }

  /** Where the ring is: the ground under the pointer or, with the crosshair, the map's centre. */
  get ring(): [lng: number, lat: number] | null {
    return this.#ring;
  }

  /** The pieces of the drag under way: the worker has them, the plan does not yet. */
  get sent(): readonly PlanOp[] {
    return this.#drag?.sent ?? [];
  }

  /** rev of the last commit sent (a stroke or a piece of one, a stamp or a redo). */
  get lastCommitRev(): number | null {
    return this.#lastCommitRev;
  }

  /**
   * rev of the last commit that set a fresh `sfh-brush-pointerup` mark, for the page's
   * `sfh-brush-commit` measure. A redo sets no mark, so it leaves this unchanged and is not measured.
   */
  get markedCommitRev(): number | null {
    return this.#markedCommitRev;
  }

  attach(): void {
    if (this.#disposeEffects) return;
    const { map } = this.#d;
    const box = map.getCanvasContainer();
    const canvas = map.getCanvas();
    canvas.setAttribute('aria-label', MSG.mapLabel);
    box.addEventListener('pointerdown', this.#onDown, true);
    box.addEventListener('pointermove', this.#onMove, true);
    box.addEventListener('pointerup', this.#onUp, true);
    box.addEventListener('pointercancel', this.#onCancel, true);
    box.addEventListener('pointerleave', this.#onLeave);
    canvas.addEventListener('focus', this.#updateCrosshair);
    canvas.addEventListener('blur', this.#updateCrosshair);
    this.#win.addEventListener('keydown', this.#onKey);
    this.#win.addEventListener('keyup', this.#onKey);
    this.#win.addEventListener('blur', this.#onWinBlur);
    map.on('move', this.#onMapMove);
    map.on('moveend', this.#onMoveEnd);
    map.on('zoom', this.#onZoom);
    this.#disposeEffects = $effect.root(() => {
      $effect(() => this.#syncPanMode());
      $effect(() => this.#syncGround());
      $effect(() => this.#syncOverlay());
      // The view already in place when painting becomes possible: its move ended unheard.
      const can = $derived(this.#canPaint());
      $effect(() => {
        if (can) untrack(this.#onMoveEnd);
      });
    });
  }

  destroy(): void {
    if (!this.#disposeEffects) return;
    const { map } = this.#d;
    const box = map.getCanvasContainer();
    const canvas = map.getCanvas();
    box.removeEventListener('pointerdown', this.#onDown, true);
    box.removeEventListener('pointermove', this.#onMove, true);
    box.removeEventListener('pointerup', this.#onUp, true);
    box.removeEventListener('pointercancel', this.#onCancel, true);
    box.removeEventListener('pointerleave', this.#onLeave);
    canvas.removeEventListener('focus', this.#updateCrosshair);
    canvas.removeEventListener('blur', this.#updateCrosshair);
    this.#win.removeEventListener('keydown', this.#onKey);
    this.#win.removeEventListener('keyup', this.#onKey);
    this.#win.removeEventListener('blur', this.#onWinBlur);
    map.off('move', this.#onMapMove);
    map.off('moveend', this.#onMoveEnd);
    map.off('zoom', this.#onZoom);
    this.#disposeEffects();
    this.#disposeEffects = null;
    if (this.#ringGone !== null) this.#d.cancelRaf(this.#ringGone);
    this.#ringGone = null;
    this.#endStroke(); // the client may already be disposed: send nothing
    box.style.cursor = '';
    box.style.touchAction = '';
  }

  setTool(t: BrushTool): void {
    if (this.#stroke) this.cancelStroke();
    this.#d.state.tool = t;
    this.#updateCrosshair();
  }

  onDiff(d: DiffResponse, stale: boolean): void {
    this.previewDone(d.rev);
    if (stale || d.phase !== 'commit' || !d.stats) return;
    const { stats } = d;
    for (const drag of [this.#drag, this.#counting])
      if (drag?.sent.some((op) => op.id === stats.opId)) drag.stats.push(stats);
    this.#announceCount();
  }

  /** What the last drag did, once the worker has answered for every piece. */
  #announceCount(): void {
    const drag = this.#counting;
    if (!drag || drag.stats.length < drag.sent.length) return;
    this.#counting = null;
    this.#d.state.announce(strokeMessage(sumStats(drag.stats)), ANNOUNCE_MS);
  }

  /**
   * A preview at or above the one in flight was answered without a diff (/sim): stop waiting (and
   * send the latest path, on the next frame, if it changed meanwhile).
   */
  previewDone(rev: number): void {
    if (this.#inFlightRev !== null && rev >= this.#inFlightRev) this.#clearInFlight();
  }

  /**
   * The worker answered `rev` with an error: a preview in flight at or below it gets no diff, so
   * stop waiting for one (and send the latest path if it changed meanwhile).
   */
  onError(rev: number): void {
    if (this.#inFlightRev === null || this.#inFlightRev > rev) return;
    this.#clearInFlight();
  }

  /** Takes back the whole drag, the pieces already sent too; the plan never had them. */
  cancelStroke(): void {
    const s = this.#stroke;
    if (!s) return;
    const split = this.sent.length > 0;
    this.#takeBack(this.sent);
    if (s.sentPreview || split) this.#cancelPreview();
    this.#endStroke();
  }

  /** The worker undoes its last op only, so the last goes first. */
  #takeBack(ops: readonly PlanOp[]): void {
    for (const op of ops.toReversed()) {
      this.#d.client.undo(op.id);
      if (this.#inFlightRev !== null) this.#barrierAfterInFlight = true;
    }
  }

  #clearInFlight(): void {
    this.#inFlightRev = null;
    this.#barrierAfterInFlight = false;
    if (this.#dirty && this.#stroke) {
      this.#dirty = false;
      this.#schedulePreview();
    }
  }

  #cancelPreview(): void {
    this.#d.client.cancelPreview?.();
    if (this.#inFlightRev !== null) this.#barrierAfterInFlight = true;
  }

  /** `earlier`: the pieces of the same drag before this one, whose lots are counted already. */
  #commit(op: PlanOp, earlier: readonly PlanOp[] = []): void {
    this.#lastCommitRev = this.#d.client.commit(
      op,
      earlier.map((e) => e.id)
    );
    if (this.#inFlightRev !== null) this.#barrierAfterInFlight = true;
  }

  stampAtCenter(): void {
    if (!this.#canPaint() || this.#stroke) return;
    const { state, map } = this.#d;
    const c = map.getCenter();
    const q: LngLat = [quantize(c.lng), quantize(c.lat)];
    if (!inBBox(q)) return;
    const op: PlanOp =
      state.tool === 'paint'
        ? {
            kind: 'paint',
            stories: state.stories,
            radiusM: state.radiusM,
            path: [q],
            id: newOpId()
          }
        : { kind: 'erase', radiusM: state.radiusM, path: [q], id: newOpId() };
    this.#commitDrag({ sent: [], stats: [] }, op, false);
  }

  undo(): void {
    const { editor, state } = this.#d;
    if (this.#stroke || editor.readOnly) return;
    const step = editor.undo();
    if (!step) return;
    if (this.#counting?.sent[0].id === step.ops[0].id) this.#counting = null;
    this.#takeBack(step.ops);
    state.announce(undoMessage(step.ops[0], 'Undid'), ANNOUNCE_MS);
  }

  redo(): void {
    const { editor, state } = this.#d;
    if (this.#stroke || editor.readOnly) return;
    const step = editor.redo();
    if (!step) return;
    for (const op of step.ops) this.#commit(op);
    state.announce(undoMessage(step.ops[0], 'Redid'), ANNOUNCE_MS);
  }

  // ---- gating, effects ----

  /** Ruling (a): the effective tool, not state.tool alone (the toolbar shows Move otherwise). */
  #canPaint(): boolean {
    const { state, editor } = this.#d;
    return canPaint(state, editor.readOnly);
  }

  #syncPanMode(): void {
    const { state, handle, map } = this.#d;
    const canPaint = this.#canPaint();
    const pan = !canPaint || state.spaceHeld;
    if (pan !== this.#lastPan) {
      this.#lastPan = pan;
      handle.setPanEnabled(pan); // R13: never touch map.dragPan directly
    }
    const box = map.getCanvasContainer();
    box.style.cursor = state.spaceHeld ? 'grab' : canPaint ? 'crosshair' : '';
    // With dragPan off, MapLibre leaves the container at `touch-action: pan-x pan-y`, so the
    // browser claims a one-finger drag and fires pointercancel mid-stroke. Paint/Erase own it.
    box.style.touchAction = pan ? '' : 'none';
    untrack(() => {
      if (!canPaint && this.#stroke) this.cancelStroke(); // read-only/phase change mid-stroke
      this.#updateCrosshair();
    });
  }

  /** The ground changed: what is under a resting pointer now, asked once. */
  #syncGround(): void {
    const { state } = tracked(this.#d.handle.ground);
    untrack(() => {
      const changed = this.#groundState !== null && this.#groundState !== state;
      this.#groundState = state;
      if (changed && this.#place && this.#canPaint())
        this.#ring = this.#d.handle.groundAtPixel(...this.#place);
    });
  }

  #syncOverlay(): void {
    const { state, map, handle } = this.#d;
    const canPaint = this.#canPaint();
    const ring = this.#ring;
    const stroking = this.#stroking;
    const radiusM = stroking && this.#stroke ? this.#stroke.radiusM : state.radiusM;
    const tool = state.tool;
    const ground = tracked(handle.ground);
    void this.#zoomTick;
    void this.#ringsGone;
    untrack(() => {
      const lat = ring ? ring[1] : map.getCenter().lat;
      const mpp = metersPerPixel(lat, map.getZoom());
      state.zoomHint = canPaint && radiusM / mpp < ZOOM_HINT_PX;
      if (!canPaint || tool === 'move' || !ring) {
        this.#takeRingOff();
        return;
      }
      const layers = buildOverlayLayers(this.#d.layers, {
        tool,
        ring,
        radiusM,
        metersPerPixel: mpp,
        dark: this.#dark(),
        ground
      });
      // Deck hands a layer the state of the last one with its id, which breaks another class's
      // (the flat paint ring's circle, the others' path): the old one goes first, for a frame.
      const ringClass = layers[0].constructor;
      if (this.#ringClass !== null && this.#ringClass !== ringClass) {
        this.#takeRingOff();
        return;
      }
      handle.setOverlayLayers(layers);
      this.#overlayEmpty = false;
      this.#ringClass = ringClass;
    });
  }

  /** Deck takes layers once a frame: until then it still has the ring. */
  #takeRingOff(): void {
    if (!this.#overlayEmpty) this.#d.handle.setOverlayLayers([]);
    this.#overlayEmpty = true;
    if (this.#ringClass === null || this.#ringGone !== null) return;
    this.#ringGone = this.#d.raf(() => {
      this.#ringGone = null;
      if (!this.#overlayEmpty) return; // the same class came back
      this.#ringClass = null;
      this.#ringsGone++; // a ring of another class was waiting
    });
  }

  /** No pointer has the ring: at the centre with the crosshair, else none. */
  #ringToCentre(): void {
    this.#place = null;
    this.#ring = this.#crosshair ? this.#centre() : null;
  }

  #centre(): LngLat {
    const c = this.#d.map.getCenter();
    return [c.lng, c.lat];
  }

  #updateCrosshair = (): void => {
    const canvas = this.#d.map.getCanvas();
    let focusVisible: boolean;
    try {
      focusVisible = canvas.matches(':focus-visible');
    } catch {
      focusVisible = document.activeElement === canvas;
    }
    const visible = focusVisible && this.#canPaint();
    const was = this.#crosshair;
    this.#crosshair = visible;
    this.#d.onCrosshair?.(visible);
    if (visible || (was && !this.#stroke)) this.#ringToCentre();
  };

  // ---- strokes ----

  /** The drawn ground under the pointer; null in the sky. A ray cast: once per event. */
  #lngLat(e: PointerEvent): LngLat | null {
    const { map, handle } = this.#d;
    const rect = map.getCanvasContainer().getBoundingClientRect();
    this.#place = [e.clientX - rect.left, e.clientY - rect.top];
    return handle.groundAtPixel(...this.#place);
  }

  #beginStroke(
    base: Pick<Stroke, 'pointerId' | 'pointerType' | 'kind' | 'stories' | 'radiusM'>,
    first: LngLat
  ): void {
    // The previous stroke's preview reply is stale once its commit or cancel went out; the host
    // may never answer it (e.g. an error), so it must not hold up this stroke's first preview.
    if (this.#barrierAfterInFlight) {
      this.#inFlightRev = null;
      this.#barrierAfterInFlight = false;
    }
    this.#stroke = {
      pointerId: base.pointerId,
      pointerType: base.pointerType,
      kind: base.kind,
      stories: base.stories,
      radiusM: base.radiusM,
      id: newOpId(),
      sampler: createSampler(base.radiusM),
      sentPreview: false,
      lastSent: null,
      inSky: false,
      last: null
    };
    this.#stroking = true;
    this.#dirty = false;
    this.#push(this.#stroke, first);
  }

  #push(s: Stroke, p: LngLat): void {
    this.#ring = p;
    s.sampler.push(p[0], p[1]);
    if (inBBox(p)) s.last = p;
  }

  #buildOp(s: Stroke, path: LngLat[]): PlanOp {
    return s.kind === 'paint'
      ? { kind: 'paint', stories: s.stories, radiusM: s.radiusM, path, id: s.id }
      : { kind: 'erase', radiusM: s.radiusM, path, id: s.id };
  }

  /**
   * The whole drag into the plan as one step, then `last`, the one piece the worker does not have,
   * to it; or the refusal handling (spec §4.5), with the pieces it has taken back.
   */
  #commitDrag(drag: Drag, last: PlanOp | null, previewSent: boolean): void {
    const { editor, client, state } = this.#d;
    const ops = last ? [...drag.sent, last] : drag.sent;
    if (ops.length === 0) return;
    const r = editor.commit(ops, { datasetVersion: client.datasetVersion ?? undefined });
    if (r.ok) {
      if (last) {
        if (MEASURE) {
          try {
            performance.mark('sfh-brush-pointerup');
          } catch {
            // measurement is best-effort
          }
        }
        this.#commit(last, drag.sent);
        this.#markedCommitRev = this.#lastCommitRev;
      }
      this.#counting = { sent: ops, stats: drag.stats };
      this.#announceCount();
      return;
    }
    this.#takeBack(drag.sent);
    const tooLarge = r.reason !== 'read-only';
    if (tooLarge || previewSent || drag.sent.length > 0) this.#cancelPreview();
    if (tooLarge) state.announce(MSG.tooLarge, TOO_LARGE_MS);
  }

  #finishStroke(): void {
    const s = this.#stroke;
    const drag = this.#drag;
    if (!s || !drag) return;
    const path = s.sampler.path();
    if (path.length === 0) {
      if (s.sentPreview) this.#cancelPreview();
      this.#commitDrag(drag, null, false);
    } else {
      const op = this.#buildOp(s, path);
      const { preview } = this.#d.client;
      // AC 2 (ruling F-4): a pointer-up in the same frame as the last move, or while a preview is
      // in flight, would commit a tail no preview showed. Send that preview now, past the raf and
      // one-in-flight limits; the commit right behind it promotes it.
      if (preview && !samePath(path, s.lastSent)) {
        this.#inFlightRev = preview.call(this.#d.client, op);
        s.lastSent = path;
        s.sentPreview = true;
      }
      this.#commitDrag(drag, op, s.sentPreview);
    }
    this.#endStroke();
  }

  /**
   * The next point of a stroke, or null for the sky. Within the brush's reach of the last point the
   * stroke goes on. Further off, a straight run from the sky, or over ground a hill hides, would
   * paint what nobody saw swept: the piece ends and a new one begins, each with its end of
   * the run that shows. `looks` is the most places to look at along the run; returns how many were.
   */
  #follow(s: Stroke, p: LngLat | null, looks: number): number {
    if (!p) {
      this.#ring = null;
      s.inSky = true;
      return 0;
    }
    const fromSky = s.inSky;
    s.inSky = false;
    let looked = 0;
    if (s.last && metresBetween(s.last, p) > s.radiusM) {
      if (fromSky) {
        this.#split(s, p);
        return 0;
      }
      const run = this.#look(s.last, p, s.radiusM, looks);
      looked = run.looked;
      if (run.hidden) {
        if (run.before) this.#push(s, run.before);
        this.#split(s, run.after ?? p);
        if (!run.after || !this.#stroke) return looked;
        s = this.#stroke;
      }
    }
    this.#push(s, p);
    if (s.sampler.full()) this.#split(s);
    return looked;
  }

  /**
   * Whether a hill hides any of the straight run between two points, looked at a brush radius
   * apart, or further to stay within `looks`: from its start to the first hidden place, then from
   * its end back to the last. `before` and `after` are the places in sight next to those, if any.
   * Never on a flat map.
   */
  #look(from: LngLat, to: LngLat, radiusM: number, looks: number) {
    const { handle } = this.#d;
    const run = {
      hidden: false,
      looked: 0,
      before: null as LngLat | null,
      after: null as LngLat | null
    };
    if (!handle.ground.grid || !inBBox(to)) return run;
    const places = Math.min(looks, Math.ceil(metresBetween(from, to) / radiusM) - 1);
    /** The place, if it is in sight. */
    const seen = (i: number): LngLat | null => {
      run.looked++;
      const t = i / (places + 1);
      const at: LngLat = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
      return handle.groundInSight(...at) ? at : null;
    };
    let first = 1;
    for (let at; first <= places && (at = seen(first)); first++) run.before = at;
    if (first > places) return run;
    run.hidden = true;
    for (let i = places, at; i > first && (at = seen(i)); i--) run.after = at;
    return run;
  }

  /**
   * Sends this piece to the worker and continues from `from`: its last point once PATH_MAX_POINTS
   * is reached (spec §4.4).
   */
  #split(s: Stroke, from?: LngLat): void {
    const path = s.sampler.path();
    const op = this.#buildOp(s, path);
    this.#commit(op, this.sent);
    this.#drag?.sent.push(op);
    this.#beginStroke(s, from ?? path[path.length - 1]);
  }

  #endStroke(): void {
    const s = this.#stroke;
    if (!s) return;
    try {
      const box = this.#d.map.getCanvasContainer();
      if (box.hasPointerCapture(s.pointerId)) box.releasePointerCapture(s.pointerId);
    } catch {
      // the pointer may already be gone
    }
    if (this.#rafHandle !== null) this.#d.cancelRaf(this.#rafHandle);
    this.#rafHandle = null;
    this.#stroke = null;
    this.#stroking = false;
    this.#dirty = false;
    this.#drag = null;
    if (s.pointerType === 'touch') this.#ringToCentre();
  }

  #schedulePreview(): void {
    if (this.#rafHandle !== null || !this.#d.client.preview) return;
    this.#rafHandle = this.#d.raf(() => {
      this.#rafHandle = null;
      this.#sendPreview();
    });
  }

  #sendPreview(): void {
    const s = this.#stroke;
    if (!s) return;
    if (this.#inFlightRev !== null) {
      this.#dirty = true;
      return;
    }
    const path = s.sampler.path();
    const { preview } = this.#d.client;
    if (!preview || path.length === 0 || samePath(path, s.lastSent)) return;
    this.#inFlightRev = preview.call(this.#d.client, this.#buildOp(s, path));
    s.lastSent = path;
    s.sentPreview = true;
  }

  // ---- DOM handlers ----

  #onDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      // A primary touch means no other touch is down: forget ids whose pointerup was lost.
      if (e.isPrimary) this.#resetTouches();
      const another = this.#touches.size > 0;
      this.#touches.add(e.pointerId);
      if (another) {
        if (this.#stroke) this.cancelStroke();
        this.#touchBlocked = true; // MapLibre handles the pinch
        return;
      }
    }
    const { state } = this.#d;
    if (
      !this.#canPaint() ||
      state.spaceHeld ||
      !e.isPrimary ||
      e.button !== 0 ||
      this.#touchBlocked ||
      this.#stroke
    ) {
      return;
    }
    e.preventDefault();
    const first = this.#lngLat(e);
    if (!first) return; // the sky
    this.#drag = { sent: [], stats: [] };
    this.#beginStroke(
      {
        pointerId: e.pointerId,
        pointerType: e.pointerType,
        kind: state.tool === 'erase' ? 'erase' : 'paint',
        stories: state.stories,
        radiusM: state.radiusM
      },
      first
    );
    try {
      this.#d.map.getCanvasContainer().setPointerCapture(e.pointerId);
    } catch {
      // synthetic or already-released pointers cannot be captured
    }
    this.#schedulePreview();
  };

  #onMove = (e: PointerEvent): void => {
    const s = this.#stroke;
    if (s && e.pointerId === s.pointerId) {
      const coalesced = e.getCoalescedEvents?.();
      const events = coalesced && coalesced.length > 0 ? coalesced : [e];
      let left = EVENT_LOOKS_MAX;
      for (const [i, ev] of events.entries()) {
        const cur = this.#stroke;
        if (!cur) return;
        const share = Math.ceil(left / (events.length - i));
        left -= this.#follow(cur, this.#lngLat(ev), Math.min(RUN_LOOKS_MAX, share));
      }
      this.#schedulePreview();
      return;
    }
    if (!s && e.pointerType !== 'touch' && this.#canPaint()) this.#ring = this.#lngLat(e);
  };

  #resetTouches(): void {
    this.#touches.clear();
    this.#touchBlocked = false;
  }

  #releaseTouch(e: PointerEvent): void {
    if (e.pointerType !== 'touch') return;
    this.#touches.delete(e.pointerId);
    if (this.#touches.size === 0) this.#touchBlocked = false;
  }

  #onUp = (e: PointerEvent): void => {
    if (this.#stroke && e.pointerId === this.#stroke.pointerId) this.#finishStroke();
    this.#releaseTouch(e);
  };

  #onCancel = (e: PointerEvent): void => {
    if (this.#stroke && e.pointerId === this.#stroke.pointerId) this.cancelStroke();
    this.#releaseTouch(e);
  };

  #onLeave = (): void => {
    if (!this.#stroke) this.#ringToCentre();
  };

  #onWinBlur = (): void => {
    this.cancelStroke();
    this.#resetTouches(); // their pointerups may go to another window
    this.#d.state.spaceHeld = false; // ruling (c): the keyup may never arrive
  };

  #onKey = (e: KeyboardEvent): void => {
    if (typeof e.key !== 'string') return; // ruling (d): Chrome autofill sends key-less events
    const { state, map } = this.#d;
    const down = e.type === 'keydown';
    if (e.key === ' ') {
      if (!down) {
        state.spaceHeld = false; // always release, wherever focus went
        return;
      }
      if (e.repeat && state.spaceHeld) {
        e.preventDefault(); // keep the page from scrolling while held
        return;
      }
      if (e.target instanceof Element && e.target.closest(SPACE_NATIVE)) return; // ruling (b)
      // Temporary Move needs a tool that paints: otherwise Space is the page's (on /sim, Play).
      if (!this.#canPaint()) return;
    }
    const a = actionForKey(
      {
        key: e.key,
        code: e.code,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        repeat: e.repeat,
        target: e.target,
        type: down ? 'keydown' : 'keyup'
      },
      {
        mapFocused: document.activeElement === map.getCanvas(),
        // The page behind a modal dialog (Publish, sources) takes no keys.
        modalOpen: document.querySelector('dialog:modal') !== null
      }
    );
    if (!a) return;
    switch (a.type) {
      case 'tool':
        this.setTool(a.tool);
        return;
      case 'stories':
        state.setStories(state.stories + a.delta);
        return;
      case 'radius':
        state.setRadius(stepRadius(state.radiusM, a.dir));
        return;
      case 'undo':
        e.preventDefault();
        this.undo();
        return;
      case 'redo':
        e.preventDefault();
        this.redo();
        return;
      case 'cancel':
        this.cancelStroke();
        return;
      case 'stamp':
        e.preventDefault();
        this.stampAtCenter();
        return;
      case 'space':
        if (!a.down || this.#stroke) return;
        state.spaceHeld = true;
        e.preventDefault();
        return;
    }
  };

  #onMapMove = (): void => {
    if (this.#crosshair && !this.#stroke) this.#ringToCentre();
  };

  #onZoom = (): void => {
    this.#zoomTick++;
  };

  #onMoveEnd = (): void => {
    const { map, client } = this.#d;
    if (!this.#canPaint() || map.getZoom() < PREFETCH_MIN_ZOOM) return;
    const b = map.getBounds();
    client.prefetch([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()]);
  };
}
