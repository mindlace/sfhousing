// WindowExtension (docs/dev/map-interfaces.md "Lot looks"): shows a lot look's vertices only on
// its days and at its zooms. Per record: `[from, to)` and a gate (a point, the ground's height
// there and a zoom range);
// uniform: the clock's day. The vertex shader ports `lookShown` and `lookZoomRange`'s test
// (look-state.ts) and reads the zoom at the gate point as the far bars read theirs
// (`barZoomAt`): the map's zoom less how much deeper than the view's centre the point sits.
// `draw` reads the shared clock, so `setTime` sets no prop, and `equals` (one level deep) keeps
// the same clock from re-initialising a layer.
import { LayerExtension, type Accessor, type Layer, type LayerContext } from '@deck.gl/core';
import type { ShaderModule } from '@luma.gl/shadertools';
import type { TimelineClock } from './types';

export interface WindowExtensionProps<DataT = unknown> {
  /** Per record: from, to (shown on [from, to)). */
  getLookWindow?: Accessor<DataT, number[]>;
  /** Per record: the gate's lng, lat, and the zooms [min, max) it shows at there. */
  getLookGate?: Accessor<DataT, number[]>;
  /** Per record: the ground's height at the gate point, metres. */
  getLookGround?: Accessor<DataT, number>;
}

const defaultProps = {
  // An all-zero window shows nothing: [0, 0) is empty.
  getLookWindow: { type: 'accessor', value: [0, 0] },
  getLookGate: { type: 'accessor', value: [0, 0, 0, 0] },
  getLookGround: { type: 'accessor', value: 0 }
};

type LotWindowModuleProps = { day: number };

const uniformBlock = /* glsl */ `\
layout(std140) uniform lotWindowUniforms {
  float day;
} lotWindow;
`;

const lotWindowModule = {
  name: 'lotWindow',
  vs: uniformBlock,
  uniformTypes: { day: 'f32' }
} as const satisfies ShaderModule<LotWindowModuleProps>;

const vsDecl = /* glsl */ `
in vec2 lwWindow; // from, to
in vec4 lwGate; // lng, lat, min zoom, max zoom
in float lwGroundM; // the ground at the gate

// Port of lookShown: from-inclusive, to-exclusive.
bool lw_lookShown(float from, float to, float t) {
  return from <= t && t < to;
}

// The zoom at a lng, lat, height: the map's zoom less how much deeper (clip w) than the view's centre
// it sits. Port of barZoomAt in far mode; behind the camera, below every range.
float lw_zoomAt(vec3 at) {
  vec4 clip = project_position_to_clipspace(at, vec3(0.0), vec3(0.0));
  return clip.w > 0.0 ? log2(project.scale) + log2(project.focalDistance / clip.w) : -1.0e10;
}
`;

const vsMainEnd = /* glsl */ `
  bool lw_shown = lw_lookShown(lwWindow.x, lwWindow.y, lotWindow.day);
  if (lw_shown) {
    float lw_zoom = lw_zoomAt(vec3(lwGate.xy, lwGroundM));
    lw_shown = lwGate.z <= lw_zoom && lw_zoom < lwGate.w;
  }
  // A hidden look produces no fragments, so it is neither drawn nor picked.
  if (!lw_shown) {
    gl_Position = vec4(0.0);
  }
`;

const INJECT = { 'vs:#decl': vsDecl, 'vs:#main-end': vsMainEnd };

type WindowLayer = Layer<Required<WindowExtensionProps>>;

export class WindowExtension extends LayerExtension<{ clock: TimelineClock }> {
  static defaultProps = defaultProps;
  static extensionName = 'WindowExtension';

  constructor(opts: { clock: TimelineClock }) {
    super(opts);
  }

  getShaders(this: WindowLayer, _extension: this) {
    return { modules: [lotWindowModule], inject: INJECT };
  }

  // Per-record accessors on `stepMode: 'dynamic'` attributes, expanded per vertex by path and
  // polygon layers and per instance by the scatterplot (as DataFilterExtension adds its own).
  initializeState(this: WindowLayer, _context: LayerContext, _extension: this) {
    this.getAttributeManager()?.add({
      lwWindow: { size: 2, type: 'float32', stepMode: 'dynamic', accessor: 'getLookWindow' },
      lwGate: { size: 4, type: 'float32', stepMode: 'dynamic', accessor: 'getLookGate' },
      lwGroundM: { size: 1, type: 'float32', stepMode: 'dynamic', accessor: 'getLookGround' }
    });
  }

  // One props object per layer, kept in its state and mutated in place: no allocation per draw.
  draw(this: WindowLayer, _params: unknown, extension: this) {
    const state = this.state as { lotWindowProps?: { lotWindow: LotWindowModuleProps } };
    const props = (state.lotWindowProps ??= { lotWindow: { day: 0 } });
    props.lotWindow.day = extension.opts.clock.day;
    this.setShaderModuleProps(props);
  }
}
