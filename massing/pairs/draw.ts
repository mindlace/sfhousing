import type { Pt, Ring } from '../geom/frame';
import type { Column, Massing } from '../geom/massing';
import { intersect, pointInPolygon, PRECISION, region, union } from '../geom/rings';
import { smoothForDrawing } from './smooth';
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
    for (const column of smoothForDrawing(m, { inside: lot.rings }).columns)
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
  /** One per point: a point of the column's outline, not one where a cut meets it. */
  outline: boolean[];
  /** One per edge: for an outside edge, the edge of the column's outline it lies on. */
  source: ([Pt, Pt] | null)[];
  /** The column the piece is cut from: its pieces share a roof. */
  column: Column;
}

/**
 * For each piece in painting order, its column's roof within `CUT_COVER_PX` across of it, on the
 * piece itself and on the pieces painted after it: painted with the piece's top, it lies under the
 * seam a browser leaves between two pieces of one roof, and covers nothing but roof that is the
 * piece's own or is painted again later.
 */
function seamCovers(pieces: Piece[], view: View): Ring[][] {
  const half = CUT_COVER_PX * metresPerPixel(view);
  const spans = pieces.map((piece) => {
    const across = piece.points.map((p) => dot(p, view.right));
    return [Math.min(...across), Math.max(...across)];
  });
  const far = 1e4;
  const at = (x: number, depth: number): Pt => [
    view.right[0] * x + view.toCamera[0] * depth,
    view.right[1] * x + view.toCamera[1] * depth
  ];
  return pieces.map((piece, k) => {
    if (piece.outside.every(Boolean)) return [];
    const [low, high] = [spans[k][0] - half, spans[k][1] + half];
    const later = pieces.flatMap((other, j) =>
      j > k && other.column === piece.column && spans[j][1] >= low && spans[j][0] <= high
        ? [other.points]
        : []
    );
    if (!later.length) return [];
    // the piece itself too, so the cover's own edges lie inside the roof, never on the seam
    later.push(piece.points);
    const slab: Ring = [at(low, -far), at(high, -far), at(high, far), at(low, far)];
    return intersect(union(...later.map((points) => [points])), [slab]);
  });
}

/** The edge of `rings` that the segment a to b lies along, if any. */
function sourceEdge(rings: Ring[], a: Pt, b: Pt): [Pt, Pt] | null {
  const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  let best: [Pt, Pt] | null = null;
  let bestDistance = PROBE_M;
  for (const ring of rings)
    for (let i = 0; i < ring.length; i++) {
      const [p, q] = [ring[i], ring[(i + 1) % ring.length]];
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (length === 0) continue;
      const t = ((mid[0] - p[0]) * (q[0] - p[0]) + (mid[1] - p[1]) * (q[1] - p[1])) / length ** 2;
      if (t < 0 || t > 1) continue;
      const distance = Math.hypot(
        mid[0] - p[0] - t * (q[0] - p[0]),
        mid[1] - p[1] - t * (q[1] - p[1])
      );
      if (distance < bestDistance) [best, bestDistance] = [[p, q], distance];
    }
  return best;
}

/**
 * The segment a to b run on past each end that is not a corner of the outline, by up to `reach`
 * along the outline edge it lies on and never past that edge's own ends.
 */
function runOn(
  a: Pt,
  b: Pt,
  source: [Pt, Pt] | null,
  ends: [boolean, boolean],
  reach: number
): [Pt, Pt] {
  if (!source) return [a, b];
  const [p, q] = source;
  const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
  const at = (x: Pt) => ((x[0] - p[0]) * (q[0] - p[0]) + (x[1] - p[1]) * (q[1] - p[1])) / length;
  const point = (d: number): Pt => [
    p[0] + ((q[0] - p[0]) * d) / length,
    p[1] + ((q[1] - p[1]) * d) / length
  ];
  const [da, db] = [at(a), at(b)];
  const sign = db >= da ? 1 : -1;
  const clamp = (d: number) => Math.min(length, Math.max(0, d));
  return [
    ends[0] ? a : point(clamp(da - sign * reach)),
    ends[1] ? b : point(clamp(db + sign * reach))
  ];
}

const pointKey = (p: Pt): string => `${p[0].toFixed(PRECISION)},${p[1].toFixed(PRECISION)}`;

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

