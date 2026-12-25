// The bridge decks' programs. The slab: a vertex is put to its side of the centreline, a face is lit
// as a building's of the same direction. The paint: the road on its top, not lit, edged as MapLibre
// edges its lines.
import { DECK_PAINTS } from '$lib/data/decks-codec';
import { DECK_PART } from './build';
import { FILL_EXTRUSION_LIGHT_GLSL, PICK_COLOR_GLSL } from '../mesh/shaders';
import { PICK_DECK_ID } from '../mesh/types';

/** Attribute locations; the layout is DECK_STRIDE's (build.ts). */
export const DECK_ATTR = {
  /** The centreline's place, ref-tile units. */
  centre: 0,
  /** The way to the vertex's side, times the width in metres. */
  side: 1,
  widthM: 2,
  /** The height, and the height over the ground there, metres. */
  heights: 3,
  unitsPerM: 4,
  /** The index in DECK_PAINTS, the side (0 left, 1 right), the part, the face's height. */
  kinds: 5,
  alongM: 6,
  /** More height over the ground for each metre farther out. */
  risePerM: 7,
  /** How much of the landing is behind it, for each end. */
  landings: 8
} as const;

export const DECK_UNIFORMS = [
  'u_matrix',
  'u_nudge',
  'u_nudgeGoneM',
  'u_paint',
  'u_lightDir',
  'u_lightIntensity',
  'u_color',
  'u_fading'
] as const;
export const DECK_PAINT_UNIFORMS = [
  'u_matrix',
  'u_nudge',
  'u_nudgeGoneM',
  'u_paint',
  'u_pass',
  'u_pixelM',
  'u_reach',
  'u_dashEdgeM',
  'u_nearer'
] as const;
export const DECK_PICK_UNIFORMS = ['u_matrix', 'u_nudge', 'u_nudgeGoneM', 'u_paint'] as const;

/** `deckPaintAt`'s twelve floats a kind, and how wide a slab is drawn. */
const PAINT_GLSL = `
uniform vec4 u_paint[${3 * DECK_PAINTS.length}];
// half the fill, half the casing's outside, dash on, dash off: metres
vec4 paintSizes(uint kind) { return u_paint[3u * kind + 2u]; }
float slabHalfM(uint kind, float realM) {
  vec4 sizes = paintSizes(kind);
  return max(realM, max(sizes.x, sizes.y));
}
`;

/**
 * Drawn wider than it is, a deck goes on out over the ground at its cross slope: two side by side
 * then have one height over the ground, and are drawn as much nearer, wherever they overlap.
 */
const OVER_GROUND_GLSL = `
layout(location = ${DECK_ATTR.widthM}) in float a_widthM;
layout(location = ${DECK_ATTR.heights}) in vec2 a_heights;
layout(location = ${DECK_ATTR.risePerM}) in float a_risePerM;
float overGroundAt(float halfM) {
  return a_heights.y + a_risePerM * (halfM - a_widthM);
}
`;

/** A deck near the ground is drawn nearer than it is, to clear the drawn ground's error. */
const NUDGE_GLSL = `
uniform float u_nudge;      // clip z that draws a deck nearer than the drawn ground
uniform float u_nudgeGoneM; // height over the ground where it is gone
float nudgeAt(float overGroundM) {
  return u_nudge * clamp(1.0 - overGroundM / u_nudgeGoneM, 0.0, 1.0);
}
// The window depth with that much more clip z.
float nudgedDepth(float clipZ) {
  return gl_FragCoord.z + 0.5 * gl_DepthRange.diff * clipZ * gl_FragCoord.w;
}
`;

/** What the slab's passes share: a face's normal, and the depth it is drawn at. */
const SLAB_GLSL = `
in vec3 v_place;
in float v_overGroundM;
${NUDGE_GLSL}
// Outward, as the tiles derive it (mesh/shaders.ts): the tile frame is a mirror image of the
// screen's.
vec3 slabNormal() { return -normalize(cross(dFdx(v_place), dFdy(v_place))); }
float slabDepth(vec3 n) {
  // What is under the ground, a landed end's face or a solid one's foot, stays there. A top is drawn
  // nearer all the same: one a little under the grid's ground is a road that lies on it.
  bool buried = v_overGroundM < 0.0 && n.z < 0.5;
  return nudgedDepth(buried ? 0.0 : nudgeAt(v_overGroundM));
}
`;

