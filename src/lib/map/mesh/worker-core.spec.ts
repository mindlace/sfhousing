import { beforeEach, describe, expect, it } from 'vitest';
import { createWorkerCore, type TileSource } from './worker-core';
import type { FromWorker, TileMeshData } from './types';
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
