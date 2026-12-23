// The sim cells' vertex and fragment shaders (spec sec-shader): deck's timelapse shader ported to
// the mesh layer. Each vertex reads its slot's project row through the cell's slot lookup, then
// the row (four texels) and its revision's window, and runs `tl_evalPart` (timeline-glsl.ts
// TL_EVAL_GLSL, shared with shaders.ts). The fragment table is that file's too. Defines: GHOST (the
// blended pass; else the solid pass), PICK (ids rather than colours: a part's project row with
// PICK_PROJECT_BIT, a look's global record with PICK_LOOK_BIT; spec sec-pick) and LOOKS (the moved lot looks, spec
// sec-looks: the same vertex, a record per vertex in place of a slot, shown on its days and at its
// gate zooms).
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { FOOTPRINT_M } from '../pack-timed';
import { RISE_MS } from '../generated-controller';
import {
  PULSE_FRONT_MS,
  PULSE_RISE,
  SAND_DOT_M,
  SAND_DOT_MIN_PX,
  SAND_DOT_STEP_M,
  SAND_FADE_PX
} from '../timelapse/constants';
import { LOT_LOOK } from '../types';
import { TL_EVAL_GLSL, TL_FRAGMENT_TABLE_GLSL } from './timeline-glsl';
import { ROW_FLAG, ROW_TEXELS, ROWS_PER_LINE } from './project-rows';
import { LOOK_RECORDS_PER_LINE } from './sim-buildings';
import {
  FILL_EXTRUSION_LIGHT_GLSL,
  FOG_DITHER_GLSL,
  PICK_COLOR_GLSL,
  TIMELAPSE_UNIFORMS,
  TIMELAPSE_UNIFORMS_GLSL
} from './shaders';
import { PICK_LOOK_BIT, PICK_PROJECT_BIT, STATE_W } from './types';

/** Attribute locations: the 20-byte sim vertex (sim-build.ts). */
export const SIM_ATTR = {
  /** int16 x, y: frame steps (y south). */
  pos: 0,
  /** uint16 z in decimetres above the base. */
  z: 1,
  /** uint16 cell-local slot. */
  slot: 2,
  /** int8×3 normalized outward normal. */
  normal: 3,
  /** uint8 normalized vertical gradient factor. */
  gradient: 4,
  /** uint16 revision index within the slot's row. */
  revision: 5,
  /** uint8 typology · 8 + appearance code. */
  tag: 6,
  /** uint8 tall ground storey (1) or not (0). */
  tall: 7,
  /** int16 base in decimetres: the level the part stands at. */
  base: 8,
  /** uint16 sink in decimetres: how far under the base a foot is; 0 for every other vertex. */
  sink: 9
} as const;

export const SIM_UNIFORMS = [
  'u_matrix',
  'u_cellOrigin',
  'u_cellScale',
  'u_slotRows',
  'u_rows',
  'u_revisions',
  'u_lightDir',
  'u_lightIntensity',
  'u_appearance',
  'u_fog',
  'u_clockMs',
  'u_preview',
  'u_lift',
  'u_nudge',
  'u_records',
  'u_recordLookup',
  'u_zoom',
  'u_focalW',
  'u_unitsPerM',
  'u_lookPass',
  'u_lookSand',
  'u_lookSandDot',
  'u_lookStalled',
  ...TIMELAPSE_UNIFORMS,
  'timelapse.pulseOrigin',
  'timelapse.aspect',
  'timelapse.pulseElapsedMs',
  'timelapse.pulseDurationMs'
] as const;
export type SimUniformName = (typeof SIM_UNIFORMS)[number];

/** A float literal GLSL accepts (always has a decimal point). */
const glslFloat = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

const TIMELAPSE_GLSL = TIMELAPSE_UNIFORMS_GLSL;

