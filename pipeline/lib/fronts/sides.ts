// The street sides of a building: which of its walls face a street, which of them is the front,
// and the pavement along it. Metres in EPSG:7131, x east and y north.
import { pointInRing, type Pt } from '../../../src/lib/solids/rings.js';
import { FRONTS } from '../../fronts-config.js';
import type { Ring } from '../../geom.js';
import type { Duck } from '../duck.js';
import type { MultiPolygonGeom, PolygonGeom } from '../rings.js';

const { minM, streetM, facingCos, stepM, oppositeDeg, second } = FRONTS.sides;

/** One line of a street's centreline; a street in several lines is several of these. */
export interface Street {
  cnn: string;
  name: string;
  line: Ring;
}

const CELL_M = 32;

/** Visits the key of every cell of the CELL_M grid a box touches. */
function eachCell(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  visit: (key: string) => void
): void {
  for (let x = Math.floor(x0 / CELL_M); x <= Math.floor(x1 / CELL_M); x++)
    for (let y = Math.floor(y0 / CELL_M); y <= Math.floor(y1 / CELL_M); y++) visit(`${x},${y}`);
}

interface Segment {
  street: Street;
  a: Pt;
  b: Pt;
}

/** The centrelines by place, to ask which street a wall faces (lidar/streets.ts StreetIndex). */
export class StreetsByFace {
  private readonly cells = new Map<string, Segment[]>();
  private readonly names = new Map<string, string>();

  constructor(streets: readonly Street[]) {
    for (const street of streets) {
      this.names.set(street.cnn, street.name);
      for (let i = 0; i + 1 < street.line.length; i++) {
        const [a, b] = [street.line[i], street.line[i + 1]];
        if (a[0] === b[0] && a[1] === b[1]) continue;
        const segment = { street, a, b };
        eachCell(
          Math.min(a[0], b[0]),
          Math.min(a[1], b[1]),
          Math.max(a[0], b[0]),
          Math.max(a[1], b[1]),
          (key) => {
            const list = this.cells.get(key);
            if (list) list.push(segment);
            else this.cells.set(key, [segment]);
          }
        );
      }
    }
  }

  /** The street StreetIndex.facing would find, nearest first; null when none. */
  facing(mid: Pt, outward: Pt, maxM: number, minCos: number): Street | null {
    return this.nearest(mid, outward, maxM, minCos)?.street ?? null;
  }

  /**
   * That street, how far off its centreline is at its nearest, and how far straight out: as far as
   * the nearest point is where that is the line's end.
   */
  nearest(
    mid: Pt,
    outward: Pt,
    maxM: number,
    minCos: number
  ): { street: Street; far: number; aheadM: number } | null {
    const [mx, my] = mid;
    const length = Math.hypot(outward[0], outward[1]);
    if (!(length > 0)) return null;
    let best: { street: Street; far: number; aheadM: number } | null = null;
    eachCell(mx - maxM, my - maxM, mx + maxM, my + maxM, (key) => {
      for (const { street, a, b } of this.cells.get(key) ?? []) {
        const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
        const along = ((mx - a[0]) * dx + (my - a[1]) * dy) / (dx * dx + dy * dy);
        const t = Math.max(0, Math.min(1, along));
        const [px, py] = [a[0] + t * dx - mx, a[1] + t * dy - my];
        const far = Math.hypot(px, py);
        if (far > maxM) continue;
        const ahead = (px * outward[0] + py * outward[1]) / length;
        if (far >= 1e-9 && ahead < minCos * far) continue;
        // Two segments that share an end are equally near at it: the lower CNN, so runs repeat.
        const nearer =
          !best || far < best.far || (far === best.far && street.cnn < best.street.cnn);
        const isEnd = t !== along || far < 1e-9;
        if (nearer) best = { street, far, aheadM: isEnd ? ahead : far ** 2 / ahead };
      }
    });
    return best;
  }

