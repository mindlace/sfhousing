// The existing buildings as a MapLibre custom layer: one mesh per buildings tile part from the
// meshing worker, one instanced draw per model, every vertex reading its lot's texel in the lot
// state texture. A per-lot change writes one texel; nothing is re-meshed.
import type {
  CustomLayerInterface,
  CustomRenderMethodInput,
  LightSpecification,
  Map as MapLibreMap
} from 'maplibre-gl';
import type { ParcelId } from '$lib/data/parcel';
import type { Theme } from '../types';
import type { LotRuntime, LotView, ModelId } from './lot-control';
import {
  fadeForZoom,
  fogRange,
  lightUniform,
  meshLook,
  type LightInput,
  type MeshLook
} from './look';
import { INSTANCE_BYTES, MODEL_REF_TILE } from './models';
import {
  ATTR,
  FRAGMENT_SHADER,
  UNIFORMS,
  VERTEX_SHADER,
  withDefines,
  type UniformName
} from './shaders';
import {
  MAX_TILE_Z,
  MIN_TILE_Z,
  TileCache,
  beyondFog,
  cacheCapBytes,
  planFrame,
  tileKey
} from './tiles';
import {
  MAPLIBRE_EXTENT,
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

export interface MeshLotsOptions {
  /** Resolved against location.href before it goes to the worker. */
  archiveUrl: string;
  runtime: LotRuntime;
  theme: Theme;
  coarse: boolean;
  /** Default true. */
  fog?: boolean;
  onTileLoaded?: () => void;
  onArchiveError?: (message: string) => void;
  onPendingChange?: (pending: number) => void;
  /** Tests. */
  createWorker?: () => Worker;
}

export interface PickedLot {
  key: string;
  parcelId: ParcelId | null;
  heightM: number;
  hs: number | null;
}

export interface MeshStats {
  tilesLoaded: number;
  tilesDrawn: number;
  pending: number;
  loads: number;
  gpuBytes: number;
  /** The drawn tiles' triangles plus every model instance's (instances × the model's triangles). */
  triangles: number;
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

interface GpuPart {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  lookup: WebGLTexture;
  indexCount: number;
  indexType: number;
  lots: TileLot[];
}

interface GpuTile extends TileRef {
  key: string;
  extent: number;
  parts: GpuPart[];
  triangles: number;
  bytes: number;
}

interface GpuModel {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  instances: WebGLBuffer;
  indexCount: number;
  indexType: number;
  triangles: number;
  instanceCount: number;
  meshBytes: number;
  instanceBytes: number;
}

/** Tile fronts wind clockwise on screen through MapLibre's tile matrix (y runs south). */
const TILE_FRONT = 0x0900; // gl.CW
/** Models are flipped from y north into the tile frame, which mirrors their winding. */
const MODEL_FRONT = 0x0901; // gl.CCW

/** Bytes counted for a tile with no buildings, so the cache still ages it out. */
const EMPTY_TILE_BYTES = 64;

function tileToLngLat(t: TileRef, extent: number, cx: number, cy: number): [number, number] {
  const n = 2 ** t.z;
  const lng = ((t.x + cx / extent) / n) * 360 - 180;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (t.y + cy / extent)) / n))) * 180) / Math.PI;
  return [lng, lat];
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
  #look: MeshLook;
  #fog: boolean;
  #map: MapLibreMap | null = null;
  #gl: WebGL2RenderingContext | null = null;
  #worker: Worker | null = null;
  #programs: Record<'tile' | 'model' | 'tilePick' | 'modelPick', Program> | null = null;
  #stateTex: WebGLTexture | null = null;
  #stateRows = 0;
  #tiles: TileCache<GpuTile>;
  /** The cache's tiles by key, read without marking them used. */
  readonly #byKey = new Map<string, GpuTile>();
  /** Keys asked of the worker and not yet answered or cancelled. */
  readonly #pending = new Set<string>();
  readonly #failed = new Set<string>();
  /** Tiles the worker answered, waiting for the next prerender to upload them. */
  #arrived: TileMeshData[] = [];
  readonly #models = new Map<ModelId, GpuModel>();
  #drawn: string[] = [];
  #loads = 0;
  #reportedPending = 0;

  constructor(opts: MeshLotsOptions) {
    this.#opts = opts;
    this.#look = meshLook(opts.theme);
    this.#fog = opts.fog ?? true;
    const deviceMemory = (globalThis.navigator as { deviceMemory?: number } | undefined)
      ?.deviceMemory;
    this.#tiles = new TileCache<GpuTile>(cacheCapBytes(deviceMemory, opts.coarse));
  }

  onAdd(map: MapLibreMap, gl: WebGL2RenderingContext): void {
    this.#map = map;
    this.#gl = gl;
    this.#programs = {
      tile: this.#compile(gl, []),
      model: this.#compile(gl, ['MODEL']),
      tilePick: this.#compile(gl, ['PICK']),
      modelPick: this.#compile(gl, ['MODEL', 'PICK'])
    };
    const worker =
      this.#opts.createWorker?.() ??
      new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<FromWorker>) => this.#onWorker(e.data);
    this.#worker = worker;
    this.#post({ type: 'init', url: new URL(this.#opts.archiveUrl, location.href).href });
  }

  onRemove(_map: MapLibreMap, gl: WebGL2RenderingContext): void {
    this.#worker?.terminate();
    this.#worker = null;
    for (const t of this.#tiles.clear()) this.#freeTile(gl, t);
    for (const id of [...this.#models.keys()]) this.#freeModel(gl, id);
    if (this.#stateTex) gl.deleteTexture(this.#stateTex);
    this.#stateTex = null;
    this.#stateRows = 0;
    for (const p of Object.values(this.#programs ?? {})) gl.deleteProgram(p.program);
    this.#programs = null;
    this.#pending.clear();
    this.#failed.clear();
    this.#arrived = [];
    this.#drawn = [];
    // Nothing is pending once removed; a re-add reports its requests afresh.
    this.#notePending();
    this.#map = null;
    this.#gl = null;
  }

  prerender(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    const map = this.#map;
    if (!map) return;
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    this.#uploadState(gl);
    this.#uploadModels(gl);
    for (const mesh of this.#arrived.splice(0)) this.#uploadTile(gl, mesh);

    const want: TileRef[] = [];
    if (map.getZoom() >= MIN_TILE_Z) {
      const seen = new Set<string>();
      const fogEnd = fogRange(this.#centreW(input))[1];
      for (const id of map.coveringTiles({
        tileSize: 512,
        minzoom: MIN_TILE_Z,
        maxzoom: MAX_TILE_Z
      })) {
        const t = { z: id.canonical.z, x: id.canonical.x, y: id.canonical.y };
        const key = tileKey(t);
        if (seen.has(key)) continue;
        seen.add(key);
        if (this.#fog && beyondFog(this.#matrix(input, t), fogEnd)) continue;
        want.push(t);
      }
    }
    const plan = planFrame(want, (k) => this.#tiles.has(k), this.#pending, this.#failed);
    for (const t of plan.cancel) {
      this.#pending.delete(tileKey(t));
      this.#post({ type: 'cancel', ...t });
    }
    for (const t of plan.request) {
      this.#pending.add(tileKey(t));
      this.#post({ type: 'tile', ...t });
    }
    this.#drawn = plan.draw;
    const keep = new Set([...plan.draw, ...want.map(tileKey)]);
    for (const t of this.#tiles.evict(keep)) this.#freeTile(gl, t);
    this.#notePending();
  }

  render(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    const map = this.#map;
    const programs = this.#programs;
    if (!map || !programs || !this.#stateTex) return;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.enable(gl.CULL_FACE);
    gl.cullFace(gl.BACK);

    const tile = programs.tile;
    this.#useProgram(gl, tile, input);
    gl.frontFace(TILE_FRONT);
    gl.uniform1i(tile.u.u_lotLookup, 1);
    for (const key of this.#drawn) {
      const t = this.#tiles.get(key);
      if (!t || t.parts.length === 0) continue;
      gl.uniformMatrix4fv(tile.u.u_matrix, false, this.#matrix(input, t));
      gl.uniform1f(tile.u.u_xyScale, MAPLIBRE_EXTENT / t.extent);
      for (const p of t.parts) {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, p.lookup);
        gl.bindVertexArray(p.vao);
        gl.drawElements(gl.TRIANGLES, p.indexCount, p.indexType, 0);
      }
    }

    if ([...this.#models.values()].some((m) => m.instanceCount > 0)) {
      const model = programs.model;
      this.#useProgram(gl, model, input);
      gl.frontFace(MODEL_FRONT);
      gl.uniformMatrix4fv(model.u.u_matrix, false, this.#matrix(input, MODEL_REF_TILE));
      for (const m of this.#models.values()) {
        if (m.instanceCount === 0) continue;
        gl.bindVertexArray(m.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, m.indexCount, m.indexType, 0, m.instanceCount);
      }
    }

    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
    gl.bindVertexArray(null);
  }

  setTheme(theme: Theme): void {
    this.#look = meshLook(theme);
    this.#map?.triggerRepaint();
  }

  setFog(on: boolean): void {
    this.#fog = on;
    this.#map?.triggerRepaint();
  }

  /** The worker reopens the archive; failed tiles are cleared and asked for again. */
  retry(): void {
    this.#post({ type: 'retry' });
    this.#failed.clear();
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
    this.#pending.clear();
    this.#failed.clear();
    this.#arrived = [];
    this.#drawn = [];
    this.#notePending();
    this.#map?.triggerRepaint();
  }

  stats(): MeshStats {
    let gpuBytes = this.#tiles.bytes + this.#stateRows * STATE_W * 4;
    let triangles = 0;
    for (const key of this.#drawn) triangles += this.#peekTile(key)?.triangles ?? 0;
    for (const m of this.#models.values()) {
      gpuBytes += m.meshBytes + m.instanceBytes;
      triangles += m.instanceCount * m.triangles;
    }
    return {
      tilesLoaded: this.#byKey.size,
      tilesDrawn: this.#drawn.length,
      pending: this.#pendingCount(),
      loads: this.#loads,
      gpuBytes,
      triangles
    };
  }

  /** Every box of every lot with a parcel in the tiles drawn last frame, each lot once. */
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

  pick(_x: number, _y: number): PickedLot | null {
    throw new Error('not yet');
  }

  // ---- worker ---------------------------------------------------------------------------------

  #post(m: ToWorker): void {
    this.#worker?.postMessage(m);
  }

  #onWorker(m: FromWorker): void {
    const key = tileKey(m);
    // A reply for a tile cancelled (or dropped by reload) after it was asked for.
    if (!this.#pending.delete(key)) return;
    if (m.type === 'error') {
      this.#failed.add(key);
      this.#notePending();
      this.#opts.onArchiveError?.(m.message);
      return;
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
      for (const lot of part.lots) {
        registry.indexOf(lot.key);
        if (this.#opts.runtime.centreOf(lot.key) === null) {
          this.#opts.runtime.noteCentre(lot.key, tileToLngLat(mesh, mesh.extent, lot.cx, lot.cy));
        }
      }
    }
    this.#arrived.push(mesh);
    this.#notePending();
    this.#map?.triggerRepaint();
  }

  #pendingCount(): number {
    return this.#pending.size + this.#arrived.length;
  }

  #notePending(): void {
    const n = this.#pendingCount();
    if (n === this.#reportedPending) return;
    this.#reportedPending = n;
    this.#opts.onPendingChange?.(n);
  }

  // ---- GPU resources --------------------------------------------------------------------------

  #compile(gl: WebGL2RenderingContext, defines: string[]): Program {
    const shader = (type: number, source: string): WebGLShader => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, withDefines(source, defines));
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        throw new Error(`mesh-lots shader (${defines.join(' ')}): ${gl.getShaderInfoLog(s)}`);
      }
      return s;
    };
    const vs = shader(gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = shader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`mesh-lots program (${defines.join(' ')}): ${gl.getProgramInfoLog(program)}`);
    }
    const u = {} as Program['u'];
    for (const name of UNIFORMS) u[name] = gl.getUniformLocation(program, name);
    return { program, u };
  }

  #useProgram(gl: WebGL2RenderingContext, p: Program, input: CustomRenderMethodInput): void {
    const map = this.#map!;
    const look = this.#look;
    gl.useProgram(p.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.#stateTex);
    gl.uniform1i(p.u.u_state, 0);
    const light = lightUniform(lightOf(map.getLight()), map.getBearing());
    gl.uniform3fv(p.u.u_lightDir, light.dir);
    gl.uniform1f(p.u.u_lightIntensity, light.intensity);
    gl.uniform3fv(p.u.u_existing, look.existing);
    gl.uniform3fv(p.u.u_replaced, look.replaced);
    gl.uniform3fv(p.u.u_palette, look.palette);
    const [fogStart, fogEnd] = this.#fog ? fogRange(this.#centreW(input)) : [0, 0];
    gl.uniform2f(p.u.u_fog, fogStart, fogEnd);
    gl.uniform1f(p.u.u_fade, fadeForZoom(map.getZoom()));
  }

  #matrix(input: CustomRenderMethodInput, t: TileRef): Float32Array {
    const m = input.getProjectionData({ tileID: { wrap: 0, canonical: t } }).mainMatrix;
    return m instanceof Float32Array ? m : new Float32Array(m);
  }

  /** The camera-to-centre distance: clip w of the map centre on the ground. */
  #centreW(input: CustomRenderMethodInput): number {
    const { lng, lat } = this.#map!.getCenter();
    const n = 2 ** MAX_TILE_Z;
    const mx = ((lng + 180) / 360) * n;
    const r = (lat * Math.PI) / 180;
    const my = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
    const t = { z: MAX_TILE_Z, x: Math.floor(mx), y: Math.floor(my) };
    const m = this.#matrix(input, t);
    return m[3] * (mx - t.x) * MAPLIBRE_EXTENT + m[7] * (my - t.y) * MAPLIBRE_EXTENT + m[15];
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
        const instances = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, instances);
        gl.enableVertexAttribArray(ATTR.instPlace);
        gl.vertexAttribPointer(ATTR.instPlace, 4, gl.FLOAT, false, INSTANCE_BYTES, 0);
        gl.vertexAttribDivisor(ATTR.instPlace, 1);
        gl.enableVertexAttribArray(ATTR.instScale);
        gl.vertexAttribPointer(ATTR.instScale, 2, gl.FLOAT, false, INSTANCE_BYTES, 16);
        gl.vertexAttribDivisor(ATTR.instScale, 1);
        gl.enableVertexAttribArray(ATTR.instLot);
        gl.vertexAttribIPointer(ATTR.instLot, 1, gl.UNSIGNED_INT, INSTANCE_BYTES, 24);
        gl.vertexAttribDivisor(ATTR.instLot, 1);
        const idx = gl.createBuffer()!;
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
        gl.bindVertexArray(null);
        m = {
          vao,
          buffers: [pos, nrm, idx],
          instances,
          indexCount: mesh.indices.length,
          indexType: mesh.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
          triangles: mesh.indices.length / 3,
          instanceCount: 0,
          meshBytes: mesh.positions.byteLength + mesh.normals.byteLength + mesh.indices.byteLength,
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
    }
  }

  #freeModel(gl: WebGL2RenderingContext, id: ModelId): void {
    const m = this.#models.get(id);
    if (!m) return;
    gl.deleteVertexArray(m.vao);
    for (const b of [...m.buffers, m.instances]) gl.deleteBuffer(b);
    this.#models.delete(id);
  }

  #uploadTile(gl: WebGL2RenderingContext, mesh: TileMeshData): void {
    const key = tileKey(mesh);
    const { registry } = this.#opts.runtime;
    const parts: GpuPart[] = [];
    let bytes = 0;
    for (const part of mesh.parts) {
      const p = this.#uploadPart(gl, part, (lot) => registry.indexOf(lot.key));
      parts.push(p.part);
      bytes += p.bytes;
    }
    const old = this.#peekTile(key);
    if (old) this.#freeTile(gl, old);
    const tile: GpuTile = {
      key,
      z: mesh.z,
      x: mesh.x,
      y: mesh.y,
      extent: mesh.extent,
      parts,
      triangles: mesh.triangles,
      bytes: Math.max(bytes, EMPTY_TILE_BYTES)
    };
    this.#tiles.set(key, tile);
    this.#byKey.set(key, tile);
    this.#loads++;
    this.#notePending();
    this.#opts.onTileLoaded?.();
  }

  #uploadPart(
    gl: WebGL2RenderingContext,
    part: MeshPart,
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
    gl.vertexAttribPointer(ATTR.z, 1, gl.UNSIGNED_SHORT, false, STRIDE, 4);
    gl.enableVertexAttribArray(ATTR.lot);
    gl.vertexAttribIPointer(ATTR.lot, 1, gl.UNSIGNED_SHORT, STRIDE, 6);
    gl.enableVertexAttribArray(ATTR.normal);
    gl.vertexAttribPointer(ATTR.normal, 3, gl.BYTE, true, STRIDE, 8);
    gl.enableVertexAttribArray(ATTR.gradient);
    gl.vertexAttribPointer(ATTR.gradient, 1, gl.UNSIGNED_BYTE, true, STRIDE, 11);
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
        buffers: [vbo, ibo],
        lookup,
        indexCount: part.indices.length,
        indexType: part.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
        lots: part.lots
      },
      bytes: part.vertices.byteLength + part.indices.byteLength + globals.byteLength
    };
  }

  #freeTile(gl: WebGL2RenderingContext, t: GpuTile): void {
    if (this.#byKey.get(t.key) === t) this.#byKey.delete(t.key);
    for (const p of t.parts) {
      gl.deleteVertexArray(p.vao);
      for (const b of p.buffers) gl.deleteBuffer(b);
      gl.deleteTexture(p.lookup);
    }
    t.parts = [];
  }
}
