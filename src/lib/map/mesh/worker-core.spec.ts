import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeDecks, type Deck } from '$lib/data/decks-codec';
import { groundAt, type GroundGrid } from '$lib/data/ground-codec';
import { buildDeckMesh } from '../decks/build';
import { farGround, type FarGround } from '../ground/far';
import { hillGrid } from '../test/hill-grid';
import { LOT_LOOK } from '../types';
import { createWorkerCore, type TileSource } from './worker-core';
import {
  SIM_STRIDE,
  STRIDE,
  type FromWorker,
  type LooksInput,
  type SimCellInput,
  type TileMeshData
} from './types';
import { encodeTile, fixtureMeshTile, fixtureTile, lngLatToTile } from './test/fixture-tiles';
import { HOUSE_AT, houseTile } from './test/front-tile';
import { groundBody, groundVertices, noGroundBits } from './test/ground-vertices';
import {
  decodeMeshTile,
  encodeMeshTile,
  meshTileExtent,
  type MeshTile
} from '../../data/mesh-tile';

const REF = lngLatToTile([-122.4179679, 37.7601348], 15);
const REF_13 = lngLatToTile([-122.4179679, 37.7601348], 13);
const REF_14 = lngLatToTile([-122.4179679, 37.7601348], 14);

type Posted = [FromWorker, Transferable[]];

/** A closed square of 10 units from its corner. */
const boxRing = (x: number, y: number): [number, number][] => [
  [x, y],
  [x + 10, y],
  [x + 10, y + 10],
  [x, y + 10],
  [x, y]
];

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
    await handle({ type: 'init', url: 'u', meshUrl: null, groundUrl: null, decksUrl: null });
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
    await handle({ type: 'init', url: 'u', meshUrl: null, groundUrl: null, decksUrl: null });
    await handle({ type: 'tile', ...REF });
    expect(posts).toEqual([[{ type: 'tile', ...REF, mesh: null, source: 'mvt', decodeMs: 0 }, []]]);
  });

  it('posts an error with the message when the fetch throws', async () => {
    source = {
      getZxy: async () => {
        throw new Error('boom');
      }
    };
    const handle = make();
    await handle({ type: 'init', url: 'u', meshUrl: null, groundUrl: null, decksUrl: null });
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
    await handle({ type: 'init', url: 'u', meshUrl: null, groundUrl: null, decksUrl: null });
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
    await handle({ type: 'init', url: 'u', meshUrl: null, groundUrl: null, decksUrl: null });
    await handle({ type: 'retry' });
    expect(opened).toEqual(['u', 'u']);
  });

  it('a tile before init posts an error', async () => {
    const handle = make();
    await handle({ type: 'tile', ...REF });
    expect(posts[0][0]).toEqual({ type: 'error', ...REF, message: 'worker: no archive' });
  });
});

