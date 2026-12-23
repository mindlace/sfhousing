// Salesforce Tower, measured from slices of the 2023 USGS LiDAR
// (docs/superpowers/design/2026-12-22-landmark-models/README.md). Its plan has four equal sides,
// so a level is the eighth from a corner to the middle of a face, turned and mirrored.
import type { ModelMesh } from '../mesh/lot-control';
import { SolidBuilder, type Level, type Vec2 } from './solid';

const STEP_DEG = 7.5;

/** Metres from the axis at each STEP_DEG from a corner (due east) to the middle of a face. */
const LEVELS: readonly { z: number; r: readonly number[] }[] = [
  { z: 0, r: [31.6, 30.7, 29.3, 28.2, 27.5, 27.0, 26.8] },
  { z: 120, r: [31.2, 30.4, 28.9, 27.9, 27.1, 26.8, 26.7] },
  { z: 160, r: [31.1, 30.2, 28.7, 27.7, 26.9, 26.5, 26.5] },
  { z: 180, r: [30.7, 29.7, 28.3, 27.3, 26.5, 26.3, 26.1] },
  { z: 200, r: [30.3, 29.3, 27.9, 27.0, 26.2, 25.9, 25.7] },
  { z: 220, r: [29.5, 28.5, 27.2, 26.3, 25.5, 25.2, 25.1] },
  { z: 240, r: [28.5, 27.7, 26.5, 25.5, 24.9, 24.5, 24.3] },
  { z: 260, r: [26.9, 26.1, 25.0, 24.1, 23.5, 23.1, 23.0] },
  { z: 270, r: [25.9, 25.2, 24.1, 23.3, 22.7, 22.4, 22.3] },
  { z: 280, r: [24.7, 24.1, 23.1, 22.3, 21.7, 21.5, 21.3] },
  // The crown: a narrow slot runs up the middle of each face.
  { z: 290, r: [23.3, 22.7, 21.9, 21.1, 20.7, 20.5, 19.5] },
  { z: 300, r: [21.5, 21.1, 20.5, 19.7, 19.3, 19.1, 18.3] },
  { z: 310, r: [19.5, 19.1, 18.4, 17.9, 17.5, 17.3, 16.5] },
  { z: 318, r: [17.8, 17.5, 16.9, 16.1, 15.7, 15.5, 15.1] },
  { z: 326.1, r: [15.5, 15.3, 14.8, 14.3, 13.9, 13.7, 13.2] }
];

function level({ z, r }: (typeof LEVELS)[number]): Level {
  const eighth = r.length - 1;
  const ring: Vec2[] = [];
  for (let i = 0; i < 8 * eighth; i++) {
    const k = i % (2 * eighth);
    const radius = r[k <= eighth ? k : 2 * eighth - k];
    const a = (i * STEP_DEG * Math.PI) / 180;
    ring.push([radius * Math.cos(a), radius * Math.sin(a)]);
  }
  return { z, ring };
}

export function salesforceModel(): ModelMesh {
  const s = new SolidBuilder();
  s.loft(LEVELS.map(level), { smooth: true });
  return s.build();
}
