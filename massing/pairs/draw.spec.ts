import { describe, expect, it } from 'vitest';
import type { Massing } from '../geom/massing';
import { cornerLot, lotOf, rect, rowLot } from '../test/fixtures';
import type { Lot } from '../population/types';
import { triangulateD, TriangulateResult } from 'clipper2-ts';
import type { Pt, Ring } from '../geom/frame';
import { area, region } from '../geom/rings';
import { convexPieces, pairView, silhouetteSvg } from './draw';

const lot: Lot = {
  ...lotOf(rowLot()),
  neighbours: {
    columns: [
      { rings: [rect(-8, 1, 0, 20)], topM: 15.5 },
      { rings: [rect(rowLot().outer[1][0], 0, rowLot().outer[1][0] + 6, 18)], topM: 9.3 }
    ]
  }
};
const width = rowLot().outer[1][0];

const low: Massing = { columns: [{ rings: [rect(0, 0, width, 12)], topM: 9.3 }] };
const tall: Massing = {
  columns: [
    { rings: [rect(0, 0, width, 6)], topM: 6.2 },
    { rings: [rect(0, 6, width, 20)], topM: 31 }
  ]
};

const viewBoxOf = (svg: string): number[] =>
  svg
    .match(/viewBox="([^"]+)"/)![1]
    .split(' ')
    .map(Number);
/** One element a line: the lines that are not the building's, in order. */
const sceneLines = (svg: string): string[] =>
  svg.split('\n').filter((line) => !line.includes('class="building'));
const buildingLines = (svg: string): string[] =>
  svg.split('\n').filter((line) => line.includes('class="building'));
const pointsOf = (line: string): Pt[] =>
  line
    .match(/points="([^"]+)"/)![1]
    .split(' ')
    .map((p) => p.split(',').map(Number) as Pt);
/** Every turn the same way, none back: a convex polygon, in either winding. */
function isConvex(points: Pt[]): boolean {
  let positive = 0;
  let negative = 0;
  let turning = 0;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    const [cx, cy] = points[(i + 2) % points.length];
    const cross = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (cross > 1e-6) positive++;
    if (cross < -1e-6) negative++;
    turning += Math.atan2(cross, (bx - ax) * (cx - bx) + (by - ay) * (cy - by));
  }
  return (positive === 0 || negative === 0) && Math.abs(Math.abs(turning) - 2 * Math.PI) < 1e-6;
}
const fillsOf = (lines: string[]): number[] =>
  lines.flatMap((line) => {
    const m = line.match(/fill="rgb\((\d+),(\d+),(\d+)\)"/);
    return m ? [Number(m[1])] : [];
  });

