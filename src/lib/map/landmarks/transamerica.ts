// The Transamerica Pyramid, measured from slices of the 2023 USGS LiDAR
// (docs/superpowers/design/2026-12-22-landmark-models/README.md). Model x runs along the
// building's own east side; its placement turns it.
import type { ModelMesh } from '../mesh/lot-control';
import { SolidBuilder, type Vec2, type Vec3 } from './solid';

/** Half the shaft's width at a height: one straight taper from the 6th floor to the tip. */
const TOP_M = 260.4;
const half = (z: number) => 24.72 - 0.0901 * z;

const square = (h: number): Vec2[] => {
  // The corners are cut back a little, as the slices show.
  const c = h * 0.04;
  return [
    [-h + c, -h],
    [h - c, -h],
    [h, -h + c],
    [h, h - c],
    [h - c, h],
    [-h + c, h],
    [-h, h - c],
    [-h, -h + c]
  ];
};

/** The base's struts: six triangles a side, from feet on the ring beam to the shaft's edge. */
const APEX_M = 19.5;
const FOOT_M = 6.6;
const APEX_HALF = 21.9;
const FOOT_HALF = 26.4;
const PER_SIDE = 6;
const STRUT_M = 1.7;

/** The two wings: vertical outer faces that leave the taper about halfway up. */
const WING_OUT = 13.7;
const WING_HALF = 3.5;
const WING_FROM_M = 122;
const WING_TOP_M = 206;

export function transamericaModel(): ModelMesh {
  const s = new SolidBuilder();
  // The shaft and spire, down to the top of the struts.
  s.loft([
    { z: APEX_M - 1, ring: square(half(APEX_M)) },
    { z: TOP_M - 1, ring: square(half(TOP_M - 1)) },
    { z: TOP_M, ring: square(0.5) }
  ]);
  // The lobby behind the struts, and the ring beam their feet stand on.
  s.box(-19, -19, 19, 19, 0, APEX_M);
  const beam = FOOT_HALF + 0.8;
  for (const sign of [-1, 1]) {
    const [lo, hi] = [sign * beam, sign * (beam - 1.6)].sort((a, b) => a - b);
    s.box(-beam, lo, beam, hi, FOOT_M - 0.6, FOOT_M + 0.4);
    s.box(lo, -beam + 1.6, hi, beam - 1.6, FOOT_M - 0.6, FOOT_M + 0.4);
  }
  // `along` a side and `out` from the centre, turned to each of the four sides.
  const turns: ((along: number, out: number, z: number) => Vec3)[] = [
    (a, o, z) => [a, -o, z],
    (a, o, z) => [o, a, z],
    (a, o, z) => [-a, o, z],
    (a, o, z) => [-o, -a, z]
  ];
  for (const turn of turns) {
    for (let i = 0; i < PER_SIDE; i++) {
      const foot = (k: number) => FOOT_HALF * ((2 * k) / PER_SIDE - 1);
      const apex = turn(APEX_HALF * ((2 * i) / (PER_SIDE - 1) - 1), APEX_HALF, APEX_M);
      s.bar(turn(foot(i), FOOT_HALF, FOOT_M), apex, STRUT_M);
      s.bar(turn(foot(i + 1), FOOT_HALF, FOOT_M), apex, STRUT_M);
      s.bar(turn(foot(i), FOOT_HALF, 0), turn(foot(i), FOOT_HALF, FOOT_M), STRUT_M);
    }
  }
  s.box(-WING_OUT, -WING_HALF, WING_OUT, WING_HALF, WING_FROM_M, WING_TOP_M);
  // The one-storey wing on the building's east side, on the same lot.
  s.box(26.4, -10.3, 37.3, 10, 0, 6.7);
  return s.build();
}