/** A one-part mesh tile at `ref`: one triangle of lot 3512014, its vertices all zero. */
function meshTileAt(ref: { z: number; x: number; y: number }): ArrayBuffer {
  const tile: MeshTile = {
    ...ref,
    extent: meshTileExtent(ref.z),
    parts: [
      {
        vertices: new Uint8Array(36),
        indices: new Uint16Array([0, 1, 2]),
        lots: [
          {
            key: '3512014',
            parcelId: '3512014',
            cx: 100,
            cy: -20,
            heightM: 60,
            hs: 40,
            boxes: [[60, 0]],
            pieces: [{ firstVertex: 0, vertexCount: 3, groundM: 31.5, groundMinM: null }]
          }
        ]
      }
    ]
  };
  const bytes = encodeMeshTile(tile);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe('worker core: the mesh archive', () => {
  let posts: Posted[];
  let opened: string[];
  let asked: Record<'buildings' | 'mesh', string[]>;
  let meshGet: TileSource['getZxy'];
  const buildings: TileSource = {
    async getZxy(z, x, y) {
      asked.buildings.push(`${z}/${x}/${y}`);
      const bytes = await fixtureTile({ z, x, y });
      return {
        data: bytes.buffer.slice(
          bytes.byteOffset,
          bytes.byteOffset + bytes.byteLength
        ) as ArrayBuffer
      };
    }
  };
  const mesh: TileSource = {
    getZxy(z, x, y, signal) {
      asked.mesh.push(`${z}/${x}/${y}`);
      return meshGet(z, x, y, signal);
    }
  };
  const make = () =>
    createWorkerCore(
      (url) => {
        opened.push(url);
        return url === 'mesh-url' ? mesh : buildings;
      },
      (m, t) => void posts.push([m, t])
    );
  const ready = async () => {
    const handle = make();
    await handle({
      type: 'init',
      url: 'buildings-url',
      meshUrl: 'mesh-url',
      groundUrl: null,
      decksUrl: null
    });
    return handle;
  };

  beforeEach(() => {
    posts = [];
    opened = [];
    asked = { buildings: [], mesh: [] };
    meshGet = async (z, x, y) => ({ data: meshTileAt({ z, x, y }) });
  });

  it('reads z15 from the mesh archive', async () => {
    const handle = await ready();
    await handle({ type: 'tile', ...REF });
    expect(posts).toHaveLength(1);
    const [m, t] = posts[0];
    expect(m).toMatchObject({ type: 'tile', ...REF, source: 'mesh' });
    const data = (m as { mesh: TileMeshData }).mesh;
    expect(data).toMatchObject({ ...REF, extent: 8192, triangles: 1 });
    expect(data.parts[0].lots[0]).toEqual({
      key: '3512014',
      parcelId: '3512014',
      cx: 100,
      cy: -20,
      heightM: 60,
      hs: 40,
      boxes: [[60, 0]]
    });
    expect(t).toEqual([data.parts[0].vertices, data.parts[0].indices.buffer]);
    expect(asked).toEqual({ buildings: [], mesh: [`${REF.z}/${REF.x}/${REF.y}`] });
  });

  it('reports the decode time of a mesh tile', async () => {
    const handle = await ready();
    await handle({ type: 'tile', ...REF });
    const m = posts[0][0] as { source: string; decodeMs: number };
    expect(m.source).toBe('mesh');
    expect(Number.isFinite(m.decodeMs) && m.decodeMs >= 0).toBe(true);
  });

  it('reports a decode time of 0 for an empty tile', async () => {
    meshGet = async () => undefined;
    const handle = await ready();
    await handle({ type: 'tile', ...REF });
    expect(posts[0][0]).toMatchObject({ source: 'mesh', mesh: null, decodeMs: 0 });
  });

  it('reads z14 from the mesh archive too', async () => {
    const handle = await ready();
    await handle({ type: 'tile', ...REF_14 });
    expect(posts[0][0]).toMatchObject({ type: 'tile', ...REF_14, source: 'mesh' });
    expect((posts[0][0] as { mesh: TileMeshData }).mesh.extent).toBe(16384);
    expect(asked.buildings).toEqual([]);
  });

  it('falls back to the buildings archive on a bad mesh tile or a failed fetch', async () => {
    const handle = await ready();
    const bad = new Uint8Array(meshTileAt(REF));
    bad[0] = 0;
    const failures: TileSource['getZxy'][] = [
      async () => ({ data: bad.buffer }),
      async () => ({ data: meshTileAt(REF).slice(0, 30) }),
      async () => ({ data: meshTileAt({ ...REF, x: REF.x + 1 }) }),
      async () => {
        throw new Error('network down');
      }
    ];
    for (const failure of failures) {
      meshGet = failure;
      await handle({ type: 'tile', ...REF });
    }
    expect(posts).toHaveLength(failures.length);
    for (const [m] of posts) {
      expect(m).toMatchObject({ type: 'tile', ...REF, source: 'mvt' });
      expect((m as { mesh: TileMeshData }).mesh.parts.length).toBeGreaterThan(0);
    }
    expect(posts.some(([m]) => m.type === 'error')).toBe(false);
    expect(asked.buildings).toHaveLength(failures.length);
  });

  it('falls back to the buildings archive on a version 1 tile', async () => {
    const handle = await ready();
    const old = new Uint8Array(meshTileAt(REF));
    new DataView(old.buffer).setUint16(4, 1, true);
    meshGet = async () => ({ data: old.buffer });
    await handle({ type: 'tile', ...REF });
    expect(posts).toHaveLength(1);
    expect(posts[0][0]).toMatchObject({ type: 'tile', ...REF, source: 'mvt' });
    expect((posts[0][0] as { mesh: TileMeshData }).mesh.parts.length).toBeGreaterThan(0);
    expect(posts.some(([m]) => m.type === 'error')).toBe(false);
    expect(asked.buildings).toEqual([`${REF.z}/${REF.x}/${REF.y}`]);
  });

  it('posts an error only when the buildings archive fails after the mesh archive', async () => {
    meshGet = async () => {
      throw new Error('mesh down');
    };
    const handle = createWorkerCore(
      (url) =>
        url === 'mesh-url'
          ? mesh
          : {
              getZxy: async () => {
                throw new Error('buildings down');
              }
            },
      (m, t) => void posts.push([m, t])
    );
    await handle({
      type: 'init',
      url: 'buildings-url',
      meshUrl: 'mesh-url',
      groundUrl: null,
      decksUrl: null
    });
    await handle({ type: 'tile', ...REF });
    expect(posts).toEqual([[{ type: 'error', ...REF, message: 'buildings down' }, []]]);
  });

  it('takes an absent mesh tile as empty', async () => {
    meshGet = async () => undefined;
    const handle = await ready();
    await handle({ type: 'tile', ...REF });
    expect(posts).toEqual([
      [{ type: 'tile', ...REF, mesh: null, source: 'mesh', decodeMs: 0 }, []]
    ]);
    expect(asked.buildings).toEqual([]);
  });

  it('reads every zoom from the buildings archive without a mesh URL', async () => {
    const handle = make();
    await handle({
      type: 'init',
      url: 'buildings-url',
      meshUrl: null,
      groundUrl: null,
      decksUrl: null
    });
    for (const ref of [REF_13, REF_14, REF]) await handle({ type: 'tile', ...ref });
    expect(opened).toEqual(['buildings-url']);
    expect(asked.mesh).toEqual([]);
    expect(posts.map(([m]) => [m.type, (m as { source?: string }).source])).toEqual([
      ['tile', 'mvt'],
      ['tile', 'mvt'],
      ['tile', 'mvt']
    ]);
  });

  it('reopens both archives on retry', async () => {
    const handle = await ready();
    await handle({ type: 'retry' });
    expect(opened).toEqual(['buildings-url', 'mesh-url', 'buildings-url', 'mesh-url']);
  });

  it('cancel aborts a mesh tile fetch and posts nothing, not even a fallback', async () => {
    let signal: AbortSignal | undefined;
    let settle!: (v: { data: ArrayBuffer } | undefined) => void;
    meshGet = (_z, _x, _y, s) => {
      signal = s;
      return new Promise((r) => (settle = r));
    };
    const handle = await ready();
    const pending = handle({ type: 'tile', ...REF });
    await handle({ type: 'cancel', ...REF });
    expect(signal?.aborted).toBe(true);
    settle({ data: new ArrayBuffer(4) });
    await pending;
    expect(posts).toEqual([]);
    expect(asked.buildings).toEqual([]);
  });
});

describe('worker core: the far tiles', () => {
  const LOT = '3512014';
  let posts: Posted[];
  let farGet: TileSource['getZxy'];
  let buildingsGet: TileSource['getZxy'];
  const fixtureBuildings: TileSource['getZxy'] = async (z, x, y) => ({
    data: (await fixtureTile({ z, x, y })).buffer
  });
  beforeEach(() => {
    posts = [];
    farGet = async (z, x, y) => ({ data: (await fixtureMeshTile({ z, x, y })).buffer });
    buildingsGet = fixtureBuildings;
  });
  afterEach(() => vi.unstubAllGlobals());

  async function ready(groundUrl: string | null = null, meshUrl: string | null = 'mesh-url') {
    const handle = createWorkerCore(
      (url) => ({ getZxy: (...a) => (url === 'mesh-url' ? farGet : buildingsGet)(...a) }),
      (m, t) => void posts.push([m, t])
    );
    await handle({ type: 'init', url: 'buildings-url', meshUrl, groundUrl, decksUrl: null });
    return handle;
  }
  /** The last mesh posted, whole. */
  const meshOf = () => (posts[posts.length - 1][0] as { mesh: TileMeshData }).mesh;
  const keysOf = (mesh: TileMeshData) => mesh.parts.flatMap((p) => p.lots.map((l) => l.key));
  const partOf = (mesh: TileMeshData, key: string) =>
    mesh.parts.find((p) => p.lots.some((l) => l.key === key))!;
  /** What the tile is with no mesh archive. */
  async function buildingsOnly(ref: typeof REF_13): Promise<TileMeshData> {
    const handle = await ready(null, null);
    await handle({ type: 'tile', ...ref });
    const mesh = meshOf();
    posts = [];
    return mesh;
  }
  /** Runs the change on the fixture's far tile at the ref. */
  async function farWith(ref: typeof REF_13, change: (tile: MeshTile) => void) {
    const tile = decodeMeshTile(await fixtureMeshTile(ref));
    change(tile);
    farGet = async () => ({ data: encodeMeshTile(tile).slice().buffer });
  }

  it.each([13, 12])(
    "z%i draws the tower's lot from the far tile and leaves it out of the buildings",
    async (z) => {
      const ref = lngLatToTile([-122.4179679, 37.7601348], z);
      const before = await buildingsOnly(ref);
      const handle = await ready();
      await handle({ type: 'tile', ...ref });
      expect(posts).toHaveLength(1);
      const [m, transfer] = posts[0];
      expect(m).toMatchObject({ type: 'tile', ...ref, source: 'mvt', decodeMs: 0 });
      const mesh = meshOf();
      expect(keysOf(mesh).filter((k) => k === LOT)).toHaveLength(1);
      expect([...keysOf(mesh)].sort()).toEqual([...keysOf(before)].sort());
      expect(partOf(mesh, LOT)).toMatchObject({ extent: 16384 });
      expect(partOf(mesh, LOT).normals).toBeDefined();
      const others = mesh.parts.filter((p) => p !== partOf(mesh, LOT));
      expect(others.map((p) => p.extent)).toEqual(others.map(() => undefined));
      expect(mesh.extent).toBe(before.extent);
      expect(mesh.triangles).toBe(mesh.parts.reduce((n, p) => n + p.indices.length / 3, 0));
      // the lots that stay are meshed as they were, in order
      expect(keysOf({ ...mesh, parts: others })).toEqual(keysOf(before).filter((k) => k !== LOT));
      expect(transfer).toEqual(
        mesh.parts.flatMap((p) => [p.vertices, p.indices.buffer, ...(p.normals ? [p.normals] : [])])
      );
    }
  );

  it('asks both archives at once', async () => {
    const asked: string[] = [];
    let settle!: () => void;
    const held = new Promise<undefined>((r) => (settle = () => r(undefined)));
    farGet = () => (asked.push('far'), held);
    buildingsGet = () => (asked.push('buildings'), held);
    const handle = await ready();
    const pending = handle({ type: 'tile', ...REF_13 });
    expect(asked.sort()).toEqual(['buildings', 'far']);
    settle();
    await pending;
    expect(posts).toEqual([
      [{ type: 'tile', ...REF_13, mesh: null, source: 'mvt', decodeMs: 0 }, []]
    ]);
  });

  it('a failed far tile leaves no lot out', async () => {
    const before = await buildingsOnly(REF_13);
    const good = await fixtureMeshTile(REF_13);
    const failures: TileSource['getZxy'][] = [
      async () => {
        throw new Error('network down');
      },
      async () => ({ data: good.slice(0, 60).buffer }),
      async () => ({ data: (await fixtureMeshTile(REF_14)).buffer }),
      async () => undefined
    ];
    for (const failure of failures) {
      farGet = failure;
      const handle = await ready();
      await handle({ type: 'tile', ...REF_13 });
      expect(posts[posts.length - 1][0]).toMatchObject({ type: 'tile', source: 'mvt' });
      expect(keysOf(meshOf())).toEqual(keysOf(before));
      expect(meshOf().triangles).toBe(before.triangles);
    }
    expect(posts).toHaveLength(failures.length);
  });

  it('a building on no lot stays in the buildings tile, tall or beside the tower', async () => {
    const tile = encodeTile('buildings', 4096, [
      { type: 3, rings: [boxRing(100, 100)], properties: { parcelId: LOT, heightM: 60 } },
      { type: 3, rings: [boxRing(100, 100)], properties: { heightM: 60 } },
      { type: 3, rings: [boxRing(120, 100)], properties: { heightM: 325 } },
      { type: 3, rings: [boxRing(200, 100)], properties: { parcelId: '0001001', heightM: 9 } }
    ]);
    buildingsGet = async () => ({ data: tile.slice().buffer });
    const handle = await ready();
    await handle({ type: 'tile', ...REF_13 });
    const at = `${REF_13.z}/${REF_13.x}/${REF_13.y}`;
    expect(keysOf(meshOf())).toEqual([`~${at}/1`, `~${at}/2`, '0001001', LOT]);
  });

  it('leaves out a lot the far tile names in a row with no pieces', async () => {
    const other = '3512013';
    expect(keysOf(await buildingsOnly(REF_13))).toContain(other);
    const row = { cx: -300, cy: 20, heightM: 10, hs: 1, boxes: [[10, 0] as [number, number]] };
    await farWith(REF_13, (tile) => {
      tile.parts[0].lots.push({ key: other, parcelId: other, ...row, pieces: [] });
    });
    const handle = await ready();
    await handle({ type: 'tile', ...REF_13 });
    const mesh = meshOf();
    expect(keysOf(mesh).filter((k) => k === other)).toHaveLength(1);
    // its row is there, whole, with no vertex of its own
    const part = partOf(mesh, other);
    const index = part.lots.findIndex((l) => l.key === other);
    expect(part.lots[index]).toEqual({ key: other, parcelId: other, ...row });
    expect(groundVertices(part).some((v) => v.lot === index)).toBe(false);
  });

  it('takes a far tile that holds nothing but such rows', async () => {
    await farWith(REF_13, (tile) => {
      const [{ lots }] = tile.parts;
      const vertices = new Uint8Array();
      tile.parts = [{ vertices, indices: new Uint16Array(), lots: [{ ...lots[0], pieces: [] }] }];
    });
    const handle = await ready();
    await handle({ type: 'tile', ...REF_13 });
    expect(keysOf(meshOf()).filter((k) => k === LOT)).toHaveLength(1);
    expect(partOf(meshOf(), LOT).vertices.byteLength).toBe(0);
  });

  it('draws the far tile where the buildings archive has no tile', async () => {
    buildingsGet = async () => undefined;
    const handle = await ready();
    await handle({ type: 'tile', ...REF_13 });
    expect(keysOf(meshOf())).toEqual([LOT]);
    expect(posts[0][0]).toMatchObject({ ...REF_13, source: 'mvt' });
  });

  it('posts an error when the buildings archive fails, and stops the far fetch', async () => {
    buildingsGet = async () => {
      throw new Error('buildings down');
    };
    let farSignal: AbortSignal | undefined;
    farGet = (_z, _x, _y, signal) => {
      farSignal = signal;
      return new Promise(() => {});
    };
    const handle = await ready();
    await handle({ type: 'tile', ...REF_13 });
    expect(posts).toEqual([[{ type: 'error', ...REF_13, message: 'buildings down' }, []]]);
    expect(farSignal?.aborted).toBe(true);
  });

  it('cancel stops both fetches', async () => {
    const signals: AbortSignal[] = [];
    const settle: ((v: undefined) => void)[] = [];
    const held: TileSource['getZxy'] = (_z, _x, _y, signal) => {
      signals.push(signal!);
      return new Promise((r) => settle.push(r));
    };
    [farGet, buildingsGet] = [held, held];
    const handle = await ready();
    const pending = handle({ type: 'tile', ...REF_13 });
    expect(signals.map((s) => s.aborted)).toEqual([false, false]);
    await handle({ type: 'cancel', ...REF_13 });
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    for (const r of settle) r(undefined);
    await pending;
    expect(posts).toEqual([]);
  });

  it.each([REF_13, REF_14, REF])('z$z sends a tower’s normals', async (ref) => {
    buildingsGet = async () => undefined;
    const handle = await ready();
    await handle({ type: 'tile', ...ref });
    const [m, transfer] = posts[0];
    expect(m).toMatchObject({ type: 'tile', source: ref.z < 14 ? 'mvt' : 'mesh' });
    const { parts } = meshOf();
    // a house front has normals too, and at z15 the fixture's tile has one
    const [towers, fronts] = [false, true].map((isFront) =>
      parts.filter((p) => p.normals && Boolean(p.walls) === isFront)
    );
    expect(towers).toHaveLength(1);
    // a far tile holds the tower’s lots alone, and all of this one’s are its
    expect(parts).toHaveLength((ref.z < 14 ? 1 : 2) + fronts.length);
    expect(fronts).toHaveLength(ref.z < 15 ? 0 : 1);
    for (const p of towers) {
      expect(p.normals!.byteLength).toBe((p.vertices.byteLength / STRIDE) * 4);
      expect(transfer).toContain(p.normals);
    }
    expect(transfer).toHaveLength(parts.length * 2 + 1 + 2 * fronts.length);
    expect(new Set(transfer).size).toBe(transfer.length);
  });

  it('sends a house front’s walls, and transfers them', async () => {
    const ref = lngLatToTile(HOUSE_AT, 15);
    buildingsGet = async () => undefined;
    farGet = async () => ({ data: houseTile(ref).buffer });
    const handle = await ready();
    await handle({ type: 'tile', ...ref });
    const [m, transfer] = posts[0];
    expect(m).toMatchObject({ type: 'tile', source: 'mesh' });
    const [front, ...rest] = meshOf().parts.filter((p) => p.walls);
    expect(rest).toEqual([]);
    expect(front.walls!.byteLength).toBe((front.vertices.byteLength / STRIDE) * 16);
    for (const own of [front.vertices, front.normals, front.walls]) expect(transfer).toContain(own);
    expect(new Set(transfer).size).toBe(transfer.length);
  });

  it('stands far parts on the ground', async () => {
    const grid = hillGrid(() => 78, { at: [-122.4179679, 37.7601348], spanM: 600 });
    const body = await groundBody(grid);
    vi.stubGlobal('fetch', async () => new Response(body));
    const [piece] = decodeMeshTile(await fixtureMeshTile(REF_13)).parts[0].lots[0].pieces;
    const handle = await ready('ground-url');
    await handle({ type: 'tile', ...REF_13 });
    expect(posts.map(([m]) => m.type)).toEqual(['ground', 'tile']);
    const vertices = groundVertices(partOf(meshOf(), LOT));
    const [feet, above] = [vertices.filter((v) => v.z === 0), vertices.filter((v) => v.z > 0)];
    expect([feet.length > 0, above.length > 0]).toEqual([true, true]);
    for (const v of above) expect(v.standM).toBeCloseTo(piece.groundM!, 1);
    for (const v of feet) expect(v.standM).toBeCloseTo(piece.groundMinM! - 10, 1);
    for (const v of vertices) expect(v.groundM).toBeCloseTo(78, 1);
  });
});

describe('worker core: the ground', () => {
  const grid = hillGrid(() => 78, { at: [-122.4179679, 37.7601348], spanM: 600 });
  const source: TileSource = {
    getZxy: async (z, x, y) => ({ data: (await fixtureTile({ z, x, y })).slice().buffer })
  };
  let posts: Posted[];
  let asked: string[];
  /** Answers the ground request the core made. */
  let answer: (r: Response | Error) => void;

  beforeEach(() => {
    posts = [];
    asked = [];
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return new Promise<Response>((resolve, reject) => {
        answer = (r) => (r instanceof Error ? reject(r) : resolve(r));
      });
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const make = async (groundUrl: string | null, open: () => TileSource = () => source) => {
    const handle = createWorkerCore(open, (m, t) => void posts.push([m, t]));
    await handle({ type: 'init', url: 'u', meshUrl: null, groundUrl, decksUrl: null });
    return handle;
  };
  const types = () => posts.map(([m]) => m.type);
  const partsOf = (i: number) => (posts[i][0] as { mesh: TileMeshData }).mesh.parts;

  it('meshes no tile before the ground is in, and sends the page one copy', async () => {
    const served = vi.fn(source.getZxy);
    const handle = await make('ground-url', () => ({ getZxy: served }));
    const tiles = [REF, REF_14].map((t) => handle({ type: 'tile', ...t }));
    // the tiles are fetched beside the ground, and held
    expect(served).toHaveBeenCalledTimes(2);
    await Promise.all(served.mock.results.map((r) => r.value));
    expect(posts).toEqual([]);
    answer(new Response(await groundBody(grid)));
    await Promise.all(tiles);
    await handle({ type: 'tile', ...REF_13 });
    expect(types()).toEqual(['ground', 'tile', 'tile', 'tile']);
    expect(asked).toEqual(['ground-url']);
    const [m, transfer] = posts[0] as [{ grid: GroundGrid; far: FarGround }, Transferable[]];
    expect(m.grid).toEqual(grid);
    expect(m.far).toEqual(farGround(grid));
    expect(transfer).toEqual([m.grid.dm.buffer, m.far.metres.buffer]);
    // copies: taking them from the worker leaves the worker's own whole
    structuredClone(m, { transfer });
    await handle({ type: 'tile', ...REF });
    for (const i of [1, 2, 3, 4])
      for (const v of partsOf(i).flatMap(groundVertices))
        expect(v.groundM).toBeCloseTo(groundAt(grid, -122.4179679, 37.7601348), 1);
  });

  it.each([
    ['a missing file', () => new Response('', { status: 404 }), /404/],
    ['bytes that are no grid', () => new Response('not deflated'), /./]
  ])('meshes flat at once, and asks no more, on %s', async (_, reply, message) => {
    const handle = await make('ground-url');
    const pending = handle({ type: 'tile', ...REF });
    answer(reply());
    await pending;
    await handle({ type: 'tile', ...REF_14 });
    expect(types()).toEqual(['groundFailed', 'tile', 'tile']);
    expect((posts[0][0] as { message: string }).message).toMatch(message);
    expect([1, 2].flatMap(partsOf).every(noGroundBits)).toBe(true);
    expect(asked).toHaveLength(1);
  });

  describe('a request that fails', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
    afterEach(() => void vi.useRealTimers());

    /** Fails the request that is out, and lets `waitMs` pass once the core waits. */
    async function failThenWait(reply: Response | Error, waitMs: number): Promise<void> {
      const before = asked.length;
      answer(reply);
      while (vi.getTimerCount() + posts.length === 0) await new Promise((r) => setImmediate(r));
      expect(posts).toEqual([]);
      vi.advanceTimersByTime(waitMs - 1);
      expect(asked).toHaveLength(before);
      await vi.advanceTimersByTimeAsync(1);
      expect(asked).toHaveLength(before + 1);
    }
    const cutShort = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(4));
            c.error(new TypeError('network error'));
          }
        })
      );

    it('is made again after 1 and 3 s, the tiles waiting for it', async () => {
      const handle = await make('ground-url');
      const pending = handle({ type: 'tile', ...REF });
      await failThenWait(new Response('', { status: 503 }), 1000);
      await failThenWait(cutShort(), 3000);
      expect(posts).toEqual([]);
      answer(new Response(await groundBody(grid)));
      await pending;
      expect(types()).toEqual(['ground', 'tile']);
      expect(partsOf(1).every(noGroundBits)).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('is given up after the third, said once', async () => {
      const handle = await make('ground-url');
      const pending = handle({ type: 'tile', ...REF });
      await failThenWait(new Error('network down'), 1000);
      await failThenWait(new Error('network down'), 3000);
      answer(new Error('network down'));
      await pending;
      expect(posts[0][0]).toEqual({ type: 'groundFailed', message: 'network down' });
      expect(types()).toEqual(['groundFailed', 'tile']);
      expect(partsOf(1).every(noGroundBits)).toBe(true);
      expect([asked.length, vi.getTimerCount()]).toEqual([3, 0]);
    });
  });

  it('leaves bytes 8 to 10 zero with no ground url', async () => {
    const handle = await make(null);
    await handle({ type: 'tile', ...REF });
    expect(types()).toEqual(['tile']);
    expect(partsOf(0).length).toBeGreaterThan(0);
    expect(partsOf(0).every(noGroundBits)).toBe(true);
    expect(asked).toEqual([]);
  });

  it('a tile cancelled while the ground is on its way posts nothing', async () => {
    const handle = await make('ground-url');
    const pending = handle({ type: 'tile', ...REF });
    await handle({ type: 'cancel', ...REF });
    answer(new Response(await groundBody(grid)));
    await pending;
    expect(types()).toEqual(['ground']);
  });

  it('a retry reopens the archive and keeps the ground', async () => {
    const handle = await make('ground-url');
    answer(new Response(await groundBody(grid)));
    await handle({ type: 'tile', ...REF });
    await handle({ type: 'retry' });
    await handle({ type: 'tile', ...REF });
    expect(asked).toHaveLength(1);
    expect(types()).toEqual(['ground', 'tile', 'tile']);
    expect(partsOf(2).every(noGroundBits)).toBe(false);
  });

  it('stands a mesh tile too', async () => {
    const handle = createWorkerCore(
      () => ({ getZxy: async () => ({ data: meshTileAt(REF) }) }),
      (m, t) => void posts.push([m, t])
    );
    await handle({
      type: 'init',
      url: 'u',
      meshUrl: 'mesh-url',
      groundUrl: 'ground-url',
      decksUrl: null
    });
    answer(new Response(await groundBody(grid)));
    await handle({ type: 'tile', ...REF });
    expect(posts[1][0]).toMatchObject({ type: 'tile', source: 'mesh' });
    // its three vertices are feet, and it has no lowest ground stored
    expect(
      partsOf(1)
        .flatMap(groundVertices)
        .map((v) => v.standM)
    ).toEqual([68, 68, 68]);
  });

  it('lays a sim cell’s flat footprint on the ground, and meshes a flat map’s cell at once', async () => {
    const handle = await make('ground-url');
    const [lng, lat] = [-122.4179679, 37.7601348];
    const d = 0.0005;
    const cell: SimCellInput = {
      key: 'lifted',
      seq: 1,
      positions: Float64Array.from([
        lng,
        lat,
        lng,
        lat + d,
        lng + d,
        lat + d,
        lng + d,
        lat,
        lng,
        lat
      ]),
      startIndices: Uint32Array.from([0, 5]),
      partTopM: Float32Array.from([1]),
      partSlot: Uint32Array.from([0]),
      partAppearance: Uint8Array.from([0]),
      partTypology: Uint8Array.from([0]),
      partRevision: Uint16Array.from([0]),
      partStand: Float32Array.from([70, NaN])
    };
    const lifted = handle({ type: 'simCell', cell });
    await handle({ type: 'simCell', cell: { ...cell, key: 'flat', partStand: null } });
    expect(posts.map(([m]) => m.type)).toEqual(['simCell']);
    expect(posts[0][0]).toMatchObject({ mesh: { key: 'flat', triangles: 10 } });
    answer(new Response(await groundBody(grid)));
    await lifted;
    const { mesh } = posts[2][0] as Extract<FromWorker, { type: 'simCell' }>;
    expect(mesh.key).toBe('lifted');
    // on the worker's ground, not the stand: a box would be at 70
    const bytes = new DataView(mesh.vertices);
    const bases = new Set<number>();
    for (let at = 16; at < mesh.vertices.byteLength; at += SIM_STRIDE)
      bases.add(bytes.getInt16(at, true));
    expect([...bases]).toEqual([780]);
  });

  it('lays a look’s sand on the ground once it is in, and meshes a flat map’s looks at once', async () => {
    const handle = await make('ground-url');
    const [lng, lat] = [-122.4179679, 37.7601348];
    const d = 0.0005;
    const looks: LooksInput = {
      seq: 1,
      positions: Float64Array.from(
        [
          [0, 0],
          [0, d],
          [d, d],
          [d, 0],
          [0, 0]
        ].flatMap(([x, y]) => [lng + x, lat + y])
      ),
      startIndices: Uint32Array.from([0, 5]),
      record: Uint32Array.from([0]),
      kind: Uint8Array.from([LOT_LOOK.cleared]),
      baseM: new Float32Array(1),
      topM: new Float32Array(1),
      stand: Float32Array.from([70, NaN])
    };
    const lifted = handle({ type: 'looks', looks });
    await handle({ type: 'looks', looks: { ...looks, seq: 2, stand: null } });
    expect(posts.map(([m]) => m.type)).toEqual(['looks']);
    expect(posts[0][0]).toMatchObject({ mesh: { seq: 2 } });
    answer(new Response(await groundBody(grid)));
    await lifted;
    const { mesh } = posts[2][0] as Extract<FromWorker, { type: 'looks' }>;
    expect(mesh.seq).toBe(1);
    // on the worker's ground, not the stand
    const bytes = new DataView(mesh.parts[0].vertices);
    const bases = new Set<number>();
    for (let at = 16; at < bytes.byteLength; at += SIM_STRIDE) bases.add(bytes.getInt16(at, true));
    expect([...bases]).toEqual([780]);
  });
});

