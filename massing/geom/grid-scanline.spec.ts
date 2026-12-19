import { describe, expect, it } from 'vitest';
import { rngFor, type Rng } from '../lib/rng';
import type { Pt, Ring } from './frame';
import { rasterize, storiesOf, type HeightGrid } from './grid';
import type { Column, Massing } from './massing';
import { boundsOf, pointInPolygon, pointInRing } from './rings';

// The raster as it was made before the scanline: each cell centre tested against each ring. Kept
// here as the reference the scanline must match cell for cell and value for value.
function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

const nearest = (p: Pt, edges: [Pt, Pt][]): number =>
  edges.reduce((best, [a, b]) => Math.min(best, segmentDistance(p, a, b)), Infinity);

function rasterizeByCell(m: Massing, lotOuter: Ring, streetSides: boolean[]): HeightGrid {
  const bounds = boundsOf([lotOuter]);
  const diagonalM = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  const cellM = 1;
  const nx = Math.max(1, Math.ceil(bounds.maxX / cellM - 1e-9));
  const ny = Math.max(1, Math.ceil(bounds.maxY / cellM - 1e-9));
  const cells = nx * ny;
  const grid: HeightGrid = {
    cellM,
    nx,
    ny,
    inLot: new Uint8Array(cells),
    top: new Float32Array(cells),
    stories: new Uint8Array(cells),
    toStreet: new Float32Array(cells),
    toSide: new Float32Array(cells),
    toRear: new Float32Array(cells)
  };
  const edges = lotOuter.map((a, i): [Pt, Pt] => [a, lotOuter[(i + 1) % lotOuter.length]]);
  const street = edges.filter((_, i) => streetSides[i]);
  const side = edges.filter((_, i) => !streetSides[i]);
  let rear = edges[0];
  let rearMid = -Infinity;
  let rearLength = 0;
  for (const [a, b] of edges) {
    const mid = (a[1] + b[1]) / 2;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length === 0) continue;
    if (mid > rearMid + 1e-9 || (Math.abs(mid - rearMid) <= 1e-9 && length > rearLength)) {
      rear = [a, b];
      rearMid = mid;
      rearLength = length;
    }
  }
  const columns = m.columns.map((c) => ({ ...c, bounds: boundsOf(c.rings.slice(0, 1)) }));
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const p: Pt = [(i + 0.5) * cellM, (j + 0.5) * cellM];
      if (!pointInRing(p, lotOuter)) continue;
      const k = j * nx + i;
      grid.inLot[k] = 1;
      let topM = 0;
      for (const c of columns) {
        const b = c.bounds;
        if (p[0] < b.minX || p[0] > b.maxX || p[1] < b.minY || p[1] > b.maxY) continue;
        if (pointInPolygon(p, c.rings)) {
          topM = c.topM;
          break;
        }
      }
      grid.top[k] = topM;
      grid.stories[k] = storiesOf(topM);
      grid.toStreet[k] = street.length ? nearest(p, street) : diagonalM;
      grid.toSide[k] = side.length ? nearest(p, side) : diagonalM;
      grid.toRear[k] = segmentDistance(p, rear[0], rear[1]);
    }
  }
  return grid;
}

const FIELDS = ['inLot', 'top', 'stories', 'toStreet', 'toSide', 'toRear'] as const;

/** The first difference between two grids, or '' when they are the same to the bit. */
function differenceOf(a: HeightGrid, b: HeightGrid): string {
  if (a.nx !== b.nx || a.ny !== b.ny) return `size ${a.nx}x${a.ny} against ${b.nx}x${b.ny}`;
  for (const field of FIELDS)
    for (let k = 0; k < a.nx * a.ny; k++)
      if (!Object.is(a[field][k], b[field][k]))
        return `${field} at cell ${k}: ${a[field][k]} against ${b[field][k]}`;
  return '';
}

type Snap = 'free' | 'centres' | 'whole' | 'mixed';

function snapped(rng: Rng, value: number, snap: Snap): number {
  const way =
    snap === 'mixed' ? (['free', 'centres', 'whole'] as const)[Math.floor(rng() * 3)] : snap;
  if (way === 'centres') return Math.floor(value) + 0.5;
  if (way === 'whole') return Math.round(value);
  return value;
}

/** A ring about (cx, cy): convex, or a star (concave) when `concave`; vertices maybe snapped. */
function polygonAbout(
  rng: Rng,
  cx: number,
  cy: number,
  radius: number,
  concave: boolean,
  snap: Snap
): Ring {
  const n = 3 + Math.floor(rng() * 9);
  const angles = Array.from({ length: n }, () => rng() * Math.PI * 2).sort((a, b) => a - b);
  return angles.map((angle, k) => {
    const r = concave && k % 2 ? radius * (0.2 + rng() * 0.4) : radius * (0.7 + rng() * 0.3);
    return [
      Math.max(0, snapped(rng, cx + Math.cos(angle) * r, snap)),
      Math.max(0, snapped(rng, cy + Math.sin(angle) * r, snap))
    ];
  });
}

