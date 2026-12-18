// Test-side glb writer: two unit boxes (glTF y-up, each spanning 0..1 on every axis).
// Run `npx tsx src/lib/map/mesh/fixtures/build-glb.ts` to rewrite two-boxes.glb.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface BuildOptions {
  normals?: boolean; // default true
  mode?: number; // primitive mode, default 4 (triangles)
  extensionsRequired?: string[];
  sparse?: boolean;
}

// Per face: outward normal, then the four corners counter-clockwise seen from outside.
const FACES: { n: number[]; v: number[][] }[] = [
  {
    n: [1, 0, 0],
    v: [
      [1, 0, 0],
      [1, 1, 0],
      [1, 1, 1],
      [1, 0, 1]
    ]
  },
  {
    n: [-1, 0, 0],
    v: [
      [0, 0, 0],
      [0, 0, 1],
      [0, 1, 1],
      [0, 1, 0]
    ]
  },
  {
    n: [0, 1, 0],
    v: [
      [0, 1, 0],
      [0, 1, 1],
      [1, 1, 1],
      [1, 1, 0]
    ]
  },
  {
    n: [0, -1, 0],
    v: [
      [0, 0, 0],
      [1, 0, 0],
      [1, 0, 1],
      [0, 0, 1]
    ]
  },
  {
    n: [0, 0, 1],
    v: [
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1]
    ]
  },
  {
    n: [0, 0, -1],
    v: [
      [0, 0, 0],
      [0, 1, 0],
      [1, 1, 0],
      [1, 0, 0]
    ]
  }
];

function boxData() {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  FACES.forEach((f, i) => {
    for (const v of f.v) {
      positions.push(...v);
      normals.push(...f.n);
    }
    const b = i * 4;
    indices.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  return { positions, normals, indices };
}

const pad4 = (n: number) => (n + 3) & ~3;

export function buildGlb(opts: BuildOptions = {}): ArrayBuffer {
  const withNormals = opts.normals ?? true;
  const { positions, normals, indices } = boxData();
  const chunks: { bytes: Uint8Array; target?: number; stride?: number }[] = [];
  const add = (bytes: Uint8Array, stride?: number) => {
    chunks.push({ bytes, stride });
    return chunks.length - 1;
  };
  // Box A: separate position, normal and uint16 index views.
  const aPos = add(new Uint8Array(new Float32Array(positions).buffer));
  const aNor = add(new Uint8Array(new Float32Array(normals).buffer));
  const aIdx = add(new Uint8Array(new Uint16Array(indices).buffer));
  // Box B: one interleaved view (position, normal; stride 24) and uint8 indices.
  const inter = new Float32Array(24 * 6);
  for (let i = 0; i < 24; i++) {
    inter.set(positions.slice(i * 3, i * 3 + 3), i * 6);
    inter.set(normals.slice(i * 3, i * 3 + 3), i * 6 + 3);
  }
  const bInter = add(new Uint8Array(inter.buffer), 24);
  const bIdx = add(new Uint8Array(new Uint8Array(indices)));

  // Lay the views out in the BIN chunk, each 4-byte aligned.
  let offset = 0;
  const views = chunks.map((c) => {
    const v: Record<string, number> = { buffer: 0, byteOffset: offset, byteLength: c.bytes.length };
    if (c.stride) v.byteStride = c.stride;
    offset += pad4(c.bytes.length);
    return v;
  });
  const bin = new Uint8Array(offset);
  chunks.forEach((c, i) => bin.set(c.bytes, views[i].byteOffset));

  const mins = [0, 0, 0];
  const maxs = [1, 1, 1];
  const accessors: object[] = [
    { bufferView: aPos, componentType: 5126, count: 24, type: 'VEC3', min: mins, max: maxs },
    { bufferView: aNor, componentType: 5126, count: 24, type: 'VEC3' },
    { bufferView: aIdx, componentType: 5123, count: 36, type: 'SCALAR' },
    {
      bufferView: bInter,
      byteOffset: 0,
      componentType: 5126,
      count: 24,
      type: 'VEC3',
      min: mins,
      max: maxs
    },
    { bufferView: bInter, byteOffset: 12, componentType: 5126, count: 24, type: 'VEC3' },
    { bufferView: bIdx, componentType: 5121, count: 36, type: 'SCALAR' }
  ];
  if (opts.sparse) (accessors[0] as Record<string, unknown>).sparse = { count: 0 };
  const mode = opts.mode ?? 4;
  const json: Record<string, unknown> = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, 1] }],
    nodes: [{ mesh: 0 }, { mesh: 1, translation: [10, 0, 0] }],
    meshes: [
      {
        primitives: [
          { attributes: { POSITION: 0, ...(withNormals ? { NORMAL: 1 } : {}) }, indices: 2, mode }
        ]
      },
      {
        primitives: [
          { attributes: { POSITION: 3, ...(withNormals ? { NORMAL: 4 } : {}) }, indices: 5, mode }
        ]
      }
    ],
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }]
  };
  if (opts.extensionsRequired) json.extensionsRequired = opts.extensionsRequired;

  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const jsonLen = pad4(jsonBytes.length);
  const total = 12 + 8 + jsonLen + 8 + bin.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, total, true);
  dv.setUint32(12, jsonLen, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLen);
  out.set(jsonBytes, 20);
  const binAt = 20 + jsonLen;
  dv.setUint32(binAt, bin.length, true);
  dv.setUint32(binAt + 4, 0x004e4942, true);
  out.set(bin, binAt + 8);
  return out.buffer;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(
    fileURLToPath(new URL('./two-boxes.glb', import.meta.url)),
    new Uint8Array(buildGlb())
  );
}
