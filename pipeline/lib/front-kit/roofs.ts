// What finishes a front at its roof edge: cornice, gable, hip, slopes, tile strip and parapet. Each
// but the cornice stands on the edge at `topM`, sunk a little into the roof, with an eave of its
// own.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import { bayLine, wallLook, windowRow, type BaySpec, type Corner } from './parts.js';
import { lookOf, prism, solidOf, type FlatFace, type KitSolid, type Place } from './solid.js';

/** Nearer than this to an end of the front is at it. */
const EDGE_M = 1e-6;

/** The line moved out by `outM`, its corners mitred. */
function movedOut(line: readonly Corner[], outM: number): Corner[] {
  const sides = line.slice(1).map(([u1, v1], k) => {
    const [u0, v0] = line[k];
    const length = Math.hypot(u1 - u0, v1 - v0);
    return [-(v1 - v0) / length, (u1 - u0) / length] as const;
  });
  return line.map(([u, v], k): Corner => {
    const [p, q] = [sides[Math.max(0, k - 1)], sides[Math.min(k, sides.length - 1)]];
    const reach = outM / (1 + p[0] * q[0] + p[1] * q[1]);
    return [u + (p[0] + q[0]) * reach, v + (p[1] + q[1]) * reach];
  });
}

/** What a cornice goes round: a bay's plan, or a square piece of wall that stands forward. */
export type CorniceStep = Pick<BaySpec, 'form' | 'from' | 'to' | 'outM'>;

/** A thin cornice along the roof edge of the whole front, round each step that stands before it. */
export function cornice(c: {
  widthM: number;
  wallV: number;
  roofM: number;
  tone: number;
  /** Left to right, clear of each other. One may end at the end of the front. */
  steps?: readonly CorniceStep[];
}): KitSolid {
  const { outM, belowM, aboveM, sunkM } = FRONT_KIT.cornice;
  const { widthM, wallV } = c;
  const line: Corner[] = [
    [0, wallV],
    ...(c.steps ?? []).flatMap((step) => bayLine({ ...step, wallV })),
    [widthM, wallV]
  ];
  // a step at an end of the front leaves no wall there to go along
  const isAtEnd = ([u]: Corner): boolean => u < EDGE_M || u > widthM - EDGE_M;
  const first = line.findLastIndex((corner) => isAtEnd(corner) && corner[0] < EDGE_M);
  const last = line.findIndex((corner) => isAtEnd(corner) && corner[0] > EDGE_M);
  const isRepeated = ([u, v]: Corner, k: number, all: readonly Corner[]): boolean =>
    k > 0 && Math.hypot(u - all[k - 1][0], v - all[k - 1][1]) < EDGE_M;
  const own = line.slice(first, last + 1).filter((corner, k, all) => !isRepeated(corner, k, all));
  const edge = movedOut(own, outM);
  const look = lookOf({ kind: FRONT_KIND.trim, tone: c.tone });
  return prism(
    [
      { at: [0, wallV - sunkM] },
      ...edge.map((at, k) => (k < edge.length - 1 ? { at, look } : { at })),
      { at: [widthM, wallV - sunkM] }
    ],
    c.roofM - belowM,
    c.roofM + aboveM
  );
}

type Look = FlatFace['look'];
const ROOF = lookOf({ kind: FRONT_KIND.roof });

/**
 * Where a roof part stands: over a span of the front, from a plane at the street back into the
 * house.
 */
export interface RoofPlace {
  from: number;
  to: number;
  frontV: number;
  backV: number;
  /** The roof edge it stands on. */
  topM: number;
  riseM: number;
  tone: number;
}

/**
 * An outline seen from the street, left to right along its top, run from `frontV` back to `backV`.
 */
