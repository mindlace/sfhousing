import { TOKENS, type TokenName } from '../palette';
import type { Theme } from '../types';

export type Vec3 = [number, number, number];

export interface MeshLook {
  existing: Vec3;
  replaced: Vec3;
  fog: Vec3;
  /** 8 x rgb; [0] unused, [1] highlight, the rest unassigned (existing). */
  palette: Float32Array;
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
    palette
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
  return { dir: [x, y, z], intensity: light?.intensity ?? 0.5 };
}

/** Screen-door fade: 0 at z12, 1 from z13 (fill-extrusion's opacity ramp, as a dither threshold). */
export function fadeForZoom(zoom: number): number {
  return Math.min(1, Math.max(0, zoom - 12));
}

/** Fog start and end as fractions of the camera's farZ (clip w). */
export const FOG_START_FRAC = 0.12;
export const FOG_END_FRAC = 0.4;