/** How high a side is on screen, canvas pixels, where it has all its own shade, and where none. */
const FULL_SHADE_PX = 1.25;
const NO_SHADE_PX = 0.5;

export const DECK_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = ${DECK_ATTR.centre}) in vec2 a_centre;
layout(location = ${DECK_ATTR.side}) in vec2 a_side;
layout(location = ${DECK_ATTR.unitsPerM}) in float a_unitsPerM;
layout(location = ${DECK_ATTR.kinds}) in uvec4 a_kinds;
layout(location = ${DECK_ATTR.landings}) in vec2 a_landings;
uniform mat4 u_matrix;
${PAINT_GLSL}
${OVER_GROUND_GLSL}
out vec2 v_landings;
out vec3 v_place;       // x east, y south, z up, all in tile units
out float v_overGroundM;
out float v_faceUnits;  // the height of the face, tile units
void main() {
  float halfM = slabHalfM(a_kinds.x, a_widthM);
  vec2 place = a_centre + a_side * (halfM * a_unitsPerM);
  gl_Position = u_matrix * vec4(place, a_heights.x, 1.0);
  v_place = vec3(place, a_heights.x * a_unitsPerM);
  v_overGroundM = overGroundAt(halfM);
  v_faceUnits = 0.1 * float(a_kinds.w) * a_unitsPerM;
  v_landings = a_landings;
}`;

export const DECK_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in float v_faceUnits;
in vec2 v_landings;
uniform bool u_fading; // draws what is part ground, and nothing else; or all but that
uniform vec3 u_lightDir;
uniform float u_lightIntensity;
uniform vec3 u_color;
out vec4 fragColor;
${SLAB_GLSL}
${FILL_EXTRUSION_LIGHT_GLSL}
void main() {
  vec3 n = slabNormal();
  gl_FragDepth = slabDepth(n);
  // A side is as dark as the walls of a building under about 100 m. One thinner than a pixel would
  // be a row of dark dots that jump as the map moves: it goes over to the top's shade.
  float facePixels = v_faceUnits / max(length(vec2(dFdx(v_place.z), dFdy(v_place.z))), 1e-9);
  float shadeShare = clamp((facePixels - ${NO_SHADE_PX}) / ${FULL_SHADE_PX - NO_SHADE_PX}, 0.0, 1.0);
  vec3 topColor = fillExtrusionLit(u_color, vec3(0.0, 0.0, 1.0), 0.0);
  vec3 color = mix(topColor, fillExtrusionLit(u_color, n, 0.0), shadeShare);
  float slabShare = smoothstep(0.0, 1.0, min(v_landings.x, v_landings.y));
  if ((slabShare < 1.0) != u_fading) discard;
  fragColor = vec4(color * slabShare, slabShare);
}`;

/** The slab in a pick, over DECK_VERTEX_SHADER: as wide as it is drawn, `u_nudge` nearer. */
export const DECK_PICK_FRAGMENT_SHADER = `#version 300 es
precision highp float;
out vec4 fragColor;
${SLAB_GLSL}
${PICK_COLOR_GLSL}
void main() {
  gl_FragDepth = slabDepth(slabNormal());
  fragColor = pickColor(${PICK_DECK_ID}u);
}`;

/**
 * The strip has its slab's own faces, so that both have the same nudge at every place, and only the
 * road's width of it shows. Its soft edge is a face more on each side. Where a slab wider than a
 * bend's radius turns within a few short stations, the road's outside bulges by a pixel or two.
 */
