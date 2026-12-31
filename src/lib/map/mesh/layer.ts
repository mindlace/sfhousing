// The existing buildings as a MapLibre custom layer: one mesh per buildings tile part from the
// meshing worker, one instanced draw per model, every vertex reading its lot's texel in the lot
// state texture. A per-lot change writes one texel; nothing is re-meshed.
import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  LightSpecification,
  Map as MapLibreMap
} from 'maplibre-gl';
import { WALL_BYTES } from '$lib/data/front-faces';
import { tileUnitMetres } from '$lib/data/mesh-grid';
import { MESH_TILE_MIN_Z } from '$lib/data/mesh-tile';
import type { ParcelId } from '$lib/data/parcel';
import { FTF_M } from '$lib/generator/constants';
import { groundAt } from '$lib/data/ground-codec';
import { DYING_FADE_DAYS, DYING_HOLD_DAYS, FLOOR_DEPTH_BIAS } from '../timelapse/constants';
import { DeckBatch, type DeckFrame } from '../decks/batch';
import { structuresOf, type DeckMesh } from '../decks/build';
import { deckPaint, deckPaintAt, type DeckPaintStyle } from '../decks/paint';
import { GROUND_MAX_M, GROUND_MIN_M, depthNudge, groundErrorM, nearerShare } from '../ground/depth';
import { holdFarGround } from '../ground/far';
import { createMapGround, type MapGroundOwner } from '../ground/map-ground';
import type { PixelGround } from '../ground/pixel';
import { meshExtent } from '../ground/stand';
import { SteadyZoom } from '../ground/steady-zoom';
import { metersPerPixel } from '../height/labels';
import { baseLayers } from '../style';
import type { Theme } from '../types';
import { ClearedLots } from './cleared-lots';
import { tileToLngLat } from './ground-bits';
import { linkProgram } from './link-program';
import type { LotRuntime, LotView, ModelId, ThinParts } from './lot-control';
import {
  fadeForZoom,
  fogRange,
  lightUniform,
  meshLook,
  simLook,
  type LightInput,
  type MeshLook,
  type SimLook
} from './look';
import { INSTANCE_BYTES, INSTANCE_LOT_BYTE, MODEL_REF_TILE, unitsPerMetre } from './models';
import { MODEL_ROW_BIT, MODEL_STRUCTURE_BIT, type SimCell, type SimLooks } from './sim-buildings';
import { cellInView, type CellFrame } from './sim-frame';
import {
  SIM_ATTR,
  SIM_FRAGMENT_SHADER,
  SIM_UNIFORMS,
  SIM_VERTEX_SHADER,
  type SimUniformName
} from './sim-shaders';
import {
  ATTR,
  CLEARED_LOTS,
  FRAGMENT_SHADER,
  TIMELAPSE_UNIFORMS,
  UNIFORMS,
  VERTEX_SHADER,
  type UniformName
} from './shaders';
import {
  MAX_TILE_Z,
  MIN_TILE_Z,
  TALLEST_M,
  AheadMemory,
  TileCache,
  aheadBudget,
  aheadDepth,
  beyondFog,
  followTravel,
  meshNeighbours,
  meshOverhangUnits,
  cacheCapBytes,
  planFrame,
  standIns,
  tileZoomOnGround,
  tileZoomToHorizon,
  tileKey,
  tilesAhead,
  type Pan,
  type Travel,
  type ViewTest
} from './tiles';
import {
  MAPLIBRE_EXTENT,
  PICK_DECK_ID,
  PICK_LOOK_BIT,
  PICK_PROJECT_BIT,
  SIM_STRIDE,
  STATE_W,
  STRIDE,
  type FromWorker,
  type MeshPart,
  type TileLot,
  type TileMeshData,
  type TileRef,
  type ToWorker
} from './types';

export const MESH_LAYER_ID = 'mesh-lots';

export { PICK_DECK_ID, PICK_LOOK_BIT, PICK_PROJECT_BIT };

/**
 * The most sim cell bytes (vertices and indices) uploaded in one frame; a swap past it waits for
 * the next frame. Measured at 4, 8 and 16 MB on the run swap and the history install
 * (docs/dev/map-perf.md "Sim mesh cases"): no upload frame reached 50 ms at any, so the largest.
 */
export const SIM_UPLOAD_BYTES_PER_FRAME = 16 * 1024 * 1024;

export interface MeshLayerOptions {
  /** Resolved against location.href before it goes to the worker. */
  archiveUrl: string;
  /**
   * The dataset's mesh tile archive (z14 and z15), resolved as archiveUrl is; absent or null, every
   * tile is meshed from archiveUrl's buildings tiles.
   */
  meshArchiveUrl?: string | null;
  /** The dataset's bridge decks, resolved as archiveUrl is; asked for only with a ground. */
  decksUrl?: string | null;
  runtime: LotRuntime;
  theme: Theme;
  coarse: boolean;
  /** Default true. */
  fog?: boolean;
  /** Fetch the tiles just outside the view before it needs them; default true. Tests, and the bench. */
  ahead?: boolean;
  /** A tile the view wants is in; one fetched ahead tells it once the view wants or draws it. */
  onTileLoaded?: () => void;
  /** A tile the view wants failed; one that failed ahead of it tells it once the view wants it. */
  onArchiveError?: (message: string) => void;
  /** The tiles the view wants and waits for; those ahead of it are not counted. */
  onPendingChange?: (pending: number) => void;
  /** The bridge decks are in, with the structures they are of: called once, after the ground. */
  onDecks?: (structures: ReadonlySet<string>) => void;
  /**
   * The decks failed for good, the ground being in: called once, after `onDecks` when it is their
   * programs that do not compile or a road of the style that cannot be read. With no ground, neither is.
   */
  onDecksFailed?: (message: string) => void;
  /**
   * A sim program failed to compile or link: called once, and no sim cell is drawn (the tiles
   * keep drawing).
   */
  onSimProgramError?: (e: Error) => void;
  /** Tests. */
  createWorker?: () => Worker;
}

/**
 * What MapLibre's covering code asks of a terrain (6.22.0: only this call, for each tile's lowest
 * and highest point), answered for any ground of the map area and any building on it. The map's
 * own terrain knows neither a building's height nor, at a tile zoom it has not loaded, the hills.
 */
const ANY_GROUND = {
  getMinMaxElevation: () => ({
    minElevation: GROUND_MIN_M,
    maxElevation: TALLEST_M + GROUND_MAX_M
  })
};

/** The map's ground and where its grid comes from, given together; neither: a flat map. */
export type MeshGroundOptions =
  | {
      /** The layer tells it when the grid arrives or fails. */
      ground: MapGroundOwner;
      /**
       * The dataset's ground grid, resolved as archiveUrl is; null only for a ground flat from the
       * start. With `ground` flat already, the worker asks for none.
       */
      groundUrl: string | null;
    }
  | { ground?: undefined; groundUrl?: undefined };

export type MeshLotsOptions = MeshLayerOptions & MeshGroundOptions;

export interface PickedLot {
  key: string;
  parcelId: ParcelId | null;
  heightM: number;
  hs: number | null;
}

/**
 * What a pick found: a city lot, a sim part or project model (its row), a moved look, or a bridge
 * deck or made model, which only hides what is under it.
 */
export type MeshHit =
  | ({ kind: 'lot' } & PickedLot)
  | { kind: 'sim'; row: number }
  | { kind: 'look'; record: number }
  | { kind: 'deck' };

export interface MeshStats {
  tilesLoaded: number;
  tilesDrawn: number;
  /** Tiles the view wants, asked for and not yet uploaded. */
  pending: number;
  /** Tiles asked for ahead of the view and not yet uploaded. */
  pendingAhead: number;
  /** Of `tilesLoaded`, those fetched ahead that the view has not yet wanted. */
  tilesAhead: number;
  /** Tiles loaded for the view since the layer started; one fetched ahead counts once it is wanted. */
  loads: number;
  gpuBytes: number;
  /** The drawn tiles' triangles plus every model instance's (instances × the model's triangles). */
  triangles: number;
  /** Of `triangles`, those of the drawn tiles' house fronts. */
  frontTriangles: number;
  /** Sim cells on the GPU. */
  simCells: number;
  /** Sim cells drawn last frame (in view and inside the draw distance). */
  simCellsDrawn: number;
  /** The drawn sim cells' triangles. */
  simTriangles: number;
  /** Bridge decks drawn last frame, those with a road and no slab too. */
  decks: number;
  /** Bridges' made models drawn last frame. */
  structures: number;
  /** Project rows held. */
  rows: number;
  /** Loaded tiles that came from the mesh archive (a tile it does not hold is not counted). */
  meshTiles: number;
  /** Mesh tiles that failed and were drawn from the buildings archive, since the layer started. */
  meshFallbacks: number;
  /** Mesh archive tiles decoded by the worker since the layer started (empty tiles not counted). */
  meshDecodes: number;
  /** The milliseconds those decodes took, in all. */
  meshDecodeMsTotal: number;
  /** The longest single decode, in milliseconds. */
  meshDecodeMsMax: number;
}

/** The wanted tiles the last frame was without. */
export interface MissingTiles {
  wanted: number;
  /** Not loaded, and not failed; `bare` with nothing of another zoom drawn in its place. */
  missing: { key: string; bare: boolean }[];
}

export interface RenderedBox {
  parcelId: ParcelId;
  heightM: number;
  baseM: number;
  view: LotView;
}

interface Program {
  program: WebGLProgram;
  u: Record<UniformName, WebGLUniformLocation | null>;
}

interface SimProgram {
  program: WebGLProgram;
  u: Record<SimUniformName, WebGLUniformLocation | null>;
}

interface GpuSimCell {
  kind: SimCell['kind'];
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  /** Cell-local slot → project row (R32UI). */
  slotRows: WebGLTexture;
  indexCount: number;
  /** Of those, the first ones, which are its flat footprints on the ground. */
  sheetIndices: number;
  indexType: number;
  frame: CellFrame;
  triangles: number;
  bytes: number;
}

/** One part of the moved lot looks' mesh (spec sec-looks). */
interface GpuLooksPart {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  /** Part-local record → global record (R32UI, ruling M7). */
  recordLookup: WebGLTexture;
  indexCount: number;
  /** Of those, the first ones, which are its sand and slabs on the ground. */
  sheetIndices: number;
  indexType: number;
  frame: CellFrame;
  /** The frame's tile units per metre at its centre: the sand's dot grid. */
  unitsPerM: number;
  bytes: number;
}

/** The programs that draw a frame's tile parts, in the order they draw. */
const TILE_PROGRAMS = ['tile', 'tileSmooth', 'tileFront'] as const;
type TileProgram = (typeof TILE_PROGRAMS)[number];

/** The program of a part, by what it carries: a front its walls, a tower's part only normals. */
const programOf = (part: MeshPart): TileProgram =>
  part.walls ? 'tileFront' : part.normals ? 'tileSmooth' : 'tile';

interface GpuPart {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  lookup: WebGLTexture;
  indexCount: number;
  indexType: number;
  /** The units across the tile that its coordinates count in. */
  extent: number;
  /** What draws it in colour. */
  program: TileProgram;
  lots: TileLot[];
  cleared: ClearedLots;
}

/** What of the frame a draw takes: all of it, or only the sheets on the ground, or all but them. */
type Portion = 'all' | 'sheets' | 'standing';

/** A mesh whose indices are its sheets on the ground, then what stands. */
type Sheeted = Pick<GpuSimCell, 'indexCount' | 'sheetIndices' | 'indexType'>;

/** Those of a frame's meshes that have some of the portion. */
const withPortion = <T extends Sheeted>(shown: [T, Float32Array][], portion: Portion) =>
  shown.filter(
    ([mesh]) =>
      portion === 'all' ||
      (portion === 'sheets' ? mesh.sheetIndices > 0 : mesh.sheetIndices < mesh.indexCount)
  );

/** Draws the portion of the mesh whose vertex array is bound. */
function drawPortion(gl: WebGL2RenderingContext, mesh: Sheeted, portion: Portion): void {
  const from = portion === 'standing' ? mesh.sheetIndices : 0;
  const to = portion === 'sheets' ? mesh.sheetIndices : mesh.indexCount;
  const indexBytes = mesh.indexType === gl.UNSIGNED_INT ? 4 : 2;
  gl.drawElements(gl.TRIANGLES, to - from, mesh.indexType, from * indexBytes);
}

interface GpuTile extends TileRef {
  key: string;
  /** Drawn from the mesh archive, not meshed from the buildings archive. */
  fromMesh: boolean;
  parts: GpuPart[];
  triangles: number;
  bytes: number;
}

interface PickTarget {
  fb: WebGLFramebuffer;
  color: WebGLRenderbuffer;
  depth: WebGLRenderbuffer;
  w: number;
  h: number;
}

/** The sim cells and looks a frame draws (with their tile matrices) and its fog band, clip w. */
interface SimFrame {
  shown: [GpuSimCell, Float32Array][];
  looks: [GpuLooksPart, Float32Array][];
  fogStart: number;
  fogEnd: number;
}

interface GpuModel {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  instances: WebGLBuffer;
  indexCount: number;
  indexType: number;
  triangles: number;
  instanceCount: number;
  /** It has thin parts, which take programs of their own; indices from here on are the faint ones. */
  faintFrom: number | null;
  /** Of the faint ones, from here on the ropes; `indexCount` for none. */
  ropesFrom: number;
  /** Some instance is a project row's: only those have ghosts. */
  hasRows: boolean;
  /** Its instances that are bridges' made models. */
  structures: number;
  /** The height up to which a vertex is its foot (meshExtent). */
  footTopM: number;
  meshBytes: number;
  instanceBytes: number;
}

/** A lng, lat in z15 tiles from the world's corner. */
function z15Tiles(lng: number, lat: number): Pan {
  const n = 2 ** MAX_TILE_Z;
  const r = (lat * Math.PI) / 180;
  return [
    ((lng + 180) / 360) * n,
    ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n
  ];
}