  /** The name of a street segment; '' when it has none or is not here. */
  nameOf(cnn: string): string {
    return this.names.get(cnn) ?? '';
  }
}

export interface StreetSide {
  bid: string;
  /** 0 for the main side, then the corner sides, then the others. */
  ordinal: number;
  cnn: string;
  street: string;
  /** The front line, left to right as seen from the street, at the foremost wall. */
  a: Pt;
  b: Pt;
  lengthM: number;
  /** How far the footprint's street corners stray from the line. */
  strayM: number;
  /** The building's addresses on this side's street. */
  addresses: number;
  /**
   * `main` is the front. `corner` is any other side turned at most `oppositeDeg` from it (a corner
   * house's second street, or a wing set back on the same one), `other` the rest.
   */
  role: 'main' | 'corner' | 'other';
  /** Metres from the line out to the lot's street line, at least 0; the least along the side. */
  toLotLineM: number;
  /**
   * Ground `toLotLineM` + 1 m out from the line, absolute metres, every metre from a to b, ends
   * included: entry k is at min(k, lengthM) from a. One distance for all, so that a level's place
   * follows from the side alone; where the lot runs further out than its least, it is on the lot.
   */
  pavementM: number[];
}

/** A wall of the outline with its direction out of the building. */
interface Wall {
  a: Pt;
  b: Pt;
  lengthM: number;
  outward: Pt;
  /** The street it faces, with nothing of the building in the way. */
  street: Street | null;
  used: boolean;
}

/** A frame on a side: `u` to the right as seen from the street, `v` out towards it. */
interface Frame {
  right: Pt;
  out: Pt;
}
const frameOf = (out: Pt): Frame => ({ out, right: [-out[1], out[0]] });
const dot = (p: Pt, q: Pt): number => p[0] * q[0] + p[1] * q[1];
// `+ 0` turns -0 into 0.
const place = (f: Frame, u: number, v: number): Pt => [
  f.right[0] * u + f.out[0] * v + 0,
  f.right[1] * u + f.out[1] * v + 0
];
const cm = (v: number): number => Math.round(v * 100);

/**
 * Walls this close to one direction support each other as the direction of a front (10 degrees).
 */
const PARALLEL_COS = Math.cos((10 * Math.PI) / 180);

/** Shorter than this is a leftover of drawing, not a wall. */
const WALL_MIN_M = 0.01;

/** Where the line from `from` along `f.out` crosses the ring, as distances from `from`. */
function crossings(ring: Ring, f: Frame, from: Pt): number[] {
  const out: number[] = [];
  const [u0, v0] = [dot(from, f.right), dot(from, f.out)];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [uj, ui] = [dot(ring[j], f.right) - u0, dot(ring[i], f.right) - u0];
    if (uj > 0 === ui > 0) continue;
    const [vj, vi] = [dot(ring[j], f.out) - v0, dot(ring[i], f.out) - v0];
    out.push(vj + ((vi - vj) * -uj) / (ui - uj));
  }
  return out;
}

function wallsOf(outline: Ring, streets: StreetsByFace): Wall[] {
  let area = 0;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++)
    area += outline[j][0] * outline[i][1] - outline[i][0] * outline[j][1];
  const ring = area < 0 ? [...outline].reverse() : outline;
  const walls: Wall[] = [];
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length];
    const lengthM = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (lengthM < WALL_MIN_M) return;
    const outward: Pt = [(b[1] - a[1]) / lengthM, -(b[0] - a[0]) / lengthM];
    const mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const street = streets.facing(mid, outward, streetM, facingCos);
    // The walls of a court look at the building itself, whatever street lies beyond.
    const hidden =
      street !== null &&
      crossings(ring, frameOf(outward), mid).some((d) => d > WALL_MIN_M && d < streetM);
    walls.push({ a, b, lengthM, outward, street: hidden ? null : street, used: false });
  });
  return walls;
}

