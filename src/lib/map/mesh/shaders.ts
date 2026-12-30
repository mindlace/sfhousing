// The mesh layer's one vertex and one fragment shader, compiled with the defines MODEL (a model's
// instances rather than a tile's mesh), SMOOTH (a tile part lit by its stored normals), FRONT (a
// house front's part: SMOOTH, and its windows and lines drawn on it, front-shader.ts), PICK (ids
// rather than colours: a lot's index, a row instance's row with PICK_PROJECT_BIT) and GHOST (a
// model's row instances' blended pass) into eight programs, and three more once a bridge's made
// model has thin parts: THIN (with MODEL: they keep a least width on the screen), alone, with PICK
// and with FAINT (those that also grow fainter, blended). Every lot reads its texel and its lot
// days (the hidden-day windows, spec sec-lotdays); a model instance whose lot field carries
// MODEL_ROW_BIT reads a project row instead and takes its state (spec sec-models), and one with
// MODEL_STRUCTURE_BIT, a bridge's made model, reads neither.
import { WALL_NORMAL_Z } from '$lib/data/mesh-tile';
import { GROUND_FTF_M } from '$lib/generator/constants';
import { WALL_LIGHT } from '$lib/solids/wall-light';
import { FRONT_DETAIL_GLSL } from './front-shader';
import { GROUND_BITS_GLSL } from './ground-bits';
import { MAX_LOT_WINDOWS } from './lot-days';
import { ROW_TEXELS, ROWS_PER_LINE } from './project-rows';
import { MODEL_BUILD_BIT, MODEL_ROW_BIT, MODEL_STRUCTURE_BIT } from './sim-buildings';
import { TL_EVAL_GLSL, TL_FRAGMENT_TABLE_GLSL, TL_STATE_GLSL } from './timeline-glsl';
import { PICK_DECK_ID, PICK_PROJECT_BIT, STATE_W } from './types';

/** Attribute locations, shared by every program so one VAO layout serves each draw. */
export const ATTR = {
  /** Tile: int16 x, y (tile extent units). Model: float x, y, z (model metres). */
  pos: 0,
  /** Tile: uint16 z in decimetres; int16 in a front part. */
  z: 1,
  /** Tile: uint16 part-local lot. */
  lot: 2,
  /**
   * Model: float×3, the model frame (y north). A tile part with stored normals: int8×3 normalized,
   * the tile frame (y south). Another tile part has none: its fragments derive theirs.
   */
  normal: 3,
  /** Tile: uint8 normalized vertical gradient factor. */
  gradient: 4,
  /** A model with thin parts: float×4, the offset from the part's axis (its own frame), half width. */
  thin: 4,
  /** Model instance: u, v (ref-tile units), cos, sin of the bearing. */
  instPlace: 5,
  /** Model instance: xy scale (ref-tile units per metre), z scale. */
  instScale: 6,
  /** Model instance: uint32 global lot index, or MODEL_ROW_BIT and a row, or MODEL_STRUCTURE_BIT. */
  instLot: 7,
  /** Tile: the three bytes of the ground bits (ground-bits.ts), 0 to 255 each. */
  ground: 8,
  /** A model with thin parts: float, the least width on the screen, device pixels. */
  leastPx: 8,
  /** Model instance: the levels its base and its foot are at, metres. */
  instStand: 9,
  // A front part's 16 bytes a vertex, `writeWall`'s ($lib/data/front-faces.ts), as stored.
  /** uint16×3: the distance along the wall, its length and its top, centimetres. */
  wallSpan: 10,
  /** int16: the level its floors count from, centimetres above the building's base. */
  wallZero: 11,
  /** uint8×4: kind, columns, floor height and window width, both in 2 cm steps. */
  wallHolds: 12,
  /** uint8×4: tone + 128, flags, the rakes to the left and the right end in 10 cm steps. */
  wallLook: 13
} as const;

