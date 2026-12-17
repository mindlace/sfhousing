import { triangulateD, TriangulateResult, type PathsD } from 'clipper2-ts';
import type { Pt, Ring } from '../geom/frame';
import type { Massing } from '../geom/massing';
import { PRECISION, region, union } from '../geom/rings';
import type { Lot } from '../population/types';

/**
 * One way of drawing a lot: where the viewer stands and the part of the picture shown. A pair's
 * two sides share one, so they differ only in the building.
 */
export interface View {
  /** Unit vector on the ground from the lot towards the viewer. */
  toCamera: Pt;
  /** Screen x on the ground: `toCamera` turned a quarter left. */
  right: Pt;
  minX: number;
  minY: number;
  width: number;
  height: number;
}

/** Screen y per metre of ground towards the viewer, and per metre of height: about 33° down. */
const GROUND_SCALE = 0.8;
const HEIGHT_SCALE = 0.6;
/** A lot with one street is seen this far round from straight in front. */
const TURN_DEG = 15;
/** An outline turning more than this is a wall corner and gets a line; less is a bend. */
const CORNER_TURN_DEG = 20;
/** Street sides more than this far round from the front already give a corner view. */
const CORNER_DEG = 15;
/** The street drawn beside each street side. */
const STREET_M = 8;
/** Margin round the lot and buildings: a share of the larger side, and a floor in metres. */
const MARGIN_SHARE = 0.04;
const MARGIN_M = 2;

const BUILDING = { wallLow: 108, wallHigh: 172, top: 196, line: 'rgb(40,40,40)', lineWidth: 1 };
const NEIGHBOUR = {
  wallLow: 210,
  wallHigh: 230,
  top: 240,
  line: 'rgb(168,168,168)',
  lineWidth: 0.75
};
const STREET_FILL = 'rgb(205,205,205)';
const LOT_FILL = 'rgb(246,246,246)';
const LOT_LINE = 'rgb(120,120,120)';

const dot = (a: Pt, b: Pt): number => a[0] * b[0] + a[1] * b[1];
const turn = (p: Pt, deg: number): Pt => {
  const angle = (deg * Math.PI) / 180;
  return [
    p[0] * Math.cos(angle) - p[1] * Math.sin(angle),
    p[0] * Math.sin(angle) + p[1] * Math.cos(angle)
  ];
};
const unit = (p: Pt): Pt => {
  const length = Math.hypot(p[0], p[1]);
  return length > 1e-9 ? [p[0] / length, p[1] / length] : [0, 0];
};
/** The outward normal of edge a to b of a CCW ring. */
const outward = (a: Pt, b: Pt): Pt => unit([b[1] - a[1], a[0] - b[0]]);

function streetEdges(lot: Lot): [Pt, Pt][] {
  const outer = lot.outer;
  return outer.flatMap((a, i): [Pt, Pt][] =>
    lot.streetSides[i] ? [[a, outer[(i + 1) % outer.length]]] : []
  );
}

/**
 * Where the viewer stands, from the lot alone: in front of its street sides, turned round to
 * see one side too; on a corner lot, off the corner, so both fronts show.
 */
function cameraFor(lot: Lot): Pt {
  const front: Pt = [0, -1];
  let sum: Pt = [0, 0];
  for (const [a, b] of streetEdges(lot)) {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = outward(a, b);
    sum = [sum[0] + n[0] * length, sum[1] + n[1] * length];
  }
  const facing = unit(sum);
  if (facing[0] === 0 && facing[1] === 0) return turn(front, TURN_DEG);
  const offFront = (Math.acos(Math.max(-1, Math.min(1, dot(facing, front)))) * 180) / Math.PI;
  return offFront > CORNER_DEG ? facing : turn(facing, TURN_DEG);
}

const project = (view: Pick<View, 'toCamera' | 'right'>, p: Pt, z: number): Pt => [
  dot(p, view.right),
  dot(p, view.toCamera) * GROUND_SCALE - z * HEIGHT_SCALE
];

