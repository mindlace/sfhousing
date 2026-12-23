// The timeline's GLSL shared by the mesh layer's programs (shaders.ts, sim-shaders.ts): the part
// state codes, `tl_evalPart` and the fragment table. `tl_evalPart` is a rule-for-rule port of
// `evalPart` in timelapse/state.ts: keep the rule order, the names and the straight-line shape
// identical, so a reviewer can diff the two. (Moved here from deck's timelapse/shader.ts when the
// deck building layers went, mesh lots stage 2.)
import { FLOOR_CAP } from '../timelapse/constants';

/** A float literal GLSL accepts (always has a decimal point). */
const glslFloat = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

/** PartState codes, shared by both passes of the mesh layer's programs. */
export const TL_STATE_GLSL = /* glsl */ `
// PartState codes, shared by both stages.
const float TL_HIDDEN = 0.0;
const float TL_PLANNING = 1.0;
const float TL_PERMIT = 2.0;
const float TL_READY = 3.0;
const float TL_CONSTRUCTING = 4.0;
const float TL_COMPLETE = 5.0;
const float TL_DYING = 6.0;
`;

/**
 * The port of `evalPart` and its floor cut, shared by the mesh layer's programs (shaders.ts and
 * sim-shaders.ts). It reads `timelapse.dyingHoldDays`, `timelapse.dyingFadeDays` and
 * `timelapse.ftfM`, and the TL_* state codes, from its host.
 */
export const TL_EVAL_GLSL = /* glsl */ `
const float TL_FLOOR_CAP = ${glslFloat(FLOOR_CAP)};

struct TlPartAttrs {
  float partFrom;
  float partTo;
  float ghostFrom;
  float endDay;
  float permitDay;
  float readyDay;
  float constructionDay;
  float completeDay;
  float endKind;
  float constructionTypicalDays;
  float stories;
  float groundFtfM;
};

struct TlPartEval {
  float state;
  float alpha;
  float zCutM;
};

// Solid-floor cut height at time 'at': 0 until the first floor, else the top of floor n.
float tl_cutAt(TlPartAttrs a, float at) {
  float p = min((at - a.constructionDay) / a.constructionTypicalDays, TL_FLOOR_CAP);
  float n = floor(p * a.stories);
  return n == 0.0 ? 0.0 : a.groundFtfM + (n - 1.0) * timelapse.ftfM;
}

// The state, fade factor and solid/ghost cut height of one part on day t.
TlPartEval tl_evalPart(TlPartAttrs a, float t) {
  bool dying = a.endKind == 2.0 && t >= a.endDay;
  float age = t - a.endDay;
  // Footprint-only slots (stories 0) never take the solid states.
  bool solid = a.stories > 0.0;

  // 1. Hidden.
  if (t < a.ghostFrom || t < a.partFrom || t >= a.partTo) {
    return TlPartEval(TL_HIDDEN, 0.0, 0.0);
  }
  if (dying && age >= timelapse.dyingHoldDays + timelapse.dyingFadeDays) {
    return TlPartEval(TL_HIDDEN, 0.0, 0.0);
  }

  // 2. Dying: the construction cut freezes at the end day.
  if (dying) {
    float f = age < timelapse.dyingHoldDays
      ? 1.0
      : 1.0 - (age - timelapse.dyingHoldDays) / timelapse.dyingFadeDays;
    bool frozen = solid && a.constructionDay <= a.endDay;
    return TlPartEval(TL_DYING, f, frozen ? tl_cutAt(a, min(t, a.endDay)) : 0.0);
  }

  // 3. Complete. (The CPU's zCutM is OPEN_DAY, "no cut"; the fragment never reads it here.)
  if (solid && t >= a.completeDay) return TlPartEval(TL_COMPLETE, 1.0, 0.0);

  // 4. Constructing.
  if (solid && t >= a.constructionDay) {
    return TlPartEval(TL_CONSTRUCTING, 1.0, tl_cutAt(a, t));
  }

  // 5. Pre-construction ghost. A footprint-only slot keeps the ready tint once it constructs.
  bool ready = t >= a.readyDay || t >= a.constructionDay || t >= a.completeDay;
  if (ready) return TlPartEval(TL_READY, 1.0, 0.0);
  if (t >= a.permitDay) return TlPartEval(TL_PERMIT, 1.0, 0.0);
  return TlPartEval(TL_PLANNING, 1.0, 0.0);
}
`;

/**
 * The timelapse fragment table (timelapse-render spec §4.2.3), shared by the mesh layer's
 * programs. 'color' arrives as the lit palette colour; the host defines TL_GHOST_PASS and the
 * tl_* varyings.
 */
export const TL_FRAGMENT_TABLE_GLSL = /* glsl */ `
  bool tl_ghostPass = TL_GHOST_PASS;
  // No floor built, no foot either: a wall runs on under its part's base, below height 0.
  bool tl_below = tl_zCut > 0.0 && tl_heightM < tl_zCut;
  if (tl_mode == TL_COMPLETE) {
    if (tl_ghostPass) discard;
  } else if (tl_mode == TL_CONSTRUCTING) {
    // Solid floors below the cut, the ready ghost above it.
    if (tl_ghostPass == tl_below) discard;
    if (tl_ghostPass) color = tl_ghost;
  } else if (tl_mode == TL_DYING) {
    if (!tl_ghostPass) discard;
    color = tl_below ? vec4(mix(color.rgb, timelapse.tintDying, 0.6), tl_fade) : tl_ghost;
  } else {
    // planning, permit, ready
    if (!tl_ghostPass) discard;
    color = tl_ghost;
  }
`;
