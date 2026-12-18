// Test and dev helper: a stepped, chamfered tower (the spike's steppedTowerModel) in model
// metres, x east, y north, z up, its walls cut into bands until it has the triangles asked for.
// No Node imports: the dev hook loads it in the browser.
import type { ModelMesh } from '../lot-control';

type Ring = [number, number][];

/** The spike tower's top, metres; heights scale to the requested height. */
const TOWER_TOP_M = 120;

function rect(cx: number, cy: number, hw: number, hh: number, chamfer = 0): Ring {
  if (!chamfer) {
    return [
      [cx - hw, cy - hh],
      [cx + hw, cy - hh],
      [cx + hw, cy + hh],
      [cx - hw, cy + hh]
    ];
  }
  const c = chamfer;
  return [
    [cx - hw + c, cy - hh],
    [cx + hw - c, cy - hh],
    [cx + hw, cy - hh + c],
    [cx + hw, cy + hh - c],
    [cx + hw - c, cy + hh],
    [cx - hw + c, cy + hh],
    [cx - hw, cy + hh - c],
    [cx - hw, cy - hh + c]
  ];
}

interface Section {
  ring: Ring; // convex, counter-clockwise from above
  base: number;
  top: (x: number) => number; // linear in x
  slope: number; // dz/dx of the roof
}

function towerSections(k: number): Section[] {
  const flat = (z: number) => () => z * k;
  return [
    { ring: rect(0, 0, 18, 15), base: 0, top: flat(18), slope: 0 },
    { ring: rect(-2, 0, 12, 11, 3), base: 18 * k, top: flat(75), slope: 0 },
    { ring: rect(-2, 0, 9, 8, 3), base: 75 * k, top: flat(110), slope: 0 },
    // The pitched cap: a roof rising 0.8 m per metre east.
    {
      ring: rect(-2, 0, 5, 5),
      base: 110 * k,
      top: (x) => (116 + (x + 2) * 0.8) * k,
      slope: 0.8 * k
    }
  ];
}

/** A stepped tower with at least `triangles` triangles, standing on z = 0, `heightM` tall. */
export function syntheticModel(triangles: number, heightM = TOWER_TOP_M): ModelMesh {
  const sections = towerSections(heightM / TOWER_TOP_M);
  const wallQuadsPerBand = sections.reduce((s, sec) => s + sec.ring.length, 0);
  const roofTriangles = sections.reduce((s, sec) => s + sec.ring.length - 2, 0);
  const bands = Math.max(1, Math.ceil((triangles - roofTriangles) / (2 * wallQuadsPerBand)));

  const vertexCount =
    wallQuadsPerBand * bands * 4 + sections.reduce((s, sec) => s + sec.ring.length, 0);
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const indexCount = (wallQuadsPerBand * bands * 2 + roofTriangles) * 3;
  const indices = vertexCount < 65_536 ? new Uint16Array(indexCount) : new Uint32Array(indexCount);
  let v = 0;
  let ix = 0;
  const vertex = (x: number, y: number, z: number, n: [number, number, number]) => {
    positions.set([x, y, z], v * 3);
    normals.set(n, v * 3);
    return v++;
  };

  for (const { ring, base, top, slope } of sections) {
    for (let i = 0; i < ring.length; i++) {
      const [px, py] = ring[i];
      const [qx, qy] = ring[(i + 1) % ring.length];
      const len = Math.hypot(qx - px, qy - py);
      const n: [number, number, number] = [(qy - py) / len, -(qx - px) / len, 0];
      const pTop = top(px);
      const qTop = top(qx);
      for (let b = 0; b < bands; b++) {
        const lo = b / bands;
        const hi = (b + 1) / bands;
        const a = vertex(px, py, base + (pTop - base) * lo, n);
        vertex(qx, qy, base + (qTop - base) * lo, n);
        vertex(qx, qy, base + (qTop - base) * hi, n);
        vertex(px, py, base + (pTop - base) * hi, n);
        indices.set([a, a + 1, a + 2, a, a + 2, a + 3], ix);
        ix += 6;
      }
    }
    const nl = Math.hypot(slope, 1);
    const up: [number, number, number] = [-slope / nl, 0, 1 / nl];
    const first = v;
    for (const [x, y] of ring) vertex(x, y, top(x), up);
    for (let i = 1; i < ring.length - 1; i++) {
      indices.set([first, first + i, first + i + 1], ix);
      ix += 3;
    }
  }
  return { positions, normals, indices };
}
