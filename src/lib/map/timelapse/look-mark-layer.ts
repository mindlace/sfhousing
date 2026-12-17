// LookMarkLayer (docs/dev/map-interfaces.md "Lot looks"): one instanced screen-space quad per lot
// look mark, the shape chosen per look in the fragment shader, as HaloLayer draws its diamond.
// Each mark keeps its look's shape: a hollow square for before (picked whole), a yellow and black
// striped diamond for the tape, a sand disc with darker dots for a cleared lot, a filled grey
// square with its edge for a slab or stalled floors (the unbuilt outline has no mark: the stalled
// mark stands for the site), and an upward triangle with a land halo for a building rising on a
// shared lot (SHARED_BUILDING_MARK). Shape alone tells them apart, in either theme. The same layer draws a
// homes tag's stem (TAG_STEM): a short line up from the tag's point to its pill. Days and the zoom
// gate come from the WindowExtension the composite gives it.
import {
  Layer,
  picking,
  project32,
  type DefaultProps,
  type LayerProps,
  type UpdateParameters
} from '@deck.gl/core';
import { Geometry, Model } from '@luma.gl/engine';
import type { ShaderModule } from '@luma.gl/shadertools';
import { LOOK_MARK_PX, TAG_STEM_PX } from './constants';
import { TAG_STEM } from './lot-looks';
import { TOKENS, hexToRgba, type TokenName } from '../palette';
import { SHARED_BUILDING_MARK, type Theme } from '../types';

type Rgb = [number, number, number];

/** Uniforms of the `lookMark` module, 0–1 sRGB. */
export type LookMarkModuleProps = {
  land: Rgb;
  before: Rgb;
  tape: Rgb;
  tapeDark: Rgb;
  /** The tape diamond's edge: the dark tape on light land, the yellow on dark land. */
  tapeEdge: Rgb;
  sand: Rgb;
  sandDot: Rgb;
  stalled: Rgb;
  stalledEdge: Rgb;
  /** A homes tag's stem: the pill's colour. */
  tag: Rgb;
  /** A building on a shared lot. */
  shared: Rgb;
};

const glslFloat = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

const NAMES = [
  'land',
  'before',
  'tape',
  'tapeDark',
  'tapeEdge',
  'sand',
  'sandDot',
  'stalled',
  'stalledEdge',
  'tag',
  'shared'
] as const;

// std140; field order matches `uniformTypes`.
const uniformBlock = /* glsl */ `\
layout(std140) uniform lookMarkUniforms {
${NAMES.map((n) => `  vec3 ${n};`).join('\n')}
} lookMark;
`;

const lookMarkModule = {
  name: 'lookMark',
  vs: uniformBlock,
  fs: uniformBlock,
  uniformTypes: Object.fromEntries(NAMES.map((n) => [n, 'vec3<f32>'])) as Record<
    (typeof NAMES)[number],
    'vec3<f32>'
  >
} as const satisfies ShaderModule<LookMarkModuleProps>;

/**
 * The shared lot's building mark: an upward triangle, px about the anchor (y up), its apex at
 * `top`, its base at `bottom`, its half-width growing by `slope` a px down from the apex.
 */
const TRIANGLE = {
  top: LOOK_MARK_PX / 2 + 1,
  bottom: -(LOOK_MARK_PX / 2 - 1),
  slope: (LOOK_MARK_PX / 2 + 1) / LOOK_MARK_PX
};

/** Half the quad, px: room for the diamond's tips. */
const HALF_PX = LOOK_MARK_PX / 2 + 3;

const vs = /* glsl */ `\
#version 300 es
#define SHADER_NAME look-mark-layer-vertex-shader

in vec2 positions; // quad corner: -1 → 1 on each axis
in vec3 instanceAnchor;
in vec3 instanceAnchor64Low;
in float instanceMarkOf;

out vec2 vPx;
flat out float vKind;

const float LM_HALF_PX = ${glslFloat(HALF_PX)};

void main(void) {
  geometry.pickingColor = picking_getPickingColorFromInstanceID();
  vec4 anchorCommon;
  vec4 anchor = project_position_to_clipspace(
    instanceAnchor, instanceAnchor64Low, vec3(0.0), anchorCommon
  );
  geometry.position = anchorCommon;
  vec2 offsetPx = positions * LM_HALF_PX;
  gl_Position = anchor;
  // Exact at the focal plane's w; rescaled to the anchor's w, so the mark keeps its px size.
  gl_Position.xy += project_pixel_size_to_clipspace(offsetPx) * (anchor.w / project.focalDistance);
  vPx = offsetPx;
  vKind = instanceMarkOf;
  vec4 lm_colour = vec4(0.0);
  DECKGL_FILTER_COLOR(lm_colour, geometry);
}
`;