/** Tile fronts wind clockwise on screen through MapLibre's tile matrix (y runs south). */
const TILE_FRONT = 0x0900; // gl.CW
/** Models are flipped from y north into the tile frame, which mirrors their winding. */
const MODEL_FRONT = 0x0901; // gl.CCW

/** Bytes counted for a tile with no buildings, so the cache still ages it out. */
const EMPTY_TILE_BYTES = 64;

/** The GL state a pick touches, as MapLibre left it. */
interface SavedGl {
  program: WebGLProgram | null;
  vao: WebGLVertexArrayObject | null;
  arrayBuffer: WebGLBuffer | null;
  packBuffer: WebGLBuffer | null;
  drawFb: WebGLFramebuffer | null;
  readFb: WebGLFramebuffer | null;
  renderbuffer: WebGLRenderbuffer | null;
  viewport: Int32Array;
  scissorBox: Int32Array;
  caps: [cap: number, on: boolean][];
  depthFunc: number;
  depthMask: boolean;
  colorMask: boolean[];
  clearColor: Float32Array;
  clearDepth: number;
  frontFace: number;
  cullFace: number;
  activeTexture: number;
  textures: (WebGLTexture | null)[];
}

/**
 * The texture units the mesh programs sample: the state texture, the part's lookup, the lot days
 * and their windows, the project rows and their revisions (the sim programs use 0–4 as well).
 */
const UNITS = [0, 1, 2, 3, 4, 5];
const UNIT = { state: 0, lookup: 1, lotDays: 2, lotWindows: 3, rows: 4, revisions: 5 } as const;

function saveGl(gl: WebGL2RenderingContext): SavedGl {
  const get = <T>(p: number) => gl.getParameter(p) as T;
  const activeTexture = get<number>(gl.ACTIVE_TEXTURE);
  const textures = UNITS.map((u) => {
    gl.activeTexture(gl.TEXTURE0 + u);
    return get<WebGLTexture | null>(gl.TEXTURE_BINDING_2D);
  });
  gl.activeTexture(activeTexture);
  return {
    program: get(gl.CURRENT_PROGRAM),
    vao: get(gl.VERTEX_ARRAY_BINDING),
    arrayBuffer: get(gl.ARRAY_BUFFER_BINDING),
    packBuffer: get(gl.PIXEL_PACK_BUFFER_BINDING),
    drawFb: get(gl.DRAW_FRAMEBUFFER_BINDING),
    readFb: get(gl.READ_FRAMEBUFFER_BINDING),
    renderbuffer: get(gl.RENDERBUFFER_BINDING),
    viewport: get(gl.VIEWPORT),
    scissorBox: get(gl.SCISSOR_BOX),
    caps: [gl.SCISSOR_TEST, gl.DEPTH_TEST, gl.BLEND, gl.CULL_FACE].map((c) => [c, gl.isEnabled(c)]),
    depthFunc: get(gl.DEPTH_FUNC),
    depthMask: get(gl.DEPTH_WRITEMASK),
    colorMask: get(gl.COLOR_WRITEMASK),
    clearColor: get(gl.COLOR_CLEAR_VALUE),
    clearDepth: get(gl.DEPTH_CLEAR_VALUE),
    frontFace: get(gl.FRONT_FACE),
    cullFace: get(gl.CULL_FACE_MODE),
    activeTexture,
    textures
  };
}

function restoreGl(gl: WebGL2RenderingContext, s: SavedGl): void {
  gl.useProgram(s.program);
  gl.bindVertexArray(s.vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, s.arrayBuffer);
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, s.packBuffer);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, s.drawFb);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, s.readFb);
  gl.bindRenderbuffer(gl.RENDERBUFFER, s.renderbuffer);
  gl.viewport(s.viewport[0], s.viewport[1], s.viewport[2], s.viewport[3]);
  gl.scissor(s.scissorBox[0], s.scissorBox[1], s.scissorBox[2], s.scissorBox[3]);
  for (const [cap, on] of s.caps) {
    if (on) gl.enable(cap);
    else gl.disable(cap);
  }
  gl.depthFunc(s.depthFunc);
  gl.depthMask(s.depthMask);
  gl.colorMask(s.colorMask[0], s.colorMask[1], s.colorMask[2], s.colorMask[3]);
  gl.clearColor(s.clearColor[0], s.clearColor[1], s.clearColor[2], s.clearColor[3]);
  gl.clearDepth(s.clearDepth);
  gl.frontFace(s.frontFace);
  gl.cullFace(s.cullFace);
  UNITS.forEach((u, i) => {
    gl.activeTexture(gl.TEXTURE0 + u);
    gl.bindTexture(gl.TEXTURE_2D, s.textures[i]);
  });
  gl.activeTexture(s.activeTexture);
}

/** The first layer after `id` that is not a custom layer: a restored style still holds it. */
function nextStyleLayer(map: MapLibreMap, id: string): string | undefined {
  const order = map.getLayersOrder();
  return order.slice(order.indexOf(id) + 1).find((l) => map.getLayer(l)?.type !== 'custom');
}

function lightOf(spec: LightSpecification | undefined): LightInput | undefined {
  if (!spec) return undefined;
  const position = Array.isArray(spec.position) ? spec.position : undefined;
  const pos =
    position && position.length === 3 && position.every((v) => typeof v === 'number')
      ? (position as [number, number, number])
      : undefined;
  return {
    anchor: spec.anchor === 'map' || spec.anchor === 'viewport' ? spec.anchor : undefined,
    position: pos,
    intensity: typeof spec.intensity === 'number' ? spec.intensity : undefined
  };
}

export class MeshLotsLayer implements CustomLayerInterface {
  readonly id = MESH_LAYER_ID;
  readonly type = 'custom';
  readonly renderingMode = '3d';

  readonly #opts: MeshLotsOptions;
  readonly #ground: MapGroundOwner;
  #unsubscribeGround: (() => void) | null = null;
  /** What the layer's own zoom switches read; the map's own zoom on a flat map. */
  readonly #steadyZoom = new SteadyZoom(0);
  /** A zoom has ended and the movement it was part of has not. */
  #zoomEnded = false;
  #theme: Theme;
  #look: MeshLook;
  #simLook: SimLook;
  #fog: boolean;
  #map: MapLibreMap | null = null;
  #gl: WebGL2RenderingContext | null = null;
  #worker: Worker | null = null;
  /** The worker has answered something. */
  #workerSpoke = false;
  /** It failed before it did: nothing is asked of it until `retry` starts another. */
  #workerDown = false;
  /** The worker's ground came, though the page may hold it back. */
  #groundIn = false;
  #programs: Record<
    TileProgram | 'model' | 'tilePick' | 'modelPick' | 'modelGhost' | 'modelGhostPick',
    Program
  > | null = null;
  /** What draws the models with thin parts: solid, faint and in a pick; made once there is one. */
  #thinPrograms: Record<'solid' | 'faint' | 'pick', Program> | null = null;
  /** They failed as the layer made them again: said once, and models with thin parts are not drawn. */
  #thinFailed = false;
  #stateTex: WebGLTexture | null = null;
  #stateRows = 0;
  #tiles: TileCache<GpuTile>;
  /** The cache's tiles by key, read without marking them used. */
  readonly #byKey = new Map<string, GpuTile>();
  /** Keys asked of the worker and not yet answered or cancelled. */
  readonly #pending = new Set<string>();
  readonly #failed = new Set<string>();
  /**
   * Tiles the worker answered, waiting for a prerender to upload them: the next for those the view
   * wants, one a frame for the others.
   */
  #arrived: { key: string; mesh: TileMeshData; fromMesh: boolean }[] = [];
  /** The tiles the last frame's view wants. */
  #wanted: ReadonlyMap<string, TileRef> = new Map();
  // ---- tiles ahead of the view (docs/dev/mesh-lots.md "Tiles ahead") ----
  #ahead: boolean;
  /** House fronts are drawn: only the tiles of the deepest zoom hold them. */
  #fronts = true;
  readonly #cacheCap: number;
  #travel: Travel | null = null;
  /** The last ring, and all it was worked out from: kept while none of that changes. */
  #lastRing: { from: string; tiles: TileRef[] } = { from: '', tiles: [] };
  readonly #aheadMemory = new AheadMemory();
  /** Asks for the frame a map at rest needs to go on with its ring. */
  #aheadWake: ReturnType<typeof setTimeout> | null = null;
  /** Failures of tiles ahead, told when the view wants the tile. */
  readonly #aheadErrors = new Map<string, string>();
  readonly #models = new Map<ModelId, GpuModel>();
  #drawn: string[] = [];
  #loads = 0;
  #meshFallbacks = 0;
  #meshDecodes = 0;
  #meshDecodeMsTotal = 0;
  #meshDecodeMsMax = 0;
  #reportedPending = 0;
  /** The last frame's projection, for a pick between frames. */
  #lastInput: CustomRenderMethodInput | null = null;
  #pickTarget: PickTarget | null = null;
  /** The map whose context events the layer follows, from onAdd until a plain remove. */
  #listening: MapLibreMap | null = null;
  /** The map's canvas container, where a capture listener sees a loss before MapLibre does. */
  #container: HTMLElement | null = null;
  /** The canvas has dispatched webglcontextlost and no restore has followed. */
  #lossSeen = false;
  /**
   * Set when MapLibre dropped the layer with its style on a context loss: the layer adds itself
   * back, before this layer if the restored style has it, once the context is restored.
   */
  #readd: { before: string | undefined } | null = null;
  // ---- sim cells (spec sec-shader) ----
  #simPrograms: Record<
    'solid' | 'ghost' | 'looks' | 'solidPick' | 'ghostPick' | 'looksPick',
    SimProgram
  > | null = null;
  /** A sim program failed to build: reported once, and sim cells are not drawn. */
  #simFailed = false;
  readonly #simCells = new Map<string, GpuSimCell>();
  /** The GPU lost every sim cell (a context loss): the next prerender uploads the live ones. */
  #simReupload = false;
  #simDrawn = 0;
  #simTrianglesDrawn = 0;
  #rowsTex: WebGLTexture | null = null;
  #rowLines = 0;
  #revTex: WebGLTexture | null = null;
  #revLines = 0;
  // ---- lot days (spec sec-lotdays): reallocated whenever LotDays grows (ruling S6) ----
  #lotDaysTex: WebGLTexture | null = null;
  #lotDaysLines = 0;
  #lotWinTex: WebGLTexture | null = null;
  #lotWinLines = 0;
  // ---- the moved lot looks (spec sec-looks) ----
  /** The SimLooks on the GPU; a new object from SimBuildings means new looks (ruling M7). */
  #looksHeld: SimLooks | null = null;
  #looksParts: GpuLooksPart[] = [];
  #recordsTex: WebGLTexture | null = null;
  #recordLines = 0;
  // ---- bridge decks ----
  /** Kept, to be put on the graphics card again after a context loss. */
  #deckMesh: DeckMesh | null = null;
  #deckBatch: DeckBatch | null = null;
  /** The theme's, while there is a batch. */
  #deckPaint: DeckPaintStyle = [];
  #decksDrawn = 0;
  /** The structures a made model stands in for: their decks are neither drawn nor picked. */
  #replaced: ReadonlySet<string> = new Set();
  /** They failed: said once, and never asked for again. */
  #decksOut = false;
  // ---- bridges' made models ----
  /** Off only for the bench. */
  #structuresOn = true;
  #structuresDrawn = 0;

  constructor(opts: MeshLotsOptions) {
    this.#opts = opts;
    this.#ground = opts.ground ?? createMapGround(null);
    this.#theme = opts.theme;
    this.#look = meshLook(opts.theme);
    this.#simLook = simLook(opts.theme);
    this.#fog = opts.fog ?? true;
    const deviceMemory = (globalThis.navigator as { deviceMemory?: number } | undefined)
      ?.deviceMemory;
    this.#ahead = opts.ahead ?? true;
    this.#cacheCap = cacheCapBytes(deviceMemory, opts.coarse);
    this.#tiles = new TileCache<GpuTile>(this.#cacheCap);
  }