function streetRegion(lot: Lot): Ring[] {
  const strips = streetEdges(lot).map(([a, b]): Ring => {
    const n = outward(a, b);
    return [
      a,
      b,
      [b[0] + n[0] * STREET_M, b[1] + n[1] * STREET_M],
      [a[0] + n[0] * STREET_M, a[1] + n[1] * STREET_M]
    ];
  });
  return strips.length ? union(...strips.map((s) => region([s]))) : [];
}

/**
 * The view of a lot that holds its street and every massing given whole: a pair passes both its
 * buildings, so the taller is not shrunk and both sides share one scale.
 */
export function pairView(lot: Lot, massings: Massing[]): View {
  const toCamera = cameraFor(lot);
  const axes = { toCamera, right: [-toCamera[1], toCamera[0]] as Pt };
  const points: Pt[] = [];
  for (const ring of [...lot.rings, ...streetRegion(lot)])
    for (const p of ring) points.push(project(axes, p, 0));
  for (const m of massings)
    for (const column of m.columns)
      for (const p of column.rings.flat())
        points.push(project(axes, p, 0), project(axes, p, column.topM));
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(...xs) - minX;
  const spanY = Math.max(...ys) - minY;
  const margin = Math.max(MARGIN_M, MARGIN_SHARE * Math.max(spanX, spanY));
  return {
    ...axes,
    minX: minX - margin,
    minY: minY - margin,
    width: spanX + 2 * margin,
    height: spanY + 2 * margin
  };
}

type Kind = 'building' | 'neighbour';

/** A triangle of a column's top, CCW, with the column's walls along its outside edges. */
interface Piece {
  kind: Kind;
  points: Pt[];
  topM: number;
  /** One per edge: edge i runs from points[i] to points[i + 1]. */
  outside: boolean[];
  /** One per point: the column's outline turns there, so its wall corner is drawn. */
  corner: boolean[];
}

const pointKey = (p: Pt): string => `${p[0].toFixed(PRECISION)},${p[1].toFixed(PRECISION)}`;

const edgeKey = (a: Pt, b: Pt): string => {
  const ka = pointKey(a);
  const kb = pointKey(b);
  return ka < kb ? `${ka} ${kb}` : `${kb} ${ka}`;
};

/** Points where a ring turns by more than `CORNER_TURN_DEG`: a wall's corner, not a bend. */
function cornerKeys(rings: Ring[]): Set<string> {
  const keys = new Set<string>();
  for (const ring of rings)
    ring.forEach((p, i) => {
      const prev = ring[(i + ring.length - 1) % ring.length];
      const next = ring[(i + 1) % ring.length];
      const into = unit([p[0] - prev[0], p[1] - prev[1]]);
      const out = unit([next[0] - p[0], next[1] - p[1]]);
      if (dot(into, out) < Math.cos((CORNER_TURN_DEG * Math.PI) / 180)) keys.add(pointKey(p));
    });
  return keys;
}

const ccw = (points: Pt[]): Pt[] => {
  let twice = 0;
  for (let i = 0; i < points.length; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[(i + 1) % points.length];
    twice += ax * by - bx * ay;
  }
  return twice >= 0 ? points : [...points].reverse();
};

/**
 * Each column cut into triangles, so the painter's order holds: for pieces that are convex and
 * apart, "in front of" seen along one direction never runs round in a circle.
 */
function piecesOf(m: Massing, kind: Kind): Piece[] {
  const pieces: Piece[] = [];
  for (const column of m.columns) {
    const paths: PathsD = column.rings.map((ring) => ring.map(([x, y]) => ({ x, y })));
    const { result, solution } = triangulateD(paths, PRECISION);
    const triangles =
      result === TriangulateResult.success && solution.length
        ? solution.map((path) => ccw(path.map((p): Pt => [p.x, p.y])))
        : column.rings.slice(0, 1).map(ccw);
    const corners = cornerKeys(column.rings);
    const uses = new Map<string, number>();
    for (const t of triangles)
      t.forEach((a, i) => {
        const key = edgeKey(a, t[(i + 1) % t.length]);
        uses.set(key, (uses.get(key) ?? 0) + 1);
      });
    for (const t of triangles)
      pieces.push({
        kind,
        points: t,
        topM: column.topM,
        outside: t.map((a, i) => uses.get(edgeKey(a, t[(i + 1) % t.length])) === 1),
        corner: t.map((p) => corners.has(pointKey(p)))
      });
  }
  return pieces;
}