/** A side while its role is open. */
interface OpenSide extends Frame {
  /** The span along `right` and the foremost `v`. */
  u0: number;
  u1: number;
  v: number;
  strayM: number;
  /** The CNNs the front line and the walls along it face, its own among them. */
  faced: Set<string>;
  cnn: string;
  street: string;
  addresses: number;
}

/** Distances along a side to sample: every metre and the far end. */
function stepsOf(lengthM: number): number[] {
  const n = Math.ceil(lengthM - 1e-6);
  return Array.from({ length: n + 1 }, (_, k) => Math.min(k, lengthM));
}

/**
 * The walls that make one side with the seed: those that face its way, no further apart in depth
 * than `stepM` all together, and with no gap between them as wide as the least side.
 */
function gather(
  seed: Wall,
  walls: Wall[]
): { side: Wall[]; span: [number, number, number, number] } {
  const f = frameOf(seed.outward);
  const spanOf = (w: Wall): [number, number, number, number] => {
    const [ua, ub, va, vb] = [
      dot(w.a, f.right),
      dot(w.b, f.right),
      dot(w.a, f.out),
      dot(w.b, f.out)
    ];
    return [Math.min(ua, ub), Math.max(ua, ub), Math.min(va, vb), Math.max(va, vb)];
  };
  let span = spanOf(seed);
  const side = [seed];
  const open = walls
    .filter((w) => w !== seed && !w.used && dot(w.outward, f.out) >= facingCos)
    .map((wall) => ({ wall, at: spanOf(wall) }));
  for (;;) {
    let next: { k: number; gap: number; span: typeof span } | null = null;
    open.forEach(({ at }, k) => {
      const gap = Math.max(0, at[0] - span[1], span[0] - at[1]);
      const joined: typeof span = [
        Math.min(span[0], at[0]),
        Math.max(span[1], at[1]),
        Math.min(span[2], at[2]),
        Math.max(span[3], at[3])
      ];
      if (gap >= minM || joined[3] - joined[2] > stepM + 1e-6) return;
      if (!next || gap < next.gap) next = { k, gap, span: joined };
    });
    const found = next as { k: number; gap: number; span: typeof span } | null;
    if (!found) return { side, span };
    span = found.span;
    side.push(open.splice(found.k, 1)[0].wall);
  }
}

function openSides(outline: Ring, streets: StreetsByFace): OpenSide[] {
  const walls = wallsOf(outline, streets);
  const facing = walls.filter((w) => w.street !== null);
  // The direction most wall runs in comes first, so a front's line follows its flat parts and not
  // the slant of a bay.
  const support = (w: Wall): number =>
    cm(
      facing
        .filter((o) => dot(o.outward, w.outward) >= PARALLEL_COS)
        .reduce((sum, o) => sum + o.lengthM, 0)
    );
  const seeds = facing
    .map((wall, k) => ({ wall, k, support: support(wall) }))
    .sort((p, q) => q.support - p.support || cm(q.wall.lengthM) - cm(p.wall.lengthM) || p.k - q.k);

  const sides: OpenSide[] = [];
  for (const { wall: seed } of seeds) {
    if (seed.used) continue;
    const { side, span } = gather(seed, walls);
    for (const w of side) w.used = true;
    const [u0, u1, back, v] = span;
    if (u1 - u0 < minM - 1e-6) continue;
    const f = frameOf(seed.outward);
    // A long front can face more than one segment of its street: it is on the one most of it faces.
    const votes = new Map<string, number>();
    for (const u of stepsOf(u1 - u0)) {
      const street = streets.facing(place(f, u0 + u, v), f.out, streetM, facingCos);
      if (street) votes.set(street.cnn, (votes.get(street.cnn) ?? 0) + 1);
    }
    const [most] = [...votes].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1));
    const cnn = most?.[0] ?? seed.street!.cnn;
    sides.push({
      ...f,
      u0,
      u1,
      v,
      strayM: v - back,
      // Not a slanted wall's: a cut corner joined to this side can face the other street.
      faced: new Set([
        cnn,
        ...votes.keys(),
        ...side.flatMap((w) =>
          w.street && dot(w.outward, f.out) >= PARALLEL_COS ? [w.street.cnn] : []
        )
      ]),
      cnn,
      street: streets.nameOf(cnn),
      addresses: 0
    });
  }
  return sides;
}

