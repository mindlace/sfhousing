/**
 * HeightLimitsLayer (height-lids spec, "The design"): zoning height limits on /sim.
 *
 * Zoomed in, glass lids from the worker's HeightLids: a faint glaze face per piece at its limit
 * height, walls where the limit steps, ink rims along the lid edges and one label per region.
 * Zoomed out, the city's contour chains flat on the ground with their labels. Lids fade in over
 * LIDS_FADE and contours fade out over it. A sublayer at opacity 0 is hidden (`visible: false`),
 * never dropped, so deck keeps its GPU state and a zoom across the fade re-tessellates nothing.
 *
 * On a lifted map both are draped (drape-lids) over some frames (Draping), once per (lids | city,
 * grid): the lids lie their limit above the slope, in the air, and the contours on it. Positions go
 * up once; a mode or a theme sends colours. On a flat map the worker's data is drawn as it came.
 *
 * The look per mode (plain, paint, rule) comes from limits-style. Filtered and dashed data is
 * memoized per (lids | city, mode, theme), so a pan or a zoom inside one integer zoom outside the
 * fade does no work here. Labels are a LimitLabelsLayer each: the worker's per-zoom placement,
 * then a screen-space collision pass (`declutter`) on the current view, rerun only when its
 * labelKey changes (integer zoom, pitch and bearing steps, and a coarse pan step when pitched) and
 * only for itself; an unchanged kept set keeps its array, so the TextLayer keeps its attributes.
 */
import {
  CompositeLayer,
  type AccessorContext,
  type Layer,
  type LayerProps,
  type UpdateParameters
} from '@deck.gl/core';
import { PathLayer, SolidPolygonLayer, TextLayer } from '@deck.gl/layers';
import { OUTLINE_DASH_M, OUTLINE_GAP_M, dashPath } from '$lib/map/dash';
import { TOKENS, hexToRgba, type RGBA } from '$lib/map/palette';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import type { MapGround } from '$lib/map/ground/map-ground';
import { GroundHugExtension } from '$lib/map/timelapse/ground-hug-extension';
import type { Theme } from '$lib/map/types';
import type { StagedBuild } from './city';
import { createContourDrape, createLidDrape, type LidSheet, type WallData } from './drape-lids';
import { Draping } from './draping';
import {
  DIM_ALPHA,
  LIDS_FADE,
  chainLook,
  chainWidthPx,
  glazeAlpha,
  labelDim,
  lidsOpacity,
  resolveMode,
  rimLook,
  wallAlpha,
  type LimitsMode,
  type LimitsView,
  type Look
} from './limits-style';
import { LABEL_FONT_FAMILY, LABEL_FONT_WEIGHT, declutter, metersPerPixel } from './labels';
import { storiesToM } from './room';
import type { HeightCity, HeightLids, LabelSet } from './types';
import { LidWallLayer } from './wall-layer';

export const LIMITS_LAYER_ID = 'sim-height-limits';

/** Rims dash as the eraser's painted-lot outline; contours with longer dashes, read from afar. */
export const RIM_DASH_M = OUTLINE_DASH_M;
export const RIM_GAP_M = OUTLINE_GAP_M;
export const CONTOUR_DASH_M = 40;
export const CONTOUR_GAP_M = 30;
export const RIM_WIDTH_PX = 1;
export const LABEL_SIZE_PX = 12;
/** The halo round each glyph, in screen px: rims, walls and bars never cut through a label. */
export const LABEL_HALO_PX = 2;
/**
 * The SDF atlas: glyphs drawn at 64 px with a 20 px distance range and a 12 px buffer, room for
 * the halo. Deck's outline reaches `0.75 · outlineWidth` atlas px past the glyph edge (its
 * buffer 0.75 × (1 − outlineWidth / radius)); at LABEL_SIZE_PX that is LABEL_HALO_PX on screen.
 */