/** The convex hull of `points`, anticlockwise, without points on its sides. */
function hull(points: Pt[]): Pt[] {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const turn = (o: Pt, a: Pt, b: Pt) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (from: Pt[]): Pt[] => {
    const out: Pt[] = [];
    for (const p of from) {
      while (out.length >= 2 && turn(out[out.length - 2], out[out.length - 1], p) <= 1e-12)
        out.pop();
      out.push(p);
    }
    return out.slice(0, -1);
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** Pieces whose screen spans overlap by less than this only touch, along a cut. */
const CUT_M = 1e-3;
/** Screen positions closer than this across are one cut: the same corner, read twice. */
const SAME_CUT_M = 1e-9;
/** How far past an edge's middle a point is tested to tell an outside edge from a cut. */
const PROBE_M = 0.01;
/** A piece's corners closer than this are one: where its two edges meet on a cut. */
const SAME_POINT_M = 1e-6;
/**
 * A cut between two pieces of one roof is covered by the roof itself this far either side, in
 * pixels of a drawing about the size the page shows it (`DRAWN_PX`): wider than the seam a
 * browser leaves between two pieces, at every scale a pair is drawn at.
 */
const CUT_COVER_PX = 1.5;
const DRAWN_PX: Pt = [760, 600];
/** A wall cut by a piece's side runs this far on, under the next part of the same one. */
const WALL_OVERLAP_M = 0.15;

/** Ground metres a pixel of the drawn view holds, about. */
const metresPerPixel = (view: View): number =>
  Math.max(view.width / DRAWN_PX[0], view.height / DRAWN_PX[1]);

/**
 * A wall that faces the viewer but is narrower than half a pixel at the page's size is seen edge
 * on: drawn, it shows only as a faint line. Such walls side by side are one wall as seen, so a run
 * of them is left out only while the whole run is narrower than half a pixel.
 */
const THIN_WALL_PX = 0.5;
const facing = (view: View, a: Pt, b: Pt): boolean => dot(outward(a, b), view.toCamera) > 1e-9;
const widthInView = (view: View, a: Pt, b: Pt): number =>
  Math.abs(dot([b[0] - a[0], b[1] - a[1]], view.right));
const thinWall = (view: View, a: Pt, b: Pt): boolean =>
  facing(view, a, b) && widthInView(view, a, b) < THIN_WALL_PX * metresPerPixel(view);
const edgeKey = (a: Pt, b: Pt): string => `${pointKey(a)} ${pointKey(b)}`;

/** A run of walls too thin to see where the walls either side turn: one corner as seen. */
interface TurningRun {
  /**
   * Its one corner line, on the ground: at the run's middle across, under half a pixel from each
   * of its points; from the foot of its nearest point to the roof over its farthest, so a run
   * that is long in depth (a wall seen edge on) is covered as its walls' own lines covered it.
   */
  foot: Pt;
  roof: Pt;
  /** The run's points, its ends included: the pieces that hold one adjoin the corner. */
  points: Set<string>;
  /** Just outside each of the run's edges: in a taller column, the corner is inside the building. */
  probes: Pt[];
}

interface Unseen {
  /** Outline edges in a run of thin walls narrower, all told, than half a pixel. */
  edges: Set<string>;
  /**
   * Every point of such a run, its ends included: none draws a corner line of its own. Where the
   * walls either side run on with no turn none is seen; where they turn, the run draws one.
   */
  corners: Set<string>;
  /** The runs whose walls either side turn, at least one of them facing the viewer. */
  turning: TurningRun[];
}
const unseenByView = new WeakMap<View, WeakMap<Column, Unseen>>();
function unseenOf(column: Column, view: View): Unseen {
  let byColumn = unseenByView.get(view);
  if (!byColumn) unseenByView.set(view, (byColumn = new WeakMap()));
  let unseen = byColumn.get(column);
  if (unseen) return unseen;
  unseen = { edges: new Set(), corners: new Set(), turning: [] };
  for (const ring of column.rings) {
    const n = ring.length;
    const at = (i: number) => ring[((i % n) + n) % n];
    const thin = ring.map((a, i) => thinWall(view, a, at(i + 1)));
    if (thin.every(Boolean)) continue;
    for (let i = 0; i < n; i++) {
      // a run of thin walls starts at i, after a wall that is not thin
      if (!thin[i] || thin[(i + n - 1) % n]) continue;
      let j = i;
      while (thin[j % n]) j++;
      let width = 0;
      for (let k = i; k < j; k++) width += widthInView(view, at(k), at(k + 1));
      if (width >= THIN_WALL_PX * metresPerPixel(view)) continue;
      for (let k = i; k < j; k++) unseen.edges.add(edgeKey(at(k), at(k + 1)));
      const points = new Set<string>();
      for (let k = i; k <= j; k++) points.add(pointKey(at(k)));
      for (const key of points) unseen.corners.add(key);
      const into = unit([at(i)[0] - at(i - 1)[0], at(i)[1] - at(i - 1)[1]]);
      const out = unit([at(j + 1)[0] - at(j)[0], at(j + 1)[1] - at(j)[1]]);
      const turns = dot(into, out) < Math.cos((CORNER_TURN_DEG * Math.PI) / 180);
      // a corner between two walls that both face away is behind the roof: no line
      const seen = facing(view, at(i - 1), at(i)) || facing(view, at(j), at(j + 1));
      if (turns && seen) {
        const run = Array.from({ length: j - i + 1 }, (_, k) => at(i + k));
        const across = (dot(at(i), view.right) + dot(at(j), view.right)) / 2;
        const depths = run.map((p) => dot(p, view.toCamera));
        const ground = (depth: number): Pt => [
          view.right[0] * across + view.toCamera[0] * depth,
          view.right[1] * across + view.toCamera[1] * depth
        ];
        unseen.turning.push({
          foot: ground(Math.max(...depths)),
          roof: ground(Math.min(...depths)),
          points,
          probes: run.slice(0, -1).map((a, k) => {
            const b = run[k + 1];
            const n = outward(a, b);
            return [(a[0] + b[0]) / 2 + n[0] * PROBE_M, (a[1] + b[1]) / 2 + n[1] * PROBE_M];
          })
        });
      }
    }
  }
  byColumn.set(column, unseen);
  return unseen;
}

/** A piece nearer the eye than a corner by more than this is in front of the corner. */
const IN_FRONT_M = 0.01;

/**
 * For each piece in painting order, the corners of turning runs (`Unseen.turning`) it draws. A
 * run's line is never painted over anything nearer than its corner: none where the run's outside
 * lies in a taller column of the same massing (the corner is inside the building); else it is
 * drawn by the last painted of the pieces that hold one of its points, so the walls either side
 * and the run's own slivers are painted under it, but never after a piece that stands in front
 * of the corner where the line runs. When no such piece can draw it, it is left out.
 */
function runCorners(pieces: Piece[], view: View): TurningRun[][] {
  const holders = new Map<TurningRun, { piece: Piece; at: number[] }>();
  pieces.forEach((piece, k) => {
    const keys = piece.points.map(pointKey);
    for (const run of unseenOf(piece.column, view).turning)
      if (keys.some((key) => run.points.has(key))) {
        const held = holders.get(run) ?? { piece, at: [] };
        held.at.push(k);
        holders.set(run, held);
      }
  });
  const columns = new Map(pieces.map((piece) => [piece.column, piece.kind]));
  const out: TurningRun[][] = pieces.map(() => []);
  for (const [run, { piece, at }] of holders) {
    const inside = [...columns].some(
      ([column, kind]) =>
        kind === piece.kind &&
        column.topM > piece.column.topM &&
        run.probes.some((probe) => pointInPolygon(probe, column.rings))
    );
    if (inside) continue;
    const across = dot(run.foot, view.right);
    const near = dot(run.foot, view.toCamera);
    const [top, foot] = [project(view, run.roof, piece.topM)[1], project(view, run.foot, 0)[1]];
    // the first piece painted that stands in front of the corner and over some of its line
    const inFront = pieces.findIndex((other) => {
      const front = depthAlong(other, view, across, 'front');
      if (front === null || front <= near + IN_FRONT_M) return false;
      const middle = depthAlong(other, view, across) as number;
      const back = 2 * middle - front;
      const [low, high] = [back * GROUND_SCALE - other.topM * HEIGHT_SCALE, front * GROUND_SCALE];
      return high > top && low < foot;
    });
    const allowed = at.filter((k) => inFront < 0 || k < inFront);
    if (allowed.length) out[allowed[allowed.length - 1]].push(run);
  }
  return out;
}

/** Where edges cross each other away from their ends, as screen x: cut there too. */
function crossingsAcross(edges: [Pt, Pt][], view: Pick<View, 'right'>): number[] {
  const out: number[] = [];
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++) {
      const [a, b] = edges[i];
      const [c, d] = edges[j];
      const denominator = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0]);
      if (Math.abs(denominator) < 1e-12) continue;
      const t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / denominator;
      const u = ((c[0] - a[0]) * (b[1] - a[1]) - (c[1] - a[1]) * (b[0] - a[0])) / denominator;
      if (t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9)
        out.push(dot([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])], view.right));
    }
  return out;
}

