import { MAP_LIGHT_INTENSITY } from '$lib/solids/wall-light';
import { appearanceColor } from '../appearance';
import { TOKENS, type TokenName } from '../palette';
import { GHOST_ALPHA } from '../timelapse/constants';
import { TYPOLOGY_ORDER, type Theme } from '../types';
import { frontColorUniform } from './front-shader';

export type Vec3 = [number, number, number];

export interface MeshLook {
  existing: Vec3;
  replaced: Vec3;
  fog: Vec3;
  /** 8 x rgb; [0] unused, [1] highlight, the rest unassigned (existing). */
  palette: Float32Array;
  /** What is drawn on a house front, as shares of its lot's colour (`FRONT_COLORS`). */
  front: Float32Array;
}

function parseColour(css: string): { rgb: Vec3; alpha: number } {
  const m = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([\d.]+)\s*\)$/.exec(css);
  if (m) return { rgb: [+m[1] / 255, +m[2] / 255, +m[3] / 255], alpha: +m[4] };
  const h = css.replace('#', '');
  return {
    rgb: [
      parseInt(h.slice(0, 2), 16) / 255,
      parseInt(h.slice(2, 4), 16) / 255,
      parseInt(h.slice(4, 6), 16) / 255
    ],
    alpha: 1
  };
}

/** A token as 0-1 rgb; an rgba() token is composited over the theme's `existing`. */
export function tokenRgb(theme: Theme, name: TokenName): Vec3 {
  const { rgb, alpha } = parseColour(TOKENS[theme][name]);
  if (alpha >= 1) return rgb;
  const under = parseColour(TOKENS[theme].existing).rgb;
  return [0, 1, 2].map((i) => rgb[i] * alpha + under[i] * (1 - alpha)) as Vec3;
}

export function meshLook(theme: Theme): MeshLook {
  const existing = tokenRgb(theme, 'existing');
  const palette = new Float32Array(24);
  for (let i = 0; i < 8; i++) palette.set(existing, i * 3);
  palette.set(tokenRgb(theme, 'highlight'), 3);
  return {
    existing,
    replaced: tokenRgb(theme, 'replaced'),
    fog: tokenRgb(theme, 'fog'),
    palette,
    front: frontColorUniform(theme)
  };
}

/** The sim parts' colours (spec sec-shader): uniforms only, swapped on a theme change. */
export interface SimLook {
  /** 48 × rgb, indexed by the vertex's appearance byte (typologyIndex · 8 + code); unused entries 0. */
  appearance: Float32Array;
  tints: { planning: Vec3; permit: Vec3; ready: Vec3; dying: Vec3 };
  ghostAlpha: number;
  /** The moved lot looks' colours: sand, its dots, and the slab and stalled floors. */
  looks: { sand: Vec3; sandDot: Vec3; stalled: Vec3 };
}

/** The appearance codes a part can carry (appearance.ts: tone, + 4 for a roof accent). */
const APPEARANCE_CODES = [0, 1, 2, 4, 5, 6];

export function simLook(theme: Theme): SimLook {
  const appearance = new Float32Array(48 * 3);
  TYPOLOGY_ORDER.forEach((typology, t) => {
    for (const code of APPEARANCE_CODES) {
      const [r, g, b] = appearanceColor(theme, typology, code);
      appearance.set([r / 255, g / 255, b / 255], (t * 8 + code) * 3);
    }
  });
  return {
    appearance,
    tints: {
      planning: tokenRgb(theme, 'tl-ghost-planning'),
      permit: tokenRgb(theme, 'tl-ghost-permit'),
      ready: tokenRgb(theme, 'tl-ghost-ready'),
      dying: tokenRgb(theme, 'tl-ghost-dying')
    },
    ghostAlpha: GHOST_ALPHA[theme],
    looks: {
      sand: tokenRgb(theme, 'look-sand'),
      sandDot: tokenRgb(theme, 'look-sand-dot'),
      stalled: tokenRgb(theme, 'look-stalled')
    }
  };
}

export interface LightInput {
  anchor?: 'map' | 'viewport';
  position?: [number, number, number];
  intensity?: number;
}

/** MapLibre's light as the shader's direction and intensity; defaults are MapLibre's (viewport, [1.15, 210, 30], 0.5). */
export function lightUniform(
  light: LightInput | undefined,
  bearingDeg: number
): { dir: Vec3; intensity: number } {
  const [radial, azimuthDeg, polarDeg] = light?.position ?? [1.15, 210, 30];
  const az = ((azimuthDeg + 90) * Math.PI) / 180;
  const po = (polarDeg * Math.PI) / 180;
  let x = radial * Math.cos(az) * Math.sin(po);
  let y = radial * Math.sin(az) * Math.sin(po);
  const z = radial * Math.cos(po);
  if ((light?.anchor ?? 'viewport') === 'viewport') {
    const b = (bearingDeg * Math.PI) / 180;
    const c = Math.cos(b);
    const s = Math.sin(b);
    [x, y] = [c * x - s * y, s * x + c * y];
  }
  return { dir: [x, y, z], intensity: light?.intensity ?? MAP_LIGHT_INTENSITY };
}

/** Screen-door fade: 0 at z12, 1 from z13 (fill-extrusion's opacity ramp, as a dither threshold). */
export function fadeForZoom(zoom: number): number {
  return Math.min(1, Math.max(0, zoom - 12));
}

/**
 * The draw distance, in camera-to-centre distances (clip w of the map centre on the ground): tiles
 * wholly beyond it are neither requested nor drawn. Fog exists only to hide that edge and the tiles
 * loading in near it, never as atmosphere. At the app's pitch cap (70) the band mostly lies past
 * the horizon, so the edge is hidden by buildings reaching MapLibre's horizon haze, with no bare
 * ground between them and it. 5 is the smallest value that reaches the haze there (4 left a strip;
 * judged on live screenshots, docs/dev/map-perf.md "Mesh lots cases"). The band starts past
 * everything a pitch up to 60 shows (the farthest ground is 2.61 distances out, at MapLibre's
 * fov; D >= 3.73 keeps those views fog-free), so only higher pitches reach it.
 */
export const DRAW_DISTANCE_CENTRE_MULT = 5;
/** The fog band: the last 30% of the draw distance, opaque at the draw distance itself. */
export const FOG_BAND = 0.3;

/** Fog start and end (= the draw distance) in clip w for a camera-to-centre distance `centreW`. */
export function fogRange(centreW: number): [start: number, end: number] {
  const end = DRAW_DISTANCE_CENTRE_MULT * centreW;
  return [end * (1 - FOG_BAND), end];
}
