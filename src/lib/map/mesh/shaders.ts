// The mesh layer's one vertex and one fragment shader, compiled with the defines MODEL (a model's
// instances rather than a tile's mesh) and PICK (lot ids rather than colours) into four programs.
import { STATE_W } from './types';

/** Attribute locations, shared by every program so one VAO layout serves each draw. */
export const ATTR = {
  /** Tile: int16 x, y (tile extent units). Model: float x, y, z (model metres). */
  pos: 0,
  /** Tile: uint16 z in decimetres. */
  z: 1,
  /** Tile: uint16 part-local lot. */
  lot: 2,
  /** Tile: int8×3 normalized. Model: float×3, the model frame (y north). */
  normal: 3,
  /** Tile: uint8 normalized vertical gradient factor. */
  gradient: 4,
  /** Model instance: u, v (ref-tile units), cos, sin of the bearing. */
  instPlace: 5,
  /** Model instance: xy scale (ref-tile units per metre), z scale. */
  instScale: 6,
  /** Model instance: uint32 global lot index. */
  instLot: 7
} as const;

export const UNIFORMS = [
  'u_matrix',
  'u_xyScale',
  'u_state',
  'u_lotLookup',
  'u_lightDir',
  'u_lightIntensity',
  'u_existing',
  'u_replaced',
  'u_palette',
  'u_fog',
  'u_fade'
] as const;
export type UniformName = (typeof UNIFORMS)[number];

/**
 * MapLibre's fill-extrusion shading (fill_extrusion.vertex.glsl) of `color` on a face with outward
 * normal `n` and vertical gradient factor `gradient`; the host declares u_lightDir and
 * u_lightIntensity. Its bucket's wall normals are the edge's left perpendicular, which for the
 * archive's rings points into the solid: the outward normals here are flipped in x and y to match.
 * Shared by the tile, model and sim shaders.
 */
export const FILL_EXTRUSION_LIGHT_GLSL = `
vec3 fillExtrusionLit(vec3 color, vec3 n, float gradient) {
  float colorvalue = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color += 0.03;
  float directional = clamp(dot(vec3(-n.xy, n.z), u_lightDir), 0.0, 1.0);
  directional = mix(1.0 - u_lightIntensity, max(1.0 - colorvalue + u_lightIntensity, 1.0), directional);
  if (abs(n.z) < 0.01) {
    directional *= clamp(gradient, mix(0.7, 0.98, 1.0 - u_lightIntensity), 1.0);
  }
  return clamp(color * directional, 0.0, 1.0);
}`;

export const VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
#ifdef MODEL
layout(location = ${ATTR.pos}) in vec3 a_pos;
layout(location = ${ATTR.normal}) in vec3 a_normal;
layout(location = ${ATTR.instPlace}) in vec4 i_place;
layout(location = ${ATTR.instScale}) in vec2 i_scale;
layout(location = ${ATTR.instLot}) in uint i_lot;
#else
layout(location = ${ATTR.pos}) in vec2 a_pos;
layout(location = ${ATTR.z}) in float a_z;
layout(location = ${ATTR.lot}) in uint a_lot;
layout(location = ${ATTR.normal}) in vec3 a_normal;
layout(location = ${ATTR.gradient}) in float a_gradient;
uniform usampler2D u_lotLookup;
uniform float u_xyScale;   // MapLibre's 8192 over the tile's own extent
#endif
uniform mat4 u_matrix;
uniform usampler2D u_state;
uniform vec3 u_lightDir;
uniform float u_lightIntensity;
uniform vec3 u_existing;
uniform vec3 u_replaced;
uniform vec3 u_palette[8];
out vec3 v_color;
out float v_w;
flat out uint v_lot;

const int W = ${STATE_W};
const vec4 OUTSIDE = vec4(2.0, 2.0, 2.0, 1.0);
${FILL_EXTRUSION_LIGHT_GLSL}