/**
 * The sides that are one front as far as the choice goes: same street, much the same direction. A
 * street can change its name in front of a building, so parallel sides are also on one street when
 * either faces the other's; at a sharp corner that says nothing, as each can see both streets.
 */
function frontagesOf<S extends OpenSide>(sides: S[]): S[][] {
  const out: S[][] = [];
  for (const side of sides) {
    const same = (o: OpenSide): boolean => {
      const cos = dot(o.out, side.out);
      if (o.cnn === side.cnn || (side.street !== '' && o.street === side.street))
        return cos >= facingCos;
      return cos >= PARALLEL_COS && (o.faced.has(side.cnn) || side.faced.has(o.cnn));
    };
    const frontage = out.find((f) => f.some(same));
    if (frontage) frontage.push(side);
    else out.push([side]);
  }
  return out;
}

const lengthOf = (s: OpenSide): number => s.u1 - s.u0;

/**
 * The main side: on the street that was read, else the one with most addresses, else the shortest;
 * of several on that street, the longest.
 */
function mainOf<S extends OpenSide>(
  sides: S[],
  isOn: (s: OpenSide, cnn: string) => boolean,
  read: string | null
): S {
  let left = frontagesOf(sides);
  const readOnes = left.filter((f) => read !== null && f.some((s) => isOn(s, read)));
  if (readOnes.length > 0) left = readOnes;
  const addressesOf = (f: OpenSide[]): number => Math.max(...f.map((s) => s.addresses));
  const most = Math.max(...left.map(addressesOf));
  left = left.filter((f) => addressesOf(f) === most);
  const wide = (f: OpenSide[]): number => cm(f.reduce((sum, s) => sum + lengthOf(s), 0));
  const front = left.reduce((best, f) => (wide(f) < wide(best) ? f : best));
  return front.reduce((best, s) => (cm(lengthOf(s)) > cm(lengthOf(best)) ? s : best));
}

/** The main one of these sides, once each has its addresses. */
function chosenOf<S extends OpenSide>(
  sides: S[],
  i: { streets: StreetsByFace; addresses: ReadonlyMap<string, number>; readCnn: string | null }
): S {
  // A street's number changes at each crossing, and an address or a photo near one can carry the
  // next segment's: the same name counts as the same street.
  const isOwn = (s: OpenSide, cnn: string): boolean =>
    s.cnn === cnn || (s.street !== '' && i.streets.nameOf(cnn) === s.street);
  // A street that is some side's own is that side's alone, whatever else a long line also faces.
  const isOn = (s: OpenSide, cnn: string): boolean =>
    sides.some((o) => isOwn(o, cnn)) ? isOwn(s, cnn) : s.faced.has(cnn);
  for (const s of sides) {
    s.addresses = 0;
    for (const [cnn, n] of i.addresses) if (isOn(s, cnn)) s.addresses += n;
  }
  return mainOf(sides, isOn, i.readCnn);
}

/** Lots this close together have no land between them. */
const LOT_GAP_M = 0.1;

/**
 * How far the building's land runs out from a point of the front line, below 0 when the front
 * stands over the lot line; null when the point is beside the lots.
 */
function landAhead(lots: Ring[][], f: Frame, from: Pt): number | null {
  const spans = lots.flatMap((rings) => {
    const at = rings.flatMap((ring) => crossings(ring, f, from)).sort((p, q) => p - q);
    return Array.from({ length: at.length >> 1 }, (_, k) => [at[2 * k], at[2 * k + 1]]);
  });
  spans.sort((p, q) => p[0] - q[0]);
  let end: number | null = null;
  for (const [start, to] of spans) {
    if (start > (end === null || end < 0 ? 0 : end) + LOT_GAP_M) break;
    if (to >= -stepM) end = Math.max(end ?? to, to);
  }
  return end;
}

