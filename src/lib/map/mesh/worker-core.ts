import { meshTile } from './build';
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

/** Every part's vertex and index buffers, for postMessage's transfer list. */
export function transferables(mesh: TileMeshData | SimCellMesh | LooksMesh | null): Transferable[] {
  if (!mesh) return [];
  if ('parts' in mesh)
    return mesh.parts.flatMap((p) =>
      'records' in p
        ? [p.vertices, p.indices.buffer, p.records.buffer]
        : [p.vertices, p.indices.buffer]
    );
  return [mesh.vertices, mesh.indices.buffer];
}

const keyOf = ({ z, x, y }: TileRef) => `${z}/${x}/${y}`;
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function createWorkerCore(
  open: (url: string) => TileSource,
  post: (m: FromWorker, transfer: Transferable[]) => void
): (m: ToWorker) => Promise<void> {
  let url: string | null = null;
  let source: TileSource | null = null;
  const inflight = new Map<string, AbortController>();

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
      const res = await source.getZxy(z, x, y, ctl.signal);
      if (ctl.signal.aborted) return;
      const mesh = res ? meshTile(new Uint8Array(res.data), ref) : null;
      if (ctl.signal.aborted) return;
      post({ type: 'tile', z, x, y, mesh }, transferables(mesh));
    } catch (e) {
      if (ctl.signal.aborted) return;
      post({ type: 'error', z, x, y, message: messageOf(e) }, []);
    } finally {
      if (inflight.get(key) === ctl) inflight.delete(key);
    }
  }

  return async (m) => {
    switch (m.type) {
      case 'init':
        url = m.url;
        source = open(m.url);
        return;
      case 'retry':
        if (url !== null) source = open(url);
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
          mesh = meshSimCell(m.cell);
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
          mesh = meshLooks(m.looks);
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