function runBack(
  outline: readonly (readonly [u: number, z: number])[],
  [frontV, backV]: readonly [number, number],
  o: { front: Look; top: Look; side: Look }
): KitSolid {
  const count = outline.length;
  const at = (v: number): Place[] => outline.map(([u, z]) => [u, v, z]);
  return solidOf([
    { ring: at(frontV), look: o.front },
    { ring: at(backV).reverse(), look: lookOf() },
    ...outline.map(([u0, z0], k): FlatFace => {
      const [u1, z1] = outline[(k + 1) % count];
      const isTop = k < count - 1 && Math.abs(u1 - u0) > EDGE_M;
      return {
        ring: [
          [u0, backV, z0],
          [u1, backV, z1],
          [u1, frontV, z1],
          [u0, frontV, z0]
        ],
        look: isTop ? o.top : o.side
      };
    })
  ]);
}

/** An outline seen from the left end, back to front along its top, run from `from` to `to`. */
function runAlong(
  outline: readonly (readonly [v: number, z: number])[],
  [from, to]: readonly [number, number],
  looks: readonly Look[],
  side: Look
): KitSolid {
  const at = (u: number): Place[] => outline.map(([v, z]) => [u, v, z]);
  return solidOf([
    { ring: at(from), look: side },
    { ring: at(to).reverse(), look: side },
    ...outline.map(([v0, z0], k): FlatFace => {
      const [v1, z1] = outline[(k + 1) % outline.length];
      return {
        ring: [
          [from, v0, z0],
          [to, v0, z0],
          [to, v1, z1],
          [from, v1, z1]
        ],
        look: looks[k]
      };
    })
  ]);
}

/**
 * A gable to the street, its wall `wallM` high under the slopes, with a window where there is room.
 */
export function gable(p: RoofPlace & { wallM?: number; windowM: number }): KitSolid {
  const { sunkM, eaveM, windowRiseM } = FRONT_KIT.roof;
  const { from, to, topM, tone } = p;
  // stored in steps of a decimetre, so that the slopes drawn are the real ones
  const riseM = Math.round(10 * p.riseM) / 10;
  const wallM = p.wallM ?? 0;
  const eave = topM + eaveM + wallM;
  // where its window's floor is: the eave, or the foot of its own wall
  const zeroM = wallM > 0 ? topM : eave;
  const heightM = eave + riseM - zeroM;
  const hasWindow = wallM > 0 || riseM >= windowRiseM;
  const row = hasWindow ? windowRow(to - from, p.windowM) : null;
  const floors = { zeroM, floorM: Math.min(heightM, FRONT_KIT.floorM[1]), topM: eave + riseM };
  const front: Look = {
    ...wallLook(FRONT_KIND.gable, floors, tone, {
      row: row?.columns ? { columns: 1, windowM: row.windowM } : undefined
    }),
    rakeLeftCm: Math.round(10 * riseM) * 10,
    rakeRightCm: Math.round(10 * riseM) * 10
  };
  return runBack(
    [
      [from, topM - sunkM],
      [from, eave],
      [(from + to) / 2, eave + riseM],
      [to, eave],
      [to, topM - sunkM]
    ],
    [p.frontV, p.backV],
    { front, top: ROOF, side: lookOf({ tone }) }
  );
}

/** A small house on a slope with a window in it. It stands `topM` up the slope. */
export const dormer = (p: Omit<RoofPlace, 'riseM' | 'backV'> & { backV: number }): KitSolid => {
  const { wallM, riseM, windowM } = FRONT_KIT.CR.dormer;
  return gable({ ...p, wallM, riseM, windowM });
};