/** The deck timelapse module's uniforms the mesh shaders read, by their struct member names. */
export const TIMELAPSE_UNIFORMS = [
  'timelapse.day',
  'timelapse.ghostAlpha',
  'timelapse.dyingHoldDays',
  'timelapse.dyingFadeDays',
  'timelapse.ftfM',
  'timelapse.tintPlanning',
  'timelapse.tintPermit',
  'timelapse.tintReady',
  'timelapse.tintDying'
] as const;

export const UNIFORMS = [
  'u_matrix',
  'u_xyScale',
  'u_unitMetres',
  'u_state',
  'u_lotLookup',
  'u_lotDays',
  'u_lotWindows',
  'u_day',
  'u_rows',
  'u_revisions',
  'u_lightDir',
  'u_lightIntensity',
  'u_existing',
  'u_replaced',
  'u_palette',
  'u_fog',
  'u_fade',
  'u_lift',
  'u_nudge',
  'u_clearedLots',
  'u_footTop',
  'u_frontColors',
  'u_pixelRatio',
  'u_pixelAtW1',
  ...TIMELAPSE_UNIFORMS
] as const;
export type UniformName = (typeof UNIFORMS)[number];

/** A float literal GLSL accepts (always has a decimal point). */
const glslFloat = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/**
 * The deck module's uniforms as a struct, so the shared GLSL reads `timelapse.*` unchanged. The
 * sim and row-model shaders declare it (the same type), and the state codes after it.
 */
export const TIMELAPSE_UNIFORMS_GLSL = `
struct TimelapseUniforms {
  float day;
  float ghostAlpha;
  float dyingHoldDays;
  float dyingFadeDays;
  float ftfM;
  vec3 tintPlanning;
  vec3 tintPermit;
  vec3 tintReady;
  vec3 tintDying;
  // The win's pulse: its centre in NDC (projected on the CPU each frame), the viewport's
  // width over height, ms since it began (negative: no pulse) and its length.
  vec2 pulseOrigin;
  float aspect;
  float pulseElapsedMs;
  float pulseDurationMs;
};
uniform TimelapseUniforms timelapse;
${TL_STATE_GLSL}`;

/**
 * The lot days (spec sec-lotdays): a lot's offset and count into the windows texture, each
 * window [from, until) as RG32F; the lot is cleared when the day falls in any of them.
 */
export const LOT_DAYS_GLSL = `
uniform sampler2D u_lotDays;    // RG32F per lot index: window offset, count (${STATE_W} a line)
uniform sampler2D u_lotWindows; // RG32F: [from, until), OPEN_DAY for no end (${STATE_W} a line)
uniform float u_day;
bool lotDayCleared(int g) {
  vec2 oc = texelFetch(u_lotDays, ivec2(g % ${STATE_W}, g / ${STATE_W}), 0).rg;
  int offset = int(oc.x);
  int count = int(oc.y);
  for (int i = 0; i < ${MAX_LOT_WINDOWS}; i++) {
    if (i >= count) break;
    int k = offset + i;
    vec2 w = texelFetch(u_lotWindows, ivec2(k % ${STATE_W}, k / ${STATE_W}), 0).rg;
    if (w.x <= u_day && u_day < w.y) return true;
  }
  return false;
}`;

/**
 * MapLibre's fill-extrusion shading (fill_extrusion.vertex.glsl) of `color` on a face with outward
 * normal `n` and vertical gradient factor `gradient`; the host declares u_lightDir and
 * u_lightIntensity. Its bucket's wall normals are the edge's left perpendicular, which for the
 * archive's rings points into the solid: the outward normals here are flipped in x and y to match.
 * A face with |n.z| below WALL_NORMAL_Z is a wall. `wallGradient` is the clamp a wall's gradient
 * takes, which the tile pass applies at the corners, as fill-extrusion does, before its fragments
 * light. Shared by the tile, model and sim shaders.
 */