/** Where a side's land ends: the least distance to that, and a point past it a step. */
interface Land {
  leastM: number;
  /** 1 m past the end of the step's own land: whose ground the side looks over. */
  beyond: Pt[];
}
interface SideOnLand extends OpenSide {
  /** As the lots have it, whatever street they run over. */
  whole: Land;
  /**
   * The same, but where the lot runs on over its street, as one lot of a whole district does, the
   * land ends before it: a point 1 m past the end stays `streetHalfM` from the centreline, or lies
   * 1 m from a wall that is nearer than that.
   */
  beforeStreet: Land;
}

/** @param isAllPrivate ends the land before the street also where the lot ends between the two */
function onLand(
  s: OpenSide,
  lots: Ring[][],
  streets: StreetsByFace,
  isAllPrivate: boolean
): SideOnLand {
  const lengthM = lengthOf(s);
  const steps = stepsOf(lengthM);
  // Just inside the ends, where the way out would run along the lot's own side line.
  const froms = steps.map((u) =>
    place(s, s.u0 + Math.min(Math.max(u, LOT_GAP_M), lengthM - LOT_GAP_M), s.v)
  );
  const ends = froms.map((from) => landAhead(lots, s, from));
  const landOf = (endsM: (number | null)[]): Land => {
    const known = endsM.filter((d) => d !== null);
    const leastM = known.length > 0 ? Math.max(0, Math.min(...known)) : 0;
    const beyond = steps.map((u, k) =>
      place(s, s.u0 + u, s.v + Math.max(0, endsM[k] ?? leastM) + 1)
    );
    return { leastM, beyond };
  };
  const capped = ends.map((endM, k) => {
    const street = streets.nearest(froms[k], s.out, streetM, facingCos);
    if (endM === null || !street || (!isAllPrivate && endM <= street.aheadM)) return endM;
    return Math.min(endM, Math.max(0, street.far - second.streetHalfM - 1));
  });
  return { ...s, whole: landOf(ends), beforeStreet: landOf(capped) };
}

/**
 * The street sides of one building, the main one first; none when no wall of at least `minM` faces
 * a street within `streetM`, as for a rear cottage. A wall that sees its street over another lot
 * (the party wall of the house next to a corner house) is no side: more than half of the points
 * 1 m past its lot line lie in that lot.
 *
 * The sides are found and the main one chosen on the lots as they are, whatever street they run
 * over. Only where the main side's lot line is out of reach of a street, as on the one lot of a
 * district, are they chosen again on the land before the street, and there a side with another
 * building before most of it is none, as long as one is left.
 *
 * @param i.footprint the outer ring first, then any holes, which face no street
 * @param i.lots the lots the building stands on, each an outer ring and its holes
 * @param i.addresses its lots' addresses by street (CNN), as `addressesByLot` counts them
 * @param i.readCnn the street its reading is of
 * @param i.landEndsAtStreet the lot may run over the street it faces, as with a private one: the
 *   sides are then chosen on the land before the street at once
 * @param i.inOtherLot whether a point is on a lot that is not the building's (`LotsByPlace`)
 * @param i.inOtherBuilding the same of another building's footprint
 */
