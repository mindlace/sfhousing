import { describe, expect, it } from 'vitest';
import { FRONT_FOOT_DM, FRONT_KIND, WALL_BYTES, writeWall, type FrontFace } from './front-faces';
import {
  MAX_PART_VERTICES,
  MESH_FAR_MIN_Z,
  MESH_TILE_MIN_Z,
  MESH_TILE_VERSION,
  MESH_VERTEX_BYTES,
  MeshTileError,
  decodeMeshTile,
  encodeMeshTile,
  gridStepsPerUnit,
  gridTileOf,
  int16Coordinate,
  lngLatToGrid,
  meshTileExtent,
  meshTileSections,
  type MeshTile,
  type MeshTileLot,
  type MeshTilePart
} from './mesh-tile';

interface VertexSpec {
  x: number;
  y: number;
  zDm: number;
  lot: number;
  gradient: number;
}

/** GPU vertices: int16 x, y; uint16 z; uint16 lot; bytes 8 to 10 zero; uint8 gradient. */
function vertices(specs: VertexSpec[]): Uint8Array {
  const bytes = new Uint8Array(specs.length * MESH_VERTEX_BYTES);
  const view = new DataView(bytes.buffer);
  specs.forEach((s, i) => {
    const at = i * MESH_VERTEX_BYTES;
    view.setInt16(at, s.x, true);
    view.setInt16(at + 2, s.y, true);
    // a front's heights are signed: setUint16 stores the same two bytes for a negative one
    view.setUint16(at + 4, s.zDm, true);
    view.setUint16(at + 6, s.lot, true);
    view.setUint8(at + 11, s.gradient);
  });
  return bytes;
}

/** `count` vertices of `lot`, each a little apart from the one before. */
function run(count: number, lot: number, seed: number): VertexSpec[] {
  return Array.from({ length: count }, (_, i) => ({
    x: (seed * 97 + i * 31) % 8000,
    y: (seed * 53 + i * 17) % 8000,
    zDm: (seed * 11 + i * 7) % 900,
    lot,
    gradient: (seed + i * 40) & 255
  }));
}

function lot(
  key: string,
  parcelId: string | null,
  pieces: [firstVertex: number, vertexCount: number][]
): MeshTileLot {
  return {
    key,
    parcelId,
    cx: 12.25,
    cy: -3.5,
    heightM: 14.5,
    hs: parcelId === null ? null : 3,
    boxes: [
      [14.5, 0],
      [6, 2.5]
    ],
    pieces: pieces.map(([firstVertex, vertexCount], i) => ({
      firstVertex,
      vertexCount,
      groundM: i === 0 ? 12.5 : null,
      groundMinM: null
    }))
  };
}

/**
 * Two parts: the first a lot of two pieces (vertices 0..2 and 3..5) and a lot on no parcel
 * (6..8), the second one lot of three vertices.
 */
function sampleTile(opts: { negativeX?: number; overX?: number } = {}): MeshTile {
  const first = [...run(3, 0, 1), ...run(3, 0, 2), ...run(3, 1, 3)];
  first[0].x = opts.negativeX ?? 100;
  first[3].x = opts.overX ?? 200;
  return {
    z: 15,
    x: 5242,
    y: 12663,
    extent: 8192,
    parts: [
      {
        vertices: vertices(first),
        indices: new Uint16Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
        lots: [
          lot('3512/001', '3512001', [
            [0, 3],
            [3, 3]
          ]),
          lot('~15/5242/12663/0', null, [[6, 3]])
        ]
      },
      {
        vertices: vertices(run(3, 0, 9)),
        indices: new Uint16Array([0, 2, 1]),
        lots: [lot('0001/002', '0001002', [[0, 3]])]
      }
    ]
  };
}

/** A normal for each of `count` vertices, from -127 to 127, the fourth byte of each 0. */
const normalsOf = (count: number): Int8Array =>
  Int8Array.from({ length: 4 * count }, (_, i) => (i % 4 === 3 ? 0 : ((i * 37) % 255) - 127));

/** `sampleTile` with its first part a tower's, on normals of its own. */
const towerTile = (): MeshTile => withPart0(sampleTile(), (p) => ({ ...p, normals: normalsOf(9) }));

function tileWithVertices(count: number): MeshTile {
  const indices =
    count > MAX_PART_VERTICES ? new Uint32Array([0, 1, count - 1]) : new Uint16Array([0, 1, 2]);
  const bytes = new Uint8Array(count * MESH_VERTEX_BYTES);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < count; i++) view.setInt16(i * MESH_VERTEX_BYTES, i & 0x7fff, true);
  return {
    z: 14,
    x: 1,
    y: 2,
    extent: 16384,
    parts: [{ vertices: bytes, indices, lots: [lot('a', 'a', [[0, count]])] }]
  };
}

/** One lot whose vertex i sits at x = i × step. */
function stepTile(count: number, step: number): MeshTile {
  const specs = Array.from({ length: count }, (_, i) => ({
    x: i * step,
    y: 0,
    zDm: 0,
    lot: 0,
    gradient: 0
  }));
  return {
    z: 15,
    x: 1,
    y: 1,
    extent: 8192,
    parts: [
      {
        vertices: vertices(specs),
        indices: new Uint16Array([0, 1, 2]),
        lots: [lot('a', 'a', [[0, count]])]
      }
    ]
  };
}

