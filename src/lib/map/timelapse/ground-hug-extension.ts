// GroundHugExtension: draws a deck layer that lies on the ground nearer in depth, by the share of
// its eye distance the map's ground view names (ground/depth.ts), so MapLibre's coarser terrain
// mesh does not cut through it. What stands in front still hides it. `draw` reads the shared
// view, which the mesh layer writes before anything draws in the frame, so no prop changes.
import { LayerExtension, type Layer } from '@deck.gl/core';
import type { ShaderModule } from '@luma.gl/shadertools';
import type { GroundView } from '../ground/map-ground';

type GroundHugModuleProps = { share: number };

const uniformBlock = /* glsl */ `\
layout(std140) uniform groundHugUniforms {
  float share;
} groundHug;
`;

const groundHugModule = {
  name: 'groundHug',
  vs: uniformBlock,
  uniformTypes: { share: 'f32' }
} as const satisfies ShaderModule<GroundHugModuleProps>;

// Port of depthNudge: clip z is A * w + B for every point, and A comes of the matrix's linear
// part alone, which deck's offset modes leave as it is, so B is what is left of the vertex's own z.
// A vertex another extension hid is all 0, and so is what is added to it.
const vsMainEnd = /* glsl */ `
  mat4 gh_m = project.viewProjectionMatrix;
  vec3 gh_z = vec3(gh_m[0].z, gh_m[1].z, gh_m[2].z);
  vec3 gh_w = vec3(gh_m[0].w, gh_m[1].w, gh_m[2].w);
  float gh_b = gl_Position.z - dot(gh_z, gh_w) / dot(gh_w, gh_w) * gl_Position.w;
  gl_Position.z += gh_b * groundHug.share / (1.0 - groundHug.share);
`;

const INJECT = { 'vs:#main-end': vsMainEnd };

/** Draws a deck layer's vertices view.nearerShare nearer in depth. No effect at 0. */
export class GroundHugExtension extends LayerExtension<{ view: GroundView }> {
  static extensionName = 'GroundHugExtension';

  constructor(opts: { view: GroundView }) {
    super(opts);
  }

  getShaders(this: Layer, _extension: this) {
    return { modules: [groundHugModule], inject: INJECT };
  }

  // One props object per layer, kept in its state and mutated in place: no allocation per draw.
  draw(this: Layer, _params: unknown, extension: this) {
    const state = this.state as { groundHugProps?: { groundHug: GroundHugModuleProps } };
    const props = (state.groundHugProps ??= { groundHug: { share: 0 } });
    props.groundHug.share = extension.opts.view.nearerShare;
    this.setShaderModuleProps(props);
  }
}