export const LABEL_FONT_SETTINGS = { sdf: true, fontSize: 64, radius: 20, buffer: 12 } as const;
export const LABEL_OUTLINE_WIDTH =
  (LABEL_HALO_PX * LABEL_FONT_SETTINGS.fontSize) / LABEL_SIZE_PX / 0.75;
/** Collision boxes grow by this much, for the drift inside one labelKey step. */
const DECLUTTER_SLACK = 1.15;
/** Every character a lid or contour label can hold ("4 stories · +1,200 floors", "40+"). */
export const LABEL_CHARS = '0123456789+,· storiesyfl';

export interface HeightLimitsProps {
  city: HeightCity | null;
  lids: HeightLids | null;
  mode: LimitsView;
  theme: Theme;
  /** The map's; the layer follows it by itself. Flat on null. */
  ground: MapGround | null;
}

type Props = HeightLimitsProps & LayerProps;

interface Line {
  path: Float64Array | number[][];
  color: RGBA;
  width: number;
}

interface Label {
  text: string;
  position: [number, number, number];
  minZoom: number;
  /** The SRC_* codes under the label (see LabelSet); undefined: never dimmed. */
  owners?: Uint16Array;
}

interface LineSets {
  solid: Line[];
  dashed: Line[];
}

interface Glass {
  /** Glaze colour per piece. */
  glaze: RGBA[];
  wallAlpha: Float32Array;
}

/** Paths as deck takes them whole, with no pass over them on the page. */
interface GroundPaths {
  length: number;
  startIndices: Uint32Array;
  attributes: { getPath: { value: Float64Array; size: 3 } };
}

const groundPaths = (starts: Uint32Array, positions: Float64Array): GroundPaths => ({
  length: starts.length - 1,
  startIndices: starts,
  attributes: { getPath: { value: positions, size: 3 } }
});

/** Every lid's sheet as one mesh, a row a sheet. */
interface GroundGlaze {
  length: number;
  startIndices: Uint32Array;
  attributes: {
    getPolygon: { value: Float64Array; size: 3 };
    indices: { value: Uint32Array; size: 1 };
  };
}

interface GroundLids {
  glaze: GroundGlaze;
  /** Per row of the glaze. */
  piece: Uint32Array;
  rims: GroundPaths;
  walls: WallData;
  labels: LabelSet;
  paintLabels: LabelSet;
}

interface GroundContours {
  chains: GroundPaths;
  labels: LabelSet;
}

function glazeOf(sheets: readonly LidSheet[]): GroundGlaze {
  const startIndices = new Uint32Array(sheets.length + 1);
  let indexCount = 0;
  sheets.forEach(({ sheet }, i) => {
    startIndices[i + 1] = startIndices[i] + sheet.positions.length / 3;
    indexCount += sheet.indices.length;
  });
  const positions = new Float64Array(3 * startIndices[sheets.length]);
  const indices = new Uint32Array(indexCount);
  let at = 0;
  sheets.forEach(({ sheet }, i) => {
    positions.set(sheet.positions, 3 * startIndices[i]);
    for (const v of sheet.indices) indices[at++] = startIndices[i] + v;
  });
  return {
    length: sheets.length,
    startIndices,
    attributes: {
      getPolygon: { value: positions, size: 3 },
      indices: { value: indices, size: 1 }
    }
  };
}

/** `build` with its result made into what the layer draws; what is not drawn is let go. */
function finished<A, B>(build: StagedBuild<A>, finish: (a: A) => B): StagedBuild<B> {
  let value: B | null = null;
  return {
    step(budgetMs, now) {
      if (value === null && build.step(budgetMs, now)) value = finish(build.result());
      return value !== null;
    },
    result: () => value!
  };
}

interface Memo<T> {
  src: unknown;
  key: string;
  value: T;
}

function memo<T>(m: Memo<T> | undefined, src: unknown, key: string, make: () => T): Memo<T> {
  return m && m.src === src && m.key === key ? m : { src, key, value: make() };
}

