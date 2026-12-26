import { inflateRawBody } from '../../data/column-file';
import { decodeDecks } from '../../data/decks-codec';
import { decodeGround, type GroundGrid } from '../../data/ground-codec';
import { MESH_TILE_MIN_Z } from '../../data/mesh-tile';
import { buildDeckMesh } from '../decks/build';
import { farGround } from '../ground/far';
import { retryWaitMs } from '../ground/retry';
import { meshTile } from './build';
import { tileMeshFromMeshTile } from './mesh-tile';
import { meshLooks, meshSimCell } from './sim-build';
import type { FromWorker, LooksMesh, SimCellMesh, TileMeshData, TileRef, ToWorker } from './types';

export interface TileSource {
  getZxy(
    z: number,
    x: number,
    y: number,
    signal?: AbortSignal
  ): Promise<{ data: ArrayBuffer } | undefined>;
}

/** Every part's buffers, for postMessage's transfer list. */
export function transferables(mesh: TileMeshData | SimCellMesh | LooksMesh | null): Transferable[] {
  if (!mesh) return [];
  if ('parts' in mesh)
    return mesh.parts.flatMap((p) => {
      const others = 'records' in p ? [p.records.buffer] : [p.normals, p.walls];
      return [p.vertices, p.indices.buffer, ...others.filter((b) => b !== undefined)];
    });
  return [mesh.vertices, mesh.indices.buffer];
}

const keyOf = ({ z, x, y }: TileRef) => `${z}/${x}/${y}`;
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The waits before ground.bin or decks.bin is asked for again: fewer than the terrain's, as every
 * building waits for the ground.
 */
const FILE_WAITS_MS: readonly number[] = [1000, 3000];