export const SIM_VERTEX_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
precision highp sampler2D;
layout(location = ${SIM_ATTR.pos}) in vec2 a_pos;
layout(location = ${SIM_ATTR.z}) in float a_z;
layout(location = ${SIM_ATTR.slot}) in uint a_slot;
layout(location = ${SIM_ATTR.normal}) in vec3 a_normal;
layout(location = ${SIM_ATTR.gradient}) in float a_gradient;
layout(location = ${SIM_ATTR.revision}) in uint a_revision;
layout(location = ${SIM_ATTR.tag}) in uint a_tag;
layout(location = ${SIM_ATTR.tall}) in uint a_tall;
layout(location = ${SIM_ATTR.base}) in float a_base;
layout(location = ${SIM_ATTR.sink}) in float a_sink;
uniform mat4 u_matrix;      // the tile matrix of the cell frame's tile
uniform vec2 u_cellOrigin;  // the frame's centre in that tile's units
uniform float u_cellScale;  // tile units per int16 step
uniform usampler2D u_slotRows; // cell-local slot → project row (R32UI, ${STATE_W} wide)
uniform sampler2D u_rows;      // ${ROW_TEXELS} RGBA32F texels a row, ${ROWS_PER_LINE} rows a line
uniform sampler2D u_revisions; // RG32F [from, to) windows, ${STATE_W} a line
uniform vec3 u_lightDir;
uniform float u_lightIntensity;
uniform vec3 u_appearance[48];
uniform float u_clockMs;    // the sim clock, for /p's rise
uniform float u_preview;    // the preview's opacity; 0 for every other cell
uniform float u_lift;       // 1 on the ground, 0 with the map flat
uniform float u_nudge;      // clip z that draws a flat part nearer than the drawn ground
#ifdef LOOKS
uniform usampler2D u_recordLookup; // a looks part's local record → global record (R32UI)
uniform sampler2D u_records;   // RGBA32F, 2 texels a record (SimLooks.records), ${LOOK_RECORDS_PER_LINE} a line
uniform float u_zoom;          // the map's zoom
uniform float u_focalW;        // clip w of the view centre at the height it stands at
uniform float u_unitsPerM;     // the part frame's tile units per metre
uniform float u_lookPass;      // 0: the flat looks (sand, slab); 1: the stalled floors
uniform vec3 u_lookSand;
uniform vec3 u_lookStalled;
out vec2 v_sandM;
flat out float v_kind;
#endif
${TIMELAPSE_GLSL}
out vec3 v_color;
out float v_w;
out float tl_heightM;
flat out float tl_zCut;
flat out float tl_mode;
flat out float tl_fade;
out vec4 tl_ghost;
#ifdef PICK
flat out uint v_id;
#endif

const int W = ${STATE_W};
const int ROWS_PER_LINE = ${ROWS_PER_LINE};
const vec4 OUTSIDE = vec4(2.0, 2.0, 2.0, 1.0);
const float TL_GROUND_FTF_M = ${glslFloat(GROUND_FTF_M)};
const float TL_FTF_M = ${glslFloat(FTF_M)};
const float TL_PULSE_RISE = ${glslFloat(PULSE_RISE)};
const float TL_PULSE_FRONT_MS = ${glslFloat(PULSE_FRONT_MS)};
const float TL_RISE_MS = ${glslFloat(RISE_MS)};
${FILL_EXTRUSION_LIGHT_GLSL}
${TL_EVAL_GLSL}
// The win's pulse at a vertex whose point at its base projects to 'ground' (clip space): the share
// of its height it rises now. As deck's tl_pulseRise, with the centre projected on the CPU.
float tl_pulseRise(vec4 ground) {
  vec2 aspect = vec2(timelapse.aspect, 1.0);
  vec2 from = timelapse.pulseOrigin * aspect;
  vec2 at = ground.xy / max(ground.w, 1e-6) * aspect;
  float reach = length(abs(from) + aspect);
  float d = clamp(length(at - from) / reach, 0.0, 1.0);
  float sweep = max(timelapse.pulseDurationMs - TL_PULSE_FRONT_MS, 0.0);
  float u = clamp((timelapse.pulseElapsedMs - d * sweep) / TL_PULSE_FRONT_MS, 0.0, 1.0);
  return TL_PULSE_RISE * sin(3.14159265 * u);
}

#ifdef LOOKS
// Port of lookShown: from-inclusive, to-exclusive.
bool lw_lookShown(float from, float to, float t) {
  return from <= t && t < to;
}

// The zoom at a point (the part frame's tile units, and metres up): the map's zoom less how much
// deeper (clip w) than the view's centre it sits; behind the camera, below every range. As the
// deck window extension's lw_zoomAt (barZoomAt in far mode).
float lw_zoomAt(vec3 at) {
  vec4 clip = u_matrix * vec4(at, 1.0);
  return clip.w > 0.0 ? u_zoom + log2(u_focalW / clip.w) : -1.0e10;
}
#endif