const colorOf = (look: Look, ink: RGBA, paint: RGBA): RGBA => {
  const c = look.tone === 'paint' ? paint : ink;
  return [c[0], c[1], c[2], Math.round(c[3] * look.alpha)];
};

const modeKey = (m: LimitsMode, theme: Theme) =>
  `${m.kind}:${m.kind === 'rule' ? m.source : ''}:${theme}`;

/** A set of lines, chain i over starts[i]..starts[i + 1], and how each looks. */
interface Strokes {
  starts: Uint32Array;
  positions: Float64Array;
  /** Numbers a point: 2 on a flat map's ground, else 3. */
  size: 2 | 3;
  lookOf(i: number): Look;
  /** Where the look names no width. */
  widthOf(i: number): number;
  dashM: number;
  gapM: number;
}

const rimStrokes = (lids: HeightLids, mode: LimitsMode): Strokes => ({
  starts: lids.rims.starts,
  positions: lids.rims.positions,
  size: 3,
  lookOf: (k) => rimLook(lids.rims.kind[k], lids.pieces.source[lids.rims.piece[k]], mode),
  widthOf: () => RIM_WIDTH_PX,
  dashM: RIM_DASH_M,
  gapM: RIM_GAP_M
});

function contourStrokes({ chains: c }: HeightCity, mode: LimitsMode): Strokes {
  return {
    starts: c.starts,
    positions: c.positions,
    size: 2,
    lookOf: (k) => chainLook(c.kind[k], c.srcA[k], c.srcB[k], mode),
    widthOf: (k) => chainWidthPx(c.hi[k], c.lo[k]),
    dashM: CONTOUR_DASH_M,
    gapM: CONTOUR_GAP_M
  };
}

/** The same lines laid on the ground. */
const laid = (s: Strokes, paths: GroundPaths): Strokes => ({
  ...s,
  starts: paths.startIndices,
  positions: paths.attributes.getPath.value,
  size: 3
});

const pathOf = (s: Strokes, k: number) =>
  s.positions.subarray(s.size * s.starts[k], s.size * s.starts[k + 1]);

function dashesOf(s: Strokes, k: number): number[][][] {
  const path = pathOf(s, k);
  const pts: number[][] = [];
  for (let i = 0; i < path.length; i += s.size) pts.push([...path.subarray(i, i + s.size)]);
  return dashPath(pts, s.dashM, s.gapM, false);
}

const inkOf = (theme: Theme) => hexToRgba(TOKENS[theme]['limit-edge']);
const paintOf = (theme: Theme) => hexToRgba(TOKENS[theme]['painted-outline']);

/**
 * The lines shown, as they came. Paint-touching ones are dashed here on the main thread: styling,
 * accepted because it runs once per (lids | city, mode) via the memo, never per frame (R10).
 */
function lineSets(s: Strokes, theme: Theme): LineSets {
  const ink = inkOf(theme);
  const paint = paintOf(theme);
  const solid: Line[] = [];
  const dashed: Line[] = [];
  for (let k = 0; k + 1 < s.starts.length; k++) {
    const look = s.lookOf(k);
    if (!look.show) continue;
    const color = colorOf(look, ink, paint);
    const width = look.widthPx ?? s.widthOf(k);
    if (look.dashed) for (const path of dashesOf(s, k)) dashed.push({ path, color, width });
    else solid.push({ path: pathOf(s, k), color, width });
  }
  return { solid, dashed };
}

/** On the ground every line stays in the one set of paths: one that is hidden or dashed is clear. */
interface GroundStyle {
  key: string;
  color: Uint8Array;
  width: Float32Array;
}

function groundStyle(s: Strokes, theme: Theme, key: string): GroundStyle {
  const n = s.starts.length - 1;
  const [ink, paint] = [inkOf(theme), paintOf(theme)];
  const color = new Uint8Array(4 * n);
  const width = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const look = s.lookOf(k);
    if (look.show && !look.dashed) color.set(colorOf(look, ink, paint), 4 * k);
    width[k] = look.widthPx ?? s.widthOf(k);
  }
  return { key, color, width };
}