export function streetSides(i: {
  bid: string;
  footprint: Ring[];
  lots: Ring[][];
  streets: StreetsByFace;
  addresses: ReadonlyMap<string, number>;
  readCnn: string | null;
  landEndsAtStreet?: boolean;
  inOtherLot(p: Pt): boolean;
  inOtherBuilding(p: Pt): boolean;
  groundAt(p: Pt): number;
}): StreetSide[] {
  const isAllPrivate = i.landEndsAtStreet === true;
  const all = openSides(i.footprint[0] ?? [], i.streets).map((s) =>
    onLand(s, i.lots, i.streets, isAllPrivate)
  );
  const isFree = ({ beyond }: Land): boolean =>
    2 * beyond.filter((p) => i.inOtherLot(p)).length <= beyond.length;
  // Asked each metre from 1 m out, past a neighbour's eave, to the pavement.
  const isBehind = (s: SideOnLand): boolean => {
    const steps = stepsOf(lengthOf(s));
    const outs = Array.from({ length: Math.floor(s.beforeStreet.leastM) + 1 }, (_, k) => k + 1);
    const hidden = steps.filter((u) =>
      outs.some((v) => i.inOtherBuilding(place(s, s.u0 + u, s.v + v)))
    );
    return 2 * hidden.length > steps.length;
  };
  let sides = all.filter((s) => isFree(isAllPrivate ? s.beforeStreet : s.whole));
  if (sides.length === 0) return [];
  let main = chosenOf(sides, i);
  if (!isAllPrivate && main.whole.leastM > streetM) {
    const before = all.filter((s) => isFree(s.beforeStreet) && !isBehind(s));
    if (before.length > 0) [sides, main] = [before, chosenOf(before, i)];
  }
  const oppositeCos = Math.cos((oppositeDeg * Math.PI) / 180);
  const roleOf = (s: OpenSide): StreetSide['role'] =>
    s === main ? 'main' : dot(s.out, main.out) < oppositeCos ? 'other' : 'corner';
  const order = ['main', 'corner', 'other'];

  return sides
    .map((s) => ({ s, role: roleOf(s) }))
    .sort((p, q) => order.indexOf(p.role) - order.indexOf(q.role))
    .map(({ s, role }, ordinal) => ({
      bid: i.bid,
      ordinal,
      cnn: s.cnn,
      street: s.street,
      a: place(s, s.u0, s.v),
      b: place(s, s.u1, s.v),
      lengthM: lengthOf(s),
      strayM: s.strayM,
      addresses: s.addresses,
      role,
      toLotLineM: s.beforeStreet.leastM,
      pavementM: stepsOf(lengthOf(s)).map((u) =>
        i.groundAt(place(s, s.u0 + u, s.v + s.beforeStreet.leastM + 1))
      )
    }));
}

/**
 * How many addresses each lot has on each street (CNN), from `src_addresses` and `src_parcels`. A
 * condominium's lot counts for its map lot; an address with no lot, or one that is no longer a
 * lot, counts for the lot its point lies in.
 */
export async function addressesByLot(db: Duck): Promise<Map<string, Map<string, number>>> {
  const rows = await db.all<{ lot: string; cnn: string; n: number }>(`
    WITH lots AS (
      SELECT mapblklot, blklot, geom FROM src_parcels WHERE active AND mapblklot IS NOT NULL
    ),
    names AS (
      SELECT id, min(mapblklot) AS lot
      FROM (SELECT blklot AS id, mapblklot FROM lots
            UNION ALL SELECT mapblklot, mapblklot FROM lots)
      WHERE id IS NOT NULL GROUP BY id
    ),
    placed AS (
      SELECT a.eas_baseid, a.cnn, a.lng, a.lat, n.lot
      FROM src_addresses a LEFT JOIN names n ON n.id = a.parcel_number
      WHERE a.cnn IS NOT NULL
    ),
    by_point AS (
      SELECT p.eas_baseid, min(l.mapblklot) AS lot
      FROM (SELECT eas_baseid, ST_Point(lng, lat) AS pt FROM placed WHERE lot IS NULL) p
      JOIN lots l ON ST_Intersects(l.geom, p.pt)
      GROUP BY p.eas_baseid
    )
    SELECT coalesce(p.lot, b.lot) AS lot, p.cnn::VARCHAR AS cnn, count(*) AS n
    FROM placed p LEFT JOIN by_point b USING (eas_baseid)
    WHERE coalesce(p.lot, b.lot) IS NOT NULL
    GROUP BY ALL ORDER BY ALL`);
  const out = new Map<string, Map<string, number>>();
  for (const { lot, cnn, n } of rows) {
    const streets = out.get(lot) ?? new Map<string, number>();
    out.set(lot, streets.set(cnn, Number(n)));
  }
  return out;
}

