// The site a house front is built on. Metres: u along the front line, left to right from the
// street; v out towards the street, 0 on the front line; z above the building's base.
import { FRONT_KIT } from '../../front-kit-config.js';
import type { Ring } from '../../geom.js';
import type { StreetSide } from '../fronts/sides.js';

/** The roof of the house as it is, `backM` behind the front line; null where there is none. */
export interface TodaysRoof {
  heightAt(u: number, backM: number): number | null;
  /** Where the house ends along the front, round its middle. */
  endsAt(backM: number): [left: number, right: number] | null;
}

export interface FrontSite {
  widthM: number;
  /** The body's depth behind the line. */
  depthM: number;
  /** Today's roof edge at the street. */
  roofM: number;
  /** The pavement above the base; may be negative. */
  pavementM(u: number): number;
  toLotLineM: number;
  /**
   * Room past each end before a neighbour's building, 0 for a shared wall. Below 0 where a
   * neighbour's building stands before this front: that much of it can hold no bay.
   */
  roomLeftM: number;
  roomRightM: number;
  corner: boolean;
  /** Without one it is flat at `roofM`, over the whole of the site. */
  roof?: TodaysRoof;
}

/** Where the line at depth `v` runs inside the ring, as pairs along u. */
function spansAt(ring: Ring, v: number): [number, number][] {
  const at: number[] = [];
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[uj, vj], [ui, vi]] = [ring[j], ring[i]];
    if (vj > v !== vi > v) at.push(uj + ((ui - uj) * (v - vj)) / (vi - vj));
  }
  at.sort((p, q) => p - q);
  return Array.from({ length: at.length >> 1 }, (_, k) => [at[2 * k], at[2 * k + 1]]);
}

/** The room at each end, looking from a metre behind the line to a metre before it. */
function roomBeside(neighbours: Ring[], widthM: number): [left: number, right: number] {
  const { mostM, stepM, reachM } = FRONT_KIT.room;
  let [left, right]: [number, number] = [mostM, mostM];
  for (let v = -reachM + stepM / 2; v < reachM; v += stepM)
    for (const ring of neighbours)
      for (const [from, to] of spansAt(ring, v)) {
        // behind the line an overlap is two outlines of one party wall, not a building in the way
        const least = v < 0 ? 0 : -widthM;
        if (from + to < widthM) left = Math.min(left, Math.max(least, -to));
        else right = Math.min(right, Math.max(least, from - widthM));
      }
  return [left + 0, right + 0];
}

/**
 * A street side as the kit takes it.
 *
 * @param o.groundM the building's base, absolute metres
 * @param o.roofM today's roof edge at the street, above the base
 * @param o.neighbours the outlines of the buildings around it, in the side's coordinates
 */
export function siteOf(
  side: StreetSide,
  o: { groundM: number; roofM: number; depthM: number; neighbours: Ring[]; roof?: TodaysRoof }
): FrontSite {
  const { a, b, lengthM, pavementM } = side;
  const right = [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM];
  const inFrame = (ring: Ring): Ring =>
    ring.map(([x, y]) => {
      const [dx, dy] = [x - a[0], y - a[1]];
      return [dx * right[0] + dy * right[1], dx * right[1] - dy * right[0]];
    });
  const [roomLeftM, roomRightM] = roomBeside(o.neighbours.map(inFrame), lengthM);
  return {
    widthM: lengthM,
    depthM: o.depthM,
    roofM: o.roofM,
    pavementM(u) {
      // entry k is at min(k, lengthM), so the last step is mostly shorter than a metre
      const at = Math.min(Math.max(u, 0), lengthM);
      const k = Math.min(Math.floor(at), pavementM.length - 2);
      const share = (at - k) / (Math.min(k + 1, lengthM) - k);
      return pavementM[k] + share * (pavementM[k + 1] - pavementM[k]) - o.groundM;
    },
    toLotLineM: side.toLotLineM,
    roomLeftM,
    roomRightM,
    corner: side.role === 'corner',
    roof: o.roof
  };
}
