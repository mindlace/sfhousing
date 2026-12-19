// The sim cells' vertex and fragment shaders (spec sec-shader): deck's timelapse shader ported to
// the mesh layer. Each vertex reads its slot's project row through the cell's slot lookup, then
// the row (four texels) and its revision's window, and runs `tl_evalPart`, the GLSL string the
// deck extension also uses (timelapse/shader.ts TL_EVAL_GLSL), so the two cannot drift before the
// deck layers go (plan Task 13). The fragment table is that file's too. Defines: GHOST (the
// blended pass; else the solid pass), PICK (Task 8) and LOOKS (Task 7).
import { FTF_M, GROUND_FTF_M } from '$lib/generator/constants';
import { RISE_MS } from '../generated-controller';
import { PULSE_FRONT_MS, PULSE_RISE } from '../timelapse/constants';
import { TL_EVAL_GLSL, TL_FRAGMENT_TABLE_GLSL, TL_STATE_GLSL } from '../timelapse/shader';
import { ROW_TEXELS, ROWS_PER_LINE } from './project-rows';
import { FILL_EXTRUSION_LIGHT_GLSL, FOG_DITHER_GLSL } from './shaders';
import { STATE_W } from './types';

/** Attribute locations: the 20-byte sim vertex (sim-build.ts). */
export const SIM_ATTR = {
  /** int16 x, y: frame steps (y south). */
  pos: 0,
  /** uint16 z in decimetres. */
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
  tall: 7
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
  'timelapse.day',
  'timelapse.ghostAlpha',
  'timelapse.dyingHoldDays',
  'timelapse.dyingFadeDays',
  'timelapse.ftfM',
  'timelapse.tintPlanning',
  'timelapse.tintPermit',
  'timelapse.tintReady',
  'timelapse.tintDying',
  'timelapse.pulseOrigin',
  'timelapse.aspect',
  'timelapse.pulseElapsedMs',
  'timelapse.pulseDurationMs'
] as const;
export type SimUniformName = (typeof SIM_UNIFORMS)[number];

/** A float literal GLSL accepts (always has a decimal point). */
const glslFloat = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/**
 * The deck module's uniforms as a struct, so the shared GLSL reads `timelapse.*` unchanged. Both
 * stages declare it (the same type), and the state codes after it.
 */
const TIMELAPSE_GLSL = `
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
${TIMELAPSE_GLSL}
out vec3 v_color;
out float v_w;
out float tl_heightM;
flat out float tl_zCut;
flat out float tl_mode;
flat out float tl_fade;
out vec4 tl_ghost;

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
// The win's pulse at a vertex whose ground point projects to 'ground' (clip space): the share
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

void main() {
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
  float z = zM * grow;
  vec2 tileXY = u_cellOrigin + a_pos * u_cellScale;
  gl_Position = u_matrix * vec4(tileXY, z, 1.0);
  v_color = fillExtrusionLit(u_appearance[min(int(a_tag), 47)], a_normal, a_gradient);

  // The floor cut's measure is the unraised height in metres.
  tl_heightM = zM;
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
    float tl_rise = tl_pulseRise(u_matrix * vec4(tileXY, 0.0, 1.0));
    if (tl_rise > 0.0) gl_Position = u_matrix * vec4(tileXY, z * (1.0 + tl_rise), 1.0);
  }
  // Rule 1: a hidden part produces no fragments. Past it, a part the pass's fragment table would
  // discard whole is dropped here too (the solid pass draws only complete and constructing).
  if (tl_e.state == TL_HIDDEN) gl_Position = OUTSIDE;
#ifdef GHOST
  if (u_preview <= 0.0 && tl_e.state == TL_COMPLETE) gl_Position = OUTSIDE;
#else
  if (tl_e.state != TL_COMPLETE && tl_e.state != TL_CONSTRUCTING) gl_Position = OUTSIDE;
#endif
  v_w = gl_Position.w;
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
${TIMELAPSE_GLSL}
#ifdef GHOST
#define TL_GHOST_PASS true
#else
#define TL_GHOST_PASS false
#endif
out vec4 fragColor;

${FOG_DITHER_GLSL}

void main() {
  if (u_fog.y > 0.0 && ign(gl_FragCoord.xy) >= 1.0 - smoothstep(u_fog.x, u_fog.y, v_w)) discard;
  vec4 color = vec4(v_color, 1.0);
#ifdef GHOST
  // The preview: the lit appearance colour at its opacity, whatever its (complete) rows say.
  if (u_preview > 0.0) {
    fragColor = vec4(v_color, u_preview);
    return;
  }
#endif
${TL_FRAGMENT_TABLE_GLSL}
  fragColor = color;
}`;