/**
 * A region cut into convex pieces by lines along the view through each of its corners and each
 * point where two edges cross. Between two such lines no corner or crossing lies, so every edge that enters the slab crosses it whole, and the
 * region there is a stack of trapezoids, each between two edges (even-odd, so holes and a ring
 * that crosses itself are read as clipper reads them). For pieces that are convex and apart, "in
 * front of" seen along one direction never runs round in a circle, so the painter's order holds.
 * Plain arithmetic: nothing here can fail or run on, whatever the outline.
 */
export function convexPieces(rings: Ring[], view: Pick<View, 'toCamera' | 'right'>): Pt[][] {
  const edges = rings.flatMap((ring) =>
    ring.map((a, i): [Pt, Pt] => [a, ring[(i + 1) % ring.length]])
  );
  const across = [...edges.map(([a]) => dot(a, view.right)), ...crossingsAcross(edges, view)].sort(
    (x, y) => x - y
  );
  const cuts = across.filter((a, k) => k === 0 || a - across[k - 1] > SAME_CUT_M);
  /**
   * The edge's point at screen x `at`, on the cut itself: two pieces either side of a cut meet
   * there exactly, and together cover their column.
   */
  const pointAt = ([a, b]: [Pt, Pt], at: number): Pt => {
    const ra = dot(a, view.right);
    const rb = dot(b, view.right);
    const t = Math.min(1, Math.max(0, (at - ra) / (rb - ra)));
    return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])];
  };
  /** A trapezoid between two edges, from one cut to another, open while both run on. */
  interface Span {
    far: [Pt, Pt];
    near: [Pt, Pt];
    low: number;
    high: number;
  }
  const spans: Span[] = [];
  let open = new Map<string, Span>();
  for (let k = 0; k + 1 < cuts.length; k++) {
    const [low, high] = [cuts[k], cuts[k + 1]];
    const middle = (low + high) / 2;
    const crossing = edges
      .map((edge, index) => ({ edge, index }))
      .filter(
        ({ edge: [a, b] }) => (dot(a, view.right) - middle) * (dot(b, view.right) - middle) < 0
      )
      .map((c) => ({ ...c, depth: dot(pointAt(c.edge, middle), view.toCamera) }))
      .sort((x, y) => x.depth - y.depth);
    const next = new Map<string, Span>();
    for (let e = 0; e + 1 < crossing.length; e += 2) {
      // the same two edges as in the slab before: the trapezoid runs on, with no seam
      const key = `${crossing[e].index}:${crossing[e + 1].index}`;
      const running = open.get(key);
      if (running) running.high = high;
      else spans.push({ far: crossing[e].edge, near: crossing[e + 1].edge, low, high });
      next.set(key, running ?? spans[spans.length - 1]);
    }
    open = next;
  }
  const pieces: Pt[][] = [];
  for (const { far, near, low, high } of spans) {
    const corners = [
      pointAt(far, low),
      pointAt(far, high),
      pointAt(near, high),
      pointAt(near, low)
    ];
    const distinct = corners.filter(
      (p, i) =>
        i === 0 || Math.hypot(p[0] - corners[i - 1][0], p[1] - corners[i - 1][1]) > SAME_POINT_M
    );
    const last = distinct[distinct.length - 1];
    if (Math.hypot(last[0] - distinct[0][0], last[1] - distinct[0][1]) <= SAME_POINT_M)
      distinct.pop();
    // a trapezoid is convex; its hull drops a corner on a side and keeps it so where two edges
    // cross a hair inside a slab
    const piece = hull(distinct);
    if (piece.length >= 3) pieces.push(piece);
  }
  return pieces;
}