/** The ground's dashes: only paint is dashed, so a theme changes nothing here. */
interface Dash {
  path: number[][];
  width: number;
}

function groundDashes(s: Strokes): Dash[] {
  const out: Dash[] = [];
  for (let k = 0; k + 1 < s.starts.length; k++) {
    const look = s.lookOf(k);
    if (!look.show || !look.dashed) continue;
    const width = look.widthPx ?? s.widthOf(k);
    for (const path of dashesOf(s, k)) out.push({ path, width });
  }
  return out;
}

/** Glaze colours and wall alphas for `lids` in `mode`; `wallPiece` is each wall's higher side. */
function glassOf(lids: HeightLids, wallPiece: Uint32Array, mode: LimitsMode, theme: Theme): Glass {
  const { pieces } = lids;
  const token = hexToRgba(TOKENS[theme]['limit-glaze']);
  const glaze = Array.from(pieces.stories, (_, p): RGBA => [
    token[0],
    token[1],
    token[2],
    Math.round(token[3] * glazeAlpha(pieces.source[p], pieces.glaze[p], mode))
  ]);
  const alphas = new Float32Array(wallPiece.length);
  for (let i = 0; i < alphas.length; i++) alphas[i] = wallAlpha(pieces.source[wallPiece[i]], mode);
  return { glaze, wallAlpha: alphas };
}

/** The labels of `set` shown at integer zoom `z` (minZoom ≤ z). */
function labelsAt(set: LabelSet, z: number): Label[] {
  const out: Label[] = [];
  for (let i = 0; i < set.text.length; i++) {
    if (set.minZoom[i] > z) continue;
    const p = set.position;
    out.push({
      text: set.text[i],
      position: [p[3 * i], p[3 * i + 1], p[3 * i + 2]],
      minZoom: set.minZoom[i],
      owners:
        set.owners && set.ownerStarts
          ? set.owners.subarray(set.ownerStarts[i], set.ownerStarts[i + 1])
          : undefined
    });
  }
  return out;
}

const inFade = (z: number) => z >= LIDS_FADE[0] && z <= LIDS_FADE[1];

interface ViewLike {
  zoom: number;
  pitch?: number;
  bearing?: number;
  longitude?: number;
  latitude?: number;
  width?: number;
  height?: number;
  project?(xyz: number[]): number[];
}

/** A pitched view's label key moves every PAN_STEP_PX of pan at the integer zoom. */
export const PAN_STEP_PX = 512;
/** Below this pitch a pan is a pure translation of the labels: no pan step in the key. */
const FLAT_PITCH = 1;

/**
 * The labels of `all` (in placement order) kept on `viewport`: any whose box would overlap an
 * earlier one is dropped. Positions are scaled about the view centre to the integer zoom, where
 * labels sit closest together, so zooming in inside the step only spreads them. Pitched, only the
 * labels within reach of the view across one pan step are considered (the rest cannot show
 * before the key changes): the step is PAN_STEP_PX at the integer zoom, so 2^(zoom − z) times
 * that on screen, magnified up to 1 / cos(pitch) toward the near edge. Flat, all of them (a pan
 * moves them all alike).
 */
function declutterOn(all: Label[], viewport: ViewLike): Label[] {
  const project = viewport.project?.bind(viewport);
  if (!project) return all;
  const [w, h] = [viewport.width ?? 0, viewport.height ?? 0];
  const [cx, cy] = [w / 2, h / 2];
  const z = Math.floor(viewport.zoom);
  const k = 2 ** (z - viewport.zoom) / DECLUTTER_SLACK;
  const pitch = viewport.pitch ?? 0;
  const m =
    pitch < FLAT_PITCH
      ? Infinity
      : (PAN_STEP_PX * 2 ** (viewport.zoom - z)) / Math.cos((Math.min(pitch, 80) * Math.PI) / 180) +
        128;
  const near: { l: Label; x: number; y: number }[] = [];
  for (const l of all) {
    const [x, y] = project(l.position);
    if (x < -m || x > w + m || y < -m || y > h + m) continue;
    near.push({ l, x: cx + (x - cx) * k, y: cy + (y - cy) * k });
  }
  return declutter(
    near,
    (n) => n.l.text,
    (n) => [n.x, n.y]
  ).map((n) => n.l);
}

