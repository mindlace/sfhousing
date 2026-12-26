// Test only: a house for the front kit's tests, its walls off the grid's lines.
import { pieceSolid } from '../../src/lib/solids/piece';
import type { Pt, Ring } from '../../src/lib/solids/rings';
import type { House } from '../lib/front-kit/house';
import { sideFrame } from '../lib/front-kit/pavement';
import type { FrontRecord } from '../lib/fronts/record';
import type { StreetSide } from '../lib/fronts/sides';
import type { ArtifactPiece } from '../lib/solids/assemble';

export const GROUND_M = 20;
export const record = (over: Partial<FrontRecord> = {}): FrontRecord => ({
  bid: 'b',
  lot: 'A',
  source: 'read',
  type: 'FCB',
  floors: 3,
  roof: 'cornice',
  bay: 'angled',
  bays: 1,
  doorSide: 'left',
  doorLevel: 'ground',
  entry: 'recessed',
  stair: 'none',
  garage: 'single',
  shop: false,
  overhang: false,
  tone: 'light',
  ...over
});

/** A front line that runs 33 degrees off east, so that no wall falls along the grid. */
export function sideOf(lengthM: number, over: Partial<StreetSide> = {}): StreetSide {
  const turn = (33 * Math.PI) / 180;
  const a: Pt = [50_700, 25_100];
  return {
    bid: 'b',
    ordinal: 0,
    cnn: '1',
    street: 'A ST',
    a,
    b: [a[0] + lengthM * Math.cos(turn), a[1] + lengthM * Math.sin(turn)],
    lengthM,
    strayM: 0,
    addresses: 1,
    role: 'main',
    toLotLineM: 2,
    pavementM: Array.from({ length: Math.ceil(lengthM) + 1 }, () => GROUND_M),
    ...over
  };
}
export const rect = (u0: number, v0: number, u1: number, v1: number): Pt[] => [
  [u0, v0],
  [u1, v0],
  [u1, v1],
  [u0, v1]
];
export const onGrid = (side: StreetSide, ring: Pt[]): Ring =>
  ring.map(([u, v]) => sideFrame(side).toGrid(u, v));
export const inCity = (side: StreetSide, ring: Pt[]): Ring =>
  ring.map(([u, v]) => sideFrame(side).toCity(u, v));

export function pieceOn(
  side: StreetSide,
  lot: string | null,
  plan: Pt[],
  heightM: number
): ArtifactPiece {
  const ring = onGrid(side, plan).map(([x, y]): Pt => [Math.round(x), Math.round(y)]);
  return {
    parcelId: lot,
    bid: 'b',
    ordinal: 0,
    method: 'prisms',
    fallback: null,
    groundM: GROUND_M,
    groundMinM: GROUND_M,
    mesh: pieceSolid([{ rings: [ring], baseM: 0, heightM }])
  } as ArtifactPiece;
}

/** A house 15 m deep whose lots are strips of these widths, left to right, running 2 m out. */
export function house(
  widths = [7.6],
  o: { heightM?: number; side?: Partial<StreetSide> } = {}
): House {
  const widthM = widths.reduce((s, w) => s + w, 0);
  const side = sideOf(widthM, o.side);
  const lots = new Map<string, Ring[]>();
  let from = 0;
  const pieces = widths.map((w, k) => {
    const lot = 'ABC'[k];
    lots.set(lot, [onGrid(side, rect(from, -20, from + w, 2))]);
    const piece = pieceOn(side, lot, rect(from, -15, from + w, 0), o.heightM ?? 9);
    from += w;
    return piece;
  });
  return { record: record(), sides: [side], pieces, lots, neighbours: [], otherLots: [] };
}