export const FILL_EXTRUSION_LIGHT_GLSL = `
float wallGradient(float gradient) {
  float darkest = mix(${WALL_LIGHT.strongest}, ${WALL_LIGHT.weakest}, 1.0 - u_lightIntensity);
  return clamp(gradient, darkest, 1.0);
}
vec3 fillExtrusionLit(vec3 color, vec3 n, float gradient) {
  float colorvalue = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color += 0.03;
  float directional = clamp(dot(vec3(-n.xy, n.z), u_lightDir), 0.0, 1.0);
  directional = mix(1.0 - u_lightIntensity, max(1.0 - colorvalue + u_lightIntensity, 1.0), directional);
  if (abs(n.z) < ${glslFloat(WALL_NORMAL_Z)}) {
    directional *= wallGradient(gradient);
  }
  return clamp(color * directional, 0.0, 1.0);
}`;

/** u_clearedLots: every lot, the cleared ones only, or all but them. */
export const CLEARED_LOTS = { with: 0, only: 1, without: 2 } as const;

/** In both shaders: FRONT is SMOOTH and more. */
const FRONT_IS_SMOOTH = `#ifdef FRONT
#define SMOOTH
#endif`;

export const VERTEX_SHADER = `#version 300 es
${FRONT_IS_SMOOTH}
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler2D;
#ifdef MODEL
layout(location = ${ATTR.pos}) in vec3 a_pos;
layout(location = ${ATTR.normal}) in vec3 a_normal;
layout(location = ${ATTR.instPlace}) in vec4 i_place;
layout(location = ${ATTR.instScale}) in vec2 i_scale;
layout(location = ${ATTR.instLot}) in uint i_lot;
layout(location = ${ATTR.instStand}) in vec2 i_stand;
#ifdef THIN
layout(location = ${ATTR.thin}) in vec4 a_thin;
layout(location = ${ATTR.leastPx}) in float a_leastPx;
uniform float u_pixelAtW1;     // metres a device pixel spans, for each unit of clip w
#endif
#ifdef FAINT
out float v_share;             // the real width over the drawn width
#endif
uniform float u_footTop;       // model metres: a vertex this low is a foot
uniform sampler2D u_rows;      // ${ROW_TEXELS} RGBA32F texels a project row, ${ROWS_PER_LINE} rows a line
uniform sampler2D u_revisions; // RG32F [from, to) windows, ${STATE_W} a line
${TIMELAPSE_UNIFORMS_GLSL}
out float tl_heightM;
flat out float tl_zCut;
flat out float tl_mode;
flat out float tl_fade;
out vec4 tl_ghost;
flat out float v_row;          // 1: a row instance (a sim part: no zoom fade, the fragment table)
flat out float v_structure;    // 1: a bridge's made model: no zoom fade and no fog, as its decks
#else
layout(location = ${ATTR.pos}) in vec2 a_pos;
layout(location = ${ATTR.z}) in float a_z;
layout(location = ${ATTR.lot}) in uint a_lot;
layout(location = ${ATTR.gradient}) in float a_gradient;
layout(location = ${ATTR.ground}) in vec3 a_ground;
uniform usampler2D u_lotLookup;
uniform float u_xyScale;   // MapLibre's 8192 over the tile's own extent
uniform float u_unitMetres; // ground metres a tile unit
uniform int u_clearedLots;   // which lots draw: CLEARED_LOTS
uniform float u_nudge;      // clip z that draws a cleared lot nearer than the drawn ground
// The fragment lights the face: its stored normal, or its point in tile-local metres to derive
// one (both x east, y south, z up), the wall gradient clamped at the corner, and the lot's colour
// before light.
#ifdef SMOOTH
layout(location = ${ATTR.normal}) in vec3 a_normal;
// Centroid: at the edge of a thin face a pixel's middle may lie well outside it.
centroid out vec3 v_normal;
#else
out vec3 v_tilePos;
#endif
#ifdef FRONT
layout(location = ${ATTR.wallSpan}) in vec3 a_wallSpan;
layout(location = ${ATTR.wallZero}) in float a_wallZero;
layout(location = ${ATTR.wallHolds}) in vec4 a_wallHolds;
layout(location = ${ATTR.wallLook}) in vec4 a_wallLook;
// The place on the wall, metres: along it, and above the level its floors count from. The rest is
// the face's own, the same at every corner (front-shader.ts).
out vec2 v_wall;
flat out vec4 v_wallSize;
flat out vec4 v_wallHas;
flat out vec2 v_wallRake;
#endif
out float v_gradient;
flat out vec3 v_base;
#endif
uniform mat4 u_matrix;
uniform float u_lift;       // 1 on the ground, 0 with the map flat
uniform usampler2D u_state;
uniform vec3 u_lightDir;
uniform float u_lightIntensity;
uniform vec3 u_existing;
uniform vec3 u_replaced;
uniform vec3 u_palette[8];
#ifdef MODEL
out vec3 v_color;
#endif
out float v_w;
flat out uint v_lot;

const int W = ${STATE_W};
const vec4 OUTSIDE = vec4(2.0, 2.0, 2.0, 1.0);
#ifndef MODEL
${GROUND_BITS_GLSL}
#endif
${FILL_EXTRUSION_LIGHT_GLSL}
${LOT_DAYS_GLSL}
#ifdef MODEL
const uint MODEL_ROW_BIT = ${MODEL_ROW_BIT >>> 0}u;
const uint MODEL_BUILD_BIT = ${MODEL_BUILD_BIT >>> 0}u;
const uint MODEL_STRUCTURE_BIT = ${MODEL_STRUCTURE_BIT}u;
const uint PICK_PROJECT_BIT = ${PICK_PROJECT_BIT}u;
const int ROWS_PER_LINE = ${ROWS_PER_LINE};
const float TL_GROUND_FTF_M = ${glslFloat(GROUND_FTF_M)};
/** The most revisions a row model spans; a row with more spans its first ones. */
const int TL_MAX_REVISIONS = 64;
${TL_EVAL_GLSL}

// A row instance (spec sec-models): its row's state as one part spanning the row's revisions,
// first from to last to, with a tall ground storey. The construction model (MODEL_BUILD_BIT)
// draws solid while the row constructs, and nothing otherwise.
void rowModel(int row, bool build, float zM, vec3 n) {
  ivec2 rt = ivec2((row % ROWS_PER_LINE) * ${ROW_TEXELS}, row / ROWS_PER_LINE);
  vec4 r0 = texelFetch(u_rows, rt, 0);                 // ghostFrom, permit, ready, construction
  vec4 r1 = texelFetch(u_rows, rt + ivec2(1, 0), 0);   // complete, end, endKind, typical days
  vec4 r2 = texelFetch(u_rows, rt + ivec2(2, 0), 0);   // stories, flags, riseStartMs, stage model
  vec4 r3 = texelFetch(u_rows, rt + ivec2(3, 0), 0);   // revision offset, count
  int offset = int(r3.x);
  int count = int(r3.y);
  float partFrom = 0.0;
  float partTo = 0.0;
  for (int i = 0; i < TL_MAX_REVISIONS; i++) {
    if (i >= count) break;
    int k = offset + i;
    vec2 w = texelFetch(u_revisions, ivec2(k % W, k / W), 0).rg;
    partFrom = i == 0 ? w.x : min(partFrom, w.x);
    partTo = i == 0 ? w.y : max(partTo, w.y);
  }
  TlPartEval tl_e = tl_evalPart(
    TlPartAttrs(
      partFrom, partTo, r0.x, r1.y, r0.y, r0.z, r0.w, r1.x, r1.z, r1.w, r2.x, TL_GROUND_FTF_M
    ),
    timelapse.day
  );
  tl_heightM = zM;
  tl_zCut = tl_e.zCutM;
  tl_mode = tl_e.state;
  tl_fade = tl_e.alpha;
  if (build) tl_mode = tl_e.state == TL_CONSTRUCTING ? TL_COMPLETE : TL_HIDDEN;
  vec3 tl_tint = tl_mode == TL_PLANNING ? timelapse.tintPlanning
    : tl_mode == TL_PERMIT ? timelapse.tintPermit
    : tl_mode == TL_DYING ? timelapse.tintDying
    : timelapse.tintReady;
  float tl_alpha = tl_mode == TL_DYING
    ? 1.5 * timelapse.ghostAlpha * tl_e.alpha
    : timelapse.ghostAlpha;
  tl_ghost = vec4(fillExtrusionLit(tl_tint, n, 1.0), tl_alpha);
  v_color = fillExtrusionLit(u_existing, n, 1.0);
  // Hidden draws nothing; past it, what the pass's fragment table would discard whole.
  if (tl_mode == TL_HIDDEN) gl_Position = OUTSIDE;
#ifdef GHOST
  if (tl_mode == TL_COMPLETE) gl_Position = OUTSIDE;
#else
  if (tl_mode != TL_COMPLETE && tl_mode != TL_CONSTRUCTING) gl_Position = OUTSIDE;
#endif
}
#endif

void main() {
#ifdef MODEL
  float c = i_place.z;
  float s = i_place.w;
  // Model frame (x east, y north) turned clockwise by the bearing, then y flipped into the tile
  // frame (y south): models.ts modelToRef.
  vec2 xy = vec2(a_pos.x * c + a_pos.y * s, a_pos.x * s - a_pos.y * c);
  vec3 n = vec3(a_normal.x * c + a_normal.y * s, a_normal.x * s - a_normal.y * c, a_normal.z);
  // Heights are above the instance's base until the lift is added, last; a foot is under it.
  float lift = u_lift * i_stand.x;
  float sinkM = a_pos.z <= u_footTop ? u_lift * (i_stand.x - i_stand.y) : 0.0;
  float z = a_pos.z * i_scale.y - sinkM;
  vec2 tileXY = i_place.xy + xy * i_scale.x;
  v_row = 0.0;
  v_structure = 0.0;
#ifdef FAINT
  v_share = 1.0;
#endif
  if ((i_lot & MODEL_ROW_BIT) != 0u) {
    int row = int(i_lot & ~(MODEL_ROW_BIT | MODEL_BUILD_BIT));
    // A row instance (the project's model or the construction model) picks as its row.
    v_lot = PICK_PROJECT_BIT | uint(row);
    v_row = 1.0;
    gl_Position = u_matrix * vec4(tileXY, z + lift, 1.0);
    rowModel(row, (i_lot & MODEL_BUILD_BIT) != 0u, z, n);
    v_w = gl_Position.w;
    return;
  }
#ifdef GHOST
  // Only a row has ghosts.
  gl_Position = OUTSIDE;
  v_w = 1.0;
  return;
#endif
  if ((i_lot & MODEL_STRUCTURE_BIT) != 0u) {
    // It hides what is under it from a press, and is nothing to press itself.
    v_lot = ${PICK_DECK_ID}u;
    v_structure = 1.0;
    // As the decks, only on the ground it was made for: it goes in the frame the map goes flat.
#ifdef THIN
    if (a_thin.w > 0.0) {
      // The vertex moves out from the part's axis until the part has its least width.
      vec2 across = vec2(a_thin.x * c + a_thin.y * s, a_thin.x * s - a_thin.y * c);
      vec3 offset = vec3(across * i_scale.x, a_thin.z * i_scale.y);
      float axisW = (u_matrix * vec4(vec3(tileXY, z + lift) - offset, 1.0)).w;
      float real = a_thin.w * i_scale.y;                   // metres, half
      float least = 0.5 * a_leastPx * u_pixelAtW1 * axisW; // metres, half; under 0 behind the camera
      float grow = max(1.0, least / real);
      tileXY += offset.xy * (grow - 1.0);
      z += offset.z * (grow - 1.0);
#ifdef FAINT
      v_share = clamp(real / max(least, 1e-6), 0.0, 1.0);
#endif
    }
#endif
    gl_Position = u_lift > 0.0 ? u_matrix * vec4(tileXY, z + lift, 1.0) : OUTSIDE;
    v_color = fillExtrusionLit(u_existing, n, 1.0);
    v_w = gl_Position.w;
    return;
  }
  uint lot = i_lot;
  float gradient = 1.0;
#else
  int local = int(a_lot);
  uint lot = texelFetch(u_lotLookup, ivec2(local % W, local / W), 0).r;
#endif
  v_lot = lot;
  int g = int(lot);
  uvec4 st = texelFetch(u_state, ivec2(g % W, g / W), 0);
  // R: the view in its low bits, and whether the sim layer set it (then lot days do not apply).
  uint view = st.r & 3u;
  bool dayCleared = (st.r & 128u) == 0u && lotDayCleared(g);
#ifdef MODEL
  // A lot day hides the lot's city model, as a sim view does.
  if (st.a == 1u || dayCleared) { gl_Position = OUTSIDE; v_w = 1.0; return; }
#else
  if (dayCleared) view = 1u;
  if (view == 2u) { gl_Position = OUTSIDE; v_w = 1.0; return; }
#ifdef PICK
  // A cleared lot is drawn flat but never picks.
  if (view == 1u) { gl_Position = OUTSIDE; v_w = 1.0; return; }
#endif
#ifdef FRONT
  // Laid flat, a bay or a stair would mark the pavement: the pad is the body's alone.
  if (view == 1u) { gl_Position = OUTSIDE; v_w = 1.0; return; }
#endif
  bool cleared = view == 1u;
  if (u_clearedLots == (cleared ? ${CLEARED_LOTS.without} : ${CLEARED_LOTS.only})) {
    gl_Position = OUTSIDE;
    v_w = 1.0;
    return;
  }
  // Heights are above the building's own ground until the lift is added, last.
  float z = cleared ? 0.0 : a_z * 0.1;
  // A front reaches under its base, where a flat map has nothing.
  if (u_lift == 0.0) z = max(z, 0.0);
  vec2 ground = groundBits(a_ground);
  float lift = u_lift * (cleared ? ground.y : ground.x);
#ifdef SMOOTH
  // The face's direction, which neither a clip nor the lift changes: both move z only. A cleared
  // lot is lit as level ground, whatever its slope.
  v_normal = cleared ? vec3(0.0, 0.0, 1.0) : a_normal;
#else
  // The face's own plane, before a clip caps it: the derived normal reads this, as the vertex
  // normal did, so an off-plane wall clipped short stays a wall. A wall's foot is sunk, so its
  // plane takes the lift; a cleared lot is lit as level ground, whatever its slope.
  float planeZ = cleared ? 0.0 : z + lift;
#endif
  vec2 tileXY = a_pos * u_xyScale;
#endif
  if (st.g < 255u) z = min(z, float(st.g) * 2.0);
#ifdef FRONT
  // The height as drawn, so a cut takes a wall's detail off and does not squeeze it.
  v_wall = vec2(a_wallSpan.x * 0.01, z - a_wallZero * 0.01);
  v_wallSize = vec4(a_wallSpan.yz * 0.01, a_wallHolds.zw * 0.02);
  v_wallHas = vec4(a_wallHolds.xy, max((a_wallLook.x - 128.0) * 0.01, -1.0), a_wallLook.y);
  v_wallRake = a_wallLook.zw * 0.1;
#endif
  z += lift;
  gl_Position = u_matrix * vec4(tileXY, z, 1.0);
#ifndef MODEL
  if (cleared) gl_Position.z += u_nudge;
#endif

  vec3 color = view == 1u ? u_replaced : u_existing;
  if (st.b > 0u) color = u_palette[min(int(st.b), 7)];

#ifdef MODEL
  v_color = fillExtrusionLit(color, n, gradient);
#else
  v_base = color;
#ifndef SMOOTH
  v_tilePos = vec3(a_pos * u_unitMetres, planeZ);
#endif
  v_gradient = wallGradient(a_gradient);
#endif
  v_w = gl_Position.w;
}`;

