import { describe, expect, it } from 'vitest';
import type { Massing } from '../geom/massing';
import { cornerLot, lotOf, rect, rowLot } from '../test/fixtures';
import type { Lot } from '../population/types';
import { triangulateD, TriangulateResult } from 'clipper2-ts';
import type { Pt, Ring } from '../geom/frame';
import { area, pointInPolygon, region } from '../geom/rings';
import { convexPieces, drawnElements, pairView, silhouetteSvg } from './draw';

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

  it('lays the roof under each cut of a flat roof, in its own colour, under no line', () => {
    // a U on the row lot, 7.6 m wide and 20 deep, its notch 2.4 m wide and 10 deep open at the
    // back: no convex piece holds it, so its roof is cut along the view's depth
    const u: Ring = [
      [0, 0],
      [7.6, 0],
      [7.6, 20],
      [5, 20],
      [5, 10],
      [2.6, 10],
      [2.6, 20],
      [0, 20]
    ];
    const m: Massing = { columns: [{ rings: [u], topM: 9.3 }] };
    const view = pairView(lot, [m]);
    const lines = buildingLines(silhouetteSvg(m, lot, view));
    const d = (line: string): string => line.match(/ d="([^"]+)"/)?.[1] ?? '';
    const rings = (line: string): Ring[] =>
      d(line)
        .split('Z')
        .filter((part) => part.trim())
        .map((part) =>
          part
            .replace(/[ML]/g, ' ')
            .trim()
            .split(/\s+/)
            .map((p) => p.split(',').map(Number) as Pt)
        );
    const inside = (p: Pt, ring: Ring[]): boolean => {
      // even-odd, as the cover is filled
      let crossings = 0;
      for (const r of ring)
        for (let k = 0; k < r.length; k++) {
          const [a, b] = [r[k], r[(k + 1) % r.length]];
          if (
            a[1] > p[1] !== b[1] > p[1] &&
            p[0] < a[0] + ((p[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])
          )
            crossings++;
        }
      return crossings % 2 === 1;
    };
    const tops = lines.flatMap((line, i) =>
      line.includes('class="building top"') ? [{ i, points: pointsOf(line) }] : []
    );
    const covers = lines.flatMap((line, i) =>
      line.includes('class="building cut"') ? [{ i, line, rings: rings(line) }] : []
    );
    const onTop = (p: Pt, top: Pt[]): boolean =>
      inside(p, [top]) ||
      top.some((a, k) => {
        // or on its side, to the centimetre both are written to
        const b = top[(k + 1) % top.length];
        const t =
          ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) /
          ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
        const q = [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
        return t >= -1e-9 && t <= 1 + 1e-9 && Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.015;
      });
    const fill = tops.length ? lines[tops[0].i].match(/fill="([^"]+)"/)![1] : '';
    // every cover is the roof's own colour, unstroked, and lies on its own top or tops painted
    // after it, so it never shows itself and never covers a line or a nearer building
    expect(covers.length).toBeGreaterThan(0);
    for (const cover of covers) {
      expect(cover.line).toContain(`fill="${fill}"`);
      expect(cover.line).toContain('stroke="none"');
      const after = tops.filter((top) => top.i >= cover.i - 1);
      for (const ring of cover.rings)
        for (const p of ring) expect(after.some((top) => onTop(p, top.points))).toBe(true);
    }
    let cuts = 0;
    for (const { points } of tops)
      for (let k = 0; k < points.length; k++) {
        const [a, b] = [points[k], points[(k + 1) % points.length]];
        // a cut runs along the view's depth: on the screen, an upright side of a top
        if (Math.abs(a[0] - b[0]) > 1e-9) continue;
        cuts++;
        for (const f of [0.1, 0.5, 0.9]) {
          // either side of the cut, roof lies under the later of the two tops that meet there
          const sides = [-1, 1].map((side): Pt => [a[0] + side * 0.005, a[1] + f * (b[1] - a[1])]);
          const later = Math.max(
            ...sides.map((p) =>
              Math.max(...tops.filter((top) => onTop(p, top.points)).map((top) => top.i))
            )
          );
          expect(
            covers.some((cover) => cover.i < later && sides.every((p) => inside(p, cover.rings)))
          ).toBe(true);
        }
      }
    expect(cuts).toBeGreaterThan(0);
  });

  it('cuts a column into pieces that cover it to the square centimetre', () => {
    // two corners 3 mm and 0.5 mm off a cut: a piece that took an edge's own end for its corner
    // there fell short by 37 cm2; the column is 100 m2 less a notch 5 m deep and 3.5 mm wide
    const ring: Ring = [
      [0, 0],
      [10, 0],
      [10, 10],
      [5.003, 10],
      [5, 5],
      [4.9995, 10],
      [0, 10]
    ];
    const pieces = convexPieces([ring], { toCamera: [0, 1], right: [1, 0] });
    const total = pieces.reduce((s, piece) => s + area([piece]), 0);
    expect(Math.abs(total - (100 - (5 * 0.0035) / 2))).toBeLessThan(1e-4);
    for (const piece of pieces) expect(isConvex(piece)).toBe(true);
  });

  it('leaves out a wall too thin to see, and its corner lines, and keeps a wall a metre wide', () => {
    // two roofs on the row lot, 6 m wide in the view and meeting along a line 10 m back, the
    // upper (12 m) behind the lower (6 m). Where they meet the line jogs `back` at 3 m across,
    // over `step` across: 10 cm over 1 cm, edge on, under half a pixel at this scale; or a metre
    // over a metre, a wall to draw with a corner line at each end
    const view = pairView(lot, []);
    const at = ([x, d]: Pt): Pt => [
      x * view.right[0] + d * view.toCamera[0],
      x * view.right[1] + d * view.toCamera[1]
    ];
    const ccw = (ring: Ring): Ring => (area([ring]) > 0 ? ring : [...ring].reverse());
    const draw = (step: number, back: number) => {
      const upper = ccw(
        [
          [0, -20],
          [6, -20],
          [6, -10 - back],
          [3 + step, -10 - back],
          [3, -10],
          [0, -10]
        ].map((p) => at(p as Pt))
      );
      const lower = ccw(
        [
          [0, -10],
          [3, -10],
          [3 + step, -10 - back],
          [6, -10 - back],
          [6, 0],
          [0, 0]
        ].map((p) => at(p as Pt))
      );
      const m: Massing = {
        columns: [
          { rings: [lower], topM: 6 },
          { rings: [upper], topM: 12 }
        ]
      };
      return drawnElements(m, view);
    };
    // a pixel of the drawing at the page's size (760 x 600) holds this much of the view
    const pixel = Math.max(view.width / 760, view.height / 600);
    expect(0.01 / pixel).toBeLessThan(0.5);
    expect(1 / pixel).toBeGreaterThan(0.5);
    const walls = (lines: string[]) =>
      lines
        .filter((l) => l.includes('class="building wall"'))
        .map((l) => {
          const xs = pointsOf(l).map((p) => p[0]);
          return Math.max(...xs) - Math.min(...xs);
        });
    const uprights = (lines: string[], from: number, to: number) =>
      lines
        .filter((l) => l.includes('class="building edge"'))
        .flatMap((l) => [...l.matchAll(/M([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+)/g)])
        .map((match) => match.slice(1).map(Number))
        .filter(([x1, y1, x2, y2]) => x1 === x2 && Math.abs(y2 - y1) > 1 && x1 >= from && x1 <= to);
    const edgeOn = draw(0.01, 0.1);
    expect(walls(edgeOn).length).toBeGreaterThan(0);
    for (const width of walls(edgeOn)) expect(width).toBeGreaterThanOrEqual(0.5 * pixel);
    // no corner line where the jog meets either roof's wall
    expect(uprights(edgeOn, 3 - pixel, 3.01 + pixel)).toEqual([]);
    const metre = draw(1, 1);
    expect(walls(metre).some((width) => Math.abs(width - 1) < 0.02)).toBe(true);
    expect(uprights(metre, 3 - pixel, 3 + pixel).length).toBeGreaterThan(0);
    expect(uprights(metre, 4 - pixel, 4 + pixel).length).toBeGreaterThan(0);
  });

  it('keeps one corner line at a corner turned through walls too thin to see', () => {
    // a court's back corner on the row lot's view: wall A comes in heading -45° across the view
    // (x across, d towards the viewer), turns 72° into two 3 mm edges heading 27°, which turn 18°
    // more into wall B heading 45°. Both walls face the viewer, at 90° to each other; the 3 mm
    // edges are 2.7 mm across each, 5.4 mm in all, under half a pixel (2.94 cm here): left out.
    // Neither end of them turns enough alone for wall B to draw a corner line. The column runs
    // back to d = -20 behind the two walls.
    const view = pairView(lot, []);
    const at = ([x, d]: Pt): Pt => [
      x * view.right[0] + d * view.toCamera[0],
      x * view.right[1] + d * view.toCamera[1]
    ];
    const ccw = (ring: Ring): Ring => (area([ring]) > 0 ? ring : [...ring].reverse());
    const heading = (deg: number, length: number): Pt => [
      length * Math.cos((deg * Math.PI) / 180),
      length * Math.sin((deg * Math.PI) / 180)
    ];
    const plus = (p: Pt, q: Pt): Pt => [p[0] + q[0], p[1] + q[1]];
    const draw = (bHeading: number) => {
      const p0: Pt = [0, -10];
      const aFar = plus(p0, heading(-45, -7));
      const p1 = plus(p0, heading(27, 0.003));
      const p2 = plus(p1, heading(27, 0.003));
      const bFar = plus(p2, heading(bHeading, 7));
      const outline: Pt[] = [aFar, p0, p1, p2, bFar, [bFar[0], -20], [aFar[0], -20]];
      const ring = ccw(outline.map(at));
      return drawnElements({ columns: [{ rings: [ring], topM: 9 }] }, view);
    };
    const pixel = Math.max(view.width / 760, view.height / 600);
    expect(0.0054 / pixel).toBeLessThan(0.5);
    const segments = (line: string) =>
      [...line.matchAll(/M([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+)/g)].map((match) =>
        match.slice(1).map(Number)
      );
    const uprightsNear = (lines: string[]) =>
      lines.flatMap((l, index) =>
        l.includes('class="building edge"')
          ? segments(l)
              .filter(([x1, y1, x2, y2]) => x1 === x2 && Math.abs(y2 - y1) > 1)
              .filter(([x1]) => Math.abs(x1) <= pixel)
              .map((segment) => ({ segment, index }))
          : []
      );
    const corner = draw(45);
    const found = uprightsNear(corner);
    // one line, at the run itself (2.7 mm across, so 0 or 0.01 in the drawing), not half a line
    // (2.94 cm) to one side; from the foot (0.8 × -10 = -8) to the roof (-8 - 0.6 × 9 = -13.4)
    expect(found).toHaveLength(1);
    const [[x, y1, x2, y2]] = found.map((f) => f.segment);
    expect(x).toBe(x2);
    expect(Math.abs(x - 0.0027)).toBeLessThan(0.008);
    expect([Math.max(y1, y2), Math.min(y1, y2)]).toEqual([-8, -13.4]);
    // drawn after every wall and roof it could lie under: no later face holds it or its edges
    for (const later of corner.slice(found[0].index + 1).filter((l) => l.includes('<polygon')))
      for (const dx of [-0.4 * pixel, 0, 0.4 * pixel])
        expect(pointInPolygon([x + dx, -10.7], [pointsOf(later)])).toBe(false);
    // the same 3 mm edges in a wall that goes straight on draw no line
    expect(uprightsNear(draw(-45))).toEqual([]);
  });

  it('draws the corner at a wall seen edge on from its near foot to its far roof', () => {
    // a 5 x 10 m block 9 m high on the row lot's view (x across, d towards the viewer): its front
    // faces the viewer, its right side runs 10 m back and 2 cm across, under half a pixel (2.94
    // cm), so it is left out; the walls either side of it turn 180°. Its corner as seen stands at
    // its middle across, 5.01, and runs from the front's foot (d = 0, y = 0) to the roof over its
    // back end (0.8 × -10 - 0.6 × 9 = -13.4), where the side's own two corner lines and roof
    // edge stood
    const view = pairView(lot, []);
    const at = ([x, d]: Pt): Pt => [
      x * view.right[0] + d * view.toCamera[0],
      x * view.right[1] + d * view.toCamera[1]
    ];
    const ccw = (ring: Ring): Ring => (area([ring]) > 0 ? ring : [...ring].reverse());
    const ring = ccw(
      [
        [0, 0],
        [5, 0],
        [5.02, -10],
        [0, -10]
      ].map((p) => at(p as Pt))
    );
    const pixel = Math.max(view.width / 760, view.height / 600);
    expect(0.02 / pixel).toBeLessThan(0.5);
    const uprights = drawnElements({ columns: [{ rings: [ring], topM: 9 }] }, view)
      .filter((l) => l.includes('class="building edge"'))
      .flatMap((l) => [...l.matchAll(/M([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+)/g)])
      .map((match) => match.slice(1).map(Number))
      .filter(([x1, y1, x2, y2]) => x1 === x2 && Math.abs(y2 - y1) > 1)
      .filter(([x1]) => Math.abs(x1 - 5.01) <= pixel);
    expect(uprights).toHaveLength(1);
    const [[x, y1, , y2]] = uprights;
    expect(Math.abs(x - 5.01)).toBeLessThanOrEqual(0.005);
    expect([Math.max(y1, y2), Math.min(y1, y2)]).toEqual([0, -13.4]);
  });

  it('draws no corner line over the lower block in front of a block standing on it', () => {
    // on the row lot's view (x across, d towards the viewer): a block 15 m high, x 4 to 8 and d
    // -3 to -8, stands on a lower block 6 m high, x 0 to 8 and d 0 to -12. The edge they share
    // runs from (4, -3) back to (4.02, -8): 2 cm across, under half a pixel (2.94 cm), and seen
    // edge on; the lower block's walls either side of it turn 180°, so it is a turning run whose
    // corner stands inside the taller block. The lower block's front strip, nearer than that
    // corner, shows its roof at y -6 to -3.6 (0.8 × -3 - 0.6 × 6 to 0.8 × 0 - 0.6 × 6) and its
    // front wall at y -3.6 to 0, across x 0 to 8. No line at x 4 may show over either: every
    // upright there that reaches into them is painted over by a later face
    const view = pairView(lot, []);
    const at = ([x, d]: Pt): Pt => [
      x * view.right[0] + d * view.toCamera[0],
      x * view.right[1] + d * view.toCamera[1]
    ];
    const ccw = (ring: Ring): Ring => (area([ring]) > 0 ? ring : [...ring].reverse());
    const ringOf = (points: Pt[]): Ring => ccw(points.map(at));
    const lower = ringOf([
      [0, 0],
      [8, 0],
      [8, -3],
      [4, -3],
      [4.02, -8],
      [8, -8],
      [8, -12],
      [0, -12]
    ]);
    const upper = ringOf([
      [4, -3],
      [8, -3],
      [8, -8],
      [4.02, -8]
    ]);
    const pixel = Math.max(view.width / 760, view.height / 600);
    expect(0.02 / pixel).toBeLessThan(0.5);
    const lines = drawnElements(
      {
        columns: [
          { rings: [lower], topM: 6 },
          { rings: [upper], topM: 15 }
        ]
      },
      view
    );
    let crossing = 0;
    lines.forEach((l, index) => {
      if (!l.includes('class="building edge"')) return;
      for (const match of l.matchAll(/M([-\d.]+),([-\d.]+) L([-\d.]+),([-\d.]+)/g)) {
        const [x1, y1, x2, y2] = match.slice(1).map(Number);
        if (x1 !== x2 || Math.abs(x1 - 4.01) > pixel) continue;
        // the middle of the front roof and a point on the front wall, where the line reaches them
        for (const y of [-4.8, -3]) {
          if (y < Math.min(y1, y2) || y > Math.max(y1, y2)) continue;
          crossing++;
          const covered = lines
            .slice(index + 1)
            .some(
              (later) => later.includes('<polygon') && pointInPolygon([x1, y], [pointsOf(later)])
            );
          expect(covered).toBe(true);
        }
      }
    });
    // the upper block's own corner at (4, -3) is drawn with it and painted over by the strip
    expect(crossing).toBeGreaterThan(0);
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