const sameItems = <T>(a: readonly T[], b: readonly T[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

interface LabelsProps {
  set: LabelSet;
  /** In rule mode, labels of other sources dim with their lids and contours. */
  mode?: LimitsMode;
  ink: RGBA;
  halo: RGBA;
}

/**
 * One label set (lid or contour labels) as a TextLayer, decluttered on the view. Its own
 * shouldUpdateState watches its labelKey, so a pan, pitch or bearing step reruns this layer only.
 */
export class LimitLabelsLayer extends CompositeLayer<LabelsProps & LayerProps> {
  static layerName = 'LimitLabelsLayer';
  /** Collision passes run, all instances (tests: an opacity-only update must not add one). */
  static collisions = 0;

  declare state: {
    key?: string;
    /** The set's labels at an integer zoom, in placement order. */
    all?: Memo<Label[]>;
    /**
     * The labels drawn, per (set, key): an opacity change (the fade) reuses them as they are, and
     * a new key whose kept set is unchanged keeps the same array, so the TextLayer keeps its data.
     */
    shown?: Memo<Label[]>;
    /** `shown` split into full and dimmed labels, once per (shown, mode). */
    split?: Memo<{ full: Label[]; dim: Label[] }>;
  };

  /**
   * When the collision must run again: the integer zoom, 5° of pitch, 10° of bearing and, pitched,
   * a pan of PAN_STEP_PX at the integer zoom (each axis at its own scale).
   */
  static labelKey(v: ViewLike): string {
    const z = Math.floor(v.zoom);
    const pitch = v.pitch ?? 0;
    const parts: (number | string)[] = [
      z,
      Math.round(pitch / 5),
      Math.round(((((v.bearing ?? 0) % 360) + 360) % 360) / 10) % 36
    ];
    if (pitch >= FLAT_PITCH) {
      const m = PAN_STEP_PX * metersPerPixel(z);
      parts.push(
        Math.round(((v.longitude ?? 0) * M_PER_DEG_LNG) / m),
        Math.round(((v.latitude ?? 0) * M_PER_DEG_LAT) / m)
      );
    } else parts.push('flat');
    return parts.join(':');
  }

  shouldUpdateState({ changeFlags, context }: UpdateParameters<this>): boolean {
    if (changeFlags.propsOrDataChanged || changeFlags.updateTriggersChanged) return true;
    if (!changeFlags.viewportChanged) return false;
    return this.state.key !== LimitLabelsLayer.labelKey(context.viewport);
  }

  renderLayers(): Layer[] {
    const { set, ink, halo, mode = { kind: 'plain' } } = this.props;
    const viewport = this.context.viewport;
    const key = (this.state.key = LimitLabelsLayer.labelKey(viewport));
    const z = Math.floor(viewport.zoom);
    const before = this.state.shown;
    const shown = (this.state.shown = memo(before, set, key, () => {
      const all = (this.state.all = memo(this.state.all, set, String(z), () =>
        labelsAt(set, z).sort((a, b) => a.minZoom - b.minZoom)
      )).value;
      LimitLabelsLayer.collisions++;
      const next = declutterOn(all, viewport);
      return before && sameItems(before.value, next) ? before.value : next;
    })).value;
    const modeK = mode.kind === 'rule' ? `rule:${mode.source}` : mode.kind;
    const { full, dim } = (this.state.split = memo(this.state.split, shown, modeK, () => {
      const f: Label[] = [];
      const d: Label[] = [];
      for (const l of shown) (labelDim(l.owners, mode) ? d : f).push(l);
      // no dimmed label: keep `shown` itself, so the TextLayer's data stays the same
      return { full: d.length === 0 ? shown : f, dim: d };
    })).value;
    const text = (id: string, data: Label[], c: RGBA, h: RGBA) =>
      new TextLayer<Label>(
        this.getSubLayerProps({
          id,
          data,
          getText: (d: Label) => d.text,
          getPosition: (d: Label) => d.position,
          getColor: c,
          getSize: LABEL_SIZE_PX,
          sizeUnits: 'pixels',
          fontFamily: LABEL_FONT_FAMILY,
          fontWeight: LABEL_FONT_WEIGHT,
          outlineWidth: LABEL_OUTLINE_WIDTH,
          outlineColor: h,
          fontSettings: LABEL_FONT_SETTINGS,
          characterSet: LABEL_CHARS,
          parameters: { depthCompare: 'always', depthWriteEnabled: false }
        })
      ) as unknown as Layer;
    const out = [text('text', full, ink, halo)];
    if (dim.length)
      out.push(
        text(
          'text-dim',
          dim,
          [ink[0], ink[1], ink[2], Math.round(ink[3] * DIM_ALPHA)],
          [halo[0], halo[1], halo[2], Math.round(halo[3] * DIM_ALPHA)]
        )
      );
    return out;
  }
}

/** Never written to depth, so the overlays drawn after are never cut by a lid. */
const NO_DEPTH_WRITE = { depthWriteEnabled: false } as const;

/** What one line set's sublayers were last made of. */
interface LineMemos {
  flat?: Memo<LineSets>;
  style?: Memo<GroundStyle>;
  dashes?: Memo<Dash[]>;
}

export class HeightLimitsLayer extends CompositeLayer<Props> {
  static layerName = 'HeightLimitsLayer';

  /** Drapes begun, all instances (tests: a pan, a theme or a mode must not add one). */
  static drapes = 0;

  declare state: {
    /** The zoom the sublayers were last rendered at. */
    zoom?: number;
    lids: Draping<HeightLids, GroundLids>;
    city: Draping<HeightCity, GroundContours>;
    hug?: GroundHugExtension;
    unsubscribe?: () => void;
    glass?: Memo<Glass>;
    rims?: LineMemos;
    contours?: LineMemos;
    /** Ink and halo per theme, kept so the label layers' props stay equal across renders. */
    colors?: Memo<{ ink: RGBA; halo: RGBA }>;
  };

  initializeState() {
    // deck hands this state to each new instance: only the one drawn now may be woken
    const wake = () => this.getCurrentLayer()?.setNeedsUpdate();
    this.state = {
      lids: new Draping((lids, grid) => {
        HeightLimitsLayer.drapes++;
        return finished(createLidDrape(lids, grid), ({ sheets, rims, ...rest }) => ({
          glaze: glazeOf(sheets),
          piece: Uint32Array.from(sheets, (s) => s.piece),
          rims: groundPaths(rims.starts, rims.positions),
          ...rest
        }));
      }, wake),
      city: new Draping((city, grid) => {
        HeightLimitsLayer.drapes++;
        return finished(createContourDrape(city, grid), ({ starts, positions, labels }) => ({
          chains: groundPaths(starts, positions),
          labels
        }));
      }, wake)
    };
  }

  finalizeState() {
    this.state.unsubscribe?.();
    this.state.lids.stop();
    this.state.city.stop();
  }

  shouldUpdateState({ changeFlags, context }: UpdateParameters<this>): boolean {
    if (changeFlags.propsOrDataChanged || changeFlags.updateTriggersChanged) return true;
    if (!changeFlags.viewportChanged) return false;
    const z = context.viewport.zoom;
    const was = this.state.zoom;
    if (was === undefined) return true;
    // a pan at a fixed zoom never re-renders, not even inside the fade
    return Math.floor(z) !== Math.floor(was) || (z !== was && (inFade(z) || inFade(was)));
  }

  updateState({ props, oldProps }: UpdateParameters<this>) {
    const { ground, lids, city } = props;
    if (ground !== oldProps.ground) {
      this.state.unsubscribe?.();
      this.state.unsubscribe = ground?.subscribe(() => this.getCurrentLayer()?.setNeedsUpdate());
      this.state.hug = ground ? new GroundHugExtension({ view: ground.view }) : undefined;
    }
    this.state.lids.want(lids, ground);
    this.state.city.want(city, ground);
  }

  renderLayers(): Layer[] {
    const { mode: view, theme } = this.props;
    const zoom = this.context.viewport.zoom;
    this.state.zoom = zoom;
    const lidsOp = lidsOpacity(zoom);
    const t = TOKENS[theme];
    const { ink, halo } = (this.state.colors = memo(this.state.colors, t, theme, () => ({
      ink: hexToRgba(t['limit-ink']),
      halo: hexToRgba(t['limit-halo'])
    }))).value;
    const out: Layer[] = [];

    const shownLids = this.state.lids.shown;
    if (shownLids) {
      const { src: lids, value: laidLids } = shownLids;
      // lids and city may come from different limit revisions: each maps the rule id itself (R5)
      const mode = resolveMode(view, lids.sourceIds);
      const key = modeKey(mode, theme);
      const walls = laidLids?.walls ?? lids.walls;
      const { glaze, wallAlpha: alpha } = (this.state.glass = memo(
        this.state.glass,
        walls,
        key,
        () => glassOf(lids, walls.piece, mode, theme)
      )).value;
      const { labels, paintLabels } = laidLids ?? lids;
      const labelSet = mode.kind === 'paint' ? paintLabels : labels;
      out.push(
        new SolidPolygonLayer(
          this.getSubLayerProps({
            id: 'glaze',
            ...(laidLids ? groundGlaze(laidLids, glaze) : flatGlaze(lids, glaze)),
            updateTriggers: { getFillColor: key },
            extruded: false,
            opacity: lidsOp,
            visible: lidsOp > 0,
            parameters: NO_DEPTH_WRITE
          })
        ),
        new LidWallLayer(
          this.getSubLayerProps({
            id: 'walls',
            data: walls,
            color: hexToRgba(t['limit-wall']),
            alpha,
            opacity: lidsOp,
            visible: lidsOp > 0
          })
        )
      );
      const strokes = rimStrokes(lids, mode);
      out.push(
        ...(laidLids
          ? this.groundLines('rims', strokes, laidLids.rims, mode, lidsOp)
          : this.flatLines('rims', strokes, lids, mode, lidsOp))
      );
      if (labelSet.text.length)
        out.push(this.labelLayer('lid-labels', labelSet, mode, lidsOp, ink, halo));
    }

    const contourOp = 1 - lidsOp;
    const shownCity = this.state.city.shown;
    if (shownCity) {
      const { src: city, value: laidCity } = shownCity;
      const mode = resolveMode(view, city.sourceIds);
      const strokes = contourStrokes(city, mode);
      out.push(
        ...(laidCity
          ? this.groundLines('contours', strokes, laidCity.chains, mode, contourOp)
          : this.flatLines('contours', strokes, city, mode, contourOp))
      );
      const { labels } = laidCity ?? city;
      if (labels.text.length)
        out.push(this.labelLayer('contour-labels', labels, mode, contourOp, ink, halo));
    }
    return out;
  }

  /** `-<id>` (solid) and `-<id>-dashed`, each only when it has lines. */
  private flatLines(
    id: 'rims' | 'contours',
    strokes: Strokes,
    src: object,
    mode: LimitsMode,
    opacity: number
  ): Layer[] {
    const { theme } = this.props;
    const memos = (this.state[id] ??= {});
    const sets = (memos.flat = memo(memos.flat, src, modeKey(mode, theme), () =>
      lineSets(strokes, theme)
    )).value;
    const out: Layer[] = [];
    for (const [suffix, data] of [
      ['', sets.solid],
      ['-dashed', sets.dashed]
    ] as const) {
      if (data.length === 0) continue;
      out.push(
        new PathLayer<Line>(
          this.getSubLayerProps({
            id: id + suffix,
            data,
            getPath: (d: Line) => d.path,
            positionFormat: id === 'rims' ? 'XYZ' : 'XY',
            getColor: (d: Line) => d.color,
            getWidth: (d: Line) => d.width,
            widthUnits: 'pixels',
            opacity,
            visible: opacity > 0,
            parameters: NO_DEPTH_WRITE
          })
        )
      );
    }
    return out;
  }

  /** `flatLines` on a lifted map: rims in the air, contours lying on the ground. */
  private groundLines(
    id: 'rims' | 'contours',
    given: Strokes,
    paths: GroundPaths,
    mode: LimitsMode,
    opacity: number
  ): Layer[] {
    const { theme } = this.props;
    const memos = (this.state[id] ??= {});
    const strokes = laid(given, paths);
    const key = modeKey(mode, theme);
    const { color, width } = (memos.style = memo(memos.style, paths, key, () =>
      groundStyle(strokes, theme, key)
    )).value;
    const dashes = (memos.dashes = memo(memos.dashes, paths, mode.kind, () =>
      groundDashes(strokes)
    )).value;
    const shared = {
      widthUnits: 'pixels',
      positionFormat: 'XYZ',
      opacity,
      visible: opacity > 0,
      parameters: NO_DEPTH_WRITE,
      ...(id === 'contours'
        ? { extensions: [this.state.hug], jointRounded: true, billboard: true }
        : {})
    };
    const rgba: RGBA = [0, 0, 0, 0];
    const out: Layer[] = [
      new PathLayer(
        this.getSubLayerProps({
          ...shared,
          id,
          data: paths,
          _pathType: 'open',
          getColor: (_: unknown, { index }: AccessorContext<unknown>) => {
            for (let c = 0; c < 4; c++) rgba[c] = color[4 * index + c];
            return rgba;
          },
          getWidth: (_: unknown, { index }: AccessorContext<unknown>) => width[index],
          updateTriggers: { getColor: key, getWidth: key }
        })
      )
    ];
    if (dashes.length)
      out.push(
        new PathLayer<Dash>(
          this.getSubLayerProps({
            ...shared,
            id: `${id}-dashed`,
            data: dashes,
            getPath: (d: Dash) => d.path,
            getColor: paintOf(theme),
            getWidth: (d: Dash) => d.width
          })
        )
      );
    return out;
  }

  private labelLayer(
    id: string,
    set: LabelSet,
    mode: LimitsMode,
    opacity: number,
    ink: RGBA,
    halo: RGBA
  ): Layer {
    return new LimitLabelsLayer(
      this.getSubLayerProps({ id, set, mode, ink, halo, opacity, visible: opacity > 0 })
    ) as unknown as Layer;
  }
}

type Face = HeightLids['faces'][number];

const flatGlaze = (lids: HeightLids, color: RGBA[]) => ({
  data: lids.faces,
  getPolygon: (f: Face) => {
    const z = storiesToM(lids.pieces.stories[f.piece]);
    return f.rings.map((r) => {
      const ring: number[][] = [];
      for (let i = 0; i < r.length; i += 2) ring.push([r[i], r[i + 1], z]);
      return ring;
    });
  },
  getFillColor: (f: Face) => color[f.piece]
});

/** The sheets as they are, with their own triangles: deck cuts nothing. */
const groundGlaze = ({ glaze, piece }: GroundLids, color: RGBA[]) => ({
  data: glaze,
  _normalize: false,
  getFillColor: (_: unknown, { index }: AccessorContext<unknown>) => color[piece[index]]
});

/** The limits layer for `p`, with id LIMITS_LAYER_ID. */
export function heightLimitsLayer(p: HeightLimitsProps): HeightLimitsLayer {
  return new HeightLimitsLayer({ id: LIMITS_LAYER_ID, ...p });
}