/** A thin strip: rotated, or lying along the line through a row or a column of centres. */
function sliver(rng: Rng, size: number): Ring {
  const width = [0, 1e-9, 1e-4, 0.01, 0.05][Math.floor(rng() * 5)];
  const length = 1 + rng() * size * 0.6;
  const x0 = rng() * size * 0.5;
  const y0 = rng() * size * 0.5;
  const kind = Math.floor(rng() * 3);
  if (kind === 0) {
    const y = Math.floor(y0) + 0.5;
    return [
      [x0, y],
      [x0 + length, y],
      [x0 + length, y + width],
      [x0, y + width]
    ];
  }
  if (kind === 1) {
    const x = Math.floor(x0) + 0.5;
    return [
      [x, y0],
      [x + width, y0],
      [x + width, y0 + length],
      [x, y0 + length]
    ];
  }
  const angle = rng() * Math.PI;
  const [ux, uy] = [Math.cos(angle), Math.sin(angle)];
  return [
    [x0, y0],
    [x0 + ux * length, y0 + uy * length],
    [x0 + ux * length - uy * width, y0 + uy * length + ux * width],
    [x0 - uy * width, y0 + ux * width]
  ];
}

interface Case {
  lot: Ring;
  streetSides: boolean[];
  massing: Massing;
}

function caseOf(rng: Rng): Case {
  const size = 4 + rng() * 36;
  const snaps: Snap[] = ['free', 'centres', 'whole', 'mixed'];
  const snap = snaps[Math.floor(rng() * snaps.length)];
  const lot =
    rng() < 0.2
      ? ([
          [0, 0],
          [snapped(rng, size, snap), 0],
          [snapped(rng, size, snap), snapped(rng, size * 0.8, snap)],
          [0, snapped(rng, size * 0.8, snap)]
        ] as Ring)
      : polygonAbout(rng, size / 2, size / 2, size / 2, rng() < 0.5, snap);
  const columns: Column[] = [];
  const count = Math.floor(rng() * 6);
  for (let c = 0; c < count; c++) {
    const topM = [0, 2.4, 3, 9.3, rng() * 40][Math.floor(rng() * 5)];
    const kind = rng();
    if (kind < 0.25) {
      columns.push({ rings: [sliver(rng, size)], topM });
      continue;
    }
    const cx = rng() * size;
    const cy = rng() * size;
    const radius = 1 + rng() * size * 0.4;
    const outer = polygonAbout(rng, cx, cy, radius, rng() < 0.5, snap);
    const rings: Ring[] = [outer];
    if (kind < 0.6) {
      const holes = 1 + Math.floor(rng() * 2);
      for (let h = 0; h < holes; h++)
        rings.push(polygonAbout(rng, cx, cy, radius * 0.4, false, snap).reverse());
    }
    columns.push({ rings, topM });
  }
  return { lot, streetSides: lot.map(() => rng() < 0.4), massing: { columns } };
}

describe('the scanline raster', () => {
  it('gives every cell and value the cell-by-cell raster gives, over 2,000 generated lots', () => {
    const rng = rngFor('grid', 'scanline');
    let built = 0;
    let onCentres = 0;
    const differences: string[] = [];
    for (let k = 0; k < 2000; k++) {
      const { lot, streetSides, massing } = caseOf(rng);
      const scan = rasterize(massing, lot, streetSides);
      const reference = rasterizeByCell(massing, lot, streetSides);
      const difference = differenceOf(scan, reference);
      if (difference) differences.push(`case ${k}: ${difference}`);
      built += reference.top.filter((t) => t > 0).length;
      const rings = [lot, ...massing.columns.flatMap((c) => c.rings)];
      if (rings.some((ring) => ring.some(([x, y]) => x % 1 === 0.5 && y % 1 === 0.5))) onCentres++;
    }
    expect(differences).toEqual([]);
    // the cases reach built cells and rings with corners on cell centres
    expect(built).toBeGreaterThan(20_000);
    expect(onCentres).toBeGreaterThan(500);
  });

  it('matches on a ring whose edges run along a row of centres and through them', () => {
    const lot: Ring = [
      [0.5, 0.5],
      [9.5, 0.5],
      [9.5, 4.5],
      [5.5, 4.5],
      [5.5, 8.5],
      [0.5, 8.5]
    ];
    const massing: Massing = {
      columns: [
        {
          rings: [
            [
              [0.5, 0.5],
              [5.5, 0.5],
              [5.5, 5.5],
              [0.5, 5.5]
            ],
            [
              [2.5, 2.5],
              [2.5, 3.5],
              [3.5, 3.5],
              [3.5, 2.5]
            ]
          ],
          topM: 9.3
        }
      ]
    };
    const sides = lot.map((_, i) => i === 0);
    const scan = rasterize(massing, lot, sides);
    expect(differenceOf(scan, rasterizeByCell(massing, lot, sides))).toBe('');
    expect(scan.inLot.some((v) => v === 1)).toBe(true);
  });
});