/** Each column in convex pieces, with its walls on the edges that are the column's outline. */
function piecesOf(m: Massing, kind: Kind, view: View): Piece[] {
  const pieces: Piece[] = [];
  for (const column of m.columns) {
    const corners = cornerKeys(column.rings);
    const outlinePoints = new Set(column.rings.flat().map(pointKey));
    for (const points of convexPieces(column.rings, view)) {
      const outside = points.map((a, i) => {
        const b = points[(i + 1) % points.length];
        const n = outward(a, b);
        const probe: Pt = [(a[0] + b[0]) / 2 + n[0] * PROBE_M, (a[1] + b[1]) / 2 + n[1] * PROBE_M];
        return !pointInPolygon(probe, column.rings);
      });
      pieces.push({
        kind,
        points,
        topM: column.topM,
        outside,
        corner: points.map((p) => corners.has(pointKey(p))),
        outline: points.map((p) => outlinePoints.has(pointKey(p))),
        source: points.map((a, i) => sourceEdge(column.rings, a, points[(i + 1) % points.length])),
        column
      });
    }
  }
  return pieces;
}

/** How far towards the viewer a piece reaches along the ground line at screen x `across`. */
function depthAlong(
  piece: Piece,
  view: View,
  across: number,
  pick: 'middle' | 'front' = 'middle'
): number | null {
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
  if (!depths.length) return null;
  return pick === 'front' ? Math.max(...depths) : (Math.min(...depths) + Math.max(...depths)) / 2;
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
      if (high - low < -CUT_M || a.maxY < b.minY || b.maxY < a.minY) continue;
      // pieces that only touch along a cut are ordered by their fronts there: a line drawn on
      // that cut lies half over the other piece, and must go under it when that one is nearer
      const touching = high - low <= 1e-6;
      const across = touching
        ? a.maxAcross < b.maxAcross
          ? a.maxAcross
          : b.maxAcross
        : (low + high) / 2;
      const pick = touching ? 'front' : 'middle';
      const depthA = depthAlong(pieces[i], view, across, pick);
      const depthB = depthAlong(pieces[j], view, across, pick);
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
const roofPath = (view: View, rings: Ring[], z: number): string =>
  rings
    .map((ring) => 'M' + ring.map((p) => pointsAttr([project(view, p, z)])).join(' L') + ' Z')
    .join(' ');

const ringsPath = (view: View, rings: Ring[]): string => roofPath(view, rings, 0);

/**
 * A piece's walls that face the viewer, filled without outlines so a wall cut at a bend reads as
 * one; its top; then lines along its top's outside edges, the visible walls' feet and the wall
 * corners where the outline turns, and the corners of turning runs of thin walls it draws (`runs`).
 */
function pieceElements(piece: Piece, view: View, cover: Ring[], runs: TurningRun[]): string[] {
  const style = piece.kind === 'building' ? BUILDING : NEIGHBOUR;
  const light = turn(view.toCamera, -55);
  const out: string[] = [];
  const count = piece.points.length;
  const lines: string[] = [];
  const line = (a: Pt, b: Pt) => lines.push(`M${pointsAttr([a])} L${pointsAttr([b])}`);
  // a wall's corner on the piece's side edge is drawn half a line inside it: the next piece over,
  // which may be painted before this one, is never crossed by it
  const across = piece.points.map((p) => dot(p, view.right));
  const [left, right] = [Math.min(...across), Math.max(...across)];
  const inset = (style.lineWidth / 2) * metresPerPixel(view);
  const cornerLine = (p: Pt) => {
    const at = dot(p, view.right);
    const most = Math.min(inset, (right - left) / 2);
    const shift = at - left < 1e-9 ? most : right - at < 1e-9 ? -most : 0;
    const q: Pt = [p[0] + view.right[0] * shift, p[1] + view.right[1] * shift];
    line(project(view, q, 0), project(view, q, piece.topM));
  };
  const unseen = unseenOf(piece.column, view);
  for (let i = 0; i < count; i++) {
    if (!piece.outside[i]) continue;
    const a = piece.points[i];
    const b = piece.points[(i + 1) % count];
    // an edge or wall cut where a piece ends runs on under the next piece's part of it, so no
    // seam shows where the two meet and the next piece's cover leaves no gap in the line
    const ends: [boolean, boolean] = [piece.outline[i], piece.outline[(i + 1) % count]];
    // past the cover the next piece lays over its end of the line
    const reach = 2 * CUT_COVER_PX * metresPerPixel(view);
    const [lineFrom, lineTo] = runOn(a, b, piece.source[i], ends, reach);
    line(project(view, lineFrom, piece.topM), project(view, lineTo, piece.topM));
    const [from, to] = runOn(a, b, piece.source[i], ends, WALL_OVERLAP_M);
    const normal = outward(a, b);
    if (dot(normal, view.toCamera) <= 1e-9) continue;
    const [edgeFrom, edgeTo] = piece.source[i] ?? [a, b];
    // a wall too thin to see draws neither its face nor its corners; a piece's narrow share of a
    // wall that is seen draws no face either when it is no longer than the next piece's run-on
    // over it (WALL_OVERLAP_M), so no gap opens in the wall
    if (unseen.edges.has(edgeKey(edgeFrom, edgeTo))) continue;
    const drawn =
      !thinWall(view, a, b) ||
      thinWall(view, edgeFrom, edgeTo) ||
      Math.hypot(b[0] - a[0], b[1] - a[1]) > WALL_OVERLAP_M;
    const shade = grey(
      style.wallLow + (style.wallHigh - style.wallLow) * (0.5 + 0.5 * dot(normal, light))
    );
    const face = [
      project(view, from, 0),
      project(view, to, 0),
      project(view, to, piece.topM),
      project(view, from, piece.topM)
    ];
    if (drawn) {
      out.push(
        `<polygon class="${piece.kind} wall" points="${pointsAttr(face)}" fill="${shade}" stroke="${shade}" stroke-width="0.8" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
      );
      line(face[0], face[1]);
    }
    if (piece.corner[i] && !unseen.corners.has(pointKey(a))) cornerLine(a);
    if (piece.corner[(i + 1) % count] && !unseen.corners.has(pointKey(b))) cornerLine(b);
  }
  // a corner turned through walls too thin to see: one line at the run, not inset, since the
  // walls either side of it are painted before this piece
  for (const run of runs) line(project(view, run.foot, 0), project(view, run.roof, piece.topM));
  const top = grey(style.top);
  out.push(
    `<polygon class="${piece.kind} top" points="${pointsAttr(piece.points.map((p) => project(view, p, piece.topM)))}" fill="${top}" stroke="${top}" stroke-width="1.6" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`
  );
  // where a roof is cut into pieces, the roof of the pieces still to come is laid under the cut,
  // so no line drawn before shows through between two pieces of one roof
  if (cover.length)
    out.push(
      `<path class="${piece.kind} cut" d="${roofPath(view, cover, piece.topM)}" fill="${top}" fill-rule="evenodd" stroke="none"/>`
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

/** A massing's elements as `silhouetteSvg` draws a building, as it stands: no smoothing, no lot. */
export function drawnElements(m: Massing, view: View): string[] {
  const pieces = paintersOrder(piecesOf(m, 'building', view), view);
  const covers = seamCovers(pieces, view);
  const runs = runCorners(pieces, view);
  return pieces.flatMap((piece, k) => pieceElements(piece, view, covers[k], runs[k]));
}

/**
 * A grey axonometric of a building on its lot: the street beside the lot, the neighbours lighter
 * than the building, every face in the painter's order. The building and the neighbours are
 * drawn at 1 m (`smoothForDrawing`), so the scan's teeth are no cue. No text, ids or titles: two
 * drawings on one lot and view differ only in the building's own faces. One element a line.
 */
export function silhouetteSvg(m: Massing, lot: Lot, view: View = pairView(lot, [m])): string {
  const neighbours = piecesOf(
    smoothForDrawing(lot.neighbours, { outside: lot.rings }),
    'neighbour',
    view
  ).filter((p) => inView(p, view));
  const pieces = paintersOrder(
    [...neighbours, ...piecesOf(smoothForDrawing(m, { inside: lot.rings }), 'building', view)],
    view
  );
  const covers = seamCovers(pieces, view);
  const runs = runCorners(pieces, view);
  const street = streetRegion(lot);
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${num(view.minX)} ${num(view.minY)} ${num(view.width)} ${num(view.height)}" preserveAspectRatio="xMidYMid meet">`,
    `<path class="street" d="${street.length ? ringsPath(view, street) : 'M0,0'}" fill="${STREET_FILL}" fill-rule="evenodd" stroke="none"/>`,
    `<path class="lot" d="${ringsPath(view, lot.rings)}" fill="${LOT_FILL}" fill-rule="evenodd" stroke="${LOT_LINE}" stroke-width="1" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>`,
    ...pieces.flatMap((piece, k) => pieceElements(piece, view, covers[k], runs[k])),
    '</svg>'
  ];
  return lines.join('\n');
}
