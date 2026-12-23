/**
 * The limits' lines, rims and contours alike: which are drawn in a mode, how, and as what deck
 * takes. Pure; HeightLimitsLayer makes the layers.
 */
import { OUTLINE_DASH_M, OUTLINE_GAP_M, dashPath } from '../dash';
import { TOKENS, hexToRgba, type RGBA } from '../palette';
import type { Theme } from '../types';
import { chainLook, chainWidthPx, rimLook, type LimitsMode, type Look } from './limits-style';
import type { HeightCity, HeightLids } from './types';

/** Rims dash as the eraser's painted-lot outline; contours with longer dashes, read from afar. */
const RIM_DASH_M = OUTLINE_DASH_M;
const RIM_GAP_M = OUTLINE_GAP_M;
const CONTOUR_DASH_M = 40;
const CONTOUR_GAP_M = 30;
const RIM_WIDTH_PX = 1;

export interface Line {
  path: Float64Array | number[][];
  color: RGBA;
  width: number;
}

export interface LineSets {
  solid: Line[];
  dashed: Line[];
}

/** Paths as deck takes them whole, with no pass over them on the page. */
export interface GroundPaths {
  length: number;
  startIndices: Uint32Array;
  attributes: { getPath: { value: Float64Array; size: 3 } };
}

export const groundPaths = (starts: Uint32Array, positions: Float64Array): GroundPaths => ({
  length: starts.length - 1,
  startIndices: starts,
  attributes: { getPath: { value: positions, size: 3 } }
});

const colorOf = (look: Look, ink: RGBA, paint: RGBA): RGBA => {
  const c = look.tone === 'paint' ? paint : ink;
  return [c[0], c[1], c[2], Math.round(c[3] * look.alpha)];
};

/** A set of lines, chain i over starts[i]..starts[i + 1], and how each looks. */
export interface Strokes {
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

export const rimStrokes = (lids: HeightLids, mode: LimitsMode): Strokes => ({
  starts: lids.rims.starts,
  positions: lids.rims.positions,
  size: 3,
  lookOf: (k) => rimLook(lids.rims.kind[k], lids.pieces.source[lids.rims.piece[k]], mode),
  widthOf: () => RIM_WIDTH_PX,
  dashM: RIM_DASH_M,
  gapM: RIM_GAP_M
});

export function contourStrokes({ chains: c }: HeightCity, mode: LimitsMode): Strokes {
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
export const laid = (s: Strokes, paths: GroundPaths): Strokes => ({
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
export const paintOf = (theme: Theme) => hexToRgba(TOKENS[theme]['painted-outline']);

/**
 * The lines shown, as they came. Paint-touching ones are dashed here on the main thread: styling,
 * accepted because it runs once per (lids | city, mode) via the memo, never per frame (R10).
 */
export function lineSets(s: Strokes, theme: Theme): LineSets {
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
export interface GroundStyle {
  key: string;
  color: Uint8Array;
  width: Float32Array;
}

export function groundStyle(s: Strokes, theme: Theme, key: string): GroundStyle {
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
export interface Dash {
  path: number[][];
  width: number;
}

export function groundDashes(s: Strokes): Dash[] {
  const out: Dash[] = [];
  for (let k = 0; k + 1 < s.starts.length; k++) {
    const look = s.lookOf(k);
    if (!look.show || !look.dashed) continue;
    const width = look.widthPx ?? s.widthOf(k);
    for (const path of dashesOf(s, k)) out.push({ path, width });
  }
  return out;
}
