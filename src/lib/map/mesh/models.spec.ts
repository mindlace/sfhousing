import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INSTANCE_BYTES,
  MODEL_REF_TILE,
  MODEL_TRIANGLE_WARN,
  ModelRegistry,
  modelToRef,
  placeInstance,
  unitsPerMetre,
  type ModelInstance
} from './models';
import { syntheticModel } from './test/synthetic-model';
import type { ModelId } from './lot-control';

/** The lng/lat of a point in the ref tile's frame (0..1 across the tile). */
function refLngLat(fx: number, fy: number): [number, number] {
  const n = 2 ** MODEL_REF_TILE.z;
  const lng = ((MODEL_REF_TILE.x + fx) / n) * 360 - 180;
  const my = (MODEL_REF_TILE.y + fy) / n;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
  return [lng, lat];
}

const CENTRE = refLngLat(0.5, 0.5);

function inst(lot: number): ModelInstance {
  return { lot, u: lot, v: -lot, bearingRad: 0, xyScale: 1, zScale: 1 };
}

/** The packed lot indices of a model's live instances. */
function lotsOf(models: ModelRegistry, model: ModelId): number[] {
  const { data, count } = models.instances(model);
  const view = new DataView(data);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(view.getUint32(i * INSTANCE_BYTES + 24, true));
  return out;
}

describe('placement', () => {
  it('places the ref tile corner at 0,0 and its centre at 4096,4096', () => {
    const corner = placeInstance(refLngLat(0, 0), {}, 1);
    expect(corner.u).toBeCloseTo(0, 3);
    expect(corner.v).toBeCloseTo(0, 3);
    const centre = placeInstance(CENTRE, {}, 1);
    expect(centre.u).toBeCloseTo(4096, 3);
    expect(centre.v).toBeCloseTo(4096, 3);
  });

  it('scales by the placement and the anchor latitude', () => {
    const p = placeInstance(CENTRE, { scale: 2, bearingDeg: 30 }, 7);
    expect(p.lot).toBe(7);
    expect(p.zScale).toBe(2);
    expect(p.xyScale).toBeCloseTo(2 * unitsPerMetre(CENTRE[1]), 9);
    expect(p.bearingRad).toBeCloseTo(Math.PI / 6, 12);
    // A z15 tile is 8192 units across: 1,223 m at the equator, about 967 m at 37.75° N.
    expect(unitsPerMetre(0)).toBeCloseTo(8192 / (40_075_016.686 / 2 ** 15), 9);
    expect(unitsPerMetre(CENTRE[1])).toBeGreaterThan(8192 / 975);
    expect(unitsPerMetre(CENTRE[1])).toBeLessThan(8192 / 960);
  });

  it('bearing 90 turns model north to map east', () => {
    const p = placeInstance(CENTRE, { bearingDeg: 90 }, 1);
    const [u, v] = modelToRef(p, [0, 1]);
    expect(u - p.u).toBeCloseTo(p.xyScale, 6);
    expect(v - p.v).toBeCloseTo(0, 6);
  });

  it('model north at bearing 0 is tile-frame up (v decreases)', () => {
    const p = placeInstance(CENTRE, {}, 1);
    const [u, v] = modelToRef(p, [0, 10]);
    expect(u).toBeCloseTo(p.u, 6);
    expect(v).toBeLessThan(p.v);
    expect(p.v - v).toBeCloseTo(10 * p.xyScale, 6);
  });
});

