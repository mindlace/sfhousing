import { describe, expect, it } from 'vitest';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { hillGrid, offset, RUSSIAN_HILL, square } from '../test/hill-grid';
import { DRAPE_STEP_M, drapePath, drapeSheet, SHEET_EDGE_M, splitEdge, type Sheet } from './drape';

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
  it('keeps every point of a 300 m sheet within 1 m of the ground', () => {
    const s = drapeSheet(waves, [square(0, 0, 300)], 12);
    expect(worstGap(s, waves, 12)).toBeLessThanOrEqual(1);
    expect(totalArea(s)).toBeCloseTo(300 * 300, 0);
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

  it('splits only for length on level ground', () => {
    const level = hillGrid(() => 30);
    const small = drapeSheet(level, [square(0, 0, 20)], 5);
    expect(small.indices).toHaveLength(6);
    expect([...small.positions].filter((_, i) => i % 3 === 2)).toEqual([35, 35, 35, 35]);
    for (const [a, b, c] of corners(drapeSheet(level, [square(0, 0, 200)], 5)))
      expect(Math.max(metresApart(a, b), metresApart(b, c), metresApart(c, a))).toBeLessThanOrEqual(
        SHEET_EDGE_M
      );
  });

  it('puts a vertex on a knoll that no edge crosses', () => {
    // 9 m across, at the centre of either half of a 20 m square whichever way it is cut
    const knolls = [-10 / 3, 10 / 3].flatMap((e) => [-10 / 3, 10 / 3].map((n) => [e, n]));
    const side = square(0, 0, 20);
    const whole = drapeSheet(
      hillGrid(() => 40),
      [side],
      0
    );
    const cut = corners(whole)[0].map(([lng, lat]) => [lng, lat]);
    const centre = [0, 1].map((k) => (cut[0][k] + cut[1][k] + cut[2][k]) / 3);
    const [knollE, knollN] = knolls.find(([e, n]) => metresApart(offset(e, n), centre) < 0.1)!;
    const g = hillGrid((e, n) => 40 + Math.max(0, 4.5 - Math.hypot(e - knollE, n - knollN)));
    const s = drapeSheet(g, [side], 0);
    expect(Math.max(...[...s.positions].filter((_, i) => i % 3 === 2))).toBeGreaterThan(41);
    expect(s.indices.length).toBeGreaterThan(whole.indices.length);
  });

  it('ends on a cliff and on rough ground, joined inside and at its rim', () => {
    const cliff = hillGrid((e) => (e < 3 ? 0 : 80));
    // steps of up to 12 m every 5 m
    const rough = hillGrid(
      (e, n) => 6 * Math.sin(Math.floor(e / 5) * 12.9) * Math.sin(Math.floor(n / 5) * 78.2) + 50
    );
    const ring = square(0, 0, 300);
    for (const g of [cliff, rough]) {
      const s = drapeSheet(g, [ring], 0);
      expect(s.indices.length / 3).toBeLessThan(30_000);
      expect(totalArea(s)).toBeCloseTo(300 * 300, 0);
      const rim = ring.slice(1).flatMap((to, k) => [ring[k], ...splitEdge(g, ring[k], to)]);
      const onRim = openEdges(s).map(([a]) => `${s.positions[3 * a]} ${s.positions[3 * a + 1]}`);
      expect(onRim.sort()).toEqual(rim.map((p) => p.join(' ')).sort());
    }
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

  it('leaves an edge under the grid’s spacing whole, whatever the ground', () => {
    const cliff = hillGrid((e) => (e < 1 ? 0 : 80));
    expect(splitEdge(cliff, offset(0, 0), offset(3.9, 0))).toEqual([]);
    expect(splitEdge(cliff, offset(0, 0), offset(8, 0)).length).toBeGreaterThan(0);
  });
});
