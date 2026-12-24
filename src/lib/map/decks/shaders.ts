// The bridge decks' programs: a vertex is put to its side of the centreline, a slab's face is lit as
// a building's of the same direction.
import { FILL_EXTRUSION_LIGHT_GLSL } from '../mesh/shaders';

/** Attribute locations; the layout is DECK_STRIDE's (build.ts). */
export const DECK_ATTR = {
  /** The centreline's place, ref-tile units. */
  centre: 0,
  /** The way to the vertex's side, times the width in metres. */
  side: 1,
  widthM: 2,
  /** The height, and the height over the ground there, metres. */
  heights: 3,
  unitsPerM: 4
} as const;

export const DECK_UNIFORMS = [
  'u_matrix',
  'u_nudge',
  'u_nudgeGoneM',
  'u_lightDir',
  'u_lightIntensity',
  'u_color'
] as const;
export type DeckUniformName = (typeof DECK_UNIFORMS)[number];

export const DECK_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = ${DECK_ATTR.centre}) in vec2 a_centre;
layout(location = ${DECK_ATTR.side}) in vec2 a_side;
layout(location = ${DECK_ATTR.widthM}) in float a_widthM;
layout(location = ${DECK_ATTR.heights}) in vec2 a_heights;
layout(location = ${DECK_ATTR.unitsPerM}) in float a_unitsPerM;
uniform mat4 u_matrix;
out vec3 v_place;       // x east, y south, z up, all in tile units
out float v_overGroundM;
void main() {
  vec2 place = a_centre + a_side * (a_widthM * a_unitsPerM);
  gl_Position = u_matrix * vec4(place, a_heights.x, 1.0);
  v_place = vec3(place, a_heights.x * a_unitsPerM);
  v_overGroundM = a_heights.y;
}`;

export const DECK_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec3 v_place;
in float v_overGroundM;
uniform float u_nudge;      // clip z that draws a deck nearer than the drawn ground
uniform float u_nudgeGoneM; // height over the ground where it is gone
uniform vec3 u_lightDir;
uniform float u_lightIntensity;
uniform vec3 u_color;
out vec4 fragColor;
${FILL_EXTRUSION_LIGHT_GLSL}
void main() {
  // The face's outward normal, as the tiles derive it (mesh/shaders.ts): the tile frame is a
  // mirror image of the screen's.
  vec3 n = -normalize(cross(dFdx(v_place), dFdy(v_place)));
  // What is under the ground, a landed end's face or a solid one's foot, stays there. A top is drawn
  // nearer all the same: one a little under the grid's ground is a road that lies on it.
  bool buried = v_overGroundM < 0.0 && n.z < 0.5;
  float nudge = buried ? 0.0 : u_nudge * clamp(1.0 - v_overGroundM / u_nudgeGoneM, 0.0, 1.0);
  // clip z over clip w, in window depth
  gl_FragDepth = gl_FragCoord.z + 0.5 * gl_DepthRange.diff * nudge * gl_FragCoord.w;
  // A side is as dark as the walls of a building under about 100 m.
  fragColor = vec4(fillExtrusionLit(u_color, n, 0.0), 1.0);
}`;