/** The file's bytes, whole before they are read, so a body cut short is a request that failed. */
async function requestFile(name: string, url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * A raw-deflated file, decoded. Asks again when the request fails (`FILE_WAITS_MS`), never when
 * the file does not decode. `name` is for the message.
 */
async function fetchFile<T>(
  name: string,
  url: string,
  decode: (bytes: Uint8Array) => T
): Promise<T> {
  for (let asked = 0; ; asked++) {
    let body: Uint8Array;
    try {
      body = await requestFile(name, url);
    } catch (e) {
      const waitMs = retryWaitMs(asked, messageOf(e), FILE_WAITS_MS);
      if (waitMs === null) throw e;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      continue;
    }
    return decode(await inflateRawBody(body));
  }
}

export function createWorkerCore(
  open: (url: string) => TileSource,
  post: (m: FromWorker, transfer: Transferable[]) => void
): (m: ToWorker) => Promise<void> {
  let url: string | null = null;
  let meshUrl: string | null = null;
  let source: TileSource | null = null;
  let meshSource: TileSource | null = null;
  /** Settles once the ground is in or has failed (null), and never rejects: every tile waits. */
  let ground: Promise<GroundGrid | null> = Promise.resolve(null);
  const inflight = new Map<string, AbortController>();

  function openArchives(): void {
    if (url === null) return;
    source = open(url);
    meshSource = meshUrl === null ? null : open(meshUrl);
  }

  /** Fetches the ground, makes the far one, and posts the page its own copy of both. */
  async function loadGround(groundUrl: string): Promise<GroundGrid | null> {
    try {
      const grid = await fetchFile('ground', groundUrl, decodeGround);
      const far = farGround(grid);
      const dm = grid.dm.slice();
      const metres = far.metres.slice();
      post({ type: 'ground', grid: { ...grid, dm }, far: { ...far, metres } }, [
        dm.buffer,
        metres.buffer
      ]);
      return grid;
    } catch (e) {
      // a bad deflate stream may throw with no message
      post({ type: 'groundFailed', message: messageOf(e) || 'ground: not readable' }, []);
      return null;
    }
  }

  /**
   * Fetches the decks beside the ground and, once it is in, posts them as one mesh, or that they
   * failed. With no ground neither is posted: the page puts their roads back on its own.
   */
  async function loadDecks(decksUrl: string, standsOn: Promise<GroundGrid | null>): Promise<void> {
    try {
      const decks = await fetchFile('decks', decksUrl, decodeDecks);
      const grid = await standsOn;
      if (!grid) return;
      const mesh = buildDeckMesh(decks, grid);
      post({ type: 'decks', mesh }, [mesh.vertices, mesh.body.buffer, mesh.paint.buffer]);
    } catch (e) {
      if (!(await standsOn)) return;
      // a bad deflate stream may throw with no message
      post({ type: 'decksFailed', message: messageOf(e) || 'decks: not readable' }, []);
    }
  }

  /**
   * The buildings archive's tile. With `farArchive`, the lots its tile names are drawn from that
   * one instead: left out here, those it has only a row of too, and its parts put after. A far tile
   * that is absent, fails or will not decode leaves nothing out.
   */
  async function fromBuildings(
    ref: TileRef,
    signal: AbortSignal,
    farArchive: TileSource | null
  ): Promise<TileMeshData | null> {
    const [res, grid, got] = await Promise.all([
      source!.getZxy(ref.z, ref.x, ref.y, signal),
      ground,
      farArchive && fromMesh(farArchive, ref, signal)
    ]);
    if (signal.aborted) return null;
    const far = got?.mesh;
    if (!far) return res ? meshTile(new Uint8Array(res.data), ref, grid) : null;
    const farLots = far.parts.flatMap((p) => p.lots.flatMap((l) => l.parcelId ?? []));
    const near = res && meshTile(new Uint8Array(res.data), ref, grid, new Set(farLots));
    if (!near) return far;
    const farParts = far.parts.map((p) => ({ ...p, extent: far.extent }));
    return {
      ...near,
      parts: [...near.parts, ...farParts],
      triangles: near.triangles + far.triangles
    };
  }

  /**
   * The mesh archive's tile and its decode time, a null mesh for none there (an empty tile, which
   * the layer counts neither as a decode nor as a mesh tile), or undefined when the fetch or the
   * decode failed and the buildings archive should draw it.
   */
  async function fromMesh(
    archive: TileSource,
    ref: TileRef,
    signal: AbortSignal
  ): Promise<{ mesh: TileMeshData | null; decodeMs: number } | undefined> {
    try {
      const [res, grid] = await Promise.all([archive.getZxy(ref.z, ref.x, ref.y, signal), ground]);
      if (signal.aborted || !res) return { mesh: null, decodeMs: 0 };
      const t0 = performance.now();
      const mesh = tileMeshFromMeshTile(new Uint8Array(res.data), ref, grid);
      return { mesh, decodeMs: performance.now() - t0 };
    } catch {
      return undefined;
    }
  }

  async function tile(ref: TileRef): Promise<void> {
    const { z, x, y } = ref;
    if (!source) {
      post({ type: 'error', z, x, y, message: 'worker: no archive' }, []);
      return;
    }
    const key = keyOf(ref);
    inflight.get(key)?.abort();
    const ctl = new AbortController();
    inflight.set(key, ctl);
    try {
      if (meshSource && z >= MESH_TILE_MIN_Z) {
        const got = await fromMesh(meshSource, ref, ctl.signal);
        if (ctl.signal.aborted) return;
        if (got !== undefined) {
          const { mesh, decodeMs } = got;
          post({ type: 'tile', z, x, y, mesh, source: 'mesh', decodeMs }, transferables(mesh));
          return;
        }
      }
      const farArchive = z < MESH_TILE_MIN_Z ? meshSource : null;
      const mesh = await fromBuildings(ref, ctl.signal, farArchive);
      if (ctl.signal.aborted) return;
      post({ type: 'tile', z, x, y, mesh, source: 'mvt', decodeMs: 0 }, transferables(mesh));
    } catch (e) {
      if (ctl.signal.aborted) return;
      // a far tile still on its way would be thrown away
      ctl.abort();
      post({ type: 'error', z, x, y, message: messageOf(e) }, []);
    } finally {
      if (inflight.get(key) === ctl) inflight.delete(key);
    }
  }

  return async (m) => {
    switch (m.type) {
      case 'init':
        url = m.url;
        meshUrl = m.meshUrl;
        openArchives();
        ground = m.groundUrl ? loadGround(m.groundUrl) : Promise.resolve(null);
        if (m.groundUrl && m.decksUrl) void loadDecks(m.decksUrl, ground);
        return;
      case 'retry':
        openArchives();
        return;
      case 'cancel':
        inflight.get(keyOf(m))?.abort();
        return;
      case 'tile':
        return tile(m);
      case 'simCell': {
        const { key, seq } = m.cell;
        let mesh: SimCellMesh;
        try {
          // a cell that stands was sent once the page had the grid, so this one is in, or settling
          // again in a worker made again
          mesh = m.cell.partStand ? meshSimCell(m.cell, await ground) : meshSimCell(m.cell);
        } catch (e) {
          post({ type: 'simCellError', key, seq, message: messageOf(e) }, []);
          return;
        }
        post({ type: 'simCell', mesh }, transferables(mesh));
        return;
      }
      case 'looks': {
        let mesh: LooksMesh;
        try {
          // as a cell that stands
          mesh = m.looks.stand ? meshLooks(m.looks, await ground) : meshLooks(m.looks);
        } catch (e) {
          post({ type: 'looksError', seq: m.looks.seq, message: messageOf(e) }, []);
          return;
        }
        post({ type: 'looks', mesh }, transferables(mesh));
        return;
      }
    }
  };
}
