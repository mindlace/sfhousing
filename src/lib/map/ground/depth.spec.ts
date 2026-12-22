import { describe, expect, it } from 'vitest';
import { depthNudge, groundErrorM, nearerShare } from './depth';

type Vec3 = [number, number, number];
type Matrix = number[]; // column-major, as WebGL

const RAD = Math.PI / 180;

function times(a: Matrix, b: Matrix): Matrix {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) out[4 * c + r] += a[4 * k + r] * b[4 * c + k];
  return out;
}

function perspective(fovDeg: number, aspect: number, near: number, far: number): Matrix {
  const f = 1 / Math.tan((fovDeg * RAD) / 2);
  const depth = 1 / (near - far);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (near + far) * depth, -1, 0, 0, 2 * near * far * depth, 0]; // prettier-ignore
}

/** The eye `distance` from the origin, pitched from straight down. */
function pitched(pitchDeg: number, distance: number): Matrix {
  const [s, c] = [Math.sin(pitchDeg * RAD), Math.cos(pitchDeg * RAD)];
  return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, -distance, 1];
}

const clip = (m: Matrix, [x, y, z]: Vec3) => ({
  z: m[2] * x + m[6] * y + m[10] * z + m[14],
  w: m[3] * x + m[7] * y + m[11] * z + m[15]
});

const PITCH = 60;
const DISTANCE = 1500;
const m = times(perspective(37, 1.5, 20, 9000), pitched(PITCH, DISTANCE));
const eye: Vec3 = [0, -DISTANCE * Math.sin(PITCH * RAD), DISTANCE * Math.cos(PITCH * RAD)];
const p: Vec3 = [120, 340, 55];
/** The point on p's ray at `share` of its eye depth. */
const onRay = (share: number) => p.map((v, k) => eye[k] + (v - eye[k]) * share) as Vec3;

describe('depthNudge', () => {
  it('nudges as moving the eye would', () => {
    const q = onRay(0.98);
    expect(clip(m, q).w).toBeCloseTo(clip(m, p).w * 0.98, 6);
    expect((clip(m, p).z + depthNudge(m, 0.02)) / clip(m, p).w).toBeCloseTo(
      clip(m, q).z / clip(m, q).w,
      6
    );
  });

  it('nudges farther for a negative share, and not at all for 0', () => {
    const q = onRay(1.05);
    expect((clip(m, p).z + depthNudge(m, -0.05)) / clip(m, p).w).toBeCloseTo(
      clip(m, q).z / clip(m, q).w,
      6
    );
    expect(clip(m, p).z + depthNudge(m, 0)).toBe(clip(m, p).z);
  });

  it('is the same for a matrix in tile units', () => {
    // 8,192 units a tile of 970 m, y south, the origin off the tile's corner
    const unitM = 970 / 8192;
    const tile = times(m, [unitM, 0, 0, 0, 0, -unitM, 0, 0, 0, 0, 1, 0, -300, 200, 0, 1]);
    expect(depthNudge(tile, 0.02)).toBeCloseTo(depthNudge(m, 0.02), 6);
  });
});

describe('groundErrorM', () => {
  it('knows the drawn ground’s error', () => {
    expect([12.2, 13, 14, 15.5, 17].map(groundErrorM)).toEqual([9.7, 5.4, 3.7, 2.2, 2.2]);
  });

  it('is linear between and flat below', () => {
    expect(groundErrorM(13.5)).toBeCloseTo(4.55, 6);
    expect(groundErrorM(10)).toBe(9.7);
  });
});

describe('nearerShare', () => {
  it('is the error over the depth it stands for at the centre', () => {
    expect(nearerShare(14, 0, 1000)).toBeCloseTo(0.0037, 9);
    expect(nearerShare(14, 60, 1000)).toBeCloseTo(0.0074, 9);
  });

  it('is at most 0.2', () => {
    expect(nearerShare(17, 85, 100)).toBe(0.2);
  });
});