/** A 24-bit pick id as the pick target's RGBA8 colour (low byte in red, alpha 255). */
export const PICK_COLOR_GLSL = `vec4 pickColor(uint id) {
  return vec4(float(id & 255u), float((id >> 8) & 255u), float((id >> 16) & 255u), 255.0) / 255.0;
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
${FRONT_IS_SMOOTH}
precision highp float;
precision highp int;
in float v_w;
flat in uint v_lot;
#ifdef MODEL
in vec3 v_color;
in float tl_heightM;
flat in float tl_zCut;
flat in float tl_mode;
flat in float tl_fade;
in vec4 tl_ghost;
flat in float v_row;
flat in float v_structure;
#ifdef FAINT
in float v_share;
#endif
${TIMELAPSE_UNIFORMS_GLSL}
#else
#ifdef SMOOTH
centroid in vec3 v_normal;
#else
in vec3 v_tilePos;
#endif
in float v_gradient;
flat in vec3 v_base;
#ifndef PICK
uniform vec3 u_lightDir;
uniform float u_lightIntensity;
${FILL_EXTRUSION_LIGHT_GLSL}
#ifdef FRONT
uniform float u_pixelRatio; // device pixels a page pixel
in vec2 v_wall;
flat in vec4 v_wallSize;
flat in vec4 v_wallHas;
flat in vec2 v_wallRake;
${FRONT_DETAIL_GLSL}
#endif
#ifndef SMOOTH
// The tile frame (x east, y south, z up) is a mirror image of the screen's (x right, y up, z
// towards the eye), so the cross of the screen derivatives points into the face.
const float FACE_SIGN = -1.0;
// The face's outward normal from how its tile-local point changes across the screen: one value
// for every fragment of a flat face, so faces may share corners.
vec3 derivedNormal(vec3 p) {
  return FACE_SIGN * normalize(cross(dFdx(p), dFdy(p)));
}
#endif
#endif
#endif
#ifdef GHOST
#define TL_GHOST_PASS true
#else
#define TL_GHOST_PASS false
#endif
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
${PICK_COLOR_GLSL}

void main() {
#ifndef MODEL
#ifndef PICK
#ifdef SMOOTH
  vec3 n = normalize(v_normal);
#else
  // Before any discard: a derivative is undefined once a neighbouring fragment has left.
  vec3 n = derivedNormal(v_tilePos);
#endif
  vec3 base = v_base;
#ifdef FRONT
  // Before any discard too: it takes derivatives. A pixel's reach along the wall and up it, each by
  // its own steepest way over the screen, so a wall turned from the view keeps its detail.
  vec2 stepX = dFdx(v_wall);
  vec2 stepY = dFdy(v_wall);
  float reach = max(length(vec2(stepX.x, stepY.x)), length(vec2(stepX.y, stepY.y)));
  base = frontColor(v_base, v_wall.x, v_wall.y, reach * u_pixelRatio);
#endif
#endif
#endif
  bool simPart = false;
  bool structure = false;
#ifdef MODEL
  simPart = v_row > 0.5;
  structure = v_structure > 0.5;
#endif
  // Sim parts (row models) take no zoom fade; the fog band applies to them too. A bridge's made
  // model takes neither.
  if (!simPart && !structure && bayer4(gl_FragCoord.xy) >= u_fade) discard;
  if (!structure && u_fog.y > 0.0 && ign(gl_FragCoord.xy) >= 1.0 - smoothstep(u_fog.x, u_fog.y, v_w)) discard;
#ifdef MODEL
  vec4 color = vec4(v_color, 1.0);
#ifdef FAINT
  color.a = v_share;
#endif
#else
#ifdef PICK
  vec4 color = vec4(1.0);
#else
  vec4 color = vec4(fillExtrusionLit(base, n, v_gradient), 1.0);
#endif
#endif
#ifdef MODEL
  // A row instance's pass table: what it discards never picks either.
  if (simPart) {
${TL_FRAGMENT_TABLE_GLSL}
  }
#endif
#ifdef PICK
  if (color.a <= 0.0) discard;
  fragColor = pickColor(v_lot);
#else
  fragColor = color;
#endif
}`;

/** The source with `defines` (e.g. ['MODEL', 'PICK']) after the version line. */
export function withDefines(source: string, defines: readonly string[]): string {
  const head = '#version 300 es\n';
  return head + defines.map((d) => `#define ${d}\n`).join('') + source.slice(head.length);
}
