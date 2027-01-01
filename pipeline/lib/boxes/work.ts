// The work on one building of the `boxes` step: from one object to its boxes and its roof record. It
// reads nothing but the LiDAR tiles that the object names, so that its result can be kept (kept.ts).
import { BOXES } from '../../boxes-config.js';
import { area, toGeoJson, type Bbox7131, type MultiPoly, type Ring } from '../../geom.js';
import type { NamedLidar, NamedTile } from '../lidar-named.js';
import { checkParts, type PartsCheck } from '../lidar/dispute.js';
import { bboxOf, deriveBoxes, groundOf, type RenderBox, type RoofRecord } from '../lidar/derive.js';
import type { RasterWindow } from '../lidar/mosaic.js';
import { countedParts, partBoxes, partCoverage, uncoveredArea, type Part } from '../lidar/parts.js';
import {
  AT_SURVEY,
  derivationBbox,
  hasHeights,
  type Footprint,
  type Shift
} from '../lidar/register.js';
import { StreetIndex } from '../lidar/streets.js';

/** What `keptCodeHash` starts from: this file takes only the type of the module that reads tiles. */
export const BOXES_WORK_CODE = ['pipeline/lib/boxes/work.ts', 'pipeline/lib/lidar-named.ts'];

export interface BoxesInput {
  footprint: Footprint;
  /** Its group has heights in the survey though the building has none (hasHeights). */
  groupHasHeights: boolean;
  parts: Part[];
  /** The public centrelines that one of its walls can face. */
  streets: Ring[];
  tiles: NamedTile[];
}

export interface BoxesResult {
  hasHeights: boolean;
  boxes: { k: number; src: string; base_m: number; height_m: number; g: string | null }[];
  /** roofRow without bid and cluster_id. */
  roof: Record<string, unknown>;
}

const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d + 0;
const roundOrNull = (v: number | null | undefined, d: number): number | null =>
  v === null || v === undefined || !Number.isFinite(v) ? null : round(v, d);

// Heights are clamped to heightRangeM and rounded to 0.1; baseM to [0, heightM) (ruling F6).
// derive.ts and parts.ts already do; this keeps the artifact's contract in one place.
export const clampH = (v: number): number =>
  Math.min(Math.max(round(v, 1), BOXES.heightRangeM[0]), BOXES.heightRangeM[1]);
const clampBase = (base: number, h: number): number =>
  Math.max(0, Math.min(round(base, 1), round(h - 0.1, 1)));

/**
 * The LiDAR window that a building's work reads: the derivation's, and all of its parts with the
 * 1 m that `checkParts` reads round them. A part can stand 60 m past the footprint, and one seen in
 * part only can be judged wrong.
 */
export function windowOf(fp: Footprint, parts: readonly Part[]): Bbox7131 {
  const own = derivationBbox([fp]);
  const all = bboxOf(parts.flatMap((p) => p.shape));
  return {
    x0: Math.min(own.x0, all.x0 - 1),
    y0: Math.min(own.y0, all.y0 - 1),
    x1: Math.max(own.x1, all.x1 + 1),
    y1: Math.max(own.y1, all.y1 + 1)
  };
}

/** The derivation of one building, with what `boxes --probe` prints and no result keeps. */
export function deriveBuilding(
  lidar: NamedLidar | null,
  input: BoxesInput
): ReturnType<typeof buildingBoxes> & { hasHeights: boolean; shift: Shift | null } {
  const { footprint: fp, parts, streets, tiles } = input;
  try {
    const w = lidar && lidar.only(tiles).window(windowOf(fp, parts));
    const own = w !== null && hasHeights(w, [fp]);
    const shift = own || input.groupHasHeights ? AT_SURVEY : null;
    const derived = buildingBoxes(w, fp, shift, new StreetIndex(streets), parts);
    return { ...derived, hasHeights: own, shift };
  } catch (cause) {
    throw new Error(`${fp.bid}: ${(cause as Error).message}`, { cause });
  }
}

export const boxesWork =
  (lidar: NamedLidar | null) =>
  (input: BoxesInput): BoxesResult => {
    const { footprint: fp } = input;
    const d = deriveBuilding(lidar, input);
    return {
      hasHeights: d.hasHeights,
      boxes: d.boxes.map((b) => {
        const heightM = clampH(b.heightM);
        return {
          k: b.k,
          src: b.src,
          base_m: clampBase(b.baseM, heightM),
          height_m: heightM,
          g: b.src === 'base' && b.shape === fp.shape ? null : toGeoJson(b.shape)
        };
      }),
      roof: roofRow(d.roof, d.shift, d.nParts, d.coverage, d.dropped, d.check)
    };
  };

