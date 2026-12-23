import { describe, expect, it } from 'vitest';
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
  type MeshTilePart,
  type TowerKind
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
const towerTile = (kind: TowerKind = 'plain'): MeshTile =>
  withPart0(sampleTile(), (p) => ({ ...p, kind, normals: normalsOf(9) }));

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
 * A one-part version 3 tile of three vertices, written by hand: by default one lot of one piece
 * at x 0, 1, 2 and one triangle 0, 1, 2. Any section may be replaced, or have one byte added.
 */
function rawTile(
  opts: {
    x?: number[];
    indices?: number[];
    pieces?: unknown[][];
    table?: string;
    lotCount?: number;
    kind?: number;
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
    normals: opts.kind ? [127, 1, 2, 0, 3, 4, 0x81, 5, 6] : [],
    indices: opts.indices ?? varints([0, zigzag(1), zigzag(1)])
  };
  if (opts.trailingByteIn) sections[opts.trailingByteIn].push(0);
  const order: RawSection[] = ['lots', 'x', 'y', 'z', 'gradient', 'normals', 'indices'];
  const body = order.flatMap((s) => sections[s]);
  const out = new Uint8Array(20 + 36 + body.length);
  const view = new DataView(out.buffer);
  out.set([0x53, 0x46, 0x4d, 0x54], 0);
  view.setUint16(4, 3, true);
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
    opts.kind ?? 0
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
  it('is version 3 with a 12-byte decoded vertex', () => {
    expect([MESH_TILE_VERSION, MESH_VERTEX_BYTES, MAX_PART_VERTICES]).toEqual([3, 12, 65_536]);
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
      'gradient',
      'indices',
      'lots',
      'normals',
      'x',
      'y',
      'z'
    ]);
    expect(s.normals.map((n) => n.length)).toEqual([0, 0]);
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
  it('round-trips an ordinary part with no kind or normals on it', () => {
    const decoded = decodeMeshTile(encodeMeshTile(sampleTile()));
    expect(decoded).toEqual(sampleTile());
    for (const part of decoded.parts) expect(Object.keys(part)).not.toContain('kind');
    for (const part of decoded.parts) expect(Object.keys(part)).not.toContain('normals');
  });

  it.each(['plain', 'detailed'] as const)('round-trips a %s part with its normals', (kind) => {
    const decoded = decodeMeshTile(encodeMeshTile(towerTile(kind)));
    expect(decoded).toEqual(towerTile(kind));
    expect(decoded.parts.map((p) => p.kind)).toEqual([kind, undefined]);
  });

  it('round-trips every signed byte in normals that are a view into a larger buffer', () => {
    const count = 256;
    const all = Int8Array.from({ length: 4 * count + 5 }, (_, i) =>
      i >= 5 && (i - 5) % 4 !== 3 ? (i - 5) >> 2 : 0
    );
    const t: MeshTile = { ...tileWithVertices(count), z: 15, extent: 8192 };
    t.parts[0] = { ...t.parts[0], kind: 'plain', normals: all.subarray(5) };
    const { normals } = decodeMeshTile(encodeMeshTile(t)).parts[0];
    expect(Array.from(normals!)).toEqual(Array.from(all.subarray(5)));
    expect(new Set(normals).size).toBe(256);
    expect([normals!.byteOffset, normals!.buffer.byteLength]).toEqual([0, 4 * count]);
  });

  it('holds the kind in the ninth field and all x, all y, all z before the indices', () => {
    const { parts } = decodeMeshTile(rawTile({ kind: 2 }));
    expect(parts[0].kind).toBe('detailed');
    expect(Array.from(parts[0].normals!)).toEqual([127, 0, -127, 0, 1, 3, 5, 0, 2, 4, 6, 0]);
    expect(encodeMeshTile(decodeMeshTile(rawTile({ kind: 1 })))).toEqual(rawTile({ kind: 1 }));
    expect(meshTileSections(rawTile({ kind: 1 })).normals[0]).toHaveLength(9);
  });

  it('refuses version 2 and a kind it does not know', () => {
    const bytes = encodeMeshTile(towerTile());
    expect(() => decodeMeshTile(withVersion(bytes, 2))).toThrow(MeshTileError);
    expect(() => decodeMeshTile(withVersion(bytes, 2))).toThrow(/unsupported version 2/);
    expect(() => decodeMeshTile(rawTile({ kind: 3 }))).toThrow(/^mesh tile: part 0 .*kind 3/);
  });

  it('refuses a kind without normals, normals without a kind and a kind it does not know', () => {
    const [plain, normals] = ['plain' as const, normalsOf(9)];
    const encoded = (more: Partial<MeshTilePart>) => () =>
      encodeMeshTile(withPart0(sampleTile(), (p) => ({ ...p, ...more })));
    expect(encoded({ kind: plain })).toThrow(/^mesh tile: part 0 .*no normals/);
    expect(encoded({ normals })).toThrow(/^mesh tile: part 0 .*no kind/);
    expect(encoded({ kind: 'fine' as TowerKind, normals })).toThrow(/^mesh tile: part 0 .*fine/);
  });

  it('refuses normals of a wrong length and a fourth byte that is not zero', () => {
    const encoded = (normals: Int8Array) => () =>
      encodeMeshTile(withPart0(towerTile(), (p) => ({ ...p, normals })));
    for (const count of [8, 10]) expect(encoded(normalsOf(count))).toThrow(/^mesh tile: .*normals/);
    const spare = normalsOf(9);
    spare[7] = 1;
    expect(encoded(spare)).toThrow(/^mesh tile: vertex 1 of part 0 .*fourth/);
  });

  it.each([12, 13, 14])('refuses a kind at z%d', (z) => {
    expect(() => encodeMeshTile({ ...towerTile(), z })).toThrow(/^mesh tile: part 0 .*z15/);
  });

  it.each([12, 13, 14])('refuses to read a kind at z%d', (z) => {
    const [ordinary, tower] = [rawTile(), rawTile({ kind: 1 })];
    ordinary[6] = z;
    tower[6] = z;
    expect(decodeMeshTile(ordinary).z).toBe(z);
    expect(() => decodeMeshTile(tower)).toThrow(/^mesh tile: part 0 .*z15/);
    expect(() => meshTileSections(tower)).toThrow(/^mesh tile: part 0 .*z15/);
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