// Shapes in px about the anchor (y up). A mark for kinds 0 to 4, a building on a shared lot and a
// tag's stem; anything else draws nothing.
// `markShape` below is the CPU reference: keep the two in step.
const fs = /* glsl */ `\
#version 300 es
#define SHADER_NAME look-mark-layer-fragment-shader

precision highp float;

in vec2 vPx;
flat in float vKind;

out vec4 fragColor;

const float LM_R = ${glslFloat(LOOK_MARK_PX / 2)};
const float LM_STEM_PX = ${glslFloat(TAG_STEM_PX)};
const float LM_TAG_STEM = ${glslFloat(TAG_STEM)};
const float LM_SHARED = ${glslFloat(SHARED_BUILDING_MARK)};
const float LM_TRI_TOP = ${glslFloat(TRIANGLE.top)};
const float LM_TRI_BOTTOM = ${glslFloat(TRIANGLE.bottom)};
const float LM_TRI_SLOPE = ${glslFloat(TRIANGLE.slope)};

vec3 lm_shape(vec2 p, float kind, out bool drawn) {
  drawn = true;
  float sq = max(abs(p.x), abs(p.y));
  if (kind < 0.5) {
    // Before: a hollow square, 2.5 px of ink, a 1 px land halo out; picked on the whole square.
    if (sq > LM_R + 1.0) { drawn = false; return vec3(0.0); }
    if (sq < LM_R - 2.5) {
      drawn = bool(picking.isActive);
      return lookMark.land;
    }
    if (sq > LM_R) return lookMark.land;
    return lookMark.before;
  }
  if (abs(kind - LM_SHARED) < 0.5) {
    // A building on a shared lot: an upward triangle, a 1 px land halo out; picked whole.
    float side = (LM_TRI_SLOPE * (LM_TRI_TOP - p.y) - abs(p.x))
      / sqrt(1.0 + LM_TRI_SLOPE * LM_TRI_SLOPE);
    float d = min(p.y - LM_TRI_BOTTOM, side);
    if (d < -1.0) { drawn = false; return vec3(0.0); }
    return d < 0.0 ? lookMark.land : lookMark.shared;
  }
  if (abs(kind - LM_TAG_STEM) < 0.5) {
    // A homes tag's stem: 1.5 px wide, from the tag's point up to its pill.
    if (abs(p.x) > 0.75 || p.y < 0.0 || p.y > LM_STEM_PX) { drawn = false; return vec3(0.0); }
    return lookMark.tag;
  }
  if (kind < 1.5) {
    // Demolition: a diamond striped yellow and dark across, with an edge that reads on land.
    float d = abs(p.x) + abs(p.y);
    float tip = LM_R + 2.5;
    if (d > tip) { drawn = false; return vec3(0.0); }
    if (d > tip - 2.0) return lookMark.tapeEdge;
    return mod(floor((p.x + p.y) / 2.5), 2.0) < 0.5 ? lookMark.tape : lookMark.tapeDark;
  }
  if (kind < 2.5) {
    // Cleared: a sand disc with its rim and two darker dots.
    float r = length(p);
    if (r > LM_R) { drawn = false; return vec3(0.0); }
    if (r > LM_R - 1.5) return lookMark.sandDot;
    if (length(p - vec2(-1.8, 1.6)) < 1.3 || length(p - vec2(1.9, -1.4)) < 1.3) {
      return lookMark.sandDot;
    }
    return lookMark.sand;
  }
  if (kind < 4.5) {
    // Slab and stalled floors: a filled grey square with its edge.
    float half_ = LM_R - 0.5;
    if (sq > half_) { drawn = false; return vec3(0.0); }
    return sq > half_ - 1.5 ? lookMark.stalledEdge : lookMark.stalled;
  }
  drawn = false;
  return vec3(0.0);
}

void main(void) {
  bool drawn;
  vec3 c = lm_shape(vPx, vKind, drawn);
  if (!drawn) discard;
  fragColor = vec4(c, layer.opacity);
  geometry.uv = vPx;
  DECKGL_FILTER_COLOR(fragColor, geometry);
}
`;

/** A mark's colour slot: a key of the `lookMark` uniforms. */
export type MarkColour = keyof LookMarkModuleProps;

/**
 * CPU reference of the fragment shader's shapes: the colour slot at offset (`x`, `y`) px from the
 * mark's anchor (y up) for a mark standing for `kind` (or a tag's stem, TAG_STEM), or null where
 * nothing is drawn.
 */
