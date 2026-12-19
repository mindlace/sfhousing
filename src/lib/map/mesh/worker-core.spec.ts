import { beforeEach, describe, expect, it } from 'vitest';
import { createWorkerCore, type TileSource } from './worker-core';
import type { FromWorker, LooksInput, SimCellInput, TileMeshData } from './types';
import { fixtureTile, lngLatToTile } from './test/fixture-tiles';

const REF = lngLatToTile([-122.4179679, 37.7601348], 15);

type Posted = [FromWorker, Transferable[]];

describe('worker core', () => {
  let posts: Posted[];
  let opened: string[];
  let source: TileSource;
  const make = () =>
    createWorkerCore(
      (url) => {
        opened.push(url);
        return source;
      },
      (m, t) => void posts.push([m, t])
    );
  const fixtureSource = (): TileSource => ({
    async getZxy(z, x, y) {
      const bytes = await fixtureTile({ z, x, y });
      return {
        data: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer
      };
    }
  });

  beforeEach(() => {
    posts = [];
    opened = [];
    source = fixtureSource();
  });

  it('posts a tile mesh with every buffer in the transfer list', async () => {
    const handle = make();
    await handle({ type: 'init', url: 'u' });
    await handle({ type: 'tile', ...REF });
    const [m, t] = posts[0];
    expect(m).toMatchObject({ type: 'tile', ...REF });
    const mesh = (m as { mesh: TileMeshData }).mesh;
    expect(mesh.parts.length).toBeGreaterThan(0);
    expect(t).toHaveLength(mesh.parts.length * 2);
  });

  it('posts mesh null for a tile the archive does not have', async () => {
    source = { getZxy: async () => undefined };
    const handle = make();
    await handle({ type: 'init', url: 'u' });
    await handle({ type: 'tile', ...REF });
    expect(posts).toEqual([[{ type: 'tile', ...REF, mesh: null }, []]]);
  });

  it('posts an error with the message when the fetch throws', async () => {
    source = {
      getZxy: async () => {
        throw new Error('boom');
      }
    };
    const handle = make();
    await handle({ type: 'init', url: 'u' });
    await handle({ type: 'tile', ...REF });
    expect(posts[0][0]).toEqual({ type: 'error', ...REF, message: 'boom' });
  });

  it('cancel aborts the fetch and posts nothing for that tile', async () => {
    let signal: AbortSignal | undefined;
    let settle!: (v: { data: ArrayBuffer } | undefined) => void;
    source = {
      getZxy: (_z, _x, _y, s) => {
        signal = s;
        return new Promise((r) => (settle = r));
      }
    };
    const handle = make();
    await handle({ type: 'init', url: 'u' });
    const pending = handle({ type: 'tile', ...REF });
    await handle({ type: 'cancel', ...REF });
    expect(signal?.aborted).toBe(true);
    const bytes = await fixtureTile(REF);
    settle({
      data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
    });
    await pending;
    expect(posts).toEqual([]);
  });

  it('retry opens the archive again with the same url', async () => {
    const handle = make();
    await handle({ type: 'init', url: 'u' });
    await handle({ type: 'retry' });
    expect(opened).toEqual(['u', 'u']);
  });

  it('a tile before init posts an error', async () => {
    const handle = make();
    await handle({ type: 'tile', ...REF });
    expect(posts[0][0]).toEqual({ type: 'error', ...REF, message: 'worker: no archive' });
  });
});

describe('worker core: sim cells and looks', () => {
  const ring = [
    -122.45, 37.75, -122.45, 37.7502, -122.4498, 37.7502, -122.4498, 37.75, -122.45, 37.75
  ];
  const make = (posts: [FromWorker, Transferable[]][]) =>
    createWorkerCore(
      () => ({ getZxy: async () => undefined }),
      (m, t) => void posts.push([m, t])
    );

  it('simCell: meshes and posts the mesh with its buffers transferred', async () => {
    const posts: [FromWorker, Transferable[]][] = [];
    await make(posts)({
      type: 'simCell',
      cell: {
        key: 'k',
        seq: 3,
        positions: Float64Array.from(ring),
        startIndices: Uint32Array.from([0, 5]),
        partTopM: Float32Array.from([9]),
        partSlot: Uint32Array.from([0]),
        partAppearance: Uint8Array.from([0]),
        partTypology: Uint8Array.from([0]),
        partRevision: Uint16Array.from([0])
      }
    });
    const [m, t] = posts[0];
    expect(m.type).toBe('simCell');
    const mesh = (m as Extract<FromWorker, { type: 'simCell' }>).mesh;
    expect(mesh).toMatchObject({ key: 'k', seq: 3, triangles: 10 });
    expect(t).toEqual([mesh.vertices, mesh.indices.buffer]);
  });

  it('looks: meshes and posts every part, buffers transferred', async () => {
    const posts: [FromWorker, Transferable[]][] = [];
    await make(posts)({
      type: 'looks',
      looks: {
        seq: 4,
        positions: Float64Array.from(ring),
        startIndices: Uint32Array.from([0, 5]),
        record: Uint32Array.from([9]),
        kind: Uint8Array.from([2]),
        baseM: Float32Array.from([0]),
        topM: Float32Array.from([0])
      }
    });
    const [m, t] = posts[0];
    expect(m.type).toBe('looks');
    const mesh = (m as Extract<FromWorker, { type: 'looks' }>).mesh;
    expect(mesh.seq).toBe(4);
    expect(mesh.parts).toHaveLength(1);
    expect(t).toEqual([
      mesh.parts[0].vertices,
      mesh.parts[0].indices.buffer,
      mesh.parts[0].records.buffer
    ]);
  });

  it('simCell: a cell that fails to mesh posts an error naming its key and seq', async () => {
    const posts: [FromWorker, Transferable[]][] = [];
    // No partRevision: meshSimCell throws reading it.
    const cell = {
      key: 'k',
      seq: 5,
      positions: Float64Array.from(ring),
      startIndices: Uint32Array.from([0, 5]),
      partTopM: Float32Array.from([9]),
      partSlot: Uint32Array.from([0]),
      partAppearance: Uint8Array.from([0]),
      partTypology: Uint8Array.from([0])
    } as unknown as SimCellInput;
    await make(posts)({ type: 'simCell', cell });
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toMatchObject({ type: 'simCellError', key: 'k', seq: 5 });
    expect(posts[0][1]).toEqual([]);
  });

  it('looks: looks that fail to mesh post an error naming their seq', async () => {
    const posts: [FromWorker, Transferable[]][] = [];
    const looks = { seq: 6, positions: Float64Array.from(ring) } as unknown as LooksInput;
    await make(posts)({ type: 'looks', looks });
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toMatchObject({ type: 'looksError', seq: 6 });
  });
});