  readonly #repaint = (): void => this.#map?.triggerRepaint();

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext): void {
    this.#map = map;
    this.#gl = gl;
    this.#readd = null;
    if (this.#listening !== map) {
      this.#unlisten();
      map.on('webglcontextlost', this.#onContextLost);
      map.on('webglcontextrestored', this.#onContextRestored);
      map.on('remove', this.#onMapRemove);
      map.on('zoomend', this.#onZoomEnd);
      map.on('moveend', this.#onMoveEnd);
      this.#steadyZoom.take(map.getZoom());
      this.#container = map.getCanvasContainer();
      this.#container.addEventListener('webglcontextlost', this.#onLossCapture, true);
      this.#listening = map;
    }
    this.#setupGl(gl);
    // MapLibre draws on request: a lot's state or a model written while the map is idle asks.
    const { store, models } = this.#opts.runtime;
    store.onChange = models.onChange = this.#repaint;
    // A layer re-added after a context loss keeps its worker and the tiles it asked for.
    if (this.#worker) return;
    this.#unsubscribeGround = this.#ground.subscribe(this.#repaint);
    this.#startWorker();
  }

  #startWorker(): void {
    this.#workerSpoke = this.#workerDown = this.#groundIn = false;
    const worker =
      this.#opts.createWorker?.() ??
      new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: MESH_LAYER_ID });
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.#onWorker(e.data);
    worker.onerror = () => {
      if (this.#worker === worker) this.#onWorkerError();
    };
    this.#worker = worker;
    const { archiveUrl, meshArchiveUrl, groundUrl, decksUrl } = this.#opts;
    const resolved = (url: string | null | undefined) =>
      url ? new URL(url, location.href).href : null;
    const flat = this.#ground.state === 'flat';
    this.#post({
      type: 'init',
      url: new URL(archiveUrl, location.href).href,
      meshUrl: resolved(meshArchiveUrl),
      groundUrl: flat ? null : resolved(groundUrl),
      decksUrl: flat || this.#decksOut ? null : resolved(decksUrl)
    });
    // After init, so the worker opens the archive first; attach posts every unanswered sim op.
    this.#opts.runtime.simBuildings.attach({
      post: (m, transfer) => this.#worker?.postMessage(m, transfer),
      repaint: () => this.#map?.triggerRepaint()
    });
  }

  onRemove(map: MapLibreMap, gl: WebGL2RenderingContext): void {
    if (gl.isContextLost() && this.#lossSeen) {
      // MapLibre destroys its style on a context loss, removing every custom layer from it. Any
      // other remove (a caller's, even on a lost context) tears the layer down for good.
      this.#readd = { before: nextStyleLayer(map, this.id) };
      this.#releaseGl(gl);
      this.#map = null;
      return;
    }
    this.#teardown(gl);
  }

  /**
   * Removes the layer for good, wherever it stands: out of the style if it is in it, and never
   * added back after a context loss, even while the restored style is still loading (when
   * MapLibre's removeLayer cannot find it). Safe to call more than once.
   */
  dispose(): void {
    const map = this.#map;
    if (map?.getLayer(this.id)) map.removeLayer(this.id);
    if (this.#listening || this.#worker) this.#teardown(this.#gl);
  }

  /** Terminates the worker, stops following the map and frees everything: a remove for good. */
  #teardown(gl: WebGL2RenderingContext | null): void {
    this.#clearAheadWake();
    this.#unlisten();
    this.#readd = null;
    this.#opts.runtime.simBuildings.attach(null);
    this.#opts.runtime.store.onChange = this.#opts.runtime.models.onChange = null;
    this.#unsubscribeGround?.();
    this.#unsubscribeGround = null;
    this.#worker?.terminate();
    this.#worker = null;
    this.#workerDown = false;
    if (gl) this.#releaseGl(gl);
    this.#deckMesh = null;
    this.#forgetTiles();
    // Nothing is pending once removed; a re-add reports its requests afresh.
    this.#notePending();
    this.#map = null;
    this.#gl = null;
  }

  prerender(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    const map = this.#map;
    if (!map || gl.isContextLost()) return;
    this.#gl = gl;
    this.#setupGl(gl);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    // Before the swaps, whose rows place models out of the same share.
    this.#opts.runtime.models.placeShare();
    // Swaps before the uploads: a swap writes its deferred rows and lot state, which then go up this
    // frame.
    this.#uploadSim(gl);
    this.#uploadState(gl);
    this.#uploadRows(gl);
    this.#uploadModels(gl);
    this.#noteView(map, input);
    const view = this.#viewTest(input);
    const want = this.#wantedTiles(map, input, view);
    this.#wanted = new Map(want.map((t) => [tileKey(t), t]));
    const nowMs = performance.now();
    const budget = this.#aheadBudget();
    const ring = budget > 0 ? this.#ring(gl, map, input, want, view, nowMs) : [];
    this.#uploadArrived(gl, ring, nowMs);
    // After the swaps, which commit lot days; the registry has held the tiles' lots since the
    // worker's reply.
    this.#uploadLotDays(gl);
    this.#uploadLooks(gl);
    this.#uploadDecks(gl);

    const ahead = this.#aheadMemory.plan(ring, {
      ...this.#aheadState(budget, nowMs),
      waiting: new Set(this.#arrived.map((a) => a.key))
    });
    const plan = planFrame(
      want,
      (k) => this.#tiles.has(k),
      this.#pending,
      this.#failed,
      undefined,
      ahead
    );
    for (const t of plan.cancel) {
      this.#pending.delete(tileKey(t));
      this.#post({ type: 'cancel', ...t });
    }
    for (const t of plan.request) {
      if (this.#workerDown) {
        this.#failed.add(tileKey(t));
        continue;
      }
      this.#pending.add(tileKey(t));
      this.#post({ type: 'tile', ...t });
    }
    this.#drawn = plan.draw;
    const keep = new Set([...plan.draw, ...this.#wanted.keys()]);
    for (const key of keep) this.#noteSeen(key, nowMs);
    for (const t of this.#tiles.evict(keep, ahead.held)) {
      this.#aheadMemory.evicted(t.key, ahead.held, nowMs);
      this.#freeTile(gl, t);
    }
    this.#wakeForRing(ring, budget, nowMs);
    this.#notePending();
  }

  /** What this frame's view is put to, to say which tiles it wants. */
  #viewTest(input: CustomRenderMethodInput): ViewTest {
    const lifted = this.#ground.state !== 'flat';
    return {
      matrixOf: (t) => this.#matrix(input, t),
      marginOf: this.#opts.meshArchiveUrl ? meshOverhangUnits : () => 0,
      topM: lifted ? TALLEST_M + GROUND_MAX_M : TALLEST_M,
      lowM: lifted ? GROUND_MIN_M : 0,
      fogEndW: this.#fog ? fogRange(this.#centreW(input))[1] : null
    };
  }

  #wantedTiles(map: MapLibreMap, input: CustomRenderMethodInput, view: ViewTest): TileRef[] {
    if (this.#steadyZoom.value < MIN_TILE_Z) return [];
    const { topM, lowM, fogEndW } = view;
    const lifted = this.#ground.state !== 'flat';
    // Map.coveringTiles passes its options on to MapLibre's own coveringTiles, which reads
    // calculateTileZoom and terrain; the public options type leaves them out, hence a variable,
    // not a literal.
    const covering = {
      tileSize: 512,
      minzoom: MIN_TILE_Z,
      maxzoom: this.#fronts ? MAX_TILE_Z : MAX_TILE_Z - 1,
      calculateTileZoom: lifted
        ? tileZoomOnGround(map.getPitch(), this.#steadyZoom.value)
        : tileZoomToHorizon,
      terrain: lifted ? ANY_GROUND : undefined
    };
    const seen = new Set<string>();
    const tiles: TileRef[] = [];
    for (const id of map.coveringTiles(covering)) {
      const t = { z: id.canonical.z, x: id.canonical.x, y: id.canonical.y };
      const key = tileKey(t);
      if (seen.has(key)) continue;
      seen.add(key);
      tiles.push(t);
    }
    // A mesh tile keeps each piece whole in the tile holding its centre: a tile just off screen
    // may hold a piece that reaches into view.
    if (this.#opts.meshArchiveUrl) tiles.push(...meshNeighbours(tiles, view.matrixOf, topM, lowM));
    if (fogEndW === null) return tiles;
    return tiles.filter(
      (t) => !beyondFog(this.#matrix(input, t), fogEndW, topM, lowM, view.marginOf(t.z))
    );
  }

  /** What the tiles ahead may hold, bytes; 0 for no ring. */
  #aheadBudget(): number {
    const { connection } = navigator as { connection?: { saveData?: boolean } };
    return this.#ahead ? aheadBudget(this.#cacheCap, connection?.saveData === true) : 0;
  }

  /** The memory as it stands, for `AheadMemory`. */
  #aheadState(budget: number, nowMs: number) {
    return {
      budget,
      cap: this.#cacheCap,
      nowMs,
      bytesOf: (key: string) => this.#peekTile(key)?.bytes ?? 0,
      wanted: new Set(this.#wanted.keys()),
      coming: this.#pendingAheadCount(),
      tile: this.#byKey.size === 0 ? 0 : this.#tiles.bytes / this.#byKey.size
    };
  }

  /** One frame when the ring could go on, should the map draw none before (`wakeAtMs`). */
  #wakeForRing(ring: readonly TileRef[], budget: number, nowMs: number): void {
    this.#clearAheadWake();
    if (ring.length === 0) return;
    const arrived = new Set(this.#arrived.map((a) => a.key));
    const atMs = this.#aheadMemory.wakeAtMs(ring, {
      ...this.#aheadState(budget, nowMs),
      fetchable: (key) =>
        !this.#byKey.has(key) &&
        !this.#pending.has(key) &&
        !this.#failed.has(key) &&
        !arrived.has(key)
    });
    if (atMs === null) return;
    // A tile is just seen up to and with that moment: the frame comes after it.
    this.#aheadWake = setTimeout(
      () => {
        this.#aheadWake = null;
        this.#map?.triggerRepaint();
      },
      Math.ceil(atMs - nowMs) + 1
    );
  }

  #clearAheadWake(): void {
    if (this.#aheadWake !== null) clearTimeout(this.#aheadWake);
    this.#aheadWake = null;
  }

  /** The tiles just outside the view, the soonest wanted first. */
  #ring(
    gl: WebGL2RenderingContext,
    map: MapLibreMap,
    input: CustomRenderMethodInput,
    want: readonly TileRef[],
    view: ViewTest,
    nowMs: number
  ): TileRef[] {
    const { lng, lat } = map.getCenter();
    const ratio = map.getPixelRatio();
    const [width, height] = [gl.drawingBufferWidth / ratio, gl.drawingBufferHeight / ratio];
    const depth = aheadDepth(width, height, this.#steadyZoom.value);
    // Farther than the view is long is a jump, not a pan.
    this.#travel = followTravel(this.#travel, z15Tiles(lng, lat), nowMs, depth * 2);
    const { dir } = this.#travel;
    const { topM, lowM, fogEndW } = view;
    const camera = [...input.modelViewProjectionMatrix, depth, topM, lowM, fogEndW];
    const from = [camera, dir, want.map(tileKey)].join(';');
    if (from !== this.#lastRing.from)
      this.#lastRing = { from, tiles: tilesAhead(want, view, depth, dir) };
    return this.#lastRing.tiles;
  }

  /**
   * Uploads every arrived tile the view wants, or, in a frame with none, one of the others: a moving
   * frame never carries more for the ring than it does for one wanted tile. Those of no more use are
   * dropped (`AheadMemory.arrivals`).
   */
  #uploadArrived(gl: WebGL2RenderingContext, ring: readonly TileRef[], nowMs: number): void {
    if (this.#arrived.length === 0) return;
    const { upload, drop } = this.#aheadMemory.arrivals(
      this.#arrived.map((a) => a.key),
      new Set(this.#wanted.keys()),
      ring,
      nowMs
    );
    const due = this.#arrived.filter((a) => upload.includes(a.key));
    this.#arrived = this.#arrived.filter((a) => !due.includes(a) && !drop.includes(a.key));
    for (const { mesh, fromMesh } of due) this.#uploadTile(gl, mesh, fromMesh);
    if (this.#arrived.length > 0) this.#map?.triggerRepaint();
  }

  /** The view wants or draws the tile: what was kept back while it was only ahead is told now. */
  #noteSeen(key: string, nowMs: number): void {
    if (this.#aheadMemory.seen(key, nowMs)) this.#tellLoaded();
    const message = this.#aheadErrors.get(key);
    if (message === undefined) return;
    this.#aheadErrors.delete(key);
    this.#opts.onArchiveError?.(message);
  }

  #tellLoaded(): void {
    this.#loads++;
    this.#opts.onTileLoaded?.();
  }

  /** Forgets every request, reply and failure. */
  #forgetTiles(): void {
    this.#pending.clear();
    this.#failed.clear();
    this.#aheadErrors.clear();
    this.#aheadMemory.clear();
    this.#arrived = [];
    this.#drawn = [];
    this.#wanted = new Map();
  }

  /** Some of the lots the tile draws are cleared this frame. */
  #tileHasPads(t: GpuTile | undefined): boolean {
    if (!t) return false;
    for (const p of t.parts) if (this.#hasPads(p)) return true;
    return false;
  }

  render(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    if (!this.#map || !this.#programs || !this.#stateTex) return;
    this.#lastInput = input;
    const sim = this.#simFrame(input);
    // On a flat map a sheet lies at 0 and nothing draws it nearer: it goes with the rest.
    const lifted = this.#ground.state !== 'flat';
    const portion = lifted ? 'standing' : 'all';
    if (lifted) this.#drawSheets(gl, input, sim);
    this.#drawTiles(gl, input, false, portion);
    this.#drawModels(gl, input, false);
    this.#structuresDrawn = this.#countStructures();
    this.#decksDrawn = this.#drawDecks(input);
    this.#simDrawn = sim?.shown.length ?? 0;
    this.#simTrianglesDrawn = 0;
    for (const [c] of sim?.shown ?? []) this.#simTrianglesDrawn += c.triangles;
    if (sim) this.#drawSimSolids(gl, input, sim, false, portion);
    // It leaves depth: after every solid thing it may lie over, before the ghosts it may hide.
    this.#drawFaint(gl, input);
    if (sim) this.#drawSimGhosts(gl, input, sim, false, portion);
    this.#drawModelGhosts(gl, input, false);
    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
    gl.bindVertexArray(null);
  }

  /** The opaque state the tiles and models draw in (and every pick draw starts from). */
  #opaque(gl: WebGL2RenderingContext): void {
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);
  }

  /**
   * What lies on the ground as a filled sheet, before anything that stands. A sheet is drawn
   * nearer to clear the drawn ground, so it is tested against that alone and leaves no depth:
   * whatever stands on it or in front of it covers it.
   */
  #drawSheets(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    sim: SimFrame | null
  ): void {
    this.#drawTiles(gl, input, false, 'sheets');
    if (!sim) return;
    this.#drawSimSolids(gl, input, sim, false, 'sheets');
    this.#drawSimGhosts(gl, input, sim, false, 'sheets');
  }

  /**
   * What draws a sheet nearer through a matrix, to clear the drawn ground. A pick has no drawn
   * ground to clear, and would find the sheet through the foot of what stands on it.
   */
  #sheetNudge(matrix: Float32Array, pick: boolean): number {
    const lifted = !pick && this.#ground.state !== 'flat';
    return lifted ? depthNudge(matrix, this.#ground.view.nearerShare) : 0;
  }

  /** Some of a part's lots are cleared this frame: pads on the ground. */
  #hasPads(p: GpuPart): boolean {
    const { store, lotDays, simBuildings } = this.#opts.runtime;
    return p.cleared.any(simBuildings.clock.day, store, lotDays);
  }

  /**
   * The drawn tiles, in colour or (pick) as lot ids. The sheets are the cleared lots. In colour the
   * towers' parts come after all the ordinary ones and the house fronts last, so the program
   * changes once a kind, not once a tile: everything here is opaque, and the depth test orders it.
   * A front is never a sheet: a cleared lot's draws nothing.
   */
  #drawTiles(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    pick: boolean,
    portion: Portion
  ): void {
    const programs = this.#programs!;
    const sheets = portion === 'sheets';
    const drawn = sheets
      ? this.#drawn.filter((key) => this.#tileHasPads(this.#tiles.get(key)))
      : this.#drawn;
    if (sheets && drawn.length === 0) return;
    this.#opaque(gl);
    gl.depthMask(!sheets);
    gl.frontFace(TILE_FRONT);
    if (pick) {
      this.#drawParts(gl, input, programs.tilePick, drawn, () => true, pick, portion);
      return;
    }
    for (const name of TILE_PROGRAMS) {
      if (sheets && name === 'tileFront') continue;
      const takes = (p: GpuPart) => p.program === name;
      const isDrawn = () => drawn.some((key) => this.#peekTile(key)?.parts.some(takes));
      if (name !== 'tile' && !isDrawn()) continue;
      this.#drawParts(gl, input, programs[name], drawn, takes, pick, portion);
    }
  }

  /** Those of the tiles' parts that `takes` names, by one program. */
  #drawParts(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    program: Program,
    drawn: readonly string[],
    takes: (p: GpuPart) => boolean,
    pick: boolean,
    portion: Portion
  ): void {
    const { u } = program;
    const sheets = portion === 'sheets';
    this.#useProgram(gl, program, input);
    for (const key of drawn) {
      const t = this.#tiles.get(key);
      if (!t) continue;
      let placed = false;
      for (const p of t.parts) {
        if (!takes(p)) continue;
        const pads = portion !== 'all' && this.#hasPads(p);
        if (sheets && !pads) continue;
        if (!placed) {
          const matrix = this.#matrix(input, t);
          gl.uniformMatrix4fv(u.u_matrix, false, matrix);
          gl.uniform1f(u.u_nudge, this.#sheetNudge(matrix, pick));
          placed = true;
        }
        const lots = !pads ? 'with' : sheets ? 'only' : 'without';
        gl.uniform1f(u.u_xyScale, MAPLIBRE_EXTENT / p.extent);
        gl.uniform1f(u.u_unitMetres, tileUnitMetres(t.z, t.y, p.extent));
        gl.uniform1i(u.u_clearedLots, CLEARED_LOTS[lots]);
        gl.activeTexture(gl.TEXTURE0 + UNIT.lookup);
        gl.bindTexture(gl.TEXTURE_2D, p.lookup);
        gl.bindVertexArray(p.vao);
        gl.drawElements(gl.TRIANGLES, p.indexCount, p.indexType, 0);
      }
    }
  }

  /** The model is drawn: some instance, its programs made, and no bridge's while those are off. */
  #isDrawn(m: GpuModel): boolean {
    if (m.instanceCount === 0 || (m.faintFrom !== null && !this.#thinPrograms)) return false;
    return this.#structuresOn || m.structures < m.instanceCount;
  }

  #countStructures(): number {
    if (this.#ground.state !== 'ready') return 0;
    let n = 0;
    for (const m of this.#models.values()) if (this.#isDrawn(m)) n += m.structures;
    return n;
  }

  /**
   * Every model's instances, in colour or (pick) as ids: a city instance its lot, a row instance
   * its row (with PICK_PROJECT_BIT), a bridge's made model PICK_DECK_ID. Of a model with thin parts
   * the colours are the solid parts' only (`#drawFaint` has the rest), the ids all of it.
   */
  #drawModels(gl: WebGL2RenderingContext, input: CustomRenderMethodInput, pick: boolean): void {
    const drawn = [...this.#models.values()].filter((m) => this.#isDrawn(m));
    const plain = drawn.filter((m) => m.faintFrom === null);
    const thin = drawn.filter((m) => m.faintFrom !== null);
    if (drawn.length === 0) return;
    this.#opaque(gl);
    gl.frontFace(MODEL_FRONT);
    const programs = this.#programs!;
    if (plain.length > 0)
      this.#drawInstances(gl, input, pick ? programs.modelPick : programs.model, plain);
    if (thin.length === 0) return;
    const { solid, pick: thinPick } = this.#thinPrograms!;
    this.#drawInstances(gl, input, pick ? thinPick : solid, thin, (m) => [
      0,
      pick ? m.indexCount : m.faintFrom!
    ]);
  }

  /** The models' instances by one program: all of each mesh, or its indices [from, to). */
  #drawInstances(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    program: Program,
    models: readonly GpuModel[],
    rangeOf: (m: GpuModel) => [from: number, to: number] = (m) => [0, m.indexCount]
  ): void {
    const { u } = program;
    this.#useProgram(gl, program, input);
    gl.uniformMatrix4fv(u.u_matrix, false, this.#matrix(input, MODEL_REF_TILE));
    if (u.u_pixelAtW1) gl.uniform1f(u.u_pixelAtW1, this.#pixelAtW1(input));
    for (const m of models) {
      const [from, to] = rangeOf(m);
      if (from === to) continue;
      const indexBytes = m.indexType === gl.UNSIGNED_INT ? 4 : 2;
      gl.bindVertexArray(m.vao);
      gl.uniform1f(u.u_footTop, m.footTopM);
      gl.drawElementsInstanced(
        gl.TRIANGLES,
        to - from,
        m.indexType,
        from * indexBytes,
        m.instanceCount
      );
    }
  }

  /** The metres a device pixel spans, for each unit of clip w. */
  #pixelAtW1(input: CustomRenderMethodInput): number {
    const map = this.#map!;
    return metersPerPixel(map.getZoom()) / map.getPixelRatio() / this.#centreW(input);
  }

  /**
   * The models' faint parts, blended by real width over drawn width: the ropes over all the others,
   * so that a truss shows through the ropes before it, and does not come and go between them.
   */
  #drawFaint(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    if (!this.#thinPrograms || this.#ground.state !== 'ready') return;
    const thin = [...this.#models.values()].filter((m) => m.faintFrom !== null && this.#isDrawn(m));
    this.#drawFaintOver(gl, input, thin, (m) => [m.faintFrom!, m.ropesFrom]);
    this.#drawFaintOver(gl, input, thin, (m) => [m.ropesFrom, m.indexCount]);
  }

  /**
   * Some of the faint parts, over all that is drawn. Their depth goes first, all of it, so of these
   * only the nearest shows, whatever their order.
   */
  #drawFaintOver(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    thin: readonly GpuModel[],
    rangeOf: (m: GpuModel) => [from: number, to: number]
  ): void {
    const models = thin.filter((m) => {
      const [from, to] = rangeOf(m);
      return from < to;
    });
    if (models.length === 0) return;
    const { faint } = this.#thinPrograms!;
    const draw = () => this.#drawInstances(gl, input, faint, models, rangeOf);
    this.#opaque(gl);
    gl.frontFace(MODEL_FRONT);
    gl.colorMask(false, false, false, false);
    try {
      draw();
    } finally {
      gl.colorMask(true, true, true, true);
    }
    // `#opaque`'s depth test lets an equal depth through: the nearest part's own.
    this.#blend(gl);
    draw();
    gl.disable(gl.BLEND);
  }

  #blend(gl: WebGL2RenderingContext): void {
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  /**
   * The models with a row instance again in the blended pass, for those instances' ghost fragments
   * (spec sec-models); no other instance draws in it. A pick draws them with depth writes on and no
   * blend, so the nearest ghost wins.
   */
  #drawModelGhosts(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    pick: boolean
  ): void {
    if (!this.#rowsTex) return;
    const withRows = [...this.#models.values()].filter((m) => m.hasRows && this.#isDrawn(m));
    if (withRows.length === 0) return;
    this.#opaque(gl);
    gl.depthMask(pick);
    if (!pick) this.#blend(gl);
    gl.frontFace(MODEL_FRONT);
    const { modelGhost, modelGhostPick } = this.#programs!;
    this.#drawInstances(gl, input, pick ? modelGhostPick : modelGhost, withRows);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  /** The bridge decks, over the ground they were made for; how many. No zoom fade and no fog. */
  #drawDecks(input: CustomRenderMethodInput): number {
    if (!this.#deckBatch || this.#ground.state !== 'ready') return 0;
    return this.#deckBatch.draw(this.#deckFrame(input), this.#replaced);
  }

  /** Their slabs in a pick: as much nearer as the picture draws them, or each where it is. */
  #pickDecks(input: CustomRenderMethodInput, nearer: boolean): void {
    if (!this.#deckBatch || this.#ground.state !== 'ready') return;
    const frame = this.#deckFrame(input);
    this.#deckBatch.pick(nearer ? frame : { ...frame, nudge: 0 }, this.#replaced);
  }

  #deckFrame(input: CustomRenderMethodInput): DeckFrame {
    const map = this.#map!;
    const matrix = this.#matrix(input, MODEL_REF_TILE);
    const zoom = map.getZoom();
    return {
      matrix,
      light: lightUniform(lightOf(map.getLight()), map.getBearing()),
      nudge: depthNudge(matrix, this.#ground.view.nearerShare),
      nudgeGoneM: 2 * groundErrorM(zoom),
      paint: deckPaintAt(this.#deckPaint, zoom, metersPerPixel(zoom)),
      zoom,
      pitchDeg: map.getPitch(),
      pixelRatio: map.getPixelRatio(),
      centreW: this.#centreW(input)
    };
  }

  /** Compiles the programs thin parts need, once; throws when they fail. No GL yet: does nothing. */
  prepareThin(): void {
    const gl = this.#gl;
    // A lost context makes them as it comes back (`#setupGl`).
    if (!gl || gl.isContextLost() || this.#thinPrograms) return;
    try {
      this.#thinPrograms = this.#compileThin(gl);
    } catch (e) {
      // one lost meanwhile compiles nothing: made as it comes back too
      if (gl.isContextLost()) return;
      throw e;
    }
    this.#thinFailed = false;
  }

  /** bench:map only: draws the bridges' made models (as by default) or not. */
  setStructures(on: boolean): void {
    this.#structuresOn = on;
    this.#map?.triggerRepaint();
  }

  /** The structures whose decks are not drawn, or picked, from the next frame on. */
  replaceDecks(structures: ReadonlySet<string>): void {
    this.#replaced = structures;
    this.#map?.triggerRepaint();
  }

  setTheme(theme: Theme): void {
    this.#theme = theme;
    this.#look = meshLook(theme);
    this.#simLook = simLook(theme);
    if (this.#deckBatch)
      try {
        this.#deckBatch.setTheme(theme);
        this.#deckPaint = deckPaint(baseLayers(theme));
      } catch (e) {
        this.#dropDecks(e);
      }
    this.#map?.triggerRepaint();
  }

  setFog(on: boolean): void {
    this.#fog = on;
    this.#map?.triggerRepaint();
  }

  /** Fetches tiles ahead of the view, or not: the bench measures both. */
  setAhead(on: boolean): void {
    this.#ahead = on;
    this.#map?.triggerRepaint();
  }

  /**
   * Draws house fronts, or the zoom 14 tiles' plain shapes at every closer zoom: the parity bench
   * compares those with flat extrusions.
   */
  setFronts(on: boolean): void {
    this.#fronts = on;
    this.#map?.triggerRepaint();
  }

  /**
   * The worker reopens the archive, or another is started where it never did; failed tiles are
   * cleared and asked for again.
   */
  retry(): void {
    if (this.#workerDown) {
      this.#worker?.terminate();
      this.#startWorker();
    } else this.#post({ type: 'retry' });
    this.#failed.clear();
    this.#aheadErrors.clear();
    this.#map?.triggerRepaint();
  }

  /** Drops every tile and re-requests the view. */
  reload(): void {
    const gl = this.#gl;
    for (const t of this.#tiles.clear()) if (gl) this.#freeTile(gl, t);
    for (const key of this.#pending) {
      const [z, x, y] = key.split('/').map(Number);
      this.#post({ type: 'cancel', z, x, y });
    }
    this.#forgetTiles();
    this.#notePending();
    this.#map?.triggerRepaint();
  }

  stats(): MeshStats {
    let gpuBytes =
      this.#tiles.bytes +
      this.#stateRows * STATE_W * 4 +
      this.#rowLines * STATE_W * 16 +
      this.#revLines * STATE_W * 8 +
      (this.#lotDaysLines + this.#lotWinLines) * STATE_W * 8 +
      this.#recordLines * STATE_W * 16;
    for (const c of this.#simCells.values()) gpuBytes += c.bytes;
    for (const p of this.#looksParts) gpuBytes += p.bytes;
    gpuBytes += this.#deckBatch?.gpuBytes ?? 0;
    let triangles = 0;
    let frontTriangles = 0;
    for (const key of this.#drawn) {
      const t = this.#peekTile(key);
      triangles += t?.triangles ?? 0;
      for (const p of t?.parts ?? [])
        if (p.program === 'tileFront') frontTriangles += p.indexCount / 3;
    }
    for (const m of this.#models.values()) {
      gpuBytes += m.meshBytes + m.instanceBytes;
      triangles += m.instanceCount * m.triangles;
    }
    let meshTiles = 0;
    for (const t of this.#byKey.values()) if (t.fromMesh) meshTiles++;
    return {
      tilesLoaded: this.#byKey.size,
      tilesDrawn: this.#drawn.length,
      pending: this.#pendingCount(),
      pendingAhead: this.#pendingAheadCount(),
      tilesAhead: this.#aheadMemory.unseen.size,
      loads: this.#loads,
      gpuBytes,
      triangles,
      frontTriangles,
      simCells: this.#simCells.size,
      simCellsDrawn: this.#simDrawn,
      simTriangles: this.#simTrianglesDrawn,
      decks: this.#decksDrawn,
      structures: this.#structuresDrawn,
      rows: this.#opts.runtime.rows.size,
      meshTiles,
      meshFallbacks: this.#meshFallbacks,
      meshDecodes: this.#meshDecodes,
      meshDecodeMsTotal: this.#meshDecodeMsTotal,
      meshDecodeMsMax: this.#meshDecodeMsMax
    };
  }

  /** The tile is loaded and has no buildings: nothing popped in with it. */
  emptyTile(key: string): boolean {
    return this.#peekTile(key)?.triangles === 0;
  }

  /** The wanted tiles the last frame was without: what the bench measures the pop by. */
  missingTiles(): MissingTiles {
    const loaded = (key: string) => this.#byKey.has(key);
    const missing: MissingTiles['missing'] = [];
    for (const [key, t] of this.#wanted) {
      if (loaded(key) || this.#failed.has(key)) continue;
      missing.push({ key, bare: standIns(t, loaded).length === 0 });
    }
    return { wanted: this.#wanted.size, missing };
  }

  /**
   * Every box of every lot with a parcel in the tiles drawn last frame, each lot once: from the
   * first part that names it, as every part of a tile that does has the whole lot's boxes.
   */
  renderedBoxes(): RenderedBox[] {
    const out: RenderedBox[] = [];
    const seen = new Set<string>();
    const store = this.#opts.runtime.store;
    for (const key of this.#drawn) {
      const t = this.#peekTile(key);
      if (!t) continue;
      for (const p of t.parts) {
        for (const lot of p.lots) {
          if (lot.parcelId === null || seen.has(lot.key)) continue;
          seen.add(lot.key);
          const view = store.composed(lot.key).view;
          for (const [heightM, baseM] of lot.boxes) {
            out.push({ parcelId: lot.parcelId, heightM, baseM, view });
          }
        }
      }
    }
    return out;
  }

  /**
   * What is drawn at canvas CSS px (x, y), from one colour-ID pass into an offscreen target (spec
   * sec-pick): the tiles, the sim solids, the moved looks, the models (city and row) and the bridge
   * decks' slabs, then the sim ghosts and the row models' ghosts with depth writes on, so the
   * nearest fragment wins; the preview is never drawn. A fragment the fade or the fog drops, a
   * cleared or hidden lot, a hidden part and a cell past the draw distance never pick. `ground` is
   * the ground at the pixel: on a map with ground, nothing behind it picks; null hides nothing.
   * Every GL binding it touches is put back as MapLibre left it.
   */
  pick(x: number, y: number, ground: PixelGround | null): MeshHit | null {
    const gl = this.#gl;
    const map = this.#map;
    const input = this.#lastInput;
    if (!gl || !map || !input || !this.#programs || !this.#stateTex || gl.isContextLost()) {
      return null;
    }
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const dpr = w / (map.getCanvas().clientWidth || w);
    const sx = Math.floor(x * dpr);
    const sy = h - 1 - Math.floor(y * dpr);
    if (!(sx >= 0 && sx < w && sy >= 0 && sy < h)) return null;

    const saved = saveGl(gl);
    const id = new Uint8Array(4);
    try {
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.#pickFramebuffer(gl, w, h));
      gl.viewport(0, 0, w, h);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(sx, sy, 1, 1);
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.clearColor(0, 0, 0, 0);
      const sim = this.#simFrame(input);
      const behind = this.#ground.state === 'flat' ? null : ground;
      const depths = behind && this.#groundDepths(gl, input, behind);
      gl.clearDepth(depths?.sheets ?? 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      // As the frame draws them: the sheets first and the decks, leaving no depth, then what stands.
      if (depths) {
        if (sim) {
          this.#drawSimSolids(gl, input, sim, true, 'sheets');
          this.#drawSimGhosts(gl, input, sim, true, 'sheets');
        }
        gl.depthMask(true);
        gl.clearDepth(depths.standing);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        // A deck on the ground, or a little under it, is found where the picture draws it nearer.
        this.#pickDecks(input, true);
        gl.clear(gl.DEPTH_BUFFER_BIT);
      }
      const portion = depths ? 'standing' : 'all';
      this.#drawTiles(gl, input, true, 'all');
      if (sim) this.#drawSimSolids(gl, input, sim, true, portion);
      this.#drawModels(gl, input, true);
      this.#pickDecks(input, false);
      if (sim) this.#drawSimGhosts(gl, input, sim, true, portion);
      this.#drawModelGhosts(gl, input, true);
      gl.readPixels(sx, sy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, id);
    } finally {
      restoreGl(gl, saved);
    }
    const index = id[3] ? id[0] | (id[1] << 8) | (id[2] << 16) : 0;
    if (!index) return null;
    if (index === PICK_DECK_ID) return { kind: 'deck' };
    if (index & PICK_PROJECT_BIT) return { kind: 'sim', row: index & (PICK_PROJECT_BIT - 1) };
    if (index & PICK_LOOK_BIT) return { kind: 'look', record: index & (PICK_LOOK_BIT - 1) };
    const lot = this.#pickedLot(index);
    return lot ? { kind: 'lot', ...lot } : null;
  }

  /**
   * The window depths a pick hides things behind, from the ground at its pixel. `standing`: that
   * point's, for what stands is drawn where it is. `sheets`: farther by the share the picture draws
   * them nearer by.
   */
  #groundDepths(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    { lngLat, groundM }: PixelGround
  ): { sheets: number; standing: number } {
    const { matrix, clip } = this.#clipAt(input, ...lngLat, groundM);
    const [near, far] = gl.getParameter(gl.DEPTH_RANGE) as Float32Array;
    const windowDepth = (z: number) => Math.min(1, near + ((z / clip[3] + 1) / 2) * (far - near));
    return {
      sheets: windowDepth(clip[2] + depthNudge(matrix, -this.#ground.view.nearerShare)),
      standing: windowDepth(clip[2])
    };
  }

  /** The lot of a global index, from the lot list of a drawn part that holds its key. */
  #pickedLot(index: number): PickedLot | null {
    const key = this.#opts.runtime.registry.keyOf(index);
    if (key === undefined) return null;
    for (const tileKey of this.#drawn) {
      for (const p of this.#peekTile(tileKey)?.parts ?? []) {
        const lot = p.lots.find((l) => l.key === key);
        if (lot) return { key, parcelId: lot.parcelId, heightM: lot.heightM, hs: lot.hs };
      }
    }
    // A model on a lot no drawn tile carries: its key, and no box to measure.
    return { key, parcelId: key.startsWith('~') ? null : key, heightM: 0, hs: null };
  }

  /** The offscreen RGBA8 + depth target, sized to the drawing buffer. */
  #pickFramebuffer(gl: WebGL2RenderingContext, w: number, h: number): WebGLFramebuffer {
    const t = this.#pickTarget;
    if (t && t.w === w && t.h === h) return t.fb;
    this.#freePickTarget(gl);
    const fb = gl.createFramebuffer()!;
    const color = gl.createRenderbuffer()!;
    const depth = gl.createRenderbuffer()!;
    gl.bindRenderbuffer(gl.RENDERBUFFER, color);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
    this.#pickTarget = { fb, color, depth, w, h };
    return fb;
  }

  #freePickTarget(gl: WebGL2RenderingContext): void {
    const t = this.#pickTarget;
    if (!t) return;
    gl.deleteFramebuffer(t.fb);
    gl.deleteRenderbuffer(t.color);
    gl.deleteRenderbuffer(t.depth);
    this.#pickTarget = null;
  }

  // ---- context loss ---------------------------------------------------------------------------

  /**
   * Drops every GL handle; the CPU side (lot state, models and their instances, the worker and
   * its requests) stays. Deletes on a lost context do nothing, so this serves a loss and a remove.
   */
  #releaseGl(gl: WebGL2RenderingContext): void {
    this.#clearAheadWake();
    for (const t of this.#tiles.clear()) this.#freeTile(gl, t);
    this.#byKey.clear();
    for (const id of [...this.#models.keys()]) this.#freeModel(gl, id);
    if (this.#stateTex) gl.deleteTexture(this.#stateTex);
    this.#stateTex = null;
    this.#stateRows = 0;
    for (const p of Object.values(this.#programs ?? {})) gl.deleteProgram(p.program);
    this.#programs = null;
    for (const p of Object.values(this.#thinPrograms ?? {})) gl.deleteProgram(p.program);
    this.#thinPrograms = null;
    for (const key of [...this.#simCells.keys()]) this.#freeSimCell(gl, key);
    // The live cells go up again with the next GL, and every row, revision, lot day and window
    // with them; nothing is asked of the producers or the worker.
    this.#simReupload = true;
    this.#opts.runtime.rows.markAllDirty();
    this.#opts.runtime.lotDays.markAllDirty();
    for (const p of Object.values(this.#simPrograms ?? {})) gl.deleteProgram(p.program);
    this.#simPrograms = null;
    if (this.#rowsTex) gl.deleteTexture(this.#rowsTex);
    if (this.#revTex) gl.deleteTexture(this.#revTex);
    this.#rowsTex = this.#revTex = null;
    this.#rowLines = this.#revLines = 0;
    if (this.#lotDaysTex) gl.deleteTexture(this.#lotDaysTex);
    if (this.#lotWinTex) gl.deleteTexture(this.#lotWinTex);
    this.#lotDaysTex = this.#lotWinTex = null;
    this.#lotDaysLines = this.#lotWinLines = 0;
    // The next GL uploads the live looks again.
    this.#freeLooks(gl);
    this.#simDrawn = this.#simTrianglesDrawn = 0;
    this.#deckBatch?.free();
    this.#deckBatch = null;
    this.#decksDrawn = this.#structuresDrawn = 0;
    this.#freePickTarget(gl);
    this.#drawn = [];
    this.#lastInput = null;
  }

  /**
   * Compiles the programs if there are none; the state texture, models and tiles follow in
   * prerender. A sim program that fails is reported once and leaves the tiles drawing; so is one
   * for thin parts.
   */
  #setupGl(gl: WebGL2RenderingContext): void {
    if (!this.#programs) {
      this.#programs = {
        tile: this.#compile(gl, []),
        tileSmooth: this.#compile(gl, ['SMOOTH']),
        tileFront: this.#compile(gl, ['FRONT']),
        model: this.#compile(gl, ['MODEL']),
        tilePick: this.#compile(gl, ['PICK']),
        modelPick: this.#compile(gl, ['MODEL', 'PICK']),
        modelGhost: this.#compile(gl, ['MODEL', 'GHOST']),
        modelGhostPick: this.#compile(gl, ['MODEL', 'GHOST', 'PICK'])
      };
    }
    if (!this.#thinPrograms && !this.#thinFailed && this.#hasThinMesh()) {
      try {
        this.#thinPrograms = this.#compileThin(gl);
      } catch (e) {
        // a context lost meanwhile compiles nothing: all are made again with the next one
        if (gl.isContextLost()) return;
        this.#thinFailed = true;
        const why = e instanceof Error ? e.message : String(e);
        console.warn(`map structures: ${why}; bridges are not drawn`);
      }
    }
    if (this.#simPrograms || this.#simFailed) return;
    try {
      this.#simPrograms = {
        solid: this.#compileSim(gl, []),
        ghost: this.#compileSim(gl, ['GHOST']),
        looks: this.#compileSim(gl, ['LOOKS']),
        solidPick: this.#compileSim(gl, ['PICK']),
        ghostPick: this.#compileSim(gl, ['GHOST', 'PICK']),
        looksPick: this.#compileSim(gl, ['LOOKS', 'PICK'])
      };
    } catch (e) {
      this.#simFailed = true;
      this.#opts.onSimProgramError?.(e instanceof Error ? e : new Error(String(e)));
    }
  }

  #hasThinMesh(): boolean {
    const { models } = this.#opts.runtime;
    for (const id of models.models()) if (models.mesh(id)?.thin) return true;
    return false;
  }

  readonly #onContextLost = (): void => {
    if (this.#gl) this.#releaseGl(this.#gl);
  };

  readonly #onLossCapture = (): void => {
    this.#lossSeen = true;
  };

  /** map.remove() while the layer waits to be added back: MapLibre will never call onRemove. */
  readonly #onMapRemove = (): void => {
    this.#teardown(this.#gl);
  };

  readonly #onZoomEnd = (): void => {
    this.#zoomEnded = true;
  };

  /**
   * A zoom gesture, ease or jump is over and settled: MapLibre works the zoom out again, over a
   * hill, between `zoomend` and `moveend`. A plain drag fires no `zoomend`, so its drift is held.
   */
  readonly #onMoveEnd = (): void => {
    if (this.#zoomEnded && this.#listening) this.#steadyZoom.take(this.#listening.getZoom());
    this.#zoomEnded = false;
  };

  readonly #onContextRestored = (): void => {
    this.#lossSeen = false;
    const map = this.#listening;
    if (!map) return;
    const readd = this.#readd;
    if (!readd) {
      // Still in the style: the next prerender rebuilds the GL side.
      map.triggerRepaint();
      return;
    }
    const add = () => {
      if (this.#readd !== readd || map.getLayer(this.id)) return;
      const before =
        readd.before !== undefined && map.getLayer(readd.before) ? readd.before : undefined;
      map.addLayer(this, before);
    };
    if (map.isStyleLoaded()) add();
    else map.once('style.load', add);
  };

  #unlisten(): void {
    this.#listening?.off('webglcontextlost', this.#onContextLost);
    this.#listening?.off('webglcontextrestored', this.#onContextRestored);
    this.#listening?.off('remove', this.#onMapRemove);
    this.#listening?.off('zoomend', this.#onZoomEnd);
    this.#listening?.off('moveend', this.#onMoveEnd);
    this.#container?.removeEventListener('webglcontextlost', this.#onLossCapture, true);
    this.#container = null;
    this.#lossSeen = false;
    this.#listening = null;
  }

  // ---- worker ---------------------------------------------------------------------------------

  #post(m: ToWorker): void {
    this.#worker?.postMessage(m);
  }

  /**
   * Its script did not load, or it threw: what it still owed is not coming. What is in stays, and
   * with nothing owed there is nothing to say.
   */
  #onWorkerError(): void {
    const message = 'the mesh worker failed';
    if (!this.#groundIn && this.#ground.state === 'loading') this.#ground.fail(message);
    else if (this.#ground.state !== 'flat' && this.#opts.decksUrl)
      if (!this.#deckMesh && !this.#decksOut) this.#dropDecks(message);
    for (const key of [...this.#pending]) this.#onTileError(key, message);
    if (this.#workerSpoke || this.#workerDown) return;
    this.#workerDown = true;
    this.#opts.onArchiveError?.(message);
  }

  #onTileError(key: string, message: string): void {
    this.#pending.delete(key);
    this.#failed.add(key);
    this.#notePending();
    if (this.#wanted.has(key)) this.#opts.onArchiveError?.(message);
    else {
      this.#aheadErrors.set(key, message);
      // The slot is free for the rest of the ring, and an idle map draws no frame to give it.
      this.#map?.triggerRepaint();
    }
  }

  #onWorker(m: FromWorker): void {
    this.#workerSpoke = true;
    // Sim cell and looks replies go to SimBuildings; their swaps come back through takeSwaps.
    if (
      m.type === 'simCell' ||
      m.type === 'looks' ||
      m.type === 'simCellError' ||
      m.type === 'looksError'
    ) {
      this.#opts.runtime.simBuildings.onWorker(m);
      return;
    }
    if (m.type === 'ground') {
      this.#groundIn = true;
      holdFarGround(m.grid, m.far);
      return this.#ground.arrive(m.grid);
    }
    if (m.type === 'groundFailed') return this.#ground.fail(m.message);
    if (m.type === 'decks') {
      // given up already: their roads are on the ground
      if (this.#decksOut) return;
      this.#deckMesh = m.mesh;
      this.#repaint();
      return this.#opts.onDecks?.(structuresOf(m.mesh));
    }
    if (m.type === 'decksFailed') return this.#dropDecks(m.message);
    const key = tileKey(m);
    // A reply for a tile cancelled (or dropped by reload) after it was asked for.
    if (!this.#pending.has(key)) return;
    if (m.type === 'error') return this.#onTileError(key, m.message);
    this.#pending.delete(key);
    // The worker asks the buildings archive at a mesh zoom only when the mesh tile failed.
    if (m.source === 'mvt' && this.#opts.meshArchiveUrl && m.z >= MESH_TILE_MIN_Z) {
      this.#meshFallbacks++;
    }
    // A tile the mesh archive does not hold (a null mesh) was neither decoded nor drawn from it.
    const decoded = m.source === 'mesh' && m.mesh !== null;
    if (decoded) {
      this.#meshDecodes++;
      this.#meshDecodeMsTotal += m.decodeMs;
      this.#meshDecodeMsMax = Math.max(this.#meshDecodeMsMax, m.decodeMs);
    }
    const mesh: TileMeshData = m.mesh ?? {
      z: m.z,
      x: m.x,
      y: m.y,
      extent: 4096,
      parts: [],
      triangles: 0
    };
    const { registry } = this.#opts.runtime;
    for (const part of mesh.parts) {
      const extent = part.extent ?? mesh.extent;
      for (const lot of part.lots) {
        registry.indexOf(lot.key);
        if (this.#opts.runtime.centreOf(lot.key) === null) {
          this.#opts.runtime.noteCentre(lot.key, tileToLngLat(mesh, extent, lot.cx, lot.cy));
        }
      }
    }
    this.#arrived.push({ key, mesh, fromMesh: decoded });
    this.#notePending();
    this.#map?.triggerRepaint();
  }

  /** The tiles the view waits for: all that the page is told of. */
  #pendingCount(): number {
    let n = 0;
    for (const key of this.#pending) if (this.#wanted.has(key)) n++;
    for (const { key } of this.#arrived) if (this.#wanted.has(key)) n++;
    return n;
  }

  /** The tiles on their way that the view does not want. */
  #pendingAheadCount(): number {
    return this.#pending.size + this.#arrived.length - this.#pendingCount();
  }

  #notePending(): void {
    const n = this.#pendingCount();
    if (n === this.#reportedPending) return;
    this.#reportedPending = n;
    this.#opts.onPendingChange?.(n);
  }

  // ---- GPU resources --------------------------------------------------------------------------

  #compile(gl: WebGL2RenderingContext, defines: string[]): Program {
    const program = linkProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER, defines, 'mesh-lots');
    const u = {} as Program['u'];
    for (const name of UNIFORMS) u[name] = gl.getUniformLocation(program, name);
    return { program, u };
  }

  /** All three, or none: a failure deletes those made before it. */
  #compileThin(gl: WebGL2RenderingContext) {
    const made: Program[] = [];
    const compile = (...defines: string[]) => {
      const program = this.#compile(gl, ['MODEL', 'THIN', ...defines]);
      made.push(program);
      return program;
    };
    try {
      return { solid: compile(), faint: compile('FAINT'), pick: compile('PICK') };
    } catch (e) {
      for (const { program } of made) gl.deleteProgram(program);
      throw e;
    }
  }

  #compileSim(gl: WebGL2RenderingContext, defines: string[]): SimProgram {
    const program = linkProgram(
      gl,
      SIM_VERTEX_SHADER,
      SIM_FRAGMENT_SHADER,
      defines,
      'mesh-lots sim'
    );
    const u = {} as SimProgram['u'];
    for (const name of SIM_UNIFORMS) u[name] = gl.getUniformLocation(program, name);
    return { program, u };
  }

  #useProgram(gl: WebGL2RenderingContext, p: Program, input: CustomRenderMethodInput): void {
    const map = this.#map!;
    const look = this.#look;
    gl.useProgram(p.program);
    const bind = (unit: number, tex: WebGLTexture | null, u: WebGLUniformLocation | null) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(u, unit);
    };
    // Every sampler gets its own unit, so no two of different types share one.
    bind(UNIT.lotDays, this.#lotDaysTex, p.u.u_lotDays);
    bind(UNIT.lotWindows, this.#lotWinTex, p.u.u_lotWindows);
    bind(UNIT.rows, this.#rowsTex, p.u.u_rows);
    bind(UNIT.revisions, this.#revTex, p.u.u_revisions);
    gl.uniform1i(p.u.u_lotLookup, UNIT.lookup);
    bind(UNIT.state, this.#stateTex, p.u.u_state);
    gl.uniform1f(p.u.u_day, this.#opts.runtime.simBuildings.clock.day);
    this.#setTimelapse(gl, p.u);
    const light = lightUniform(lightOf(map.getLight()), map.getBearing());
    gl.uniform3fv(p.u.u_lightDir, light.dir);
    gl.uniform1f(p.u.u_lightIntensity, light.intensity);
    gl.uniform3fv(p.u.u_existing, look.existing);
    gl.uniform3fv(p.u.u_replaced, look.replaced);
    gl.uniform3fv(p.u.u_palette, look.palette);
    gl.uniform3fv(p.u.u_frontColors, look.front);
    gl.uniform1f(p.u.u_pixelRatio, map.getPixelRatio());
    const [fogStart, fogEnd] = this.#fog ? fogRange(this.#centreW(input)) : [0, 0];
    gl.uniform2f(p.u.u_fog, fogStart, fogEnd);
    gl.uniform1f(p.u.u_fade, fadeForZoom(this.#steadyZoom.value));
    gl.uniform1f(p.u.u_lift, this.#ground.state === 'ready' ? 1 : 0);
  }

  /** The timelapse uniforms every program shares (unused ones have no location). */
  #setTimelapse(
    gl: WebGL2RenderingContext,
    u: Record<(typeof TIMELAPSE_UNIFORMS)[number], WebGLUniformLocation | null>
  ): void {
    const look = this.#simLook;
    gl.uniform1f(u['timelapse.day'], this.#opts.runtime.simBuildings.clock.day);
    gl.uniform1f(u['timelapse.ghostAlpha'], look.ghostAlpha);
    gl.uniform1f(u['timelapse.dyingHoldDays'], DYING_HOLD_DAYS);
    gl.uniform1f(u['timelapse.dyingFadeDays'], DYING_FADE_DAYS);
    gl.uniform1f(u['timelapse.ftfM'], FTF_M);
    gl.uniform3fv(u['timelapse.tintPlanning'], look.tints.planning);
    gl.uniform3fv(u['timelapse.tintPermit'], look.tints.permit);
    gl.uniform3fv(u['timelapse.tintReady'], look.tints.ready);
    gl.uniform3fv(u['timelapse.tintDying'], look.tints.dying);
  }

  #matrix(input: CustomRenderMethodInput, t: TileRef): Float32Array {
    const m = input.getProjectionData({ tileID: { wrap: 0, canonical: t } }).mainMatrix;
    return m instanceof Float32Array ? m : new Float32Array(m);
  }

  /** Once a frame, before anything reads them: the steady zoom and the ground's view. */
  #noteView(map: MapLibreMap, input: CustomRenderMethodInput): void {
    const { state, view } = this.#ground;
    const zoom = map.getZoom();
    if (state === 'flat') {
      this.#steadyZoom.take(zoom);
      view.gateShift = view.nearerShare = 0;
      return;
    }
    view.gateShift = this.#steadyZoom.note(zoom, map.isZooming()) - zoom;
    const centreM = this.#centreW(input) * metersPerPixel(zoom);
    view.nearerShare = nearerShare(zoom, map.getPitch(), centreM);
  }

  /** Tests: the last frame's camera-to-centre distance, px; 0 before one. */
  centreDistance(): number {
    return this.#map && this.#lastInput ? this.#centreW(this.#lastInput) : 0;
  }

  /** The camera-to-centre distance: clip w of the map centre at the height it stands at. */
  #centreW(input: CustomRenderMethodInput): number {
    const map = this.#map!;
    const { lng, lat } = map.getCenter();
    return this.#clipAt(input, lng, lat, map.getCenterElevation()).clip[3];
  }

  /** A lng, lat, height in metres through its z15 tile's matrix. */
  #clipAt(
    input: CustomRenderMethodInput,
    lng: number,
    lat: number,
    heightM: number
  ): { matrix: Float32Array; clip: [x: number, y: number, z: number, w: number] } {
    const [mx, my] = z15Tiles(lng, lat);
    const t = { z: MAX_TILE_Z, x: Math.floor(mx), y: Math.floor(my) };
    const m = this.#matrix(input, t);
    const x = (mx - t.x) * MAPLIBRE_EXTENT;
    const y = (my - t.y) * MAPLIBRE_EXTENT;
    const row = (i: number) => m[i] * x + m[4 + i] * y + m[8 + i] * heightM + m[12 + i];
    return { matrix: m, clip: [row(0), row(1), row(2), row(3)] };
  }

  /** A lng, lat, height in metres in the last drawn frame's clip space; null before one. */
  clipOf([lng, lat, heightM]: [number, number, number]):
    [x: number, y: number, z: number, w: number] | null {
    return this.#map && this.#lastInput
      ? this.#clipAt(this.#lastInput, lng, lat, heightM).clip
      : null;
  }

  /** The tile without marking it used. */
  #peekTile(key: string): GpuTile | undefined {
    return this.#byKey.get(key);
  }

  #uploadState(gl: WebGL2RenderingContext): void {
    const store = this.#opts.runtime.store;
    const rows = store.rows;
    const texels = store.texels;
    const dirty = store.takeDirtyRows();
    if (!this.#stateTex) {
      this.#stateTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.#stateTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.#stateTex);
    }
    if (rows !== this.#stateRows) {
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8UI,
        STATE_W,
        rows,
        0,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_BYTE,
        texels
      );
      this.#stateRows = rows;
    } else if (dirty) {
      const [lo, hi] = dirty;
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        lo,
        STATE_W,
        hi - lo + 1,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_BYTE,
        texels.subarray(lo * STATE_W * 4, (hi + 1) * STATE_W * 4)
      );
    }
  }

  #uploadModels(gl: WebGL2RenderingContext): void {
    const registry = this.#opts.runtime.models;
    const dirty = new Set(registry.takeDirty());
    // A model registered before the layer had GL (or after a remove and re-add) has no buffers.
    for (const id of registry.models()) if (!this.#models.has(id)) dirty.add(id);
    for (const id of dirty) {
      const mesh = registry.mesh(id);
      if (!mesh) {
        this.#freeModel(gl, id);
        continue;
      }
      let m = this.#models.get(id);
      if (!m) {
        const vao = gl.createVertexArray()!;
        gl.bindVertexArray(vao);
        const pos = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, pos);
        gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(ATTR.pos);
        gl.vertexAttribPointer(ATTR.pos, 3, gl.FLOAT, false, 0, 0);
        const nrm = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, nrm);
        gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(ATTR.normal);
        gl.vertexAttribPointer(ATTR.normal, 3, gl.FLOAT, false, 0, 0);
        const thin = mesh.thin && this.#uploadThin(gl, mesh.thin);
        const instances = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, instances);
        gl.enableVertexAttribArray(ATTR.instPlace);
        gl.vertexAttribPointer(ATTR.instPlace, 4, gl.FLOAT, false, INSTANCE_BYTES, 0);
        gl.vertexAttribDivisor(ATTR.instPlace, 1);
        gl.enableVertexAttribArray(ATTR.instScale);
        gl.vertexAttribPointer(ATTR.instScale, 2, gl.FLOAT, false, INSTANCE_BYTES, 16);
        gl.vertexAttribDivisor(ATTR.instScale, 1);
        gl.enableVertexAttribArray(ATTR.instLot);
        gl.vertexAttribIPointer(
          ATTR.instLot,
          1,
          gl.UNSIGNED_INT,
          INSTANCE_BYTES,
          INSTANCE_LOT_BYTE
        );
        gl.vertexAttribDivisor(ATTR.instLot, 1);
        gl.enableVertexAttribArray(ATTR.instStand);
        gl.vertexAttribPointer(ATTR.instStand, 2, gl.FLOAT, false, INSTANCE_BYTES, 28);
        gl.vertexAttribDivisor(ATTR.instStand, 1);
        const idx = gl.createBuffer()!;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        m = {
          vao,
          buffers: [pos, nrm, idx, ...(thin?.buffers ?? [])],
          instances,
          indexCount: mesh.indices.length,
          indexType: mesh.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
          triangles: mesh.indices.length / 3,
          instanceCount: 0,
          faintFrom: mesh.thin?.faintFrom ?? null,
          ropesFrom: mesh.thin?.ropesFrom ?? mesh.indices.length,
          hasRows: false,
          structures: 0,
          footTopM: meshExtent(mesh).footTopM,
          meshBytes:
            mesh.positions.byteLength +
            mesh.normals.byteLength +
            mesh.indices.byteLength +
            (thin?.bytes ?? 0),
          instanceBytes: 0
        };
        this.#models.set(id, m);
      }
      // `data` is the live backing buffer, replaced on growth: read it now, only `count` slots.
      const { data, count } = registry.instances(id);
      const bytes = new Uint8Array(data, 0, count * INSTANCE_BYTES);
      gl.bindBuffer(gl.ARRAY_BUFFER, m.instances);
      gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_DRAW);
      m.instanceCount = count;
      m.instanceBytes = bytes.byteLength;
      m.hasRows = false;
      m.structures = 0;
      const words = new Uint32Array(data, 0, (count * INSTANCE_BYTES) / 4);
      for (let at = INSTANCE_LOT_BYTE / 4; at < words.length; at += INSTANCE_BYTES / 4) {
        if (words[at] & MODEL_ROW_BIT) m.hasRows = true;
        else if (words[at] & MODEL_STRUCTURE_BIT) m.structures++;
      }
    }
  }

  /** The thin parts' two attributes, into the vertex array that is bound. */
  #uploadThin(
    gl: WebGL2RenderingContext,
    { axis, leastPx }: ThinParts
  ): { buffers: WebGLBuffer[]; bytes: number } {
    const attribute = (location: number, values: Float32Array, size: number) => {
      const buffer = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, values, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
      return buffer;
    };
    return {
      buffers: [attribute(ATTR.thin, axis, 4), attribute(ATTR.leastPx, leastPx, 1)],
      bytes: axis.byteLength + leastPx.byteLength
    };
  }

  #freeModel(gl: WebGL2RenderingContext, id: ModelId): void {
    const m = this.#models.get(id);
    if (!m) return;
    gl.deleteVertexArray(m.vao);
    for (const b of [...m.buffers, m.instances]) gl.deleteBuffer(b);
    this.#models.delete(id);
  }

  #uploadTile(gl: WebGL2RenderingContext, mesh: TileMeshData, fromMesh: boolean): void {
    const key = tileKey(mesh);
    const { registry } = this.#opts.runtime;
    const parts: GpuPart[] = [];
    let bytes = 0;
    let triangles = 0;
    for (const part of mesh.parts) {
      const extent = part.extent ?? mesh.extent;
      const p = this.#uploadPart(gl, part, extent, (lot) => registry.indexOf(lot.key));
      parts.push(p.part);
      bytes += p.bytes;
      triangles += part.indices.length / 3;
    }
    const old = this.#peekTile(key);
    if (old) this.#freeTile(gl, old);
    const tile: GpuTile = {
      key,
      fromMesh,
      z: mesh.z,
      x: mesh.x,
      y: mesh.y,
      parts,
      triangles,
      bytes: Math.max(bytes, EMPTY_TILE_BYTES)
    };
    this.#tiles.set(key, tile);
    this.#byKey.set(key, tile);
    // One the view has not asked for is told once it does (`#noteSeen`).
    if (this.#aheadMemory.loaded(key)) this.#tellLoaded();
  }

  #uploadPart(
    gl: WebGL2RenderingContext,
    part: MeshPart,
    extent: number,
    globalIndex: (lot: TileLot) => number
  ): { part: GpuPart; bytes: number } {
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, part.vertices, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(ATTR.pos);
    gl.vertexAttribPointer(ATTR.pos, 2, gl.SHORT, false, STRIDE, 0);
    gl.enableVertexAttribArray(ATTR.z);
    // A front reaches under its base.
    gl.vertexAttribPointer(ATTR.z, 1, part.walls ? gl.SHORT : gl.UNSIGNED_SHORT, false, STRIDE, 4);
    gl.enableVertexAttribArray(ATTR.lot);
    gl.vertexAttribIPointer(ATTR.lot, 1, gl.UNSIGNED_SHORT, STRIDE, 6);
    gl.enableVertexAttribArray(ATTR.ground);
    gl.vertexAttribPointer(ATTR.ground, 3, gl.UNSIGNED_BYTE, false, STRIDE, 8);
    gl.enableVertexAttribArray(ATTR.gradient);
    gl.vertexAttribPointer(ATTR.gradient, 1, gl.UNSIGNED_BYTE, true, STRIDE, 11);
    const buffers = [vbo];
    if (part.normals) {
      const nbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, nbo);
      gl.bufferData(gl.ARRAY_BUFFER, part.normals, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(ATTR.normal);
      gl.vertexAttribPointer(ATTR.normal, 3, gl.BYTE, true, 4, 0);
      buffers.push(nbo);
    }
    if (part.walls) {
      const wbo = gl.createBuffer()!;
      gl.bindBuffer(gl.ARRAY_BUFFER, wbo);
      gl.bufferData(gl.ARRAY_BUFFER, part.walls, gl.STATIC_DRAW);
      for (const [location, size, type, at] of [
        [ATTR.wallSpan, 3, gl.UNSIGNED_SHORT, 0],
        [ATTR.wallZero, 1, gl.SHORT, 6],
        [ATTR.wallHolds, 4, gl.UNSIGNED_BYTE, 8],
        [ATTR.wallLook, 4, gl.UNSIGNED_BYTE, 12]
      ]) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location, size, type, false, WALL_BYTES, at);
      }
      buffers.push(wbo);
    }
    const ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, part.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    // The part-local lot → global index lookup, wrapped at STATE_W texels a row.
    const n = Math.max(1, part.lots.length);
    const width = Math.min(n, STATE_W);
    const height = Math.ceil(n / STATE_W);
    const globals = new Uint32Array(width * height);
    part.lots.forEach((lot, i) => (globals[i] = globalIndex(lot)));
    const lookup = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, lookup);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R32UI,
      width,
      height,
      0,
      gl.RED_INTEGER,
      gl.UNSIGNED_INT,
      globals
    );
    gl.activeTexture(gl.TEXTURE0);
    return {
      part: {
        vao,
        buffers: [...buffers, ibo],
        lookup,
        indexCount: part.indices.length,
        indexType: part.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        extent,
        program: programOf(part),
        lots: part.lots,
        cleared: new ClearedLots(globals.subarray(0, part.lots.length))
      },
      bytes:
        part.vertices.byteLength +
        (part.normals?.byteLength ?? 0) +
        (part.walls?.byteLength ?? 0) +
        part.indices.byteLength +
        globals.byteLength
    };
  }

  #freeTile(gl: WebGL2RenderingContext, t: GpuTile): void {
    if (this.#byKey.get(t.key) === t) {
      this.#byKey.delete(t.key);
      this.#aheadMemory.gone(t.key);
    }
    for (const p of t.parts) {
      gl.deleteVertexArray(p.vao);
      for (const b of p.buffers) gl.deleteBuffer(b);
      gl.deleteTexture(p.lookup);
    }
    t.parts = [];
  }

  // ---- sim cells (spec sec-shader) -----------------------------------------------------------

  /**
   * Swaps the queued sim cells in, at most SIM_UPLOAD_BYTES_PER_FRAME a frame; a cell's old
   * buffers go in the frame its new ones arrive. After a context loss, the live cells first.
   */
  #uploadSim(gl: WebGL2RenderingContext): void {
    const sim = this.#opts.runtime.simBuildings;
    if (this.#simReupload) {
      this.#simReupload = false;
      for (const cell of sim.cells()) this.#uploadSimCell(gl, cell);
    }
    for (const swap of sim.takeSwaps(SIM_UPLOAD_BYTES_PER_FRAME)) {
      this.#freeSimCell(gl, swap.key);
      if (swap.cell) this.#uploadSimCell(gl, swap.cell);
    }
    // Over the frame's budget the rest swap in the next frames, and a /p rise grows frame by
    // frame: nothing else may ask for those frames.
    if (sim.swapReady || sim.rising) this.#map?.triggerRepaint();
  }

  /** A VAO over SIM_STRIDE vertices (a sim cell's or a looks part's) and its indices. */
  #simVao(
    gl: WebGL2RenderingContext,
    vertices: ArrayBuffer,
    indices: Uint16Array | Uint32Array
  ): { vao: WebGLVertexArrayObject; buffers: WebGLBuffer[] } {
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
    const A = SIM_ATTR;
    gl.enableVertexAttribArray(A.pos);
    gl.vertexAttribPointer(A.pos, 2, gl.SHORT, false, SIM_STRIDE, 0);
    gl.enableVertexAttribArray(A.z);
    gl.vertexAttribPointer(A.z, 1, gl.UNSIGNED_SHORT, false, SIM_STRIDE, 4);
    gl.enableVertexAttribArray(A.slot);
    gl.vertexAttribIPointer(A.slot, 1, gl.UNSIGNED_SHORT, SIM_STRIDE, 6);
    gl.enableVertexAttribArray(A.normal);
    gl.vertexAttribPointer(A.normal, 3, gl.BYTE, true, SIM_STRIDE, 8);
    gl.enableVertexAttribArray(A.gradient);
    gl.vertexAttribPointer(A.gradient, 1, gl.UNSIGNED_BYTE, true, SIM_STRIDE, 11);
    gl.enableVertexAttribArray(A.revision);
    gl.vertexAttribIPointer(A.revision, 1, gl.UNSIGNED_SHORT, SIM_STRIDE, 12);
    gl.enableVertexAttribArray(A.tag);
    gl.vertexAttribIPointer(A.tag, 1, gl.UNSIGNED_BYTE, SIM_STRIDE, 14);
    gl.enableVertexAttribArray(A.tall);
    gl.vertexAttribIPointer(A.tall, 1, gl.UNSIGNED_BYTE, SIM_STRIDE, 15);
    gl.enableVertexAttribArray(A.base);
    gl.vertexAttribPointer(A.base, 1, gl.SHORT, false, SIM_STRIDE, 16);
    gl.enableVertexAttribArray(A.sink);
    gl.vertexAttribPointer(A.sink, 1, gl.UNSIGNED_SHORT, false, SIM_STRIDE, 18);
    const ibo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, buffers: [vbo, ibo] };
  }

  /** A uint32 lookup (R32UI), wrapped at STATE_W texels a line; its bytes. */
  #u32Lookup(gl: WebGL2RenderingContext, values: Uint32Array): [WebGLTexture, number] {
    const n = Math.max(1, values.length);
    const width = Math.min(n, STATE_W);
    const height = Math.ceil(n / STATE_W);
    const data = new Uint32Array(width * height);
    data.set(values);
    const tex = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.R32UI,
      width,
      height,
      0,
      gl.RED_INTEGER,
      gl.UNSIGNED_INT,
      data
    );
    gl.activeTexture(gl.TEXTURE0);
    return [tex, data.byteLength];
  }

  #uploadSimCell(gl: WebGL2RenderingContext, cell: SimCell): void {
    this.#freeSimCell(gl, cell.key);
    const { mesh } = cell;
    const { vao, buffers } = this.#simVao(gl, mesh.vertices, mesh.indices);
    // The cell-local slot → project row lookup.
    const [slotRows, lookupBytes] = this.#u32Lookup(gl, cell.slotRows);
    this.#simCells.set(cell.key, {
      kind: cell.kind,
      vao,
      buffers,
      slotRows,
      indexCount: mesh.indices.length,
      sheetIndices: mesh.sheetIndices,
      indexType: mesh.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
      frame: mesh.frame,
      triangles: mesh.triangles,
      bytes: cell.bytes + lookupBytes
    });
  }

  #freeSimCell(gl: WebGL2RenderingContext, key: string): void {
    const c = this.#simCells.get(key);
    if (!c) return;
    gl.deleteVertexArray(c.vao);
    for (const b of c.buffers) gl.deleteBuffer(b);
    gl.deleteTexture(c.slotRows);
    this.#simCells.delete(key);
  }

  /** The project rows (RGBA32F) and revision windows (RG32F): their dirty lines, or whole on growth. */
  /** Binds `tex` on unit 0, making it (nearest, clamped) if null. */
  #lineTex(gl: WebGL2RenderingContext, tex: WebGLTexture | null): WebGLTexture {
    const t = tex ?? gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    if (!tex) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    return t;
  }

  /**
   * A float texture STATE_W wide: whole (texImage2D) when its line count is not what the GPU
   * holds, so the shader never fetches past it (ruling S6), else its dirty lines. Returns the
   * texture; the caller keeps `lines`.
   */
  #floatLines(
    gl: WebGL2RenderingContext,
    tex: WebGLTexture | null,
    held: number,
    lines: number,
    texels: Float32Array,
    dirty: [number, number] | null,
    channels: 2 | 4
  ): WebGLTexture {
    const t = this.#lineTex(gl, tex);
    const [internal, format] = channels === 4 ? [gl.RGBA32F, gl.RGBA] : [gl.RG32F, gl.RG];
    if (lines !== held) {
      gl.texImage2D(gl.TEXTURE_2D, 0, internal, STATE_W, lines, 0, format, gl.FLOAT, texels);
    } else if (dirty) {
      const [lo, hi] = dirty;
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        lo,
        STATE_W,
        hi - lo + 1,
        format,
        gl.FLOAT,
        texels.subarray(lo * STATE_W * channels, (hi + 1) * STATE_W * channels)
      );
    }
    return t;
  }

  /** The lot days (RG32F per lot) and their windows (RG32F), reallocated as LotDays grows. */
  #uploadLotDays(gl: WebGL2RenderingContext): void {
    const days = this.#opts.runtime.lotDays;
    gl.activeTexture(gl.TEXTURE0);
    const lines = days.lines;
    const texels = days.texels;
    this.#lotDaysTex = this.#floatLines(
      gl,
      this.#lotDaysTex,
      this.#lotDaysLines,
      lines,
      texels,
      days.takeDirtyLines(),
      2
    );
    this.#lotDaysLines = lines;
    const dirtyWin = days.takeDirtyWindowLines();
    const winLines = days.windowLines;
    this.#lotWinTex = this.#floatLines(
      gl,
      this.#lotWinTex,
      this.#lotWinLines,
      winLines,
      days.windowTexels,
      dirtyWin,
      2
    );
    this.#lotWinLines = winLines;
  }

  /** The moved lot looks: a new SimLooks object replaces every part and the records texture. */
  #uploadLooks(gl: WebGL2RenderingContext): void {
    const looks = this.#opts.runtime.simBuildings.looks();
    if (looks === this.#looksHeld) return;
    this.#freeLooks(gl);
    if (!looks) return;
    this.#looksHeld = looks;
    gl.activeTexture(gl.TEXTURE0);
    this.#recordsTex = this.#floatLines(gl, null, 0, looks.recordLines, looks.records, null, 4);
    this.#recordLines = looks.recordLines;
    for (const part of looks.mesh.parts) {
      const { vao, buffers } = this.#simVao(gl, part.vertices, part.indices);
      const [recordLookup, lookupBytes] = this.#u32Lookup(gl, part.records);
      const f = part.frame;
      const y = f.tile.y + f.oy / MAPLIBRE_EXTENT;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** f.tile.z))) * 180) / Math.PI;
      this.#looksParts.push({
        vao,
        buffers,
        recordLookup,
        indexCount: part.indices.length,
        sheetIndices: part.sheetIndices,
        indexType: part.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        frame: f,
        unitsPerM: unitsPerMetre(lat),
        bytes: part.vertices.byteLength + part.indices.byteLength + lookupBytes
      });
    }
  }

  #freeLooks(gl: WebGL2RenderingContext): void {
    for (const p of this.#looksParts) {
      gl.deleteVertexArray(p.vao);
      for (const b of p.buffers) gl.deleteBuffer(b);
      gl.deleteTexture(p.recordLookup);
    }
    this.#looksParts = [];
    if (this.#recordsTex) gl.deleteTexture(this.#recordsTex);
    this.#recordsTex = null;
    this.#recordLines = 0;
    this.#looksHeld = null;
  }

  /** Puts the decks on the graphics card, if their programs compile and the style's roads read. */
  #uploadDecks(gl: WebGL2RenderingContext): void {
    if (!this.#deckMesh || this.#deckBatch || this.#ground.state !== 'ready') return;
    try {
      this.#deckPaint = deckPaint(baseLayers(this.#theme));
      this.#deckBatch = new DeckBatch(gl, this.#deckMesh, this.#theme);
    } catch (e) {
      // a context lost meanwhile compiles nothing: they are made again with the next one
      if (gl.isContextLost()) return;
      this.#dropDecks(e);
    }
  }

  /** The decks are out for good; the rest goes on drawing. */
  #dropDecks(e: unknown): void {
    this.#deckBatch?.free();
    this.#deckBatch = null;
    this.#deckMesh = null;
    this.#decksOut = true;
    this.#opts.onDecksFailed?.(e instanceof Error ? e.message : String(e));
  }

  #uploadRows(gl: WebGL2RenderingContext): void {
    const rows = this.#opts.runtime.rows;
    gl.activeTexture(gl.TEXTURE0);

    const dirtyRows = rows.takeDirtyLines();
    const lines = rows.lines;
    this.#rowsTex = this.#floatLines(
      gl,
      this.#rowsTex,
      this.#rowLines,
      lines,
      rows.texels,
      dirtyRows,
      4
    );
    this.#rowLines = lines;
    const dirtyRev = rows.takeDirtyRevisionLines();
    const revLines = rows.revisionLines;
    this.#revTex = this.#floatLines(
      gl,
      this.#revTex,
      this.#revLines,
      revLines,
      rows.revisionTexels,
      dirtyRev,
      2
    );
    this.#revLines = revLines;
  }

  /**
   * The sim cells and looks in view (inside the draw distance; fogEndW 0 with fog off, ruling M6)
   * and the frame's fog band, or null when no sim pass draws (a failed program, nothing held).
   */
  #simFrame(input: CustomRenderMethodInput): SimFrame | null {
    if (!this.#simPrograms || !this.#rowsTex || !this.#revTex) return null;
    if (this.#simCells.size === 0 && this.#looksParts.length === 0) return null;
    const [fogStart, fogEnd] = this.#fog ? fogRange(this.#centreW(input)) : [0, 0];
    const shown = this.#inView(input, this.#simCells.values(), fogEnd);
    const looks = this.#inView(input, this.#looksParts, fogEnd);
    return { shown, looks, fogStart, fogEnd };
  }

  /** The meshes in view, each with its tile's matrix. */
  #inView<T extends { frame: CellFrame }>(
    input: CustomRenderMethodInput,
    meshes: Iterable<T>,
    fogEnd: number
  ): [T, Float32Array][] {
    const flat = this.#ground.state === 'flat';
    const out: [T, Float32Array][] = [];
    for (const mesh of meshes) {
      const m = this.#matrix(input, mesh.frame.tile);
      // One meshed on ground that has gone draws from 0, its parts no taller than its box.
      const { lowM, topM } = mesh.frame;
      const box = flat ? { ...mesh.frame, lowM: 0, topM: topM - lowM } : mesh.frame;
      if (cellInView(m, box, fogEnd)) out.push([mesh, m]);
    }
    return out;
  }

  #drawSimCell(
    gl: WebGL2RenderingContext,
    p: SimProgram,
    c: GpuSimCell,
    m: Float32Array,
    pick: boolean,
    portion: Portion
  ): void {
    gl.uniformMatrix4fv(p.u.u_matrix, false, m);
    gl.uniform1f(p.u.u_nudge, this.#sheetNudge(m, pick));
    gl.uniform2f(p.u.u_cellOrigin, c.frame.ox, c.frame.oy);
    gl.uniform1f(p.u.u_cellScale, c.frame.scale);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, c.slotRows);
    gl.bindVertexArray(c.vao);
    drawPortion(gl, c, portion);
  }

  /**
   * The sim solids (complete parts, constructing parts below the cut) in the opaque state after
   * the tiles and models, then the moved lot looks. Cull is off, as deck drew them: a
   * constructing part's inner walls show above its floors. The preview draws only blended.
   */
  #drawSimSolids(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    sim: SimFrame,
    pick: boolean,
    portion: Portion
  ): void {
    const programs = this.#simPrograms!;
    const { fogStart, fogEnd } = sim;
    const shown = withPortion(sim.shown, portion);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(pick || portion !== 'sheets');
    gl.disable(gl.BLEND);
    if (shown.length) {
      const solid = pick ? programs.solidPick : programs.solid;
      this.#useSim(gl, solid, input, fogStart, fogEnd);
      gl.uniform1f(solid.u.u_preview, 0);
      for (const [c, m] of shown)
        if (c.kind !== 'preview') this.#drawSimCell(gl, solid, c, m, pick, portion);
    }
    this.#drawLooks(gl, input, pick ? programs.looksPick : programs.looks, sim, pick, portion);
  }

  /**
   * The ghost pass: depth test on, no depth writes, unsorted, deck's default blend; after every
   * opaque draw of the frame (ruling S15: nothing opaque and 3D draws after this layer). A pick
   * draws it with depth writes on and no blend, so a ghost in front picks and one behind a solid
   * does not; the preview never picks. Sheets' ghosts blend onto the ground, before what stands.
   */
  #drawSimGhosts(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    sim: SimFrame,
    pick: boolean,
    portion: Portion
  ): void {
    const { fogStart, fogEnd } = sim;
    const shown = withPortion(sim.shown, portion);
    if (shown.length === 0) return;
    const previewOpacity = this.#opts.runtime.simBuildings.previewOpacity;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.CULL_FACE);
    gl.depthMask(pick);
    if (pick) gl.disable(gl.BLEND);
    else gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    const ghost = pick ? this.#simPrograms!.ghostPick : this.#simPrograms!.ghost;
    this.#useSim(gl, ghost, input, fogStart, fogEnd);
    for (const [c, m] of shown) {
      if (c.kind === 'preview') {
        if (pick || previewOpacity <= 0) continue;
        gl.uniform1f(ghost.u.u_preview, previewOpacity);
      } else gl.uniform1f(ghost.u.u_preview, 0);
      this.#drawSimCell(gl, ghost, c, m, pick, portion);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  /**
   * The moved lot looks (spec sec-looks), each part in view inside the draw distance: sand and
   * slab flat with depth test and no depth write (as deck drew them), then the stalled floors,
   * writing depth and pushed back by FLOOR_DEPTH_BIAS so deck's floor lines and slab edge, drawn
   * after at the same height, win. A pick writes depth in both, so the nearest fragment wins. On
   * the ground the sand and slabs are sheets, the floors what stands.
   */
  #drawLooks(
    gl: WebGL2RenderingContext,
    input: CustomRenderMethodInput,
    p: SimProgram,
    sim: SimFrame,
    pick: boolean,
    portion: Portion
  ): void {
    const { fogStart, fogEnd } = sim;
    const shown = withPortion(sim.looks, portion);
    if (shown.length === 0 || !this.#recordsTex) return;
    const u = p.u;
    const looks = this.#simLook.looks;
    this.#useSim(gl, p, input, fogStart, fogEnd);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.#recordsTex);
    gl.uniform1i(u.u_records, 3);
    gl.uniform1i(u.u_recordLookup, 4);
    // The map's own zoom: a look is gated by the zoom at its own distance, which stays as it is
    // when a drag lets go, since the camera does.
    gl.uniform1f(u.u_zoom, this.#map!.getZoom());
    gl.uniform1f(u.u_focalW, this.#centreW(input));
    gl.uniform3fv(u.u_lookSand, looks.sand);
    gl.uniform3fv(u.u_lookSandDot, looks.sandDot);
    gl.uniform3fv(u.u_lookStalled, looks.stalled);
    const draw = (pass: 0 | 1) => {
      gl.uniform1f(u.u_lookPass, pass);
      for (const [part, m] of shown) {
        gl.uniformMatrix4fv(u.u_matrix, false, m);
        gl.uniform1f(u.u_nudge, this.#sheetNudge(m, pick));
        gl.uniform2f(u.u_cellOrigin, part.frame.ox, part.frame.oy);
        gl.uniform1f(u.u_cellScale, part.frame.scale);
        gl.uniform1f(u.u_unitsPerM, part.unitsPerM);
        gl.activeTexture(gl.TEXTURE4);
        gl.bindTexture(gl.TEXTURE_2D, part.recordLookup);
        gl.bindVertexArray(part.vao);
        drawPortion(gl, part, portion);
      }
    };
    gl.disable(gl.BLEND);
    gl.depthMask(pick);
    if (portion !== 'standing') draw(0);
    gl.depthMask(true);
    if (portion === 'sheets') return;
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(FLOOR_DEPTH_BIAS, FLOOR_DEPTH_BIAS);
    draw(1);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(0, 0);
  }

  /** The frame's sim uniforms and textures for one program. */
  #useSim(
    gl: WebGL2RenderingContext,
    p: SimProgram,
    input: CustomRenderMethodInput,
    fogStart: number,
    fogEnd: number
  ): void {
    const map = this.#map!;
    const sim = this.#opts.runtime.simBuildings;
    const look = this.#simLook;
    const u = p.u;
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#rowsTex);
    gl.uniform1i(u.u_rows, 0);
    gl.uniform1i(u.u_slotRows, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.#revTex);
    gl.uniform1i(u.u_revisions, 2);
    const light = lightUniform(lightOf(map.getLight()), map.getBearing());
    gl.uniform3fv(u.u_lightDir, light.dir);
    gl.uniform1f(u.u_lightIntensity, light.intensity);
    gl.uniform3fv(u.u_appearance, look.appearance);
    gl.uniform2f(u.u_fog, fogStart, fogEnd);
    gl.uniform1f(u.u_clockMs, sim.nowMs());
    gl.uniform1f(u.u_lift, this.#ground.state === 'ready' ? 1 : 0);
    const clock = sim.clock;
    this.#setTimelapse(gl, u);
    gl.uniform1f(u['timelapse.aspect'], gl.drawingBufferWidth / gl.drawingBufferHeight);
    const pulse = clock.pulse;
    if (pulse) {
      const [x, y] = this.#ndcOf(input, pulse.centre);
      gl.uniform2f(u['timelapse.pulseOrigin'], x, y);
      gl.uniform1f(u['timelapse.pulseElapsedMs'], Math.max(0, pulse.nowMs - pulse.startMs));
      gl.uniform1f(u['timelapse.pulseDurationMs'], pulse.durationMs);
    } else {
      gl.uniform2f(u['timelapse.pulseOrigin'], 0, 0);
      gl.uniform1f(u['timelapse.pulseElapsedMs'], -1);
      gl.uniform1f(u['timelapse.pulseDurationMs'], 0);
    }
  }

  /** A lng/lat on the ground in NDC (x, y), through its z15 tile's matrix; w floored as deck does. */
  #ndcOf(input: CustomRenderMethodInput, [lng, lat]: [number, number]): [number, number] {
    const { grid } = this.#ground;
    const heightM = grid ? groundAt(grid, lng, lat) : 0;
    const [x, y, , clipW] = this.#clipAt(input, lng, lat, heightM).clip;
    const w = Math.max(clipW, 1e-6);
    return [x / w, y / w];
  }
}
