// src/lib/map/mesh/glb.ts
// Minimal glb reader: positions, normals and indices of every triangle primitive in the default
// scene, merged into one ModelMesh. No textures, materials, animation or compression.
import type { ModelMesh } from './lot-control';

interface Gltf {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: {
    mesh?: number;
    children?: number[];
    matrix?: number[];
    translation?: number[];
    rotation?: number[];
    scale?: number[];
  }[];
  meshes?: {
    primitives: { attributes: Record<string, number>; indices?: number; mode?: number }[];
  }[];
  accessors?: {
    bufferView?: number;
    byteOffset?: number;
    componentType: number;
    count: number;
    type: string;
    sparse?: unknown;
  }[];
  bufferViews?: { byteOffset?: number; byteLength: number; byteStride?: number }[];
  extensionsRequired?: string[];
}

type Mat = number[]; // 4x4, column-major (glTF order)

const fail = (msg: string): never => {
  throw new Error(`readGlb: ${msg}`);
};

const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat, b: Mat): Mat {
  const out = new Array<number>(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}

function nodeMatrix(n: NonNullable<Gltf['nodes']>[number]): Mat {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    tx,
    ty,
    tz,
    1
  ];
}

/** Inverse transpose of the upper 3x3 (row-major result as 9 numbers: out[r*3+c]) and the determinant. */
function normalMatrix(m: Mat): { n: number[]; det: number } {
  const a = m[0],
    b = m[4],
    c = m[8];
  const d = m[1],
    e = m[5],
    f = m[9];
  const g = m[2],
    h = m[6],
    i = m[10];
  const co = [
    e * i - f * h,
    f * g - d * i,
    d * h - e * g,
    c * h - b * i,
    a * i - c * g,
    b * g - a * h,
    b * f - c * e,
    c * d - a * f,
    a * e - b * d
  ];
  const det = a * co[0] + b * co[1] + c * co[2];
  // inverse = adj / det, adj = cofactor^T, so inverse-transpose = cofactor / det.
  return { n: co.map((v) => v / (det || 1)), det };
}

export function readGlb(bytes: ArrayBuffer): ModelMesh {
  if (bytes.byteLength < 12) fail('not a glb');
  const dv = new DataView(bytes);
  if (dv.getUint32(0, true) !== 0x46546c67) fail('not a glb');
  const version = dv.getUint32(4, true);
  if (version !== 2) fail(`version ${version}`);
  let json: Gltf | null = null;
  let binAt = -1;
  const end = Math.min(dv.getUint32(8, true), bytes.byteLength);
  for (let p = 12; p + 8 <= end;) {
    const len = dv.getUint32(p, true);
    const type = dv.getUint32(p + 4, true);
    if (type === 0x4e4f534a) {
      json = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, p + 8, len)));
    } else if (type === 0x004e4942 && binAt < 0) binAt = p + 8;
    p += 8 + len;
  }
  if (!json) fail('not a glb');
  if (binAt < 0) fail('no BIN chunk');
  const g = json as Gltf;
  for (const ext of g.extensionsRequired ?? []) {
    if (ext === 'EXT_meshopt_compression' || ext === 'KHR_draco_mesh_compression') fail(ext);
  }

  const accessors = g.accessors ?? [];
  const views = g.bufferViews ?? [];
  const nodes = g.nodes ?? [];

  /** Reads an accessor as numbers, `comps` per element, honouring byteStride. */
  function read(index: number, comps: number, floatOnly: boolean): number[] {
    const a = accessors[index];
    if (a.sparse) fail('sparse accessors');
    if (a.bufferView === undefined) fail('accessor without bufferView');
    const v = views[a.bufferView as number];
    const size = { 5126: 4, 5125: 4, 5123: 2, 5121: 1 }[a.componentType as 5126];
    if (!size || (floatOnly && a.componentType !== 5126)) fail(`component type ${a.componentType}`);
    const stride = v.byteStride ?? size * comps;
    const base = binAt + (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
    const out: number[] = new Array(a.count * comps);
    for (let i = 0; i < a.count; i++) {
      for (let c = 0; c < comps; c++) {
        const at = base + i * stride + c * size;
        out[i * comps + c] =
          a.componentType === 5126
            ? dv.getFloat32(at, true)
            : a.componentType === 5125
              ? dv.getUint32(at, true)
              : a.componentType === 5123
                ? dv.getUint16(at, true)
                : dv.getUint8(at);
      }
    }
    return out;
  }

  let roots: number[];
  const scene = g.scenes?.[g.scene ?? 0];
  if (scene) roots = scene.nodes ?? [];
  else {
    const child = new Set(nodes.flatMap((n) => n.children ?? []));
    roots = nodes.map((_, i) => i).filter((i) => !child.has(i));
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];

  function emit(meshIndex: number, m: Mat) {
    const { n: nm, det } = normalMatrix(m);
    for (const prim of g.meshes?.[meshIndex].primitives ?? []) {
      const mode = prim.mode ?? 4;
      if (mode !== 4) fail(`primitive mode ${mode}`);
      if (prim.attributes.NORMAL === undefined) fail('primitive without NORMAL');
      const pos = read(prim.attributes.POSITION, 3, true);
      const nor = read(prim.attributes.NORMAL, 3, true);
      const first = positions.length / 3;
      for (let i = 0; i < pos.length; i += 3) {
        const [x, y, z] = [pos[i], pos[i + 1], pos[i + 2]];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
        const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        positions.push(wx, 0 - wz, wy); // glTF y-up to z-up: (x, y, z) -> (x, -z, y)
        const [nx, ny, nz] = [nor[i], nor[i + 1], nor[i + 2]];
        const tx = nm[0] * nx + nm[1] * ny + nm[2] * nz;
        const ty = nm[3] * nx + nm[4] * ny + nm[5] * nz;
        const tz = nm[6] * nx + nm[7] * ny + nm[8] * nz;
        const l = Math.hypot(tx, ty, tz) || 1;
        normals.push(tx / l, 0 - tz / l, ty / l);
      }
      const count = pos.length / 3;
      const idx =
        prim.indices === undefined
          ? Array.from({ length: count }, (_, i) => i)
          : read(prim.indices, 1, false);
      for (let i = 0; i + 2 < idx.length; i += 3) {
        // A mirroring transform (negative determinant) reverses winding; undo it.
        if (det < 0) indices.push(first + idx[i], first + idx[i + 2], first + idx[i + 1]);
        else indices.push(first + idx[i], first + idx[i + 1], first + idx[i + 2]);
      }
    }
  }

  function walk(i: number, parent: Mat) {
    const node = nodes[i];
    const m = multiply(parent, nodeMatrix(node));
    if (node.mesh !== undefined) emit(node.mesh, m);
    for (const c of node.children ?? []) walk(c, m);
  }
  for (const r of roots) walk(r, IDENTITY);

  const vertexCount = positions.length / 3;
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: vertexCount < 65536 ? new Uint16Array(indices) : new Uint32Array(indices)
  };
}

/** The glb at a URL. */
export async function loadGlb(url: string): Promise<ModelMesh> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return readGlb(await res.arrayBuffer());
}