/** How far towards the viewer a piece reaches along the ground line at screen x `across`. */
function depthAlong(piece: Piece, view: View, across: number): number | null {
  const depths: number[] = [];
  const count = piece.points.length;
  for (let i = 0; i < count; i++) {
    const a = piece.points[i];
    const b = piece.points[(i + 1) % count];
    const ra = dot(a, view.right);
    const rb = dot(b, view.right);
    if ((ra - across) * (rb - across) > 0 || ra === rb) continue;
    const t = (across - ra) / (rb - ra);
    depths.push(dot([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], view.toCamera));
  }
  return depths.length ? (Math.min(...depths) + Math.max(...depths)) / 2 : null;
}

interface Extent {
  minAcross: number;
  maxAcross: number;
  minY: number;
  maxY: number;
  depth: number;
}

function extentOf(piece: Piece, view: View): Extent {
  const across = piece.points.map((p) => dot(p, view.right));
  const screen = piece.points.flatMap((p) => [
    project(view, p, 0)[1],
    project(view, p, piece.topM)[1]
  ]);
  return {
    minAcross: Math.min(...across),
    maxAcross: Math.max(...across),
    minY: Math.min(...screen),
    maxY: Math.max(...screen),
    depth: piece.points.reduce((s, p) => s + dot(p, view.toCamera), 0) / piece.points.length
  };
}

/** Farthest first: each piece after every piece it may hide. */
function paintersOrder(pieces: Piece[], view: View): Piece[] {
  const extents = pieces.map((p) => extentOf(p, view));
  const before: number[][] = pieces.map(() => []);
  const waiting = pieces.map(() => 0);
  for (let i = 0; i < pieces.length; i++)
    for (let j = i + 1; j < pieces.length; j++) {
      const a = extents[i];
      const b = extents[j];
      const low = Math.max(a.minAcross, b.minAcross);
      const high = Math.min(a.maxAcross, b.maxAcross);
      if (high - low <= 1e-6 || a.maxY < b.minY || b.maxY < a.minY) continue;
      const across = (low + high) / 2;
      const depthA = depthAlong(pieces[i], view, across);
      const depthB = depthAlong(pieces[j], view, across);
      if (depthA === null || depthB === null || Math.abs(depthA - depthB) < 1e-9) continue;
      const [far, near] = depthA < depthB ? [i, j] : [j, i];
      before[far].push(near);
      waiting[near]++;
    }
  const done = pieces.map(() => false);
  const order: Piece[] = [];
  for (let step = 0; step < pieces.length; step++) {
    // the farthest piece nothing waits on; past a circle (pieces that overlap), the farthest left
    let next = -1;
    for (const free of [true, false]) {
      for (let k = 0; k < pieces.length; k++)
        if (!done[k] && (!free || waiting[k] === 0))
          if (next < 0 || extents[k].depth < extents[next].depth) next = k;
      if (next >= 0) break;
    }
    done[next] = true;
    order.push(pieces[next]);
    for (const near of before[next]) waiting[near]--;
  }
  return order;
}

const num = (value: number): string => (Math.abs(value) < 0.005 ? '0' : value.toFixed(2));
const pointsAttr = (points: Pt[]): string =>
  points.map((p) => `${num(p[0])},${num(p[1])}`).join(' ');
const grey = (value: number): string => {
  const v = Math.round(value);
  return `rgb(${v},${v},${v})`;
};
const ringsPath = (view: View, rings: Ring[]): string =>
  rings
    .map((ring) => 'M' + ring.map((p) => pointsAttr([project(view, p, 0)])).join(' L') + ' Z')
    .join(' ');

