// Test only: the shader's lighting on the CPU.
import { WALL_NORMAL_Z } from '$lib/data/mesh-tile';
import { lightUniform, type Vec3 } from '../look';

const clamp = (v: number, low = 0, high = 1) => Math.min(high, Math.max(low, v));

/** fill-extrusion's shading of `color` at a corner with this normal and gradient (0–1). */
export function litCorner(color: Vec3, n: Vec3, gradient: number, bearing: number): Vec3 {
  const { dir, intensity } = lightUniform(undefined, bearing);
  const lum = color[0] * 0.2126 + color[1] * 0.7152 + color[2] * 0.0722;
  const facing = clamp(-n[0] * dir[0] - n[1] * dir[1] + n[2] * dir[2]);
  let directional = 1 - intensity + (Math.max(1 - lum + intensity, 1) - (1 - intensity)) * facing;
  if (Math.abs(n[2]) < WALL_NORMAL_Z) {
    directional *= clamp(gradient, 0.7 + (0.98 - 0.7) * (1 - intensity), 1);
  }
  return color.map((v) => clamp((v + 0.03) * directional)) as Vec3;
}