describe('the silhouettes', () => {
  it('draws both sides with the same lot, neighbours and view', () => {
    const view = pairView(lot, [low, tall]);
    const left = silhouetteSvg(low, lot, view);
    const right = silhouetteSvg(tall, lot, view);
    expect(viewBoxOf(left)).toEqual(viewBoxOf(right));
    // the neighbours may be drawn in another place among the building's faces, never otherwise
    expect([...sceneLines(left)].sort()).toEqual([...sceneLines(right)].sort());
    expect(sceneLines(left).filter((l) => l.includes('class="neighbour')).length).toBeGreaterThan(
      0
    );
    expect(buildingLines(left)).not.toEqual(buildingLines(right));
    expect(buildingLines(left).length).toBeGreaterThan(0);
  });

  it('fits the view to both buildings, so the taller one is not shrunk', () => {
    const together = pairView(lot, [low, tall]);
    const lowAlone = pairView(lot, [low]);
    expect(viewBoxOf(silhouetteSvg(low, lot, together))).toEqual(
      viewBoxOf(silhouetteSvg(tall, lot, together))
    );
    // the pair's view holds the tall building whole, so it is taller than the low one's own
    const [x, y, w, h] = viewBoxOf(silhouetteSvg(tall, lot, together));
    const [, , , heightAlone] = viewBoxOf(silhouetteSvg(low, lot, lowAlone));
    expect(h).toBeGreaterThan(heightAlone);
    const points = buildingLines(silhouetteSvg(tall, lot, together)).flatMap((line) =>
      (line.match(/points="([^"]+)"/)?.[1].split(' ') ?? []).map((p) => p.split(',').map(Number))
    );
    expect(points.length).toBeGreaterThan(0);
    for (const [px, py] of points) {
      expect(px).toBeGreaterThanOrEqual(x);
      expect(px).toBeLessThanOrEqual(x + w);
      expect(py).toBeGreaterThanOrEqual(y);
      expect(py).toBeLessThanOrEqual(y + h);
    }
    // alone, the low building's view leaves the tall one's top outside
    const [, ay, , ah] = viewBoxOf(silhouetteSvg(low, lot, lowAlone));
    expect(points.some(([, py]) => py < ay || py > ay + ah)).toBe(true);
  });

  it('draws the neighbours lighter than the building and the street beside the lot', () => {
    const svg = silhouetteSvg(tall, lot, pairView(lot, [tall]));
    const building = fillsOf(buildingLines(svg));
    const neighbours = fillsOf(svg.split('\n').filter((l) => l.includes('class="neighbour')));
    expect(Math.min(...neighbours)).toBeGreaterThan(Math.max(...building));
    expect(svg.split('\n').filter((l) => l.includes('class="street"'))).toHaveLength(1);
    expect(svg.split('\n').filter((l) => l.includes('class="lot"'))).toHaveLength(1);
  });

  it('draws a nearer column after a farther one', () => {
    // a low front bar and a tall back block: the front is nearer the street, and the viewer
    const svg = silhouetteSvg(tall, lot, pairView(lot, [tall]));
    const tops = buildingLines(svg).filter((l) => l.includes('class="building top"'));
    const meanY = (line: string): number => {
      const ys = pointsOf(line).map((p) => p[1]);
      return ys.reduce((s, y) => s + y, 0) / ys.length;
    };
    // the back block's top (31 m) sits high in the picture, the front bar's (6.2 m) low
    const order = tops.map(meanY);
    const back = order.flatMap((y, k) => (y < -15 ? [k] : []));
    const front = order.flatMap((y, k) => (y >= -15 ? [k] : []));
    expect(back.length).toBeGreaterThan(0);
    expect(front.length).toBeGreaterThan(0);
    expect(Math.max(...back)).toBeLessThan(Math.min(...front));
  });

  it('cuts a concave column into convex pieces that cover it', () => {
    const u: Ring = [
      [0, 0],
      [12, 0],
      [12, 10],
      [8, 10],
      [8, 4],
      [4, 4],
      [4, 10],
      [0, 10]
    ];
    const view = pairView(lot, [{ columns: [{ rings: [u], topM: 9.3 }] }]);
    const pieces = convexPieces([u], view);
    expect(pieces.length).toBeGreaterThan(1);
    for (const piece of pieces) expect(isConvex(piece)).toBe(true);
    // 12 × 10 less the 4 × 6 notch
    expect(pieces.reduce((s, piece) => s + area([piece]), 0)).toBeCloseTo(96, 2);
  });

  it('draws a concave column triangulation refuses as convex pieces, never in outline order', () => {
    // a concave outline whose edges cross by a few centimetres, as a scan can leave them
    const crossed: Ring = [
      [0, 0],
      [20, 0],
      [20, 4],
      [14.73, 4],
      [11.541, 9.328],
      [0, 20.353],
      [5.096, 16.45]
    ];
    const paths = [crossed.map(([x, y]) => ({ x, y }))];
    expect(triangulateD(paths, 3).result).not.toBe(TriangulateResult.success);
    expect(triangulateD(paths, 2).result).not.toBe(TriangulateResult.success);
    const m: Massing = { columns: [{ rings: [crossed], topM: 9.3 }] };
    const wide = lotOf(cornerLot());
    const view = pairView(wide, [m]);
    const pieces = convexPieces([crossed], view);
    for (const piece of pieces) expect(isConvex(piece)).toBe(true);
    expect(pieces.reduce((s, p) => s + area([p]), 0)).toBeCloseTo(area(region([crossed])), 2);
    const tops = buildingLines(silhouetteSvg(m, wide, view)).filter((l) =>
      l.includes('class="building top"')
    );
    expect(tops.length).toBeGreaterThan(1);
    for (const top of tops) expect(isConvex(pointsOf(top))).toBe(true);
  });

  it('draws a wall with 0.4 m teeth as the straight wall', () => {
    const notched: Pt[] = [[0, 0]];
    for (let x = 1; x < 20; x += 2) notched.push([x, 0], [x, 0.4], [x + 0.4, 0.4], [x + 0.4, 0]);
    notched.push([20, 0], [20, 10], [0, 10]);
    const toothed: Massing = { columns: [{ rings: [notched], topM: 9.3 }] };
    const straight: Massing = { columns: [{ rings: [rect(0, 0, 20, 10)], topM: 9.3 }] };
    const wide = lotOf(cornerLot());
    const view = pairView(wide, [toothed, straight]);
    expect(buildingLines(silhouetteSvg(toothed, wide, view)).sort()).toEqual(
      buildingLines(silhouetteSvg(straight, wide, view)).sort()
    );
  });

  it('holds no text, id, title or story count', () => {
    const svg = silhouetteSvg(tall, lot, pairView(lot, [tall]));
    expect(svg).not.toMatch(/<text|<title|<desc|\sid=|<!--|stor/i);
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  });

  it('draws the same massing on the same lot the same way every time', () => {
    const view = pairView(lot, [low, tall]);
    expect(silhouetteSvg(tall, lot, view)).toBe(silhouetteSvg(tall, lot, view));
  });
});