export function markShape(kind: number, x: number, y: number): MarkColour | null {
  const r = LOOK_MARK_PX / 2;
  const sq = Math.max(Math.abs(x), Math.abs(y));
  if (kind === 0) {
    // The hollow middle is drawn in the picking pass only.
    if (sq > r + 1 || sq < r - 2.5) return null;
    if (sq > r) return 'land';
    return 'before';
  }
  if (kind === SHARED_BUILDING_MARK) {
    const { top, bottom, slope } = TRIANGLE;
    const side = (slope * (top - y) - Math.abs(x)) / Math.sqrt(1 + slope * slope);
    const d = Math.min(y - bottom, side);
    if (d < -1) return null;
    return d < 0 ? 'land' : 'shared';
  }
  if (kind === TAG_STEM) {
    if (Math.abs(x) > 0.75 || y < 0 || y > TAG_STEM_PX) return null;
    return 'tag';
  }
  if (kind === 1) {
    const d = Math.abs(x) + Math.abs(y);
    const tip = r + 2.5;
    if (d > tip) return null;
    if (d > tip - 2) return 'tapeEdge';
    const band = Math.floor((x + y) / 2.5);
    return band - 2 * Math.floor(band / 2) < 0.5 ? 'tape' : 'tapeDark';
  }
  if (kind === 2) {
    const d = Math.hypot(x, y);
    if (d > r) return null;
    if (d > r - 1.5) return 'sandDot';
    if (Math.hypot(x + 1.8, y - 1.6) < 1.3 || Math.hypot(x - 1.9, y + 1.4) < 1.3) return 'sandDot';
    return 'sand';
  }
  if (kind === 3 || kind === 4) {
    const half = r - 0.5;
    if (sq > half) return null;
    return sq > half - 1.5 ? 'stalledEdge' : 'stalled';
  }
  return null;
}

const rgb01 = (theme: Theme, name: TokenName): Rgb =>
  hexToRgba(TOKENS[theme][name])
    .slice(0, 3)
    .map((v) => v / 255) as Rgb;

/** Per-theme colour uniforms, built once at module load. */
export const LOOK_MARK_COLOURS: Record<Theme, LookMarkModuleProps> = {
  light: colours('light'),
  dark: colours('dark')
};
function colours(theme: Theme): LookMarkModuleProps {
  return {
    land: rgb01(theme, 'land'),
    before: rgb01(theme, 'look-before'),
    tape: rgb01(theme, 'look-tape'),
    tapeDark: rgb01(theme, 'look-tape-dark'),
    tapeEdge: rgb01(theme, theme === 'light' ? 'look-tape-dark' : 'look-tape'),
    sand: rgb01(theme, 'look-sand'),
    sandDot: rgb01(theme, 'look-sand-dot'),
    stalled: rgb01(theme, 'look-stalled'),
    stalledEdge: rgb01(theme, 'look-stalled-edge'),
    tag: rgb01(theme, 'look-tag'),
    shared: rgb01(theme, 'look-shared')
  };
}

type _LookMarkLayerProps = {
  /**
   * Binary: `length`, `attributes.getPosition` (lng, lat, z, size 3) and `attributes.getMarkOf`
   * (the look each mark stands for, size 1).
   */
  data: { length: number; attributes: object };
  theme: Theme;
};

export type LookMarkLayerProps = _LookMarkLayerProps & LayerProps;

const defaultProps = {
  getPosition: { type: 'accessor', value: [0, 0, 0] },
  getMarkOf: { type: 'accessor', value: 0 },
  theme: 'light'
} as unknown as DefaultProps<LookMarkLayerProps>;

export class LookMarkLayer extends Layer<_LookMarkLayerProps> {
  static layerName = 'LookMarkLayer';
  static defaultProps = defaultProps;

  declare state: { model?: Model; uniforms?: { lookMark: LookMarkModuleProps } };

  getShaders() {
    return super.getShaders({ vs, fs, modules: [project32, picking, lookMarkModule] });
  }

  initializeState() {
    this.getAttributeManager()!.addInstanced({
      instanceAnchor: {
        size: 3,
        type: 'float64',
        fp64: this.use64bitPositions(),
        accessor: 'getPosition'
      },
      instanceMarkOf: { size: 1, accessor: 'getMarkOf' }
    });
  }

  updateState(params: UpdateParameters<this>) {
    super.updateState(params);
    if (params.changeFlags.extensionsChanged) {
      this.state.model?.destroy();
      this.state.model = this._getModel();
      this.getAttributeManager()!.invalidateAll();
    }
  }

  draw() {
    const { model } = this.state;
    if (!model) return;
    const u = (this.state.uniforms ??= { lookMark: { ...LOOK_MARK_COLOURS.light } });
    Object.assign(u.lookMark, LOOK_MARK_COLOURS[this.props.theme]);
    model.shaderInputs.setProps(u);
    model.draw(this.context.renderPass);
  }

  private _getModel(): Model {
    return new Model(this.context.device, {
      ...this.getShaders(),
      id: this.props.id,
      bufferLayout: this.getAttributeManager()!.getBufferLayouts(),
      geometry: new Geometry({
        topology: 'triangle-strip',
        attributes: {
          positions: { size: 2, value: new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]) }
        }
      }),
      isInstanced: true
    });
  }
}
