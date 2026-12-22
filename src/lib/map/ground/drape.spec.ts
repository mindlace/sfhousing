import { describe, expect, it } from 'vitest';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { hillGrid, offset, RUSSIAN_HILL, square } from '../test/hill-grid';
import { DRAPE_STEP_M, drapePath, drapeSheet, SHEET_EDGE_M, splitEdge, type Sheet } from './drape';
import { fromSamples } from './squares';

const waves = hillGrid((e, n) => 60 + 40 * Math.sin(e / 45) * Math.cos(n / 60));

const metresApart = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  Math.hypot((b[0] - a[0]) * M_PER_DEG_LNG, (b[1] - a[1]) * M_PER_DEG_LAT);

const corners = (s: Sheet): [number, number, number][][] =>
  Array.from({ length: s.indices.length / 3 }, (_, t) =>
    [0, 1, 2].map((k) => {
      const v = 3 * s.indices[3 * t + k];
      return [s.positions[v], s.positions[v + 1], s.positions[v + 2]] as [number, number, number];
    })
  );

/** The most a sheet is off the ground plus its offset, read at 66 points of each triangle. */
function worstGap(s: Sheet, g: GroundGrid, offsetM: number): number {
  let worst = 0;
  for (const [a, b, c] of corners(s))
    for (let i = 0; i <= 10; i++)
      for (let j = 0; i + j <= 10; j++) {
        const at = (k: number) => (a[k] * i + b[k] * j + c[k] * (10 - i - j)) / 10;
        worst = Math.max(worst, Math.abs(at(2) - offsetM - groundAt(g, at(0), at(1))));
      }
  return worst;
}

