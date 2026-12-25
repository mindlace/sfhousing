// Where a front stands: its side's frame on the z15 grid, and what of it stands over the pavement,
// which goes to the nearest lot and must be clear of the neighbours' buildings.
import {
  GRID_EXTENT,
  gridTileOf,
  lngLatToGrid,
  tileUnitMetres
} from '../../../src/lib/data/mesh-grid.js';
import { area, difference, region, ringArea, union } from '../../../src/lib/solids/rings.js';
import type { Pt, Ring } from '../../../src/lib/solids/rings.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import { TOWERS } from '../../solids-config.js';
import { lngLatOf } from '../fronts/place.js';
import type { StreetSide } from '../fronts/sides.js';
import { lotRegions } from '../towers/pieces.js';
import type { KitSolid } from './solid.js';

/** A street side's (u, v) of `frame.ts` against the grid and EPSG:7131. */
export interface SideFrame {
  lengthM: number;
  toGrid(u: number, v: number): Pt;
  fromGrid(x: number, y: number): Pt;
  toCity(u: number, v: number): Pt;
  fromCity(p: Pt): Pt;
}

/** The metres over which the projection is taken as straight. */
const SPAN_M = 10;

export function sideFrame({ a, b, lengthM }: StreetSide): SideFrame {
  const right: Pt = [(b[0] - a[0]) / lengthM, (b[1] - a[1]) / lengthM];
  const toCity = (u: number, v: number): Pt => [
    a[0] + u * right[0] + v * right[1],
    a[1] + u * right[1] - v * right[0]
  ];
  const gridAt = (u: number, v: number): Pt => lngLatToGrid(...lngLatOf(toCity(u, v)));
  // projected at three places, as the lots and boxes were: the two metres differ by up to 0.4%
  const [x0, y0] = gridAt(0, 0);
  const [alongX, alongY] = gridAt(SPAN_M, 0).map((g, k) => (g - [x0, y0][k]) / SPAN_M);
  const [outX, outY] = gridAt(0, SPAN_M).map((g, k) => (g - [x0, y0][k]) / SPAN_M);
  const turn = alongX * outY - alongY * outX;
  return {
    lengthM,
    toCity,
    fromCity([x, y]) {
      const [dx, dy] = [x - a[0], y - a[1]];
      return [dx * right[0] + dy * right[1], dx * right[1] - dy * right[0]];
    },
    toGrid: (u, v) => [x0 + u * alongX + v * outX, y0 + u * alongY + v * outY],
    fromGrid(x, y) {
      const [dx, dy] = [x - x0, y - y0];
      return [(dx * outY - dy * outX) / turn, (dy * alongX - dx * alongY) / turn];
    }
  };
}

/** The frame with its ends moved to `left` and `right`, and what lies between them with them. */
export function fittedFrame(f: SideFrame, [left, right]: readonly [number, number]): SideFrame {
  const scale = (right - left) / f.lengthM;
  return {
    ...f,
    toGrid: (u, v) => f.toGrid(left + u * scale, v),
    fromGrid(x, y) {
      const [u, v] = f.fromGrid(x, y);
      return [(u - left) / scale, v];
    }
  };
}

/** Metres a grid step spans at a place on the grid. */
export const stepMetresAt = ([x, y]: Pt): number =>
  tileUnitMetres(15, gridTileOf(x, y, 15)[1], GRID_EXTENT);

/**
 * The place before `u` whose level the side's `pavementM` holds, as lng, lat: `toLotLineM` + 1 m out,
 * where `streetSides` reads every step.
 */
export const pavementPlace = (side: StreetSide, frame: SideFrame, u: number): Pt =>
  lngLatOf(frame.toCity(u, side.toLotLineM + 1));

/** The ground under the solids, in their (u, v). */
export function planOf(solids: readonly KitSolid[]): Ring[] {
  const up = solids.flatMap((s) =>
    Array.from(s.faceOf, (_, t) =>
      [0, 1, 2].map((k): Pt => {
        const i = s.indices[3 * t + k];
        return [s.positions[3 * i], s.positions[3 * i + 1]];
      })
    ).filter((ring) => ringArea(ring) > 0)
  );
  return up.length ? union(up) : [];
}

/** The ground two regions share. */
export const overlap = (a: Ring[], b: Ring[]): Ring[] => difference(a, difference(a, b));

const boundsOf = (rings: readonly Ring[]): [number, number, number, number] => {
  const out: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const ring of rings)
    for (const [x, y] of ring) {
      out[0] = Math.min(out[0], x);
      out[1] = Math.min(out[1], y);
      out[2] = Math.max(out[2], x);
      out[3] = Math.max(out[3], y);
    }
  return out;
};
const isNear = (a: readonly Ring[], b: readonly Ring[], within: number): boolean => {
  const [p, q] = [boundsOf(a), boundsOf(b)];
  return (
    p[0] - within <= q[2] && q[0] - within <= p[2] && p[1] - within <= q[3] && q[1] - within <= p[3]
  );
};

/** What of a front's plan lies in the neighbours' buildings and not in its own. */
export function inNeighbours(plan: Ring[], own: () => Ring[], neighbours: readonly Ring[]): Ring[] {
  const near = neighbours.filter((ring) => isNear(plan, [ring], 0));
  if (!near.length || !plan.length) return [];
  // each by itself, since two neighbours' outlines may overlap
  const theirs = union(...near.map((ring) => region([ring])));
  const both = overlap(plan, theirs);
  return both.length ? difference(both, own()) : [];
}

/** A lot further than this from a front gets none of it, in grid steps (about 6 m). */
const FAR_STEPS = 50;

/**
 * The ground of each lot by which a front is shared out: its own, and of what no lot holds the part
 * that is nearest. Rings in grid steps about the house. A lot far from the front is left out, and so
 * is one that holds next to nothing of the front metres, unless they all do.
 *
 * @param metres the front metre of each front
 */
export function frontRegions(
  lots: ReadonlyMap<string, Ring[]>,
  plan: Ring[],
  metres: readonly { ring: Ring; depthM: number }[],
  stepM: number
): Map<string, Ring[]> {
  const near = [...lots]
    .filter(([, rings]) => isNear(rings, plan, FAR_STEPS))
    .sort(([p], [q]) => (p < q ? -1 : 1));
  const holds = near.filter(([, rings]) => {
    const own = region(rings);
    return metres.some(({ ring, depthM }) => {
      const metre = region([ring]);
      const heldM2 = (area(metre) - area(difference(metre, own))) * stepM * stepM;
      return heldM2 >= FRONT_KIT.join.leastLotM * depthM;
    });
  });
  return lotRegions(new Map(holds.length ? holds : near), plan, TOWERS.regionStepM / stepM);
}
