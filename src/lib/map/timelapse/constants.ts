// Display constants of the timelapse renderer (spec §4.9). Presentation only, never data.
import type { Theme } from '../types';
import { DYING_DAYS } from '$lib/timelapse/time';

/** Tier 4: light from the partner-approved mockup tl-ghost-styles-v2.html (op 0.28); dark: spec. */
export const GHOST_ALPHA: Record<Theme, number> = { light: 0.28, dark: 0.35 };
/** Tier 4: this spec (OD-T2 "red, then it fades"); days a dead project stays fully red. */
export const DYING_HOLD_DAYS = 90;
/** Tier 4: the rest of the design's `DYING_DAYS` window (270 − 90 = 180 days of fade). */
export const DYING_FADE_DAYS = DYING_DAYS - DYING_HOLD_DAYS;
/** Tier 4: this spec; floors and bar fill stop at 90% so the map never reveals the future. */
export const FLOOR_CAP = 0.9;
/** Tier 4: OD-T2 "street zoom", value from this spec; bars show from this zoom. */
export const BAR_MIN_ZOOM = 15;
/** Tier 4: this spec; zoom range over which bar alpha ramps from 0 to 1 below the gate. */
export const BAR_ZOOM_RAMP = 0.5;
/** Tier 4: this spec; bar width in px at z15 and from z17 up (8 px per zoom between). */
export const BAR_W_PX = [32, 48] as const;
/** Tier 4: this spec; bar height in px at z15 and from z17 up (1 px per zoom between). */
export const BAR_H_PX = [6, 8] as const;
/**
 * Tier 4, slice 6: far bars show from this zoom (the phone's default view is 12.2, the
 * desktop's 13). In far mode the gate is read at each bar's anchor: the map's zoom less how much
 * deeper than the view's centre the anchor sits.
 */
export const BAR_FAR_MIN_ZOOM = 12;
/** Tier 4, slice 6: a far bar's one size in px at every zoom (today's z15 size). */
export const BAR_FAR_PX = { w: 32, h: 6 } as const;
/**
 * Tier 4, slice 6: far declutter keeps at least this many px between two bars' boxes, across or
 * up, at the zoom both show from (centres at least hypot(w + gap, h + gap) apart on the ground).
 * Set for density: on the synthetic 30,000 at the desktop default view, about 400 bars.
 */
export const BAR_FAR_GAP_PX = 12;
/** Tier 4: this spec; screen gap in px between the anchor and the bar's bottom edge. */
export const BAR_OFFSET_PX = 10;
/** Tier 4: this spec; metres above the revision's highest part top for the bar anchor. */
export const BAR_TOP_GAP_M = 2;
/**
 * The steepest slope a bar allows for, rise over run. Measured on the ground grid (2026-12-22): from
 * 121,531 points over 5 m, the most the ground rises within half a bar's width, over that half. At
 * every zoom from 12.3 to 17, 99% rise 0.77 or less.
 */
export const BAR_STEEPEST_GRADE = 0.8;
/** The pitch from which a bar is drawn no nearer than its anchor. */
export const BAR_NEARER_MAX_PITCH = 55;
/** Tier 4: this spec; days a completed project's bar holds at full fill. */
export const COMPLETE_HOLD_DAYS = 90;
/** Tier 4: this spec; days a completed project's bar then takes to fade out. */
export const COMPLETE_FADE_DAYS = 90;
/** Tier 4: this spec (mockup colours at 41% amber, 78% green); unlikely/uncertain/likely. */
export const RAMP_STOPS = [0.15, 0.45, 0.75] as const;
/** Tier 4: this spec; the declutter ladder's top rung is the map's maxZoom (18). */
export const DECLUTTER_MAX_ZOOM = 18;
/** Tier 4: this spec; declutter ladder step from the mode's gate up to DECLUTTER_MAX_ZOOM. */
export const DECLUTTER_STEP = 0.5;
/** Tier 4: this slice; the policy mark's size in px (the diamond's diagonal). */
export const MARK_PX = 10;
/** Below this zoom one mark per grid square; from it each project's own mark. */
export const MARK_AREA_ZOOM = 14;
/** The side of the grid square a mark stands for below MARK_AREA_ZOOM, in metres. */
export const MARK_AREA_M = 800;
/** The win's pulse (docs/dev/map-interfaces.md "The win pulse"): its length in ms. */
export const PULSE_MS = 1000;
/** The pulse's peak rise, as a share of each part's height. */
export const PULSE_RISE = 1 / 3;
/** How long one building rises and settles as the pulse's front passes it, in ms. */
export const PULSE_FRONT_MS = 350;
/** History page: a lot look's mark, the disc that stands for a flat look from afar, across in px. */
export const LOOK_MARK_PX = 12;
/** History page: a homes tag's stem, px tall (within the mark layer's quad: at most 9). */
export const TAG_STEM_PX = 8;
/** History page: a homes tag's text size and its pill's padding, px. */
export const TAG_TEXT_PX = 12;
export const TAG_PAD_X_PX = 6;
export const TAG_PAD_Y_PX = 3;
/** History page: a homes tag's pill, px tall: one line of text and its padding. */
export const TAG_PILL_H_PX = TAG_TEXT_PX + 2 * TAG_PAD_Y_PX;

/**
 * The cleared lot's sand dots (the mesh layer's looks pass, mesh/sim-shaders.ts): a grid
 * SAND_DOT_STEP_M apart, rows staggered by half a step, each dot SAND_DOT_M across and at least
 * SAND_DOT_MIN_PX, fading into the sand as the grid closes over SAND_FADE_PX between dots.
 */
export const SAND_DOT_STEP_M = 2.2;
/** A dot's radius, metres, and at least this in px. */
export const SAND_DOT_M = 0.32;
export const SAND_DOT_MIN_PX = 0.6;
/** Px between dots over which they fade in: none at the first, all at the second. */
export const SAND_FADE_PX: readonly [number, number] = [2.5, 4];

/**
 * Pushes the stalled floors' faces (the mesh layer's looks pass) back in depth, so deck's floor
 * lines and slab edges drawn on them win without z-fighting: polygonOffset's factor and units.
 */
export const FLOOR_DEPTH_BIAS = 2;