const zigzag = (n: number): number => (n >= 0 ? 2 * n : -2 * n - 1);

/** Each value as an unsigned LEB128 varint. */
function varints(values: number[]): number[] {
  const out: number[] = [];
  for (let v of values) {
    while (v >= 0x80) {
      out.push((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    out.push(v);
  }
  return out;
}

type RawSection = 'lots' | 'x' | 'y' | 'z' | 'gradient' | 'normals' | 'indices';

/**
 * A one-part version 5 tile of three vertices, written by hand: by default one lot of one piece
 * at x 0, 1, 2 and one triangle 0, 1, 2. Any section may be replaced, or have one byte added.
 */
function rawTile(
  opts: {
    x?: number[];
    indices?: number[];
    pieces?: unknown[][];
    table?: string;
    lotCount?: number;
    /** The ninth field, the part's kind: 1 with normals. */
    flag?: number;
    trailingByteIn?: RawSection;
  } = {}
): Uint8Array {
  const pieces = opts.pieces ?? [[0, 3, null, null]];
  const table = opts.table ?? JSON.stringify([['a', 'a', 1, 2, 10, null, [[10, 0]], pieces]]);
  const sections: Record<RawSection, number[]> = {
    lots: Array.from(new TextEncoder().encode(table)),
    x: opts.x ?? varints([0, zigzag(1), zigzag(1)]),
    y: varints([0, 0, 0]),
    z: varints([0, 0, 0]),
    gradient: [255, 255, 255],
    // all x, then all y, then all z
    normals: opts.flag ? [127, 1, 2, 0, 3, 4, 0x81, 5, 6] : [],
    indices: opts.indices ?? varints([0, zigzag(1), zigzag(1)])
  };
  if (opts.trailingByteIn) sections[opts.trailingByteIn].push(0);
  const order: RawSection[] = ['lots', 'x', 'y', 'z', 'gradient', 'normals', 'indices'];
  const body = order.flatMap((s) => sections[s]);
  const out = new Uint8Array(20 + 36 + body.length);
  const view = new DataView(out.buffer);
  out.set([0x53, 0x46, 0x4d, 0x54], 0);
  view.setUint16(4, 5, true);
  view.setUint8(6, 15);
  view.setUint8(7, 1);
  view.setUint32(8, 1, true);
  view.setUint32(12, 1, true);
  view.setUint32(16, 8192, true);
  // every replaced index section here holds three varints
  [
    opts.lotCount ?? 1,
    3,
    3,
    sections.lots.length,
    sections.x.length,
    sections.y.length,
    sections.z.length,
    sections.indices.length,
    opts.flag ?? 0
  ].forEach((v, i) => view.setUint32(20 + 4 * i, v, true));
  out.set(body, 56);
  return out;
}

function withVersion(bytes: Uint8Array, version: number): Uint8Array {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint16(4, version, true);
  return copy;
}

function withPart0(tile: MeshTile, change: (p: MeshTilePart) => MeshTilePart): MeshTile {
  return { ...tile, parts: [change(tile.parts[0]), ...tile.parts.slice(1)] };
}

function withVertexByte(tile: MeshTile, vertex: number, byte: number, value: number): MeshTile {
  return withPart0(tile, (p) => {
    const bytes = p.vertices.slice();
    bytes[vertex * MESH_VERTEX_BYTES + byte] = value;
    return { ...p, vertices: bytes };
  });
}

function withVertexLot(tile: MeshTile, vertex: number, lotIndex: number): MeshTile {
  return withPart0(tile, (p) => {
    const bytes = p.vertices.slice();
    new DataView(bytes.buffer).setUint16(vertex * MESH_VERTEX_BYTES + 6, lotIndex, true);
    return { ...p, vertices: bytes };
  });
}

function withPieceStart(tile: MeshTile, firstVertex: number): MeshTile {
  return withPart0(tile, (p) => ({
    ...p,
    lots: p.lots.map((l, i) =>
      i === 0 ? { ...l, pieces: [{ ...l.pieces[0], firstVertex }, ...l.pieces.slice(1)] } : l
    )
  }));
}

function lotOfEachVertex(part: MeshTilePart): number[] {
  const view = new DataView(part.vertices.buffer, part.vertices.byteOffset);
  return Array.from({ length: part.vertices.length / MESH_VERTEX_BYTES }, (_, v) =>
    view.getUint16(v * MESH_VERTEX_BYTES + 6, true)
  );
}

function lotOfEachVertexByPieces(part: MeshTilePart): number[] {
  const out: number[] = [];
  part.lots.forEach((l, i) => {
    for (const p of l.pieces) for (let v = 0; v < p.vertexCount; v++) out[p.firstVertex + v] = i;
  });
  return out;
}

describe('mesh tile codec', () => {
  it('is version 5 with a 12-byte decoded vertex', () => {
    expect([MESH_TILE_VERSION, MESH_VERTEX_BYTES, MAX_PART_VERTICES]).toEqual([5, 12, 65_536]);
  });

  it('round-trips two parts with a two-piece lot, a lot on no parcel and coordinates past the edge', () => {
    const t = sampleTile({ negativeX: -120, overX: 8300 });
    expect(decodeMeshTile(encodeMeshTile(t))).toEqual(t);
  });

  it('round-trips the ends of each range', () => {
    const t = withPart0(sampleTile(), () => {
      const specs: VertexSpec[] = [
        { x: -32768, y: 32767, zDm: 65535, lot: 0, gradient: 0 },
        { x: 32767, y: -32768, zDm: 0, lot: 0, gradient: 255 },
        { x: -32768, y: 32767, zDm: 65535, lot: 0, gradient: 7 }
      ];
      return {
        vertices: vertices(specs),
        indices: new Uint16Array([2, 0, 1]),
        lots: [lot('a', 'a', [[0, 3]])]
      };
    });
    expect(decodeMeshTile(encodeMeshTile(t))).toEqual(t);
  });

  it("writes each vertex's lot from the pieces", () => {
    const t = decodeMeshTile(encodeMeshTile(sampleTile()));
    expect(lotOfEachVertex(t.parts[0])).toEqual(lotOfEachVertexByPieces(sampleTile().parts[0]));
    expect(lotOfEachVertex(t.parts[0])).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1]);
  });

  it('decodes into buffers of their own', () => {
    const t = decodeMeshTile(encodeMeshTile(sampleTile()));
    for (const p of t.parts) {
      expect(p.vertices.byteOffset).toBe(0);
      expect(p.vertices.buffer.byteLength).toBe(p.vertices.byteLength);
      expect(p.indices.byteOffset).toBe(0);
      expect(p.indices.buffer.byteLength).toBe(p.indices.byteLength);
    }
  });

  it('decodes 16-bit indices up to 65,536 vertices and 32-bit from 65,537', () => {
    expect(
      decodeMeshTile(encodeMeshTile(tileWithVertices(65_536))).parts[0].indices
    ).toBeInstanceOf(Uint16Array);
    const wide = decodeMeshTile(encodeMeshTile(tileWithVertices(65_537))).parts[0].indices;
    expect(wide).toBeInstanceOf(Uint32Array);
    expect(Array.from(wide)).toEqual([0, 1, 65_536]);
  });

  it('codes a step of 63 in one byte and 64 in two', () => {
    expect(meshTileSections(encodeMeshTile(stepTile(500, 63))).x[0].length).toBe(500);
    expect(meshTileSections(encodeMeshTile(stepTile(500, 64))).x[0].length).toBe(1 + 499 * 2);
  });

  it("gives each part's raw sections, the gradient a byte a vertex", () => {
    const s = meshTileSections(encodeMeshTile(sampleTile()));
    expect(Object.keys(s).sort()).toEqual([
      'along',
      'faces',
      'gradient',
      'indices',
      'lots',
      'normals',
      'x',
      'y',
      'z'
    ]);
    for (const none of [s.normals, s.faces, s.along]) {
      expect(none.map((n) => n.length)).toEqual([0, 0]);
    }
    expect(s.gradient.map((g) => g.length)).toEqual([9, 3]);
    expect(s.indices[1]).toEqual(new Uint8Array(varints([0, zigzag(2), zigzag(-1)])));
    expect(JSON.parse(new TextDecoder().decode(s.lots[1]))[0][0]).toBe('0001/002');
  });

  it('is byte-deterministic', () => {
    expect(encodeMeshTile(sampleTile())).toEqual(encodeMeshTile(sampleTile()));
  });

  it('rounds a lot centre to 2 decimals', () => {
    const t = sampleTile();
    t.parts[0].lots[0].cx = 12.3456;
    t.parts[0].lots[0].cy = -3.5049;
    const lots = decodeMeshTile(encodeMeshTile(t)).parts[0].lots;
    expect([lots[0].cx, lots[0].cy]).toEqual([12.35, -3.5]);
  });

  it('refuses a vertex coordinate outside int16 and names the lot', () => {
    expect(int16Coordinate('3512/001', -32768.4)).toBe(-32768);
    expect(() => int16Coordinate('3512/001', 40_000)).toThrow(MeshTileError);
    expect(() => int16Coordinate('3512/001', 40_000)).toThrow(/^mesh tile: .*3512\/001/);
    expect(() => int16Coordinate('x', Number.NaN)).toThrow(/^mesh tile: /);
  });

  it('decodes the hand-written tile', () => {
    const t = decodeMeshTile(rawTile());
    expect(Array.from(t.parts[0].indices)).toEqual([0, 1, 2]);
    expect(lotOfEachVertex(t.parts[0])).toEqual([0, 0, 0]);
    expect(t.parts[0].lots[0].key).toBe('a');
  });

  it('names what is wrong in a tile', () => {
    expect(() => decodeMeshTile(new Uint8Array(8))).toThrow(/^mesh tile: /);
    expect(() => decodeMeshTile(withVersion(encodeMeshTile(sampleTile()), 1))).toThrow(
      /unsupported version 1/
    );
    expect(() => decodeMeshTile(encodeMeshTile(sampleTile()).slice(0, 40))).toThrow(/truncated/);
    expect(() => decodeMeshTile(encodeMeshTile(sampleTile()).slice(0, 90))).toThrow(/truncated/);
    expect(() => decodeMeshTile(rawTile({ trailingByteIn: 'x' }))).toThrow(/section x of part 0/);
    expect(() => decodeMeshTile(rawTile({ trailingByteIn: 'indices' }))).toThrow(
      /section indices of part 0/
    );
    expect(() => decodeMeshTile(rawTile({ x: varints([0, 0]) }))).toThrow(
      /section x of part 0 .*truncated/
    );
    expect(() => decodeMeshTile(rawTile({ indices: varints([0, 0, zigzag(9)]) }))).toThrow(
      /index 9 .*past/
    );
    expect(() => decodeMeshTile(rawTile({ indices: varints([0, zigzag(-1), 0]) }))).toThrow(
      /index -1/
    );
    expect(() => decodeMeshTile(rawTile({ x: [0x80, 0x80, 0x80, 0x80, 0x80, 0x01] }))).toThrow(
      /bad varint/
    );
    expect(() => decodeMeshTile(rawTile({ x: varints([zigzag(40_000)]) }))).toThrow(
      /outside int16/
    );
    expect(() => decodeMeshTile(rawTile({ pieces: [[1, 3, null, null]] }))).toThrow(/pieces/);
    expect(() => decodeMeshTile(rawTile({ pieces: [[0, 2, null, null]] }))).toThrow(/pieces/);
  });

  it('refuses a z outside uint16, bytes after the last part and counts past their sections', () => {
    const tile = encodeMeshTile(stepTile(3, 1));
    const s = meshTileSections(tile);
    /** The one-part tile with its z section replaced. */
    const withZ = (z: number[]) => {
      const out = new Uint8Array([
        ...tile.subarray(0, 56),
        ...s.lots[0],
        ...s.x[0],
        ...s.y[0],
        ...z,
        ...s.gradient[0],
        ...s.indices[0]
      ]);
      new DataView(out.buffer).setUint32(20 + 24, z.length, true);
      return out;
    };
    expect(decodeMeshTile(withZ(Array.from(s.z[0])))).toEqual(decodeMeshTile(tile));
    expect(() => decodeMeshTile(withZ(varints([zigzag(-1), 0, 0])))).toThrow(/outside uint16/);
    expect(() => decodeMeshTile(withZ(varints([zigzag(65_536), 0, 0])))).toThrow(/outside uint16/);
    expect(() => decodeMeshTile(new Uint8Array([...tile, 0]))).toThrow(/after the last part/);
    const hugeIndexCount = tile.slice();
    new DataView(hugeIndexCount.buffer).setUint32(20 + 8, 0xffffffff, true);
    expect(() => decodeMeshTile(hugeIndexCount)).toThrow(/^mesh tile: .*truncated/);
  });

  it('turns every corrupt lot table into a mesh tile error', () => {
    expect(() => decodeMeshTile(rawTile({ table: 'x' }))).toThrow(/^mesh tile: .*lot table/);
    expect(() => decodeMeshTile(rawTile({ table: '{"a":1}' }))).toThrow(/^mesh tile: .*lot table/);
    expect(() => decodeMeshTile(rawTile({ table: '[[1,2]]' }))).toThrow(/^mesh tile: .*lot table/);
  });

  it("refuses a lot table whose length is not the header's lot count", () => {
    const table = JSON.stringify([
      ['a', 'a', 1, 2, 10, null, [], [[0, 3, null, null]]],
      ['b', 'b', 1, 2, 10, null, [], []]
    ]);
    expect(() => decodeMeshTile(rawTile({ table, lotCount: 1 }))).toThrow(/^mesh tile: .*2 lots/);
  });
});

describe("a tower's parts", () => {
  it('round-trips an ordinary part with no normals on it', () => {
    const decoded = decodeMeshTile(encodeMeshTile(sampleTile()));
    expect(decoded).toEqual(sampleTile());
    for (const part of decoded.parts)
      expect(Object.keys(part).sort()).toEqual(['indices', 'lots', 'vertices']);
  });

  it.each([12, 13, 14, 15])('round-trips a part with its normals at z%d', (z) => {
    const tile = { ...towerTile(), z };
    const decoded = decodeMeshTile(encodeMeshTile(tile));
    expect(decoded).toEqual(tile);
    expect(decoded.parts.map((p) => p.normals !== undefined)).toEqual([true, false]);
  });

  it('round-trips a part with normals and no vertex', () => {
    const tile = withPart0(sampleTile(), (p) => ({
      vertices: new Uint8Array(),
      indices: new Uint16Array(),
      lots: [{ ...p.lots[0], pieces: [] }],
      normals: new Int8Array()
    }));
    expect(decodeMeshTile(encodeMeshTile(tile))).toEqual(tile);
  });

  it('round-trips every signed byte in normals that are a view into a larger buffer', () => {
    const count = 256;
    const all = Int8Array.from({ length: 4 * count + 5 }, (_, i) =>
      i >= 5 && (i - 5) % 4 !== 3 ? (i - 5) >> 2 : 0
    );
    const t = tileWithVertices(count);
    t.parts[0] = { ...t.parts[0], normals: all.subarray(5) };
    const { normals } = decodeMeshTile(encodeMeshTile(t)).parts[0];
    expect(Array.from(normals!)).toEqual(Array.from(all.subarray(5)));
    expect(new Set(normals).size).toBe(256);
    expect([normals!.byteOffset, normals!.buffer.byteLength]).toEqual([0, 4 * count]);
  });

  it('says so in the ninth field and holds all x, all y, all z before the indices', () => {
    const { parts } = decodeMeshTile(rawTile({ flag: 1 }));
    expect(Array.from(parts[0].normals!)).toEqual([127, 0, -127, 0, 1, 3, 5, 0, 2, 4, 6, 0]);
    expect(encodeMeshTile(decodeMeshTile(rawTile({ flag: 1 })))).toEqual(rawTile({ flag: 1 }));
    expect(meshTileSections(rawTile({ flag: 1 })).normals[0]).toHaveLength(9);
  });

  it('refuses version 3 and a kind it does not know', () => {
    const bytes = encodeMeshTile(towerTile());
    expect(() => decodeMeshTile(withVersion(bytes, 3))).toThrow(MeshTileError);
    expect(() => decodeMeshTile(withVersion(bytes, 3))).toThrow(/unsupported version 3/);
    expect(() => decodeMeshTile(rawTile({ flag: 3 }))).toThrow(/^mesh tile: part 0 .*kind 3/);
  });

  it('refuses normals of a wrong length and a fourth byte that is not zero', () => {
    const encoded = (normals: Int8Array) => () =>
      encodeMeshTile(withPart0(towerTile(), (p) => ({ ...p, normals })));
    for (const count of [8, 10]) expect(encoded(normalsOf(count))).toThrow(/^mesh tile: .*normals/);
    const spare = normalsOf(9);
    spare[7] = 1;
    expect(encoded(spare)).toThrow(/^mesh tile: vertex 1 of part 0 .*fourth/);
  });

  it('keeps bytes 8 to 10 of a vertex zero beside normals', () => {
    expect(() => encodeMeshTile(withVertexByte(towerTile(), 0, 9, 1))).toThrow(/reserved/);
  });

  it('is cut short anywhere without reading past the end', () => {
    const bytes = encodeMeshTile(towerTile());
    for (let length = 0; length < bytes.length; length++) {
      expect(() => decodeMeshTile(bytes.slice(0, length))).toThrow(MeshTileError);
      // a view whose buffer goes on: the bytes past its end are not the tile's
      expect(() => decodeMeshTile(bytes.subarray(0, length))).toThrow(MeshTileError);
    }
  });
});

/** A quad of a front: its corners' places and heights, its normal, and what its face holds. */
interface QuadSpec {
  x: number;
  zDm: [number, number, number, number];
  normal: [number, number, number];
  along: [number, number, number, number];
  face: Partial<FrontFace>;
}

const WALL_FACE: FrontFace = {
  kind: FRONT_KIND.wall,
  lengthCm: 762,
  topCm: 1040,
  zeroCm: -210,
  columns: 2,
  floorCm: 306,
  windowCm: 120,
  tone: 0,
  flags: 0,
  rakeLeftCm: 0,
  rakeRightCm: 0
};

/** A front part of one lot: four vertices and two triangles a quad, no vertex shared. */
function frontPart(quads: QuadSpec[]): MeshTilePart {
  const count = quads.length * 4;
  const specs: VertexSpec[] = [];
  const normals = new Int8Array(count * 4);
  const walls = new Uint8Array(count * WALL_BYTES);
  const wallView = new DataView(walls.buffer);
  const indices: number[] = [];
  quads.forEach((q, i) => {
    for (let c = 0; c < 4; c++) {
      const v = specs.length;
      specs.push({ x: q.x + c, y: 40 + c, zDm: q.zDm[c], lot: 0, gradient: c < 2 ? 0 : 255 });
      normals.set(q.normal, v * 4);
      writeWall(wallView, v * WALL_BYTES, q.along[c], { ...WALL_FACE, ...q.face });
    }
    indices.push(...[0, 1, 2, 0, 2, 3].map((c) => 4 * i + c));
  });
  return {
    vertices: vertices(specs),
    indices: count > MAX_PART_VERTICES ? new Uint32Array(indices) : new Uint16Array(indices),
    lots: [lot('3512/001', '3512001', [[0, count]])],
    normals,
    walls
  };
}

/** A wall standing below the base, a bay beside it and its gable. */
const FRONT_QUADS: QuadSpec[] = [
  {
    x: 100,
    zDm: [FRONT_FOOT_DM, FRONT_FOOT_DM, 34, 34],
    normal: [0, 127, 0],
    along: [0, 762, 762, 0],
    face: {}
  },
  {
    x: 130,
    zDm: [-21, 0, 34, 34],
    normal: [90, 90, 0],
    along: [0, 140, 140, 0],
    face: { kind: FRONT_KIND.bay, lengthCm: 140, columns: 1, tone: 6 }
  },
  {
    x: 160,
    zDm: [34, 34, 60, 34],
    normal: [0, 127, 0],
    along: [0, 762, 381, 65_535],
    face: { kind: FRONT_KIND.gable, tone: -12, flags: 5, rakeLeftCm: 260, rakeRightCm: 250 }
  }
];

const tileOf = (parts: MeshTilePart[], z = 15): MeshTile => ({ ...sampleTile(), z, parts });
const frontTile = (): MeshTile => tileOf([frontPart(FRONT_QUADS)]);

/** The front's one part header is 48 bytes from byte 20: twelve uint32. */
const withFrontField = (bytes: Uint8Array, field: number, value: number): Uint8Array => {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint32(20 + 4 * field, value, true);
  return copy;
};

describe("a front's parts", () => {
  it('round-trips a front part', () => {
    const tile = frontTile();
    const decoded = decodeMeshTile(encodeMeshTile(tile));
    expect(decoded).toEqual(tile);
    const { walls, normals } = decoded.parts[0];
    for (const own of [walls!, normals!]) {
      expect([own.byteOffset, own.buffer.byteLength]).toEqual([0, own.byteLength]);
    }
  });

  it('round-trips every byte a wall can hold, from a view into a larger buffer', () => {
    // one vertex run of three a face, every constant byte through its whole range
    const faces = 256;
    const count = faces * 3;
    const larger = new Uint8Array(count * WALL_BYTES + 7);
    for (let v = 0; v < count; v++) {
      const at = 7 + v * WALL_BYTES;
      larger[at] = (v * 91) & 255;
      larger[at + 1] = (v * 37) & 255;
      for (let b = 2; b < WALL_BYTES; b++) larger[at + b] = (Math.floor(v / 3) * 53 + b * 19) & 255;
    }
    const part: MeshTilePart = {
      vertices: new Uint8Array(count * MESH_VERTEX_BYTES),
      indices: Uint16Array.from({ length: count }, (_, i) => i),
      lots: [lot('a', 'a', [[0, count]])],
      normals: new Int8Array(count * 4),
      walls: larger.subarray(7)
    };
    const decoded = decodeMeshTile(encodeMeshTile(tileOf([part]))).parts[0];
    expect(Array.from(decoded.walls!)).toEqual(Array.from(larger.subarray(7)));
  });

  it('keeps heights below the base and the foot mark', () => {
    const part = decodeMeshTile(encodeMeshTile(frontTile())).parts[0];
    const view = new DataView(part.vertices.buffer);
    const heights = Array.from({ length: 12 }, (_, v) =>
      view.getInt16(v * MESH_VERTEX_BYTES + 4, true)
    );
    expect(heights.slice(0, 8)).toEqual([-32768, -32768, 34, 34, -21, 0, 34, 34]);
    // coded as signed: only the steps to and from the foot mark take three bytes, the rest one
    expect(meshTileSections(encodeMeshTile(frontTile())).z[0]).toHaveLength(12 + 2 * 2);
  });

  it('round-trips a tile with ordinary, tower and front parts in any order', () => {
    const ordinary = sampleTile().parts[0];
    const tower = towerTile().parts[0];
    const front = frontPart(FRONT_QUADS);
    for (const parts of [
      [ordinary, tower, front],
      [front, ordinary, tower, front],
      [tower, front, ordinary]
    ]) {
      expect(decodeMeshTile(encodeMeshTile(tileOf(parts)))).toEqual(tileOf(parts));
    }
  });

  it('round-trips a front part with no vertex', () => {
    const empty = frontPart([]);
    expect(decodeMeshTile(encodeMeshTile(tileOf([empty])))).toEqual(tileOf([empty]));
  });

  it("stores a front's constants once a face", () => {
    // neighbours differ in length by a centimetre, so no two quads run together as one face
    const quads = Array.from({ length: 1000 }, (_, i) => ({
      ...FRONT_QUADS[0],
      face: { lengthCm: 700 + (i % 2) }
    }));
    const bytes = encodeMeshTile(tileOf([frontPart(quads)]));
    expect(new DataView(bytes.buffer).getUint32(20 + 36, true)).toBe(1000);
    const s = meshTileSections(bytes);
    // 15 columns of one-byte differences: the run, three of the normal and eleven of the wall;
    // six start with a value that takes two: normal y 127, length 700, top 1040, zero -210,
    // floor 153 and tone 128
    expect(s.faces[0]).toHaveLength(15 * 1000 + 6);
    expect(s.normals[0]).toHaveLength(0);
  });

  it('refuses a vertex whose wall differs within a face', () => {
    const encoded = (change: (p: MeshTilePart) => void) => () => {
      const part = frontPart(FRONT_QUADS);
      change(part);
      return encodeMeshTile(tileOf([part]));
    };
    const joins = /^mesh tile: triangle 0 of part 0 joins two faces/;
    // vertex 2's column count, then its normal, then an index into the next quad
    expect(encoded((p) => (p.walls![2 * WALL_BYTES + 9] = 7))).toThrow(joins);
    expect(encoded((p) => (p.normals![2 * 4] = 5))).toThrow(joins);
    expect(encoded((p) => (p.indices[2] = 5))).toThrow(joins);
    expect(encoded((p) => (p.indices[2] = 5))).toThrow(MeshTileError);
    // the distance along is each vertex's own
    expect(encoded((p) => (p.walls![2 * WALL_BYTES] = 9))).not.toThrow();
  });

  it('refuses walls without normals', () => {
    const { normals: _, ...part } = frontPart(FRONT_QUADS);
    expect(() => encodeMeshTile(tileOf([part]))).toThrow(/^mesh tile: part 0 .*walls.*normals/);
  });

  it('refuses walls of a wrong length and indices that are not whole triangles', () => {
    const part = frontPart(FRONT_QUADS);
    const short = { ...part, walls: part.walls!.slice(1) };
    expect(() => encodeMeshTile(tileOf([short]))).toThrow(/^mesh tile: .*bytes of walls/);
    const cut = { ...part, indices: part.indices.slice(0, 4) };
    expect(() => encodeMeshTile(tileOf([cut]))).toThrow(/^mesh tile: .*triangles/);
  });

  it('refuses a front part at zoom 14', () => {
    expect(() => encodeMeshTile(tileOf([frontPart(FRONT_QUADS)], 14))).toThrow(
      /^mesh tile: part 0 .*front.*zoom 14/
    );
    const bytes = encodeMeshTile(frontTile());
    bytes[6] = 14;
    expect(() => decodeMeshTile(bytes)).toThrow(/^mesh tile: part 0 .*front.*zoom 14/);
  });

  it('refuses format 4 and an unknown part kind', () => {
    const bytes = encodeMeshTile(frontTile());
    expect(() => decodeMeshTile(withVersion(bytes, 4))).toThrow(/unsupported version 4/);
    expect(() => decodeMeshTile(withFrontField(bytes, 8, 3))).toThrow(/part 0 .*kind 3/);
  });

  it('refuses faces that do not cover the vertices, or that a triangle joins', () => {
    const bytes = encodeMeshTile(frontTile());
    const s = meshTileSections(bytes);
    /** The tile with the first face's vertex count, a one-byte varint, changed. */
    const withFirstRun = (count: number) => {
      const copy = bytes.slice();
      copy[s.faces[0].byteOffset - bytes.byteOffset] = zigzag(count);
      return copy;
    };
    expect(decodeMeshTile(withFirstRun(4))).toEqual(frontTile());
    expect(() => decodeMeshTile(withFirstRun(5))).toThrow(/^mesh tile: faces of part 0/);
    expect(() => decodeMeshTile(withFirstRun(3))).toThrow(/^mesh tile: faces of part 0/);
    expect(() => decodeMeshTile(withFirstRun(0))).toThrow(/^mesh tile: faces of part 0/);
    expect(() => decodeMeshTile(withFrontField(bytes, 9, 0xffffffff))).toThrow(
      /^mesh tile: section faces of part 0 is truncated/
    );
    expect(() => decodeMeshTile(withFrontField(bytes, 9, 2))).toThrow(
      /^mesh tile: faces of part 0/
    );
    // the last index, one byte, from vertex 11 to vertex 1 and so into another face
    const joined = bytes.slice();
    joined[joined.length - 1] = zigzag(-9);
    expect(() => decodeMeshTile(joined)).toThrow(/^mesh tile: triangle 5 of part 0 joins/);
  });

  /** A front tile with one section's bytes replaced and its header's length for it put right. */
  const withFrontSection = (
    section: 'faces' | 'along',
    change: (values: number[]) => void
  ): Uint8Array => {
    const bytes = encodeMeshTile(frontTile());
    const old = meshTileSections(bytes)[section][0];
    const values = Array.from(old);
    change(values);
    const at = old.byteOffset - bytes.byteOffset;
    const out = new Uint8Array(bytes.length - old.length + values.length);
    out.set(bytes.subarray(0, at));
    out.set(values, at);
    out.set(bytes.subarray(at + old.length), at + values.length);
    return withFrontField(out, section === 'faces' ? 10 : 11, values.length);
  };

  it('refuses a value of a face that its bytes cannot hold', () => {
    const { faces } = meshTileSections(encodeMeshTile(frontTile()));
    // the last column is the right rake: 0, 0, 25, one byte each
    expect(Array.from(faces[0].slice(-3))).toEqual([0, 0, zigzag(25)]);
    // 300 past the 0 before it, and 1 under it
    expect(() =>
      decodeMeshTile(withFrontSection('faces', (v) => v.splice(-1, 1, 0xd8, 0x04)))
    ).toThrow(/^mesh tile: rakeRightCm 300 in section faces of part 0 is outside 0 to 255/);
    expect(() =>
      decodeMeshTile(withFrontSection('faces', (v) => v.splice(-1, 1, zigzag(-1))))
    ).toThrow(/^mesh tile: rakeRightCm -1 in section faces of part 0 is outside 0 to 255/);
  });

  it('refuses a distance along that is not a uint16', () => {
    // the last vertex stands at 65,535: one more, and the first at -1
    const last = (v: number[]) => v.splice(-3, 3, ...varints([zigzag(65_536 - 381)]));
    expect(() => decodeMeshTile(withFrontSection('along', last))).toThrow(
      /^mesh tile: 65536 in section along of part 0 is outside uint16/
    );
    expect(() =>
      decodeMeshTile(withFrontSection('along', (v) => v.splice(0, 1, zigzag(-1))))
    ).toThrow(/^mesh tile: -1 in section along of part 0 is outside uint16/);
  });

  it('refuses bytes left over after the last face', () => {
    expect(() => decodeMeshTile(withFrontSection('faces', (v) => v.push(0)))).toThrow(
      /^mesh tile: section faces of part 0 has 1 byte left over/
    );
    expect(() => decodeMeshTile(withFrontSection('faces', (v) => v.push(0, 0)))).toThrow(
      /^mesh tile: section faces of part 0 has 2 bytes left over/
    );
  });

  it('is cut short anywhere without reading past the end', () => {
    const bytes = encodeMeshTile(frontTile());
    for (let length = 0; length < bytes.length; length++) {
      expect(() => decodeMeshTile(bytes.subarray(0, length))).toThrow(MeshTileError);
    }
  });

  it('keeps ordinary and tower parts as version 4 had them but for the version', () => {
    // the hand-written tiles are version 4's layout with 5 in the version field
    for (const flag of [0, 1]) {
      expect(encodeMeshTile(decodeMeshTile(rawTile({ flag })))).toEqual(rawTile({ flag }));
    }
  });
});

describe('mesh tile grid', () => {
  it('puts z14 and z15 on one grid', () => {
    expect([meshTileExtent(14), meshTileExtent(15)]).toEqual([16384, 8192]);
    const [gx, gy] = lngLatToGrid(-122.401, 37.789);
    const [x15, y15] = gridTileOf(gx, gy, 15);
    expect(gridTileOf(gx, gy, 14)).toEqual([x15 >> 1, y15 >> 1]);
    expect(lngLatToGrid(-180, 85.0511287798066).map(Math.round)).toEqual([0, 0]);
  });

  it('has far tiles with the extent of z14', () => {
    expect([MESH_FAR_MIN_Z, MESH_TILE_MIN_Z]).toEqual([12, 14]);
    expect([12, 13, 14, 15].map(meshTileExtent)).toEqual([16384, 16384, 16384, 8192]);
    expect([12, 13, 14, 15].map(gridStepsPerUnit)).toEqual([4, 2, 1, 1]);
  });

  it.each([11, 12.5, 16])('refuses zoom %d, which has no tiles', (z) => {
    expect(() => meshTileExtent(z)).toThrow(/^mesh tile: /);
    expect(() => gridStepsPerUnit(z)).toThrow(/^mesh tile: /);
  });
});

describe('mesh tile codec, bad input', () => {
  it("refuses to encode a reserved byte, a lot that is not its piece's, or pieces with a gap", () => {
    expect(() => encodeMeshTile(withVertexByte(sampleTile(), 0, 9, 1))).toThrow(/reserved/);
    expect(() => encodeMeshTile(withVertexByte(sampleTile(), 4, 8, 1))).toThrow(/reserved/);
    expect(() => encodeMeshTile(withVertexByte(sampleTile(), 8, 10, 1))).toThrow(/reserved/);
    expect(() => encodeMeshTile(withVertexLot(sampleTile(), 0, 1))).toThrow(/lot/);
    expect(() => encodeMeshTile(withPieceStart(sampleTile(), 1))).toThrow(/pieces/);
  });

  it('refuses pieces that stop short of the last vertex or overlap', () => {
    const short = withPart0(sampleTile(), (p) => ({
      ...p,
      lots: [p.lots[0], lot('~15/5242/12663/0', null, [[6, 2]])]
    }));
    expect(() => encodeMeshTile(short)).toThrow(/^mesh tile: .*pieces/);
    const overlap = withPart0(sampleTile(), (p) => ({
      ...p,
      lots: [p.lots[0], lot('~15/5242/12663/0', null, [[5, 4]])]
    }));
    expect(() => encodeMeshTile(overlap)).toThrow(/^mesh tile: .*pieces/);
  });

  it('refuses an index at or past the vertex count', () => {
    const t = withPart0(sampleTile(), (p) => ({ ...p, indices: new Uint16Array([0, 1, 9]) }));
    expect(() => encodeMeshTile(t)).toThrow(/^mesh tile: .*index 9/);
  });

  it('refuses indices whose width disagrees with the vertex count', () => {
    const narrow = tileWithVertices(65_537);
    narrow.parts[0].indices = new Uint16Array([0, 1, 2]);
    expect(() => encodeMeshTile(narrow)).toThrow(/^mesh tile: .*indices/);
    const wide = tileWithVertices(65_536);
    wide.parts[0].indices = new Uint32Array([0, 1, 2]);
    expect(() => encodeMeshTile(wide)).toThrow(/^mesh tile: .*indices/);
  });

  it('refuses more than 255 parts and a z, x or y that does not fit', () => {
    const many = sampleTile();
    many.parts = Array.from({ length: 256 }, () => many.parts[1]);
    expect(() => encodeMeshTile(many)).toThrow(/^mesh tile: .*256 parts/);
    expect(() => encodeMeshTile({ ...sampleTile(), z: 256 })).toThrow(/^mesh tile: /);
    expect(() => encodeMeshTile({ ...sampleTile(), x: -1 })).toThrow(/^mesh tile: /);
    expect(() => encodeMeshTile({ ...sampleTile(), y: 2 ** 32 })).toThrow(/^mesh tile: /);
  });

  it('refuses vertex bytes that are not a whole number of vertices', () => {
    const t = withPart0(sampleTile(), (p) => ({ ...p, vertices: p.vertices.slice(0, 100) }));
    expect(() => encodeMeshTile(t)).toThrow(/^mesh tile: .*whole number/);
  });
});