void main() {
#ifdef MODEL
  uint lot = i_lot;
#else
  int local = int(a_lot);
  uint lot = texelFetch(u_lotLookup, ivec2(local % W, local / W), 0).r;
#endif
  v_lot = lot;
  int g = int(lot);
  uvec4 st = texelFetch(u_state, ivec2(g % W, g / W), 0);
#ifdef MODEL
  if (st.a == 1u) { gl_Position = OUTSIDE; return; }
  float c = i_place.z;
  float s = i_place.w;
  // Model frame (x east, y north) turned clockwise by the bearing, then y flipped into the tile
  // frame (y south): models.ts modelToRef.
  vec2 xy = vec2(a_pos.x * c + a_pos.y * s, a_pos.x * s - a_pos.y * c);
  vec3 n = vec3(a_normal.x * c + a_normal.y * s, a_normal.x * s - a_normal.y * c, a_normal.z);
  float z = a_pos.z * i_scale.y;
  float gradient = 1.0;
  vec2 tileXY = i_place.xy + xy * i_scale.x;
#else
  if (st.r == 2u) { gl_Position = OUTSIDE; return; }
#ifdef PICK
  // A cleared lot is drawn flat but never picks.
  if (st.r == 1u) { gl_Position = OUTSIDE; return; }
#endif
  vec3 n = a_normal;
  float z = st.r == 1u ? 0.0 : a_z * 0.1;
  float gradient = a_gradient;
  vec2 tileXY = a_pos * u_xyScale;
#endif
  if (st.g < 255u) z = min(z, float(st.g) * 2.0);
  gl_Position = u_matrix * vec4(tileXY, z, 1.0);

  vec3 color = st.r == 1u ? u_replaced : u_existing;
  if (st.b > 0u) color = u_palette[min(int(st.b), 7)];

  v_color = fillExtrusionLit(color, n, gradient);
  v_w = gl_Position.w;
}`;

/**
 * Interleaved gradient noise in [0, 1) (Jimenez 2014): the fog band's dither. Unlike the 4×4
 * matrix it has no visible grid, so a thinning building reads as a fade, not a halftone. Shared by
 * the tile, model and sim shaders.
 */
export const FOG_DITHER_GLSL = `float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(floor(p), vec2(0.06711056, 0.00583715))));
}`;

export const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
in vec3 v_color;
in float v_w;
flat in uint v_lot;
uniform float u_fade;
// The fog band, clip w: start, end (the draw distance); end <= 0 is no fog. Fog only hides the
// draw distance: a building thins out across the band, showing whatever lies behind it, and
// nothing is drawn past the end.
uniform vec2 u_fog;
out vec4 fragColor;

// 4×4 ordered dither threshold in (0, 1): the screen-door fade keeps a fragment while it is below
// u_fade, so 0 drops every fragment and 1 keeps them all.
float bayer4(vec2 p) {
  const int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  ivec2 i = ivec2(p) & 3;
  return (float(m[i.y * 4 + i.x]) + 0.5) / 16.0;
}

${FOG_DITHER_GLSL}

void main() {
  if (bayer4(gl_FragCoord.xy) >= u_fade) discard;
  if (u_fog.y > 0.0 && ign(gl_FragCoord.xy) >= 1.0 - smoothstep(u_fog.x, u_fog.y, v_w)) discard;
#ifdef PICK
  fragColor = vec4(
    float(v_lot & 255u),
    float((v_lot >> 8) & 255u),
    float((v_lot >> 16) & 255u),
    255.0
  ) / 255.0;
#else
  fragColor = vec4(v_color, 1.0);
#endif
}`;

/** The source with `defines` (e.g. ['MODEL', 'PICK']) after the version line. */
export function withDefines(source: string, defines: readonly string[]): string {
  const head = '#version 300 es\n';
  return head + defines.map((d) => `#define ${d}\n`).join('') + source.slice(head.length);
}