const inPolygon = ([outer, ...holes]: Ring[], p: Pt): boolean =>
  pointInRing(p, outer) && !holes.some((hole) => pointInRing(p, hole));

/** The city's lots by place, to ask whether a point lies on somebody else's land. */
export class LotsByPlace {
  private readonly cells = new Map<string, { lot: string; rings: Ring[] }[]>();

  /** One entry a polygon, its outer ring and holes; a lot in several polygons is several. */
  constructor(private readonly lots: readonly { lot: string; rings: Ring[] }[]) {
    for (const entry of lots) {
      const xs = entry.rings[0].map((p) => p[0]);
      const ys = entry.rings[0].map((p) => p[1]);
      eachCell(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (key) => {
        const list = this.cells.get(key);
        if (list) list.push(entry);
        else this.cells.set(key, [entry]);
      });
    }
  }

  /** The lots `keep` holds for, by place. */
  only(keep: (lot: string) => boolean): LotsByPlace {
    return new LotsByPlace(this.lots.filter((l) => keep(l.lot)));
  }

  /** How many metres of the lines run over each lot, to the metre; none for the rest. */
  metresOf(lines: readonly Ring[]): Map<string, number> {
    const out = new Map<string, number>();
    for (const line of lines)
      for (let i = 0; i + 1 < line.length; i++) {
        const [[ax, ay], [bx, by]] = [line[i], line[i + 1]];
        const lengthM = Math.hypot(bx - ax, by - ay);
        const n = Math.ceil(lengthM);
        for (let k = 0; k < n; k++) {
          const t = (k + 0.5) / n;
          const p: Pt = [ax + t * (bx - ax), ay + t * (by - ay)];
          eachCell(p[0], p[1], p[0], p[1], (key) => {
            const here = (this.cells.get(key) ?? []).filter((l) => inPolygon(l.rings, p));
            for (const lot of new Set(here.map((l) => l.lot)))
              out.set(lot, (out.get(lot) ?? 0) + lengthM / n);
          });
        }
      }
    return out;
  }

  /** `streetSides`' `inOtherLot` for a building on the map lots `own`. */
  inOtherLot(own: Iterable<string>): (p: Pt) => boolean {
    const mine = new Set(own);
    return (p) => {
      let other = false;
      eachCell(p[0], p[1], p[0], p[1], (key) => {
        other = (this.cells.get(key) ?? []).some((l) => !mine.has(l.lot) && inPolygon(l.rings, p));
      });
      return other;
    };
  }
}

/**
 * The active lots of `src_parcels` by map lot, so a condominium's records are one lot. The
 * outlines are in EPSG:7131.
 */
export async function lotsByPlace(db: Duck): Promise<LotsByPlace> {
  const rows = await db.all<{ lot: string; g: string }>(`
    SELECT mapblklot AS lot,
      ST_AsGeoJSON(ST_Transform(geom, 'EPSG:4326', 'EPSG:7131', always_xy := true)) AS g
    FROM (SELECT DISTINCT mapblklot, geom FROM src_parcels
          WHERE active AND mapblklot IS NOT NULL AND geom IS NOT NULL)`);
  return new LotsByPlace(
    rows.flatMap(({ lot, g }) => {
      const shape = JSON.parse(g) as PolygonGeom | MultiPolygonGeom;
      const polygons = shape.type === 'Polygon' ? [shape.coordinates] : shape.coordinates;
      return polygons.map((rings) => ({
        lot,
        rings: rings.map((ring) => ring.map(([x, y]): Pt => [x, y]))
      }));
    })
  );
}
