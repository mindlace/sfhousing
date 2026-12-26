import { DEFAULT_HEIGHT_M, MAX_LOTS_PER_PART, MESH_VERTEX_BYTES } from '$lib/data/mesh-tile';
import type { GroundGrid } from '$lib/data/ground-codec';
import type { DeckMesh } from '../decks/build';
import type { FarGround } from '../ground/far';
import type { ParcelId } from '$lib/data/parcel';
import type { CellFrame } from './sim-frame';

/**
 * Bytes per tile vertex: int16 x, y; uint16 z (dm); uint16 lot; bytes 8 to 10 the ground bits
 * (ground-bits.ts; zero with no ground); uint8 gradient.
 */
export const STRIDE = MESH_VERTEX_BYTES;
export { DEFAULT_HEIGHT_M, MAX_LOTS_PER_PART };
/** Texels per row: the state texture and the lot lookup textures. */
export const STATE_W = 2048;
export const MAPLIBRE_EXTENT = 8192;

/**
 * The pick pass's 24-bit ids (RGB, alpha 255; spec sec-pick). A sim part or a project model
 * picks as its project row with this bit set.
 */
export const PICK_PROJECT_BIT = 1 << 23;
/** A moved lot look picks as its global record with this bit set; lot indices stay below it. */
export const PICK_LOOK_BIT = 1 << 22;
/** A bridge deck, whichever it is: both bits at once, which no row or look has. */
export const PICK_DECK_ID = PICK_PROJECT_BIT | PICK_LOOK_BIT;

export interface TileRef {
  z: number;
  x: number;
  y: number;
}

export interface TileLot {
  /** parcelId, or `~${z}/${x}/${y}/${featureIndex}` for a feature with none. */
  key: string;
  parcelId: ParcelId | null;
  /** Mean of the lot's feature bbox centres, in the units of its part. */
  cx: number;
  cy: number;
  /** Tallest box. */
  heightM: number;
  hs: number | null;
  /** One per feature, tile order. */
  boxes: [heightM: number, baseM: number][];
}

export interface MeshPart {
  /** STRIDE bytes per vertex. */
  vertices: ArrayBuffer;
  /** Uint16Array iff vertex count < 65,536. */
  indices: Uint16Array | Uint32Array;
  /** Part-local lot index = position. A lot may have no vertex in the part. */
  lots: TileLot[];
  /** The units across the tile that this part's coordinates count in. Absent: the tile's. */
  extent?: number;
  /**
   * Of a part of hand-made towers and of a front part, which are lit by them: x east, y south, z up
   * and a 0, signed bytes, 127 to the unit, a vertex.
   */
  normals?: ArrayBuffer;
  /**
   * Of a front part: WALL_BYTES a vertex (`$lib/data/front-faces.ts`). Its vertices' z is int16,
   * and every one of them stands with its building, a foot too: its z is its depth.
   */
  walls?: ArrayBuffer;
}

export interface TileMeshData extends TileRef {
  extent: number;
  parts: MeshPart[];
  triangles: number;
}

export interface MeshFeature {
  key: string;
  parcelId: ParcelId | null;
  heightM: number;
  baseM: number;
  hs: number | null;
  /** The building's stored ground and the lowest point of it, NAVD88 metres; none at z12 and z13. */
  groundM: number | null;
  groundMinM: number | null;
  /** classifyRings output: polygons, each an outer ring then its holes. */
  polygons: { x: number; y: number }[][][];
  bbox: [number, number, number, number];
}

export type ToWorker =
  /**
   * The buildings archive, and the mesh tile archive, the ground and the bridge decks when the
   * dataset has them. Decks stand on the ground: with no groundUrl none are asked for.
   */
  | {
      type: 'init';
      url: string;
      meshUrl: string | null;
      groundUrl: string | null;
      decksUrl: string | null;
    }
  | ({ type: 'tile' } & TileRef)
  | ({ type: 'cancel' } & TileRef)
  | { type: 'retry' }
  | { type: 'simCell'; cell: SimCellInput }
  | { type: 'looks'; looks: LooksInput };

export type FromWorker =
  /**
   * `source`: the archive the tile came from. 'mvt' at z14 and z15 is a fallback; at z12 and z13 it
   * is every tile, those with towers of the mesh archive in them too.
   */
  | ({
      type: 'tile';
      mesh: TileMeshData | null;
      source: 'mesh' | 'mvt';
      /** Milliseconds the worker spent turning a mesh tile's inflated bytes into `mesh` (0 for an empty or buildings tile). */
      decodeMs: number;
    } & TileRef)
  | ({ type: 'error'; message: string } & TileRef)
  /** The page's copy of the ground and of the far ground made of it, before any tile that stands on it. */
  | { type: 'ground'; grid: GroundGrid; far: FarGround }
  /** The ground did not load: the tiles that follow have none. */
  | { type: 'groundFailed'; message: string }
  /** Every bridge deck, once, after the ground; neither this nor the next when the ground failed. */
  | { type: 'decks'; mesh: DeckMesh }
  /** The decks did not load: their roads belong on the ground. */
  | { type: 'decksFailed'; message: string }
  | { type: 'simCell'; mesh: SimCellMesh }
  | { type: 'looks'; mesh: LooksMesh }
  | { type: 'simCellError'; key: string; seq: number; message: string }
  | { type: 'looksError'; seq: number; message: string };

/** Bytes per sim (and look) vertex; see sim-build.ts for the layout. */
export const SIM_STRIDE = 20;

export interface SimCellInput {
  key: string;
  seq: number;
  positions: Float64Array;
  startIndices: Uint32Array;
  partTopM: Float32Array;
  partSlot: Uint32Array;
  partAppearance: Uint8Array;
  partTypology: Uint8Array;
  partRevision: Uint16Array;
  /** Two a part, baseM and footM (ground/stand.ts `standsOf`); null on a flat map. */
  partStand: Float32Array | null;
}

export interface SimCellMesh {
  key: string;
  seq: number;
  frame: CellFrame;
  vertices: ArrayBuffer;
  /** Its flat footprints on the ground first, `sheetIndices` of them, then what stands. */
  indices: Uint16Array | Uint32Array;
  sheetIndices: number;
  triangles: number;
}

export interface LooksInput {
  seq: number;
  /** The moved records' rings, lng/lat, closed. */
  positions: Float64Array;
  startIndices: Uint32Array;
  /** Per ring: the record's global index, look kind, baseM and topM. */
  record: Uint32Array;
  kind: Uint8Array;
  baseM: Float32Array;
  topM: Float32Array;
  /** Two a ring, baseM and footM (timelapse/lot-looks.ts `lookStands`); null on a flat map. */
  stand: Float32Array | null;
}

export interface LooksPart {
  frame: CellFrame;
  vertices: ArrayBuffer;
  /** Its sand and slabs on the ground first, `sheetIndices` of them, then the stalled floors. */
  indices: Uint16Array | Uint32Array;
  sheetIndices: number;
  /** Part-local record index → global record. */
  records: Uint32Array;
}

export interface LooksMesh {
  seq: number;
  parts: LooksPart[];
}
