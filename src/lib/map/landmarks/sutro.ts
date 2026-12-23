// Sutro Tower, measured from the 2023 USGS LiDAR and the published dimensions
// (docs/superpowers/design/2026-12-22-landmark-models/README.md): three legs that draw in to a
// waist and spread again, five belts, crossed braces, three masts, and the building at its foot.
import type { ModelMesh } from '../mesh/lot-control';
import { SolidBuilder, mix, type Vec2, type Vec3 } from './solid';

/** The leg triangle's side by height: 150 ft at the ground, 60 ft at the waist, 100 ft on top. */
const SIDES: readonly Vec2[] = [
  [0, 45.7],
  [169, 18.3],
  [233.5, 30.0]
];
/** One leg stands due west of the centre, the others 120° round. */
const LEG_ANGLES = [180, 60, -60].map((d) => (d * Math.PI) / 180);
const LEG_RADIUS = 1.75;
/** A ring just over what is drawn as the model's foot (0.05 m), which goes straight down. */
const LEG_FOOT_M = 0.06;
const BRACE_M = 0.55;
const MAST_TOP_M = 297.8;

/** Belts: solid boxes round the triangle, but the top one, which is an open truss. */
const BELTS: readonly Vec2[] = [
  [53.5, 58],
  [112.5, 117.5],
  [167, 171],
  [197, 201],
  [228, 233.5]
];

/** The transmitter building, by the roof heights the LiDAR shows: x0, y0, x1, y1, top. */
const BUILDING: readonly (readonly [number, number, number, number, number])[] = [
  [21, -4, 34, 15, 9.5],
  [30.5, -14, 46.5, 7.5, 9.5],
  [10.5, -26, 33, -20, 12.5],
  [22.5, -35, 44, -26, 9],
  [30.5, -26, 62.5, -13.5, 9.5],
  [33.5, -26, 40.5, -11.5, 13]
];

/** The low buildings round it on the same lot, as the map's boxes draw them: top, then the ring. */
const SHEDS: readonly { top: number; ring: readonly Vec2[] }[] = [
  {
    top: 3,
    ring: [
      [3.3, 29.7],
      [4.3, 25],
      [14.5, 27.4],
      [13.5, 32.1]
    ]
  },
  {
    top: 3.3,
    ring: [
      [-20.7, -44.6],
      [-9.4, -44.4],
      [-9.6, -38.5],
      [-20.7, -38.9]
    ]
  },
  {
    top: 4.8,
    ring: [
      [-25.9, 16.3],
      [-21.9, 9.7],
      [-4.6, 20.1],
      [-7.5, 27.4]
    ]
  },
  {
    top: 3.8,
    ring: [
      [10.7, -38.9],
      [14, -38.9],
      [14, -34.7],
      [10.7, -34.7]
    ]
  }
];

function side(z: number): number {
  const i = z < SIDES[1][0] ? 0 : 1;
  const [[z0, a], [z1, b]] = [SIDES[i], SIDES[i + 1]];
  return a + ((b - a) * (z - z0)) / (z1 - z0);
}

/** A leg's axis at a height; `inset` metres toward the centre. */
function leg(i: number, z: number, inset = 0): Vec3 {
  const r = side(z) / Math.sqrt(3) - inset;
  return [r * Math.cos(LEG_ANGLES[i]), r * Math.sin(LEG_ANGLES[i]), z];
}

/** A leg's triangular section, a corner pointing out. */
function section(i: number, z: number): Vec2[] {
  const [x, y] = leg(i, z);
  return [0, 120, 240].map((d) => {
    const a = LEG_ANGLES[i] + (d * Math.PI) / 180;
    return [x + LEG_RADIUS * Math.cos(a), y + LEG_RADIUS * Math.sin(a)];
  });
}

/** A beam between two legs, `deep` metres tall and `wide` across, centred on the face. */
function girder(s: SolidBuilder, i: number, j: number, z0: number, z1: number, wide: number) {
  const mid = (z0 + z1) / 2;
  const [a, b] = [leg(i, mid), leg(j, mid)];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const [ox, oy] = [((b[1] - a[1]) / len) * (wide / 2), ((a[0] - b[0]) / len) * (wide / 2)];
  const ring: Vec2[] = [
    [a[0] + ox, a[1] + oy],
    [b[0] + ox, b[1] + oy],
    [b[0] - ox, b[1] - oy],
    [a[0] - ox, a[1] - oy]
  ];
  s.loft([
    { z: z0, ring },
    { z: z1, ring }
  ]);
}

function mast(s: SolidBuilder, x: number, y: number, z0: number, z1: number, r: number) {
  const ring = (k: number): Vec2[] =>
    Array.from({ length: 8 }, (_, i) => {
      const a = (i * Math.PI) / 4;
      return [x + k * Math.cos(a), y + k * Math.sin(a)];
    });
  const step = z0 + (z1 - z0) * 0.8;
  s.loft([
    { z: z0, ring: ring(r) },
    { z: step, ring: ring(r) },
    { z: step + 0.5, ring: ring(r / 2) },
    { z: z1, ring: ring(r / 2) }
  ]);
}

export function sutroModel(): ModelMesh {
  const s = new SolidBuilder();
  const top = BELTS[BELTS.length - 1];
  for (let i = 0; i < 3; i++) {
    s.loft([0, LEG_FOOT_M, SIDES[1][0], top[1]].map((z) => ({ z, ring: section(i, z) })));
    const [x, y] = leg(i, top[1], 0.8);
    mast(s, x, y, top[1], MAST_TOP_M, 0.9);
  }
  for (const [i, j] of [
    [0, 1],
    [1, 2],
    [2, 0]
  ]) {
    for (const [z0, z1] of BELTS.slice(0, -1)) girder(s, i, j, z0, z1, 2.4);
    girder(s, i, j, top[0], top[0] + 0.8, 2.6);
    girder(s, i, j, top[1] - 0.8, top[1], 2.6);
    const panels = 6;
    for (let k = 0; k < panels; k++) {
      const [low, high] = [top[0] + 0.4, top[1] - 0.4];
      const [up, down] = k % 2 ? [high, low] : [low, high];
      s.bar(
        mix(leg(i, up), leg(j, up), k / panels),
        mix(leg(i, down), leg(j, down), (k + 1) / panels),
        BRACE_M
      );
    }
    const floors = [BRACE_M / 2, ...BELTS.map((b) => b[1])];
    BELTS.forEach(([ceiling], b) => {
      s.bar(leg(i, floors[b]), leg(j, ceiling), BRACE_M);
      s.bar(leg(j, floors[b]), leg(i, ceiling), BRACE_M);
    });
  }
  // The antenna outrigger north-east of the top belt, and the fourth, shorter mast.
  const mid = (top[0] + top[1]) / 2;
  s.bar(leg(1, mid), [20.5, 22.5, mid], 2);
  mast(s, -4.5, 5.6, top[1] - 1, 286, 0.7);
  for (const [x0, y0, x1, y1, z] of BUILDING) s.box(x0, y0, x1, y1, 0, z);
  for (const { top: z, ring } of SHEDS) {
    s.loft([
      { z: 0, ring },
      { z, ring }
    ]);
  }
  return s.build();
}
