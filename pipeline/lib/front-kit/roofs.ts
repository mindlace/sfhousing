// What finishes a front at its roof edge.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import { FRONT_KIT } from '../../front-kit-config.js';
import { bayLine, type BaySpec, type Corner } from './parts.js';
import { lookOf, prism, type KitSolid } from './solid.js';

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
  const edge = movedOut(line.slice(first, last + 1), outM);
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