describe('worker core: the decks', () => {
  const at: [number, number] = [-122.4179679, 37.7601348];
  const grid = hillGrid((e) => 78 + e / 50, { at, spanM: 600 });
  const deck: Deck = {
    id: 'w1',
    structure: null,
    paint: 'major',
    slab: true,
    rule: 'measured',
    ends: ['solid', 'landed'],
    lng: Float64Array.from([at[0], at[0] + 1e-4]),
    lat: Float64Array.from([at[1], at[1]]),
    topM: Float32Array.from([90, 91]),
    leftM: Float32Array.from([8, 8]),
    rightM: Float32Array.from([8, 8])
  };
  const source: TileSource = {
    getZxy: async (z, x, y) => ({ data: (await fixtureTile({ z, x, y })).slice().buffer })
  };
  let posts: Posted[];
  let asked: string[];
  /** Answers the last request made for each file. */
  const answer = new Map<string, (r: Response | Error) => void>();

  beforeEach(() => {
    posts = [];
    asked = [];
    answer.clear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', (url: string) => {
      asked.push(url);
      return new Promise<Response>((resolve, reject) => {
        answer.set(url, (r) => (r instanceof Error ? reject(r) : resolve(r)));
      });
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const make = async (decksUrl: string | null, groundUrl: string | null = 'ground-url') => {
    const handle = createWorkerCore(
      () => source,
      (m, t) => void posts.push([m, t])
    );
    await handle({ type: 'init', url: 'u', meshUrl: null, groundUrl, decksUrl });
    return handle;
  };
  const types = () => posts.map(([m]) => m.type);
  const deflated = async (bytes: Uint8Array) =>
    new Response(
      new Blob([bytes.slice()]).stream().pipeThrough(new CompressionStream('deflate-raw'))
    ).arrayBuffer();
  const giveGround = async () => answer.get('ground-url')!(new Response(await groundBody(grid)));
  const giveDecks = async () =>
    answer.get('decks-url')!(new Response(await deflated(encodeDecks([deck]))));
  /** Lets the core do all it can before a request or a timer. */
  const settle = async () => {
    for (let turn = 0; turn < 50; turn++) await new Promise((r) => setImmediate(r));
  };
  const posted = async (count: number) => {
    while (posts.length < count) await new Promise((r) => setImmediate(r));
  };
  /** Fails the decks' request that is out, and lets `waitMs` pass once the core waits. */
  async function failThenWait(reply: Response | Error, waitMs: number): Promise<void> {
    const before = asked.length;
    answer.get('decks-url')!(reply);
    while (vi.getTimerCount() === 0) await new Promise((r) => setImmediate(r));
    vi.advanceTimersByTime(waitMs - 1);
    expect(asked).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(before + 1);
  }

  it('posts the decks once the ground is in, as one mesh', async () => {
    await make('decks-url');
    // both asked for at once
    expect(asked).toEqual(['ground-url', 'decks-url']);
    await giveDecks();
    await settle();
    expect(posts).toEqual([]);
    await giveGround();
    await posted(2);
    expect(types()).toEqual(['ground', 'decks']);
    const [m, transfer] = posts[1] as [Extract<FromWorker, { type: 'decks' }>, Transferable[]];
    expect(m.mesh).toEqual(buildDeckMesh([deck], grid));
    expect(m.mesh.bodyRanges).toHaveLength(1);
    expect(transfer).toEqual([m.mesh.vertices, m.mesh.body.buffer, m.mesh.paint.buffer]);
  });

  it('asks again after 1 and 3 s when the request fails, then posts decksFailed once', async () => {
    await make('decks-url');
    await giveGround();
    await posted(1);
    await failThenWait(new Response('', { status: 503 }), 1000);
    await failThenWait(new Error('network down'), 3000);
    expect(types()).toEqual(['ground']);
    answer.get('decks-url')!(new Response('', { status: 503 }));
    await posted(2);
    await settle();
    expect(posts[1][0]).toEqual({ type: 'decksFailed', message: 'decks: HTTP 503' });
    expect(types()).toEqual(['ground', 'decksFailed']);
    expect(asked.filter((url) => url === 'decks-url')).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('draws the decks when a request made again is answered', async () => {
    await make('decks-url');
    await giveGround();
    await failThenWait(new Response('', { status: 503 }), 1000);
    await giveDecks();
    await posted(2);
    expect(types()).toEqual(['ground', 'decks']);
  });

  it('does not ask again for a 404 or a file that does not decode', async () => {
    const replies: [Response, RegExp][] = [
      [new Response('', { status: 404 }), /^decks: HTTP 404$/],
      [new Response('not deflated'), /./],
      [new Response(await deflated(new TextEncoder().encode('not a deck file'))), /not a deck file/]
    ];
    for (const [reply, message] of replies) {
      posts = [];
      asked = [];
      await make('decks-url');
      answer.get('decks-url')!(reply);
      await settle();
      // said once the ground is in, as the decks are
      expect(posts).toEqual([]);
      await giveGround();
      await posted(2);
      await settle();
      expect(types()).toEqual(['ground', 'decksFailed']);
      expect((posts[1][0] as { message: string }).message).toMatch(message);
      expect([asked.length, vi.getTimerCount()]).toEqual([2, 0]);
    }
  });

  it('posts neither when the ground failed, and nothing at all with no decksUrl', async () => {
    for (const give of [
      giveDecks,
      async () => answer.get('decks-url')!(new Response('', { status: 404 }))
    ]) {
      posts = [];
      await make('decks-url');
      answer.get('ground-url')!(new Response('', { status: 404 }));
      await give();
      await posted(1);
      await settle();
      expect(types()).toEqual(['groundFailed']);
    }
    posts = [];
    asked = [];
    await make('decks-url', null);
    await settle();
    // no ground to stand on: not even asked for
    expect([posts, asked]).toEqual([[], []]);
    await make(null);
    await giveGround();
    await posted(1);
    await settle();
    expect(types()).toEqual(['ground']);
    expect(asked).toEqual(['ground-url']);
  });

  it('answers a tile while the decks are still loading', async () => {
    const handle = await make('decks-url');
    await giveGround();
    await handle({ type: 'tile', ...REF });
    expect(types()).toEqual(['ground', 'tile']);
    await giveDecks();
    await posted(3);
    expect(types()).toEqual(['ground', 'tile', 'decks']);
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
        partRevision: Uint16Array.from([0]),
        partStand: null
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
        topM: Float32Array.from([0]),
        stand: null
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
