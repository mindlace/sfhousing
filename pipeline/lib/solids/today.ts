// The work on one building of the `solids` step: from one object to its plain shape, the one it has
// without a hand-made model. It reads nothing but the object, so that its result can be kept
// (kept.ts). What makes the objects is in today-inputs.ts, and the models are in lib/towers.
import type { Ring } from '../../../src/lib/solids/rings.js';
import type { RoofFitReason } from '../roofs/fit-solid.js';
import {
  assembleBuildings,
  assemblePiecesCounting,
  type ArtifactBuilding,
  type ArtifactPiece,
  type HoledRepair,
  type RenderPieceRow
} from './assemble.js';
import { packMesh, unpackMesh, type PackedMesh } from './blob.js';
import type { Cutter, FrontsUnion } from './cut.js';
import { fitRowFromBlobs, type FitRow } from './fitted.js';

/** What `keptCodeHash` starts from; cut.ts by itself, as this file takes only its types. */
export const TODAY_WORK_CODE = ['pipeline/lib/solids/today.ts', 'pipeline/lib/solids/cut.ts'];

/** A FitRow, the bytes of its arrays as base64. */
export interface PackedFit {
  bid: string;
  lngLat: string;
  zM: string;
  indices: string;
  surfaces: string;
}

export interface TodayInput {
  /** As renderRows orders them. */
  rows: RenderPieceRow[];
  /** The lots that the rows name, on the grid; one that the parcel read lacks is not there. */
  lots: [string, Ring[][]][];
  fit: PackedFit | null;
  fitReason: RoofFitReason | null;
}

type PackedPiece = Omit<ArtifactPiece, 'mesh'> & { mesh: PackedMesh };
type PackedBuilding = Omit<ArtifactBuilding, 'mesh' | 'model'> & { mesh: PackedMesh };

export interface TodayResult {
  /** By lot, the one on no lot last. */
  pieces: PackedPiece[];
  building: PackedBuilding;
  /** What the building adds to the run's counts. */
  counts: Record<string, number>;
  holed: HoledRepair[];
}

export type Assemble = typeof assemblePiecesCounting;

const packed = (a: ArrayBufferView): string =>
  Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');

export const packFit = ({ bid, lngLat, zM, indices, surfaces }: FitRow): PackedFit => ({
  bid,
  lngLat: packed(lngLat),
  zM: packed(zM),
  indices: packed(indices),
  surfaces: packed(surfaces)
});

const unpackFit = ({ bid, ...blobs }: PackedFit): FitRow =>
  fitRowFromBlobs(bid, {
    lngLat: Buffer.from(blobs.lngLat, 'base64'),
    zM: Buffer.from(blobs.zM, 'base64'),
    indices: Buffer.from(blobs.indices, 'base64'),
    surfaces: Buffer.from(blobs.surfaces, 'base64')
  });

/** `assemble`: the tests swap it to fault the lot read. */
export const todayWork =
  (cutter: Cutter, frontsUnion: FrontsUnion, assemble: Assemble = assemblePiecesCounting) =>
  ({ rows, lots, fit, fitReason }: TodayInput): TodayResult => {
    const { bid } = rows[0];
    const fits = new Map(fit ? [[bid, unpackFit(fit)]] : []);
    const made = assemble(rows, new Map(lots), undefined, undefined, fits, cutter, frontsUnion);
    const reasons = new Map(fitReason ? [[bid, fitReason]] : []);
    const [{ model: _model, ...building }] = assembleBuildings(rows, made.pieces, fits, reasons);
    return {
      pieces: made.pieces.map((p) => ({ ...p, mesh: packMesh(p.mesh) })),
      building: { ...building, mesh: packMesh(building.mesh) },
      counts: {
        'solids.pieces.dropped': made.dropped,
        'solids.pieces.lot_missing': made.lotMissing,
        'solids.rings.cleaned': made.ringsCleaned,
        'solids.rings.repaired': made.ringsRepaired,
        'solids.rings.crossed_kept': made.crossedKept,
        'solids.rings.repaired_holed': made.repairedHoled.length,
        'solids.rings.simplified': made.ringsSimplified,
        'solids.rings.simplify_kept': made.simplifyKept,
        'solids.corners.before': made.cornersBefore,
        'solids.corners.after': made.cornersAfter,
        'solids.pieces.simplify_rung.full': made.rungs.full,
        'solids.pieces.simplify_rung.one': made.rungs.one,
        'solids.pieces.simplify_rung.none': made.rungs.none,
        'solids.pieces.fallback_simplified': made.fallbackSimplified,
        'solids.pieces.hole_filled': made.holeFilled
      },
      holed: made.repairedHoled
    };
  };

export const unpackPieces = (r: TodayResult): ArtifactPiece[] =>
  r.pieces.map((p) => ({ ...p, mesh: unpackMesh(p.mesh) }));