/** A roof with a slope to each side, its ridge along the longer way. */
export function hip(p: RoofPlace): KitSolid {
  const { sunkM, eaveM, hip: sizes } = FRONT_KIT.roof;
  const { from, to, frontV, backV, topM, tone } = p;
  const [low, eave, top] = [topM - sunkM, topM + eaveM, topM + eaveM + p.riseM];
  const [widthM, depthM] = [to - from, frontV - backV];
  const inM = sizes.inset * Math.min(widthM, depthM);
  const isAlong = widthM >= depthM;
  const [middleU, middleV] = [(from + to) / 2, (frontV + backV) / 2];
  /** The ridge's left or street end, and its other. */
  const [p0, p1]: Place[] = isAlong
    ? [
        [from + inM, middleV, top],
        [to - inM, middleV, top]
      ]
    : [
        [middleU, frontV - inM, top],
        [middleU, backV + inM, top]
      ];
  const plan: Corner[] = [
    [from, backV],
    [from, frontV],
    [to, frontV],
    [to, backV]
  ];
  const [backLeft, left, right, backRight] = plan.map(([u, v]): Place => [u, v, eave]);
  const side = lookOf({ tone });
  const slopes: Place[][] = isAlong
    ? [
        [backLeft, p0, left],
        [left, p0, p1, right],
        [right, p1, backRight],
        [backRight, p1, p0, backLeft]
      ]
    : [
        [backLeft, p1, p0, left],
        [left, p0, right],
        [right, p0, p1, backRight],
        [backRight, p1, backLeft]
      ];
  return solidOf([
    ...plan.map(([u0, v0], k): FlatFace => {
      const [u1, v1] = plan[(k + 1) % plan.length];
      return {
        ring: [
          [u0, v0, eave],
          [u1, v1, eave],
          [u1, v1, low],
          [u0, v0, low]
        ],
        look: side
      };
    }),
    ...slopes.map((ring): FlatFace => ({ ring, look: ROOF })),
    { ring: plan.map(([u, v]): Place => [u, v, low]), look: side }
  ]);
}

/** A roof with its ridge along the front, `ridgeV`, falling to the street and to the back. */
export function sideGable(p: RoofPlace & { ridgeV: number }): KitSolid {
  const { sunkM, eaveM } = FRONT_KIT.roof;
  const { from, to, frontV, ridgeV, backV, topM, tone } = p;
  const side = lookOf({ tone });
  return runAlong(
    [
      [backV, topM - sunkM],
      [backV, topM + eaveM],
      [ridgeV, topM + eaveM + p.riseM],
      [frontV, topM + eaveM],
      [frontV, topM - sunkM]
    ],
    [from, to],
    [side, ROOF, ROOF, side, side],
    side
  );
}

/** A narrow strip of tiles along the edge of a flat roof. */
export function tileStrip(p: Omit<RoofPlace, 'backV' | 'riseM'>): KitSolid {
  const { riseM, ridgeM, backM } = FRONT_KIT.roof.tile;
  return sideGable({ ...p, riseM, ridgeV: p.frontV - ridgeM, backV: p.frontV - backM });
}

/**
 * The street slope of a roof whose upper part is today's: from the wall up to it behind the cut.
 */
export function leanTo(p: RoofPlace): KitSolid {
  const { sunkM, eaveM } = FRONT_KIT.roof;
  const { from, to, frontV, backV, topM, tone } = p;
  const side = lookOf({ tone });
  return runAlong(
    [
      [backV, topM - sunkM],
      [backV, topM + p.riseM],
      [frontV, topM + eaveM],
      [frontV, topM - sunkM]
    ],
    [from, to],
    [side, ROOF, side, side],
    side
  );
}

/** A parapet that rises to the middle of the front, a little proud of its wall. */
export function shapedParapet(p: Omit<RoofPlace, 'backV' | 'riseM'>): KitSolid {
  const { sunkM, shaped } = FRONT_KIT.roof;
  const { from, to, topM, tone } = p;
  const outline = shaped.outline.map(
    ([along, up]) => [from + along * (to - from), topM + up * shaped.riseM] as const
  );
  const [low, front] = [topM - sunkM - 0.15, p.frontV + shaped.outM];
  const floors = { zeroM: low, floorM: 0, topM: topM + shaped.riseM };
  return runBack([[from, low], ...outline, [to, low]], [front, front - shaped.thickM], {
    front: wallLook(FRONT_KIND.wall, floors, tone),
    top: lookOf({ tone }),
    side: lookOf({ tone })
  });
}