export const DECK_PAINT_VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = ${DECK_ATTR.centre}) in vec2 a_centre;
layout(location = ${DECK_ATTR.side}) in vec2 a_side;
layout(location = ${DECK_ATTR.unitsPerM}) in float a_unitsPerM;
layout(location = ${DECK_ATTR.kinds}) in uvec4 a_kinds;
layout(location = ${DECK_ATTR.alongM}) in float a_alongM;
uniform mat4 u_matrix;
uniform vec2 u_reach; // room for the soft edge, metres: the least, and for each unit of clip w
${PAINT_GLSL}
${OVER_GROUND_GLSL}
out float v_acrossM; // from the centreline, left of it under 0
out float v_alongM;
out float v_overGroundM;
flat out uint v_kind;
void main() {
  float halfM = slabHalfM(a_kinds.x, a_widthM);
  if (a_kinds.z == ${DECK_PART.paintEdge}u) {
    float w = (u_matrix * vec4(a_centre, a_heights.x, 1.0)).w;
    halfM += max(u_reach.x, u_reach.y * w);
  }
  gl_Position = u_matrix * vec4(a_centre + a_side * (halfM * a_unitsPerM), a_heights.x, 1.0);
  v_acrossM = a_kinds.y == 0u ? -halfM : halfM;
  v_alongM = a_alongM;
  v_overGroundM = overGroundAt(halfM);
  v_kind = a_kinds.x;
}`;

export const DECK_PAINT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in float v_acrossM;
in float v_alongM;
in float v_overGroundM;
flat in uint v_kind;
uniform uint u_pass;       // 0 casing, 1 fill
uniform float u_pixelM;    // metres in a canvas pixel at the map's centre
uniform float u_dashEdgeM; // half the soft edge of a dash
uniform vec2 u_nearer;     // draws the paint nearer than its slab: B, and how much less w
out vec4 fragColor;
${PAINT_GLSL}
${NUDGE_GLSL}
// All a line covers across itself, its edges soft over that many metres.
float coverM(float halfM, float softM) {
  float reachM = halfM + 0.5 * softM;
  return halfM > 0.5 * softM ? 2.0 * halfM : reachM * reachM / softM;
}
void main() {
  // Where the pixels are, before any branch.
  float acrossPixelM = length(vec2(dFdx(v_acrossM), dFdy(v_acrossM)));
  float alongPixelM = length(vec2(dFdx(v_alongM), dFdy(v_alongM)));
  vec4 sizes = paintSizes(v_kind);
  float halfM = u_pass == 0u ? sizes.y : sizes.x;
  if (halfM <= 0.0) discard;
  // MapLibre's edge: a pixel soft, half of it outside. Far off a pixel is more metres, and a line
  // thinner than one is as much fainter.
  float softM = max(acrossPixelM, u_pixelM);
  float alpha = clamp((halfM - abs(v_acrossM)) / softM + 0.5, 0.0, 1.0);
  alpha *= coverM(halfM, u_pixelM) / coverM(halfM, softM);
  if (u_pass == 1u && sizes.z > 0.0) {
    // From the nearest end of a dash, over 0 inside it.
    float periodM = sizes.z + sizes.w;
    float fromMiddleM = abs(mod(v_alongM - 0.5 * sizes.z + 0.5 * periodM, periodM) - 0.5 * periodM);
    float edgeM = max(u_dashEdgeM, alongPixelM);
    alpha *= smoothstep(-edgeM, edgeM, 0.5 * sizes.z - fromMiddleM);
  }
  if (alpha <= 0.0) discard;
  // Depth is A + B / w: this is the clip z that takes w to w - y, with u_nearer (B, y).
  float w = 1.0 / gl_FragCoord.w;
  float nearer = u_nearer.x * u_nearer.y / max(w - u_nearer.y, u_nearer.y);
  gl_FragDepth = nudgedDepth(nudgeAt(v_overGroundM) + nearer);
  vec4 color = u_paint[3u * v_kind + (u_pass == 0u ? 1u : 0u)];
  alpha *= color.a;
  fragColor = vec4(color.rgb * alpha, alpha);
}`;