/**
 * A piece's walls that face the viewer, filled without outlines so a wall cut at a bend reads as
 * one; its top; then lines along its top's outside edges, the visible walls' feet and the wall
 * corners where the outline turns.
 */
function pieceElements(piece: Piece, view: View): string[] {
  const style = piece.kind === 'building' ? BUILDING : NEIGHBOUR;
  const light = turn(view.toCamera, -55);
  const out: string[] = [];
  const count = piece.points.length;
  const lines: string[] = [];
  const line = (a: Pt, b: Pt) => lines.push(`M${pointsAttr([a])} L${pointsAttr([b])}`);
  for (let i = 0; i < count; i++) {
    if (!piece.outside[i]) continue;
    const a = piece.points[i];
    const b = piece.points[(i + 1) % count];
    line(project(view, a, piece.topM), project(view, b, piece.topM));
    const normal = outward(a, b);
    if (dot(normal, view.toCamera) <= 1e-9) continue;
    const shade = grey(
      style.wallLow + (style.wallHigh - style.wallLow) * (0.5 + 0.5 * dot(normal, light))
    );
    const quad = [
      project(view, a, 0),
      project(view, b, 0),
      project(view, b, piece.topM),
      project(view, a, piece.topM)
    ];
    out.push(
      `<polygon class="${piece.kind} wall" points="${pointsAttr(quad)}" fill="${shade}" stroke="${shade}" stroke-width="0.8" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
    );
    line(quad[0], quad[1]);
    if (piece.corner[i]) line(quad[0], quad[3]);
    if (piece.corner[(i + 1) % count]) line(quad[1], quad[2]);
  }
  const top = grey(style.top);
  out.push(
    `<polygon class="${piece.kind} top" points="${pointsAttr(piece.points.map((p) => project(view, p, piece.topM)))}" fill="${top}" stroke="${top}" stroke-width="1" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
  );
  if (lines.length)
    out.push(
      `<path class="${piece.kind} edge" d="${lines.join(' ')}" fill="none" stroke="${style.line}" stroke-width="${style.lineWidth}" vector-effect="non-scaling-stroke" stroke-linecap="round"/>`
    );
  return out;
}

const inView = (piece: Piece, view: View): boolean =>
  piece.points.some((p) => {
    const [x0, y0] = project(view, p, 0);
    const y1 = project(view, p, piece.topM)[1];
    return (
      x0 >= view.minX &&
      x0 <= view.minX + view.width &&
      Math.max(y0, y1) >= view.minY &&
      Math.min(y0, y1) <= view.minY + view.height
    );
  });

/**
 * A grey axonometric of a building on its lot: the street beside the lot, the neighbours lighter
 * than the building, every face in the painter's order. No text, ids or titles: two drawings on
 * one lot and view differ only in the building's own faces. One element a line.
 */
export function silhouetteSvg(m: Massing, lot: Lot, view: View = pairView(lot, [m])): string {
  const neighbours = piecesOf(lot.neighbours, 'neighbour').filter((p) => inView(p, view));
  const pieces = paintersOrder([...neighbours, ...piecesOf(m, 'building')], view);
  const street = streetRegion(lot);
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(view.minX)} ${num(view.minY)} ${num(view.width)} ${num(view.height)}" preserveAspectRatio="xMidYMid meet">`,
    `<path class="street" d="${street.length ? ringsPath(view, street) : 'M0,0'}" fill="${STREET_FILL}" fill-rule="evenodd" stroke="none"/>`,
    `<path class="lot" d="${ringsPath(view, lot.rings)}" fill="${LOT_FILL}" fill-rule="evenodd" stroke="${LOT_LINE}" stroke-width="1" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>`,
    ...pieces.flatMap((piece) => pieceElements(piece, view)),
    '</svg>'
  ];
  return lines.join('\n');
}
