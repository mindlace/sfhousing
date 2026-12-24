// A house's fronts from its record: the kit's parts laid out on each street side and joined to today's
// shape, tried again with less on them before the house keeps today's shape.
import { FRONT_KIND } from '../../../src/lib/data/front-faces.js';
import type { Pt, Ring } from '../../../src/lib/solids/rings.js';
import type { FrontRecord } from '../fronts/record.js';
import type { StreetSide } from '../fronts/sides.js';
import type { ArtifactPiece } from '../solids/assemble.js';
import { bodyAt } from './body.js';
import { siteOf, type FrontSite } from './frame.js';
import {
  baseOf,
  sideFallback,
  type BuiltFront,
  type FrontBuilder,
  type FrontFallback
} from './join.js';
import type { Front } from './parts.js';
import { pavementPlace, sideFrame } from './pavement.js';
import { frontOf } from './types.js';

export interface House {
  record: FrontRecord;
  /** The building's street sides, the main one among them. */
  sides: readonly StreetSide[];
  pieces: ArtifactPiece[];
  /** Each lot's rings on the grid, read even-odd. */
  lots: ReadonlyMap<string, Ring[]>;
  /** The outlines of the buildings around it, EPSG:7131. */
  neighbours: Ring[];
}

/** A place on the pavement and its ground, absolute metres. */
export interface PavementPoint {
  lngLat: Pt;
  zeroM: number;
}

/** What was given up to keep a front. */
export const FRONT_RETRIES = ['door_lowered', 'simpler', 'corner_left_out'] as const;
export type FrontRetry = (typeof FRONT_RETRIES)[number];

export interface HouseFront extends BuiltFront {
  /** Before the main side's door and its first garage; null without one. */
  door: PavementPoint | null;
  garage: PavementPoint | null;
  retries: FrontRetry[];
}
/** `no_kit`: the kit has no such type yet. That is no fault of the house. */
export interface NoHouseFront {
  fallback: FrontFallback | 'no_kit';
  why: string;
}

/** A house this shallow has no room for a stair inside, and the kit then puts its door at the pavement. */
const NO_STAIR_DEPTH_M = 1;

const isRaised = (front: Front): boolean =>
  front.add.some((s) => s.faces.some((f) => f.kind === FRONT_KIND.steps));

/** The record with less on it: one garage, no cornice, else a bay fewer; null when nothing is left. */
function simpler(r: FrontRecord): FrontRecord | null {
  const less: FrontRecord = {
    ...r,
    garage: r.garage === 'none' ? 'none' : 'single',
    roof: r.roof === 'cornice' ? 'plain' : r.roof
  };
  if (less.garage !== r.garage || less.roof !== r.roof) return less;
  return r.bays > 0 ? { ...r, bays: r.bays - 1 } : null;
}

/**
 * The house with its fronts, or why it keeps today's shape. A front that enters a neighbour's building
 * is tried once more with its door at the pavement, since `siteOf` looks for neighbours only a metre
 * out and a stair may go three; one with too many triangles once more with less on it. A corner side
 * that cannot be built is left out rather than the main front.
 */
export function houseFront(build: FrontBuilder, h: House): HouseFront | NoHouseFront {
  const main = h.sides.find((s) => s.role === 'main');
  if (!main) return { fallback: 'failed', why: 'a record without a main side' };
  const groundM = baseOf(h.pieces, main);
  const meshes = h.pieces.map((p) => p.mesh);
  const placed = h.sides
    .filter((s) => s.role !== 'other')
    .map((side) => {
      const body = bodyAt(sideFrame(side), meshes);
      return { side, body, unfit: sideFallback(side, body, groundM) };
    });
  const own = placed.find((p) => p.side === main)!;
  if (own.unfit) return own.unfit;
  let corners = placed.filter((p) => p !== own && !p.unfit);

  const retries: FrontRetry[] = [];
  let record = h.record;
  let depthM: number | null = null;
  const siteAt = ({ side, body }: typeof own): FrontSite =>
    siteOf(side, {
      groundM,
      roofM: body.roofM!,
      depthM: depthM ?? body.depthM,
      neighbours: h.neighbours
    });
  for (;;) {
    let fronts: { front: Front; side: StreetSide }[];
    try {
      fronts = [own, ...corners].map((p) => ({ side: p.side, front: frontOf(record, siteAt(p)) }));
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      return { fallback: why.startsWith('no kit for ') ? 'no_kit' : 'failed', why };
    }
    const built = build({ pieces: h.pieces, fronts, lots: h.lots, neighbours: h.neighbours });
    const [{ front }] = fronts;
    if (!('fallback' in built)) {
      const frame = sideFrame(main);
      const point = (u: number | null, zeroM: number | null): PavementPoint | null =>
        u === null || zeroM === null
          ? null
          : { lngLat: pavementPlace(main, frame, u), zeroM: groundM + zeroM };
      return {
        ...built,
        door: point(front.doorU, front.doorZeroM),
        garage: point(front.garageU, front.garageZeroM),
        retries
      };
    }
    const less = simpler(record);
    if (built.fallback === 'neighbour' && depthM === null && isRaised(front)) {
      depthM = NO_STAIR_DEPTH_M;
      retries.push('door_lowered');
    } else if (built.fallback === 'triangles' && !retries.includes('simpler') && less) {
      record = less;
      retries.push('simpler');
    } else if (corners.length) {
      corners = [];
      retries.push('corner_left_out');
    } else return built;
  }
}