/** Signed plan area, square metres; counter-clockwise from above is positive. */
const areaM2 = ([a, b, c]: [number, number, number][]) =>
  (((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) *
    (M_PER_DEG_LNG * M_PER_DEG_LAT)) /
  2;
const totalArea = (s: Sheet) => corners(s).reduce((sum, t) => sum + areaM2(t), 0);

/** The points a sheet has on the north-south line `eastM` from the centre, south to north. */
function pointsOnLine(s: Sheet, eastM: number): number[][] {
  const lng = offset(eastM, 0)[0];
  const out: number[][] = [];
  for (let v = 0; v < s.positions.length; v += 3)
    if (s.positions[v] === lng) out.push([...s.positions.subarray(v, v + 3)]);
  return out.sort((a, b) => a[1] - b[1]);
}

/** Edges that only one triangle has: a sheet's rim, and any crack inside it. */
function openEdges(s: Sheet): [number, number][] {
  const seen = new Map<string, [number, number]>();
  for (let t = 0; t < s.indices.length; t += 3)
    for (let k = 0; k < 3; k++) {
      const a = s.indices[t + k];
      const b = s.indices[t + ((k + 1) % 3)];
      if (!seen.delete(`${b} ${a}`)) seen.set(`${a} ${b}`, [a, b]);
    }
  return [...seen.values()];
}

/** The points a sheet should have on its rim: each ring's own and `splitEdge`'s. */
const rimOf = (g: GroundGrid, rings: number[][][]) =>
  rings
    .flatMap((ring) =>
      ring
        .slice(1)
        .flatMap((to, k) => [
          ring[k],
          ...splitEdge(g, ring[k] as [number, number], to as [number, number])
        ])
    )
    .map((p) => p.slice(0, 2).join(' '))
    .sort();
const openRim = (s: Sheet) =>
  openEdges(s)
    .map(([a]) => `${s.positions[3 * a]} ${s.positions[3 * a + 1]}`)
    .sort();

const ringArea = (ring: number[][]) =>
  Math.abs(
    ring
      .slice(1, -1)
      .reduce(
        (sum, p, k) => sum + areaM2([ring[0], p, ring[k + 2]] as [number, number, number][]),
        0
      )
  );
const polygonArea = ([outer, ...holes]: number[][][]) =>
  ringArea(outer) - holes.reduce((sum, h) => sum + ringArea(h), 0);

/** A closed strip through the centre, turned from east by `turnDeg`. */
function strip(lengthM: number, widthM: number, turnDeg: number): [number, number][] {
  const [c, s] = [Math.cos((turnDeg * Math.PI) / 180), Math.sin((turnDeg * Math.PI) / 180)];
  const [u, v] = [lengthM / 2, widthM / 2];
  return [[-u, -v], [u, -v], [u, v], [-u, v], [-u, -v]].map(([a, b]) => offset(a * c - b * s, a * s + b * c)); // prettier-ignore
}

/** A closed ring of `count` points (even), in and out between two radii. */
function gear(eastM: number, northM: number, radiusM: number, count: number): [number, number][] {
  return Array.from({ length: count + 1 }, (_, k) => {
    const turn = (2 * Math.PI * (k % count)) / count;
    const r = radiusM * (k % 2 ? 0.8 : 1);
    return offset(eastM + r * Math.cos(turn), northM + r * Math.sin(turn));
  });
}

const manySided = [gear(0, 0, 140, 48), gear(-50, 10, 30, 14), gear(55, -20, 25, 10)];
/** What the 1 m bar is held to: a square, two strips and a many-sided ring with holes. */
const shapes: [string, [number, number][][]][] = [
  ['a 300 m square', [square(0, 0, 300)]],
  ['a 250 x 1 m strip', [strip(250, 1, 0)]],
  ['a 250 x 1 m strip on the slant', [strip(250, 1, 37)]],
  ['a 0.3 m strip', [strip(250, 0.3, 118)]],
  ['a 48-sided ring with two holes', manySided]
];

/** Four samples are off a plane by this much; a sheet can be a quarter of it off between them. */
function worstTwistM(g: GroundGrid): number {
  let worst = 0;
  for (let k = 0; k + g.width + 1 < g.dm.length; k++)
    if ((k + 1) % g.width !== 0)
      worst = Math.max(
        worst,
        Math.abs(g.dm[k] - g.dm[k + 1] - g.dm[k + g.width] + g.dm[k + g.width + 1]) / 10
      );
  return worst;
}

describe('hillGrid', () => {
  it('holds the formula at a place, in metres from the centre', () => {
    const g = hillGrid((e, n) => 100 + e / 4 - n / 10);
    expect(groundAt(g, ...RUSSIAN_HILL)).toBeCloseTo(100, 0);
    expect(groundAt(g, ...offset(200, -300))).toBeCloseTo(180, 0);
    const twinPeaks: [number, number] = [-122.4477, 37.7544];
    const away = hillGrid((e) => 280 + e / 10, { at: twinPeaks, spanM: 300 });
    expect(groundAt(away, ...offset(100, 0, twinPeaks))).toBeCloseTo(290, 0);
    expect(away.width).toBeLessThan(g.width / 3);
  });
});

describe('drapePath', () => {
  it('resamples a path and follows a crest between its ends', () => {
    const g = hillGrid((e) => 50 - Math.abs(e) / 2);
    const p = drapePath(g, [offset(-40, 0), offset(40, 0)], 0.25);
    expect(p.length).toBeGreaterThanOrEqual(11);
    expect(Math.max(...p.map((v) => v[2]))).toBeGreaterThan(49);
    for (let i = 1; i < p.length; i++)
      expect(metresApart(p[i - 1], p[i])).toBeLessThanOrEqual(DRAPE_STEP_M + 1e-6);
    for (const [lng, lat, z] of p) expect(z).toBeCloseTo(groundAt(g, lng, lat) + 0.25, 9);
  });

  it('keeps the points it is given and carries their own z', () => {
    const g = hillGrid(() => 30);
    const path = [
      [...offset(0, 0), 2],
      [...offset(16, 0), 4],
      [...offset(16, 3), 4]
    ];
    const p = drapePath(g, path, 1);
    expect(p.map((v) => v[2])).toEqual([33, 34, 35, 35]);
    expect([p[0], p[2], p[3]].map((v) => v.slice(0, 2))).toEqual(path.map((v) => v.slice(0, 2)));
  });

  it('adds no points and uses ground 0 with no grid', () => {
    const [a, b] = [offset(0, 0), offset(80, 0)];
    expect(drapePath(null, [a, [...b, 3]], 0.25)).toEqual([
      [...a, 0.25],
      [...b, 3.25]
    ]);
    expect(drapePath(waves, [], 0.25)).toEqual([]);
  });
});

describe('drapeSheet', () => {
  it.each(shapes)('keeps every point of %s within 1 m of the ground', (_, rings) => {
    const s = drapeSheet(waves, rings, 12);
    expect(worstGap(s, waves, 12)).toBeLessThanOrEqual(1);
    expect(totalArea(s) / polygonArea(rings)).toBeCloseTo(1, 3);
    expect(openRim(s)).toEqual(rimOf(waves, rings));
  });

  it('gives two sheets that share an edge the same points on it', () => {
    const east = drapeSheet(waves, [square(50, 0, 100)], 12);
    const west = drapeSheet(waves, [square(-50, 0, 100)], 12);
    expect(pointsOnLine(east, 0)).toEqual(pointsOnLine(west, 0));
    expect(pointsOnLine(east, 0).length).toBeGreaterThan(4);
  });

  it('has no crack inside it, faces up and leaves its hole open', () => {
    const outer = square(0, 0, 300);
    const s = drapeSheet(waves, [outer, square(20, 10, 80)], 0);
    expect(corners(s).every((t) => areaM2(t) > 0)).toBe(true);
    expect(totalArea(s)).toBeCloseTo(300 * 300 - 80 * 80, 0);
    const rimM = openEdges(s).reduce(
      (sum, [a, b]) => sum + metresApart(s.positions.subarray(3 * a), s.positions.subarray(3 * b)),
      0
    );
    expect(rimM).toBeCloseTo(4 * 300 + 4 * 80, 3);
    const reversed = drapeSheet(waves, [[...outer].reverse()], 0);
    expect(corners(reversed).every((t) => areaM2(t) > 0)).toBe(true);
  });

  it('cuts level ground only along the largest squares', () => {
    const level = hillGrid(() => 30);
    // from samples 9 to 15: inside one square of 8
    const [west, south] = fromSamples(level, 9, -15);
    const [east, north] = fromSamples(level, 15, -9);
    const small = drapeSheet(level, [[[west, south], [east, south], [east, north], [west, north]]], 5); // prettier-ignore
    expect(small.indices).toHaveLength(6);
    expect([...small.positions].filter((_, i) => i % 3 === 2)).toEqual([35, 35, 35, 35]);
    const s = drapeSheet(level, [square(0, 0, 300)], 5);
    expect(s.indices.length / 3).toBeLessThan(300);
    for (const [a, b, c] of corners(s))
      expect(Math.max(metresApart(a, b), metresApart(b, c), metresApart(c, a))).toBeLessThanOrEqual(
        SHEET_EDGE_M * Math.SQRT2
      );
  });

  // the bound is a quarter of the worst twist between four samples, or 1 m
  it.each([
    ['a cliff', (e: number) => (e < 3 ? 0 : 80), 1],
    ['a cliff on the slant', (e: number, n: number) => (e + 0.4 * n < 3 ? 0 : 80), 20],
    [
      '5 m steps',
      (e: number, n: number) => 50 + 5 * Math.floor(e / 20) + 5 * Math.floor((n + e / 3) / 30),
      1.25
    ],
    [
      'rough ground',
      (e: number, n: number) =>
        50 + 6 * Math.sin(Math.floor(e / 5) * 12.9) * Math.sin(Math.floor(n / 5) * 78.2),
      6
    ]
  ])('ends on %s, whole and joined', (_, heightAt, boundM) => {
    const g = hillGrid(heightAt);
    expect(Math.max(1, worstTwistM(g) / 4)).toBeLessThanOrEqual(boundM);
    for (const [, rings] of shapes) {
      const s = drapeSheet(g, rings, 0);
      // 1 mm over: a side is straight in lng/lat and a square in Mercator, micrometres apart
      expect(worstGap(s, g, 0)).toBeLessThanOrEqual(boundM + 1e-3);
      expect(totalArea(s) / polygonArea(rings)).toBeCloseTo(1, 3);
      expect(openRim(s)).toEqual(rimOf(g, rings));
    }
  });

  it('joins two sheets along a slanted edge on rough ground, heights and all', () => {
    const g = hillGrid((e, n) => 50 + 9 * Math.sin(e / 6) * Math.cos(n / 5));
    const [a, b] = [offset(-70, -31), offset(64, 48)];
    const between = new Set([a, ...splitEdge(g, a, b), b].map((p) => p.join(' ')));
    const [left, right] = [offset(-60, 90), offset(50, -80)].map((c) => {
      const s = drapeSheet(g, [[a, b, c, a]], 3);
      return openEdges(s)
        .map(([v]) => [...s.positions.subarray(3 * v, 3 * v + 3)])
        .filter((p) => between.has(p.slice(0, 2).join(' ')))
        .sort((p, q) => p[0] - q[0]);
    });
    expect(left).toHaveLength(between.size);
    expect(left).toEqual(right);
  });

  it('is whole when its corners and edges are on the squares’ own lines', () => {
    const at = (points: [number, number][]) =>
      points.map(([i, j]) => fromSamples(waves, 100 + i, -100 - j));
    // corners on samples; edges along lines, and through samples on the slant
    const rings = [
      at([[0, 0], [24, 0], [16, 8], [24, 16], [8, 24], [0, 16], [0, 0]]), // prettier-ignore
      at([
        [4, 4],
        [4, 12],
        [12, 12],
        [12, 4],
        [4, 4]
      ])
    ];
    const s = drapeSheet(waves, rings, 0);
    expect(totalArea(s) / polygonArea(rings)).toBeCloseTo(1, 3);
    expect(openRim(s)).toEqual(rimOf(waves, rings));
    expect(worstGap(s, waves, 0)).toBeLessThanOrEqual(1);
  });

  it('leaves a hole open that touches the outline at a corner', () => {
    const outer = square(0, 0, 20);
    const hole = [outer[0], offset(3, -2), offset(-2, 5), outer[0]];
    const s = drapeSheet(waves, [outer, hole], 0);
    expect(totalArea(s) / polygonArea([outer, hole])).toBeCloseTo(1, 3);
    expect(corners(s).every((t) => areaM2(t) > -1e-6)).toBe(true);
  });

  it('is empty for a ring that encloses nothing', () => {
    const s = drapeSheet(waves, [[offset(0, 0), offset(10, 0), offset(0, 0)]], 0);
    expect([s.positions.length, s.indices.length]).toEqual([0, 0]);
    expect(drapeSheet(waves, [], 0).indices).toHaveLength(0);
  });
});

describe('splitEdge', () => {
  it('gives a sheet’s own points between two ends, in order from the first', () => {
    const [a, b] = [offset(0, -50), offset(0, 50)];
    const points = splitEdge(waves, a, b);
    const onSheet = pointsOnLine(drapeSheet(waves, [square(50, 0, 100)], 0), 0);
    expect([a, ...points, b]).toEqual(onSheet.map((p) => p.slice(0, 2)));
    expect(splitEdge(waves, b, a)).toEqual([...points].reverse());
  });

  it('splits an edge only where it passes between squares', () => {
    const level = hillGrid(() => 30);
    const ends = (x: number, y: number) => fromSamples(level, x, y);
    expect(splitEdge(level, ends(9.2, -14), ends(15.3, -9.5))).toEqual([]);
    const across = splitEdge(level, ends(9, -12), ends(35, -12));
    expect(across.map(([lng]) => lng)).toEqual(
      [16, 24, 32].map((x) => expect.closeTo(ends(x, -12)[0], 9))
    );
  });
});