void main() {
#ifdef LOOKS
  int local = int(a_slot);
  int rec = int(texelFetch(u_recordLookup, ivec2(local % W, local / W), 0).r);
  ivec2 at = ivec2((rec % ${LOOK_RECORDS_PER_LINE}) * 2, rec / ${LOOK_RECORDS_PER_LINE});
  vec4 t0 = texelFetch(u_records, at, 0);                 // from, to, gate min, gate max zoom
  vec4 t1 = texelFetch(u_records, at + ivec2(1, 0), 0);   // gate x, gate y, lot, gate ground
  vec2 tileXY = u_cellOrigin + a_pos * u_cellScale;
  gl_Position = u_matrix * vec4(tileXY, (a_z + u_lift * (a_base - a_sink)) * 0.1, 1.0);
  bool stalled = a_tag == ${LOT_LOOK.stalledFloors}u;
  if (!stalled) gl_Position.z += u_nudge;
  bool lw_shown = lw_lookShown(t0.x, t0.y, timelapse.day) && stalled == (u_lookPass > 0.5);
  if (lw_shown) {
    float lw_zoom = lw_zoomAt(vec3(t1.xy, u_lift * t1.w));
    lw_shown = t0.z <= lw_zoom && lw_zoom < t0.w;
  }
  if (!lw_shown) gl_Position = OUTSIDE;
  v_kind = float(a_tag);
  // The sand's dot grid is laid from the gate point, in metres (y south: the grid is symmetric).
  v_sandM = (tileXY - t1.xy) / u_unitsPerM;
  // Sand and slab draw flat colours; the stalled floors are lit.
  v_color = stalled ? fillExtrusionLit(u_lookStalled, a_normal, a_gradient)
    : a_tag == ${LOT_LOOK.cleared}u ? u_lookSand
    : u_lookStalled;
#ifdef PICK
  v_id = ${PICK_LOOK_BIT}u | uint(rec);
#endif
  v_w = gl_Position.w;
#else
  int slot = int(a_slot);
  int row = int(texelFetch(u_slotRows, ivec2(slot % W, slot / W), 0).r);
  ivec2 rt = ivec2((row % ROWS_PER_LINE) * ${ROW_TEXELS}, row / ROWS_PER_LINE);
  vec4 r0 = texelFetch(u_rows, rt, 0);                 // ghostFrom, permit, ready, construction
  vec4 r1 = texelFetch(u_rows, rt + ivec2(1, 0), 0);   // complete, end, endKind, typical days
  vec4 r2 = texelFetch(u_rows, rt + ivec2(2, 0), 0);   // stories, flags, riseStartMs, stage model
  vec4 r3 = texelFetch(u_rows, rt + ivec2(3, 0), 0);   // revision offset, count
  int rev = int(r3.x) + int(a_revision);
  vec2 tl_window = texelFetch(u_revisions, ivec2(rev % W, rev / W), 0).rg;
  TlPartEval tl_e = tl_evalPart(
    TlPartAttrs(
      tl_window.x, tl_window.y, r0.x, r1.y, r0.y, r0.z, r0.w, r1.x, r1.z, r1.w, r2.x,
      a_tall == 1u ? TL_GROUND_FTF_M : TL_FTF_M
    ),
    timelapse.day
  );

  // /p's rise: a row with a rise start grows from flat over TL_RISE_MS (easeOutCubic).
  float zM = a_z * 0.1;
  float grow = 1.0;
  if (r2.z >= 0.0) {
    float k = clamp((u_clockMs - r2.z) / TL_RISE_MS, 0.0, 1.0);
    grow = 1.0 - (1.0 - k) * (1.0 - k) * (1.0 - k);
  }
  // Heights are above the part's base; a foot is under it, whatever rises.
  float baseM = u_lift * a_base * 0.1;
  float sinkM = u_lift * a_sink * 0.1;
  float z = zM * grow - sinkM;
  vec2 tileXY = u_cellOrigin + a_pos * u_cellScale;
  gl_Position = u_matrix * vec4(tileXY, z + baseM, 1.0);
  v_color = fillExtrusionLit(u_appearance[min(int(a_tag), 47)], a_normal, a_gradient);

  // The floor cut's measure is the unraised height above the base in metres, under it at a foot:
  // it is interpolated up the wall.
  tl_heightM = zM - sinkM;
  tl_zCut = tl_e.zCutM;
  tl_mode = tl_e.state;
  tl_fade = tl_e.alpha;
  // Constructing and footprint-only parts show the ready tint above the cut.
  vec3 tl_tint = tl_e.state == TL_PLANNING ? timelapse.tintPlanning
    : tl_e.state == TL_PERMIT ? timelapse.tintPermit
    : tl_e.state == TL_DYING ? timelapse.tintDying
    : timelapse.tintReady;
  float tl_alpha = tl_e.state == TL_DYING
    ? 1.5 * timelapse.ghostAlpha * tl_e.alpha
    : timelapse.ghostAlpha;
  tl_ghost = vec4(fillExtrusionLit(tl_tint, a_normal, a_gradient), tl_alpha);
  // The win's pulse: complete and constructing parts rise, ghosts and the dying do not.
  if (
    timelapse.pulseElapsedMs >= 0.0 &&
    (tl_e.state == TL_COMPLETE || tl_e.state == TL_CONSTRUCTING)
  ) {
    float tl_rise = tl_pulseRise(u_matrix * vec4(tileXY, baseM, 1.0));
    z = zM * grow * (1.0 + tl_rise) - sinkM;
    if (tl_rise > 0.0) gl_Position = u_matrix * vec4(tileXY, z + baseM, 1.0);
  }
  // A flat footprint: no foot, and too low to be a building's roof.
  if (a_sink == 0.0 && zM <= ${glslFloat(FOOTPRINT_M)}) gl_Position.z += u_nudge;
  // Rule 1: a hidden part produces no fragments. Past it, a part the pass's fragment table would
  // discard whole is dropped here too (the solid pass draws only complete and constructing).
  if (tl_e.state == TL_HIDDEN) gl_Position = OUTSIDE;
#ifdef GHOST
  if (u_preview <= 0.0 && tl_e.state == TL_COMPLETE) gl_Position = OUTSIDE;
#else
  if (tl_e.state != TL_COMPLETE && tl_e.state != TL_CONSTRUCTING) gl_Position = OUTSIDE;
#endif
  // A project model stands in (spec sec-models): the massing draws nothing.
  if ((int(r2.y) & ${ROW_FLAG.model}) != 0) gl_Position = OUTSIDE;
#ifdef PICK
  v_id = ${PICK_PROJECT_BIT}u | uint(row);
#endif
  v_w = gl_Position.w;
#endif
}`;

export const SIM_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
in vec3 v_color;
in float v_w;
in float tl_heightM;
flat in float tl_zCut;
flat in float tl_mode;
flat in float tl_fade;
in vec4 tl_ghost;
// The fog band as the tiles' (shaders.ts); sim parts take no zoom fade.
uniform vec2 u_fog;
uniform float u_preview;
#ifdef PICK
flat in uint v_id;
#endif
#ifdef LOOKS
in vec2 v_sandM;
flat in float v_kind;
uniform vec3 u_lookSandDot;
const float SD_STEP = ${glslFloat(SAND_DOT_STEP_M)};
const float SD_R = ${glslFloat(SAND_DOT_M)};
const float SD_MIN_PX = ${glslFloat(SAND_DOT_MIN_PX)};
const float SD_FADE_FROM = ${glslFloat(SAND_FADE_PX[0])};
const float SD_FADE_TO = ${glslFloat(SAND_FADE_PX[1])};
#endif
${TIMELAPSE_GLSL}
#ifdef GHOST
#define TL_GHOST_PASS true
#else
#define TL_GHOST_PASS false
#endif
out vec4 fragColor;

${FOG_DITHER_GLSL}
${PICK_COLOR_GLSL}

void main() {
  if (u_fog.y > 0.0 && ign(gl_FragCoord.xy) >= 1.0 - smoothstep(u_fog.x, u_fog.y, v_w)) discard;
#ifdef LOOKS
#ifdef PICK
  fragColor = pickColor(v_id);
  return;
#endif
  vec3 lc = v_color;
  if (v_kind == ${glslFloat(LOT_LOOK.cleared)}) {
    // The sand's dots (timelapse/constants.ts SAND_DOT_*): the nearest dot of a staggered grid,
    // at least SD_MIN_PX across, faded into the sand as the grid closes on screen.
    vec2 sd_w = fwidth(v_sandM);
    float sd_px = max(max(sd_w.x, sd_w.y), 1e-6); // metres a pixel
    float sd_row = floor(v_sandM.y / SD_STEP + 0.5);
    float sd_off = mod(sd_row, 2.0) * 0.5 * SD_STEP;
    vec2 sd_c = vec2(floor((v_sandM.x - sd_off) / SD_STEP + 0.5) * SD_STEP + sd_off, sd_row * SD_STEP);
    float sd_d = length(v_sandM - sd_c);
    float sd_r = max(SD_R, SD_MIN_PX * sd_px);
    float sd_cover = 1.0 - smoothstep(sd_r - 0.5 * sd_px, sd_r + 0.5 * sd_px, sd_d);
    float sd_fade = smoothstep(SD_FADE_FROM, SD_FADE_TO, SD_STEP / sd_px);
    lc = mix(lc, u_lookSandDot, sd_cover * sd_fade);
  }
  fragColor = vec4(lc, 1.0);
#else
  vec4 color = vec4(v_color, 1.0);
#if defined(GHOST) && !defined(PICK)
  // The preview: the lit appearance colour at its opacity, whatever its (complete) rows say. It
  // never picks (the pick pass does not draw it).
  if (u_preview > 0.0) {
    fragColor = vec4(v_color, u_preview);
    return;
  }
#endif
${TL_FRAGMENT_TABLE_GLSL}
#ifdef PICK
  if (color.a <= 0.0) discard;
  fragColor = pickColor(v_id);
#else
  fragColor = color;
#endif
#endif
}`;
