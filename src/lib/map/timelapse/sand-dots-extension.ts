// SandDotsExtension (docs/dev/map-interfaces.md "Lot looks"): the cleared lot's dots as a pattern
// in the sand polygon's fragment shader, not as point instances. Each fragment's ground offset in
// metres from its record's anchor (common space, so street-zoom precise) picks the nearest dot of
// a grid SAND_DOT_STEP_M apart, rows staggered by half a step. A dot is SAND_DOT_M across and at
// least SAND_DOT_MIN_PX; its edge is smoothed over a pixel, and the dots fade into the sand as the
// grid closes below SAND_FADE_PX between dots, so they neither shimmer nor vanish suddenly.
import { LayerExtension, type Accessor, type Layer, type LayerContext } from '@deck.gl/core';
import type { ShaderModule } from '@luma.gl/shadertools';

/** The dots' grid step, metres. */
export const SAND_DOT_STEP_M = 2.2;
/** A dot's radius, metres, and at least this in px. */
export const SAND_DOT_M = 0.32;
export const SAND_DOT_MIN_PX = 0.6;
/** Px between dots over which they fade in: none at the first, all at the second. */
export const SAND_FADE_PX: readonly [number, number] = [2.5, 4];

export interface SandDotsExtensionProps<DataT = unknown> {
  /** Per record: the anchor (lng, lat) the dot grid is laid from. */
  getSandAnchor?: Accessor<DataT, number[]>;
  /** The dots' colour, 0–1 RGB. */
  sandDotColor?: [number, number, number];
}

const defaultProps = {
  getSandAnchor: { type: 'accessor', value: [0, 0] },
  sandDotColor: { type: 'array', value: [0, 0, 0], compare: true }
};

type SandDotsModuleProps = { dot: [number, number, number] };

const glslFloat = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

const uniformBlock = /* glsl */ `\
layout(std140) uniform sandDotsUniforms {
  vec3 dot;
} sandDots;
`;

const sandDotsModule = {
  name: 'sandDots',
  fs: uniformBlock,
  uniformTypes: { dot: 'vec3<f32>' }
} as const satisfies ShaderModule<SandDotsModuleProps>;

const INJECT = {
  'vs:#decl': /* glsl */ `
in vec2 sdAnchor;
in vec2 sdAnchor64Low;
out vec2 sd_m;
`,
  'vs:#main-end': /* glsl */ `
  vec4 sd_anchor = project_position(vec4(sdAnchor, 0.0, 1.0), vec3(sdAnchor64Low, 0.0));
  sd_m = (geometry.position.xy - sd_anchor.xy) / project.commonUnitsPerMeter.xy;
`,
  'fs:#decl': /* glsl */ `
in vec2 sd_m;
const float SD_STEP = ${glslFloat(SAND_DOT_STEP_M)};
const float SD_R = ${glslFloat(SAND_DOT_M)};
const float SD_MIN_PX = ${glslFloat(SAND_DOT_MIN_PX)};
const float SD_FADE_FROM = ${glslFloat(SAND_FADE_PX[0])};
const float SD_FADE_TO = ${glslFloat(SAND_FADE_PX[1])};
`,
  'fs:DECKGL_FILTER_COLOR': /* glsl */ `
  // Not in the picking pass, whichever order the hooks run in: the pick colour stays whole.
  if (!bool(picking.isActive)) {
  vec2 sd_w = fwidth(sd_m);
  float sd_px = max(max(sd_w.x, sd_w.y), 1e-6); // metres a pixel
  float sd_row = floor(sd_m.y / SD_STEP + 0.5);
  float sd_off = mod(sd_row, 2.0) * 0.5 * SD_STEP;
  vec2 sd_c = vec2(floor((sd_m.x - sd_off) / SD_STEP + 0.5) * SD_STEP + sd_off, sd_row * SD_STEP);
  float sd_d = length(sd_m - sd_c);
  float sd_r = max(SD_R, SD_MIN_PX * sd_px);
  float sd_cover = 1.0 - smoothstep(sd_r - 0.5 * sd_px, sd_r + 0.5 * sd_px, sd_d);
  float sd_fade = smoothstep(SD_FADE_FROM, SD_FADE_TO, SD_STEP / sd_px);
  color.rgb = mix(color.rgb, sandDots.dot, sd_cover * sd_fade);
  }
`
};

type SandLayer = Layer<Required<SandDotsExtensionProps>>;

export class SandDotsExtension extends LayerExtension {
  static defaultProps = defaultProps;
  static extensionName = 'SandDotsExtension';

  getShaders(this: SandLayer, _extension: this) {
    return { modules: [sandDotsModule], inject: INJECT };
  }

  initializeState(this: SandLayer, _context: LayerContext, _extension: this) {
    this.getAttributeManager()?.add({
      // Double precision, as positions are: the grid starts at the anchor to the centimetre.
      sdAnchor: {
        size: 2,
        type: 'float64',
        fp64: true,
        stepMode: 'dynamic',
        accessor: 'getSandAnchor'
      }
    });
  }

  draw(this: SandLayer, _params: unknown, _extension: this) {
    const state = this.state as { sandDotsProps?: { sandDots: SandDotsModuleProps } };
    const props = (state.sandDotsProps ??= { sandDots: { dot: [0, 0, 0] } });
    props.sandDots.dot = this.props.sandDotColor;
    this.setShaderModuleProps(props);
  }
}