describe('ModelRegistry', () => {
  let models: ModelRegistry;
  beforeEach(() => {
    models = new ModelRegistry();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('packs u, v, cos, sin, xyScale, zScale and the lot index per instance', () => {
    const A = models.register(syntheticModel(100));
    models.put(A, 'k', { lot: 9, u: 10, v: 20, bearingRad: Math.PI / 2, xyScale: 3, zScale: 4 });
    const { data, count } = models.instances(A);
    expect(count).toBe(1);
    const f = new Float32Array(data, 0, 6);
    expect(Array.from(f)).toEqual([10, 20, expect.closeTo(0, 6), 1, 3, 4]);
    expect(new DataView(data).getUint32(24, true)).toBe(9);
  });

  it('moving 2,500 of 5,000 lots to another model leaves each list exact', () => {
    const A = models.register(syntheticModel(100));
    const B = models.register(syntheticModel(100));
    for (let i = 1; i <= 5000; i++) models.put(A, `k${i}`, inst(i));
    for (let i = 1; i <= 5000; i += 2) models.put(B, `k${i}`, inst(i));
    expect(models.instances(A).count).toBe(2500);
    expect(models.instances(B).count).toBe(2500);
    const a = lotsOf(models, A);
    expect(a.every((lot) => lot % 2 === 0)).toBe(true);
    expect(new Set(a).size).toBe(2500);
    const b = lotsOf(models, B);
    expect(b.every((lot) => lot % 2 === 1)).toBe(true);
    expect(new Set(b).size).toBe(2500);
  });

  it('removing one of N instances touches only that model: its removed slot and its count', () => {
    const A = models.register(syntheticModel(100));
    const B = models.register(syntheticModel(100));
    for (let i = 1; i <= 1000; i++) models.put(A, `a${i}`, inst(i));
    for (let i = 1; i <= 1000; i++) models.put(B, `b${i}`, inst(i));
    models.takeDirty();
    const beforeA = new Uint8Array(models.instances(A).data.slice(0, 1000 * INSTANCE_BYTES));
    const beforeB = new Uint8Array(models.instances(B).data.slice(0, 1000 * INSTANCE_BYTES));

    expect(models.drop('a10')).toBe(A);

    expect(models.takeDirty()).toEqual([A]);
    const afterA = new Uint8Array(models.instances(A).data);
    const changedSlots = new Set<number>();
    for (let i = 0; i < 999 * INSTANCE_BYTES; i++) {
      if (afterA[i] !== beforeA[i]) changedSlots.add(Math.floor(i / INSTANCE_BYTES));
    }
    // Swap-remove: the last instance moved into slot 9 (a10's); nothing else moved.
    expect([...changedSlots]).toEqual([9]);
    expect(lotsOf(models, A)[9]).toBe(1000);
    expect(models.instances(A).count).toBe(999);
    expect(new Uint8Array(models.instances(B).data.slice(0, 1000 * INSTANCE_BYTES))).toEqual(
      beforeB
    );
    expect(models.instances(B).count).toBe(1000);
    // The moved lot's slot is tracked: dropping it removes lot 1000, not another.
    expect(models.drop('a1000')).toBe(A);
    expect(lotsOf(models, A)).not.toContain(1000);
    expect(lotsOf(models, A)).toHaveLength(998);
  });

  it('put replaces a lot in place on the same model', () => {
    const A = models.register(syntheticModel(100));
    models.put(A, 'k', inst(1));
    models.put(A, 'k', { ...inst(1), u: 99 });
    expect(models.instances(A).count).toBe(1);
    expect(new Float32Array(models.instances(A).data, 0, 1)[0]).toBe(99);
  });

  it('drop of a lot with no instance is null', () => {
    expect(models.drop('nobody')).toBeNull();
    expect(models.takeDirty()).toEqual([]);
  });

  it('unregister returns its lots and empties its instances', () => {
    const A = models.register(syntheticModel(100));
    const B = models.register(syntheticModel(100));
    models.put(A, 'x', inst(1));
    models.put(A, 'y', inst(2));
    models.put(B, 'z', inst(3));
    models.takeDirty();
    expect(models.unregister(A).sort()).toEqual(['x', 'y']);
    expect(models.instances(A).count).toBe(0);
    expect(models.mesh(A)).toBeUndefined();
    expect([...models.models()]).toEqual([B]);
    expect(models.takeDirty()).toEqual([A]);
    expect(models.drop('x')).toBeNull();
    expect(models.instances(B).count).toBe(1);
  });

  it('register gives model-n ids and keeps the mesh', () => {
    const mesh = syntheticModel(100);
    const A = models.register(mesh);
    expect(A).toMatch(/^model-\d+$/);
    expect(models.mesh(A)).toBe(mesh);
    expect(models.takeDirty()).toEqual([A]);
  });

  it('warns once in dev above 50,000 triangles', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const atLimit = syntheticModel(1);
    models.register({ ...atLimit, indices: new Uint32Array(MODEL_TRIANGLE_WARN * 3) });
    expect(warn).not.toHaveBeenCalled();
    models.register(syntheticModel(50_001));
    expect(warn).toHaveBeenCalledOnce();
  });
});

describe('syntheticModel', () => {
  it('has at least the triangles asked for, in range, with unit normals', () => {
    for (const t of [1, 100, 5000, 50_001]) {
      const m = syntheticModel(t);
      const tris = m.indices.length / 3;
      expect(tris).toBeGreaterThanOrEqual(t);
      const verts = m.positions.length / 3;
      expect(m.normals.length).toBe(m.positions.length);
      let maxIndex = 0;
      for (const i of m.indices) maxIndex = Math.max(maxIndex, i);
      expect(maxIndex).toBeLessThan(verts);
      expect(m.indices instanceof Uint16Array).toBe(verts < 65_536);
      for (let i = 0; i < verts; i += 97) {
        const n = Math.hypot(m.normals[i * 3], m.normals[i * 3 + 1], m.normals[i * 3 + 2]);
        expect(n).toBeCloseTo(1, 5);
      }
    }
  });

  it('stands on the ground and reaches its height', () => {
    const m = syntheticModel(100, 60);
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 2; i < m.positions.length; i += 3) {
      lo = Math.min(lo, m.positions[i]);
      hi = Math.max(hi, m.positions[i]);
    }
    expect(lo).toBeCloseTo(0, 5);
    expect(hi).toBeCloseTo(60, 4);
  });

  it('winds every triangle counter-clockwise seen from outside (normal agrees)', () => {
    const m = syntheticModel(500);
    const p = m.positions;
    for (let t = 0; t < m.indices.length; t += 3) {
      const [a, b, c] = [m.indices[t], m.indices[t + 1], m.indices[t + 2]];
      const e1 = [p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]];
      const e2 = [p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]];
      const cross = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0]
      ];
      const n = [m.normals[a * 3], m.normals[a * 3 + 1], m.normals[a * 3 + 2]];
      expect(cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2]).toBeGreaterThan(0);
    }
  });
});