/**
 * One building's boxes and roof record (see deriveBuildingBoxes in steps/boxes.ts). With counted parts the LiDAR
 * checks them first (`check`, null without any): a rejected building takes the plain LiDAR
 * derivation, no part boxes, and none at all when that falls back.
 */
export function buildingBoxes(
  w: RasterWindow | null,
  fp: Footprint,
  shift: Shift | null,
  streets: StreetIndex,
  parts: Part[]
): {
  boxes: RenderBox[];
  roof: RoofRecord;
  nParts: number;
  coverage: number | null;
  dropped: number;
  check: PartsCheck | null;
} {
  const counted = countedParts(parts);
  if (counted.length === 0) {
    const d = deriveBoxes(w, { fp, shift, streets });
    return {
      boxes: d.roof.fallback ? [] : d.boxes,
      roof: d.roof,
      nParts: 0,
      coverage: null,
      dropped: 0,
      check: null
    };
  }
  const check = checkParts(w, fp, shift, counted);
  if (check.rejected) {
    const d = deriveBoxes(w, { fp, shift, streets });
    return {
      boxes: d.roof.fallback ? [] : d.boxes,
      roof: d.roof,
      nParts: counted.length,
      coverage: partCoverage(fp.shape, counted),
      dropped: 0,
      check
    };
  }
  const boxes = partBoxes(fp.bid, counted, 0);
  const coverage = partCoverage(fp.shape, counted);
  const uncovered: MultiPoly = uncoveredArea(fp.shape, counted);
  if (!(area(uncovered) > 0)) {
    // Parts cover the footprint: no derivation (F3), but the ground is still recorded.
    const g = groundOf(w, fp, shift);
    const roof: RoofRecord = {
      bid: fp.bid,
      roof: 'unknown',
      eaveM: null,
      ridgeM: null,
      ridgeDeg: null,
      groundM: g?.groundM ?? null,
      groundMinM: g?.groundMinM ?? null,
      fallback: null,
      nFront: 0,
      nStep: 0,
      stepsCapped: false,
      sliced: false,
      stepCap: BOXES.stepCap
    };
    return { boxes, roof, nParts: counted.length, coverage, dropped: 0, check };
  }
  const d = deriveBoxes(w, { fp, shift, streets, area: uncovered, kStart: boxes.length });
  if (d.roof.fallback)
    return {
      boxes,
      roof: d.roof,
      nParts: counted.length,
      coverage,
      dropped: area(uncovered),
      check
    };
  return {
    boxes: [...boxes, ...d.boxes],
    roof: d.roof,
    nParts: counted.length,
    coverage,
    dropped: 0,
    check
  };
}

function roofRow(
  r: RoofRecord,
  shift: Shift | null,
  nParts: number,
  coverage: number | null,
  dropped: number,
  check: PartsCheck | null
): Record<string, unknown> {
  return {
    roof: r.roof,
    eave_m: r.eaveM,
    ridge_m: r.ridgeM,
    ridge_deg: r.ridgeDeg,
    ground_m: r.groundM,
    ground_min_m: r.groundMinM,
    shift_dx: shift ? round(shift.dx, 3) : null,
    shift_dy: shift ? round(shift.dy, 3) : null,
    shift_source: shift?.source ?? null,
    reg_score: roundOrNull(shift?.score, 4),
    reg_ratio: roundOrNull(shift?.ratio, 4),
    reg_sharp_x: roundOrNull(shift?.sharpX, 3),
    reg_sharp_y: roundOrNull(shift?.sharpY, 3),
    reg_flagged: shift ? shift.flagged : null,
    fallback: r.fallback,
    n_front: r.nFront,
    n_step: r.nStep,
    steps_capped: r.stepsCapped,
    n_parts: nParts,
    parts_coverage: roundOrNull(coverage, 3),
    uncovered_dropped: round(dropped, 1),
    parts_checked: check?.checked ?? 0,
    parts_disputed: check?.disputed ?? 0,
    parts_rejected: check?.rejected ?? false,
    sliced: r.sliced,
    step_cap: r.stepCap
  };
}
