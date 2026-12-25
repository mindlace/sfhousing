import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as codec from '$lib/data/ground-codec';
import { createMapGround } from '../ground/map-ground';
import { standOfModel } from '../ground/stand';
import { hillGrid, offset, RUSSIAN_HILL as AT } from '../test/hill-grid';
import {
  INSTANCE_BYTES,
  MODEL_REF_TILE,
  MODEL_GROUND_PER_FRAME,
  MODEL_TRIANGLE_WARN,
  ModelRegistry,
  modelToRef,
  placeInstance,
  unitsPerMetre,
  type ModelInstance
} from './models';
import { syntheticModel } from './test/synthetic-model';
import type { ModelId, ModelMesh } from './lot-control';

/** The lng/lat of a point in the ref tile's frame (0..1 across the tile). */
function refLngLat(fx: number, fy: number): [number, number] {
  const n = 2 ** MODEL_REF_TILE.z;
  const lng = ((MODEL_REF_TILE.x + fx) / n) * 360 - 180;
  const my = (MODEL_REF_TILE.y + fy) / n;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
  return [lng, lat];
}

const CENTRE = refLngLat(0.5, 0.5);
const FLAT = { baseM: 0, footM: 0 };

function inst(lot: number): ModelInstance {
  return { lot, u: lot, v: -lot, bearingRad: 0, xyScale: 1, zScale: 1, ...FLAT };
}

/** The packed lot indices of a model's live instances. */
function lotsOf(models: ModelRegistry, model: ModelId): number[] {
  const { data, count } = models.instances(model);
  const view = new DataView(data);
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(view.getUint32(i * INSTANCE_BYTES + 24, true));
  return out;
}

/** The base and foot of a model's i-th live instance (bytes 28 to 35). */
function standAt(models: ModelRegistry, model: ModelId, i = 0): [number, number] {
  const view = new DataView(models.instances(model).data, i * INSTANCE_BYTES, INSTANCE_BYTES);
  return [view.getFloat32(28, true), view.getFloat32(32, true)];
}

/** A flat quad: all a stand reads of a mesh is its extent. */
const slab = (west: number, south: number, east: number, north: number): ModelMesh => ({
  positions: Float32Array.of(west, south, 0, east, south, 0, east, north, 9, west, north, 9),
  normals: new Float32Array(12),
  indices: Uint16Array.of(0, 1, 2, 0, 2, 3)
});

describe('standOfModel', () => {
  // the ground is read at points 3.8 m apart: here one lies near the turned model's west side
  const at = offset(0.5, 0);
  // and the grid is so wide that the ground drawn far off is the slope itself here
  const g = hillGrid((e) => 100 + e / 4, { at, spanM: 6000 });
  const mesh = slab(-20, -5, 20, 5);

  it('stands a turned model on the median under its own footprint', () => {
    const turned = standOfModel(g, mesh, at, { bearingDeg: 90 });
    expect(turned.baseM).toBeCloseTo(100, 0);
    expect(turned.footM).toBeLessThanOrEqual(88.9);
    // 5 m each way, not the 20 m it has unturned
    expect(turned.footM).toBeGreaterThan(88);
    const along = standOfModel(g, mesh, at, {});
    expect(along.baseM).toBeCloseTo(100, 0);
    expect(along.footM).toBeLessThan(86);
    expect(along.footM).toBeGreaterThan(84.5);
  });

  it('turns clockwise and scales the footprint about the anchor', () => {
    // 10 to 30 m north of the anchor: turned by 90, that far east of it
    const ahead = slab(-10, 10, 10, 30);
    expect(standOfModel(g, ahead, at, {}).baseM).toBeCloseTo(100, 0);
    expect(standOfModel(g, ahead, at, { bearingDeg: 90 }).baseM).toBeCloseTo(105, 0);
    expect(standOfModel(g, ahead, at, { bearingDeg: 90, scale: 2 }).baseM).toBeCloseTo(110, 0);
  });
});

describe('placement', () => {
  it('places the ref tile corner at 0,0 and its centre at 4096,4096', () => {
    const corner = placeInstance(refLngLat(0, 0), {}, 1, FLAT);
    expect(corner.u).toBeCloseTo(0, 3);
    expect(corner.v).toBeCloseTo(0, 3);
    const centre = placeInstance(CENTRE, {}, 1, FLAT);
    expect(centre.u).toBeCloseTo(4096, 3);
    expect(centre.v).toBeCloseTo(4096, 3);
  });

  it('scales by the placement and the anchor latitude', () => {
    const p = placeInstance(CENTRE, { scale: 2, bearingDeg: 30 }, 7, FLAT);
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
    const p = placeInstance(CENTRE, { bearingDeg: 90 }, 1, FLAT);
    const [u, v] = modelToRef(p, [0, 1]);
    expect(u - p.u).toBeCloseTo(p.xyScale, 6);
    expect(v - p.v).toBeCloseTo(0, 6);
  });

  it('model north at bearing 0 is tile-frame up (v decreases)', () => {
    const p = placeInstance(CENTRE, {}, 1, FLAT);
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

  it('packs u, v, cos, sin, xyScale, zScale, the lot index, base and foot per instance', () => {
    const A = models.register(syntheticModel(100));
    models.put(A, 'k', {
      lot: 9,
      u: 10,
      v: 20,
      bearingRad: Math.PI / 2,
      xyScale: 3,
      zScale: 4,
      baseM: 80,
      footM: 65
    });
    expect(INSTANCE_BYTES).toBe(36);
    const { data, count } = models.instances(A);
    expect(count).toBe(1);
    const f = new Float32Array(data, 0, 6);
    expect(Array.from(f)).toEqual([10, 20, expect.closeTo(0, 6), 1, 3, 4]);
    expect(new DataView(data).getUint32(24, true)).toBe(9);
    expect(standAt(models, A)).toEqual([80, 65]);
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

describe('ModelRegistry on the ground', () => {
  const files = { terrain: 't', ground: 'g' };
  const grid = hillGrid((e) => 100 + e / 4);
  const mesh = slab(-10, -10, 10, 10);
  const at = (eastM: number) => offset(eastM, 0, AT);
  const standFor = (eastM: number) => {
    const s = standOfModel(grid, mesh, at(eastM), {});
    return [Math.fround(s.baseM), Math.fround(s.footM)];
  };
  afterEach(() => vi.restoreAllMocks());

  function loading() {
    const ground = createMapGround(files);
    const models = new ModelRegistry(ground);
    let asked = 0;
    models.onChange = () => asked++;
    return { ground, models, M: models.register(mesh), asked: () => asked };
  }

  it('keeps bytes 28 to 35 zero when flat', () => {
    const models = new ModelRegistry();
    const M = models.register(mesh);
    models.place(M, 'k', at(40), {}, 3);
    const { data, count } = models.instances(M);
    expect(count).toBe(1);
    expect([...new Uint8Array(data, 28, 8)]).toEqual(Array(8).fill(0));
  });

  it('holds instances until the ground is in, then stands each on it', () => {
    const { ground, models, M, asked } = loading();
    models.place(M, 'a', at(0), {}, 1);
    models.place(M, 'b', at(40), {}, 2);
    models.placeShare();
    expect(models.instances(M).count).toBe(0);
    ground.arrive(grid);
    // one placed now waits its turn
    models.place(M, 'c', at(80), {}, 3);
    expect(models.instances(M).count).toBe(0);
    expect(asked()).toBeGreaterThan(0);
    models.placeShare();
    expect(lotsOf(models, M)).toEqual([1, 2, 3]);
    expect([0, 1, 2].map((i) => standAt(models, M, i))).toEqual([0, 40, 80].map(standFor));
    // with none held, at once
    models.place(M, 'd', at(-40), {}, 4);
    expect(standAt(models, M, 3)).toEqual(standFor(-40));
  });

  it('refuses a model that is not registered at once, held or not', () => {
    const { ground, models, M } = loading();
    const gone = models.register(mesh);
    models.unregister(gone);
    const place = () => models.place(gone, 'a', at(0), {}, 1);
    models.place(M, 'a', at(0), {}, 1);
    expect(place).toThrow(`place: ${gone} is not registered`);
    ground.arrive(grid);
    models.placeShare();
    expect(place).toThrow(`place: ${gone} is not registered`);
    // the lot's own instance stays
    expect(lotsOf(models, M)).toEqual([1]);
  });

  it('places what is held as last given, and nothing dropped or unregistered', () => {
    const { ground, models, M } = loading();
    const N = models.register(mesh);
    models.place(M, 'a', at(0), {}, 1);
    models.place(M, 'a', at(40), {}, 1);
    models.place(M, 'b', at(0), {}, 2);
    models.place(N, 'c', at(0), {}, 3);
    expect(models.drop('b')).toBe(M);
    expect(models.unregister(N)).toEqual(['c']);
    ground.arrive(grid);
    models.placeShare();
    expect(lotsOf(models, M)).toEqual([1]);
    expect(standAt(models, M)).toEqual(standFor(40));
  });

  it('places them flat when the ground fails', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { ground, models, M } = loading();
    for (let i = 0; i <= MODEL_GROUND_PER_FRAME; i++) models.place(M, `k${i}`, at(40), {}, i);
    ground.fail('ground: HTTP 404');
    models.placeShare();
    expect(models.instances(M).count).toBe(MODEL_GROUND_PER_FRAME + 1);
    expect(standAt(models, M)).toEqual([0, 0]);
    models.place(M, 'k0', at(0), {}, 0);
    expect(standAt(models, M)).toEqual([0, 0]);
  });

  it('reads the ground under a share of them a frame, fewer the larger they are', () => {
    const under = vi.spyOn(codec, 'groundUnder');
    /** How many each frame placed, of `n` 20 m models scaled. */
    const sharesOf = (n: number, scale: number): number[] => {
      const { ground, models, M, asked } = loading();
      for (let i = 0; i < n; i++) models.place(M, `k${i}`, at(i % 50), { scale }, i);
      ground.arrive(grid);
      const shares: number[] = [];
      for (let before = -1; before !== asked() && shares.length < 20;) {
        before = asked();
        under.mockClear();
        models.placeShare();
        if (under.mock.calls.length) shares.push(under.mock.calls.length);
      }
      expect(lotsOf(models, M)).toEqual(Array.from({ length: n }, (_, i) => i));
      return shares;
    };
    const small = sharesOf(MODEL_GROUND_PER_FRAME, 1);
    expect(small.length).toBe(2);
    expect(small[0]).toBeLessThan(MODEL_GROUND_PER_FRAME);
    const large = sharesOf(small[0], 5);
    expect(large.length).toBeGreaterThan(5);
  });

  it('holds what is placed past a frame’s share with the ground in', () => {
    const { ground, models, M } = loading();
    ground.arrive(grid);
    const n = MODEL_GROUND_PER_FRAME;
    for (let i = 0; i < n; i++) models.place(M, `k${i}`, at(0), {}, i);
    expect(models.instances(M).count).toBeLessThan(n);
    models.placeShare();
    expect(lotsOf(models, M)).toEqual(Array.from({ length: n }, (_, i) => i));
  });

  it('stands an instance on another model’s base, its foot under both', () => {
    const { ground, models, M } = loading();
    ground.arrive(grid);
    const P = models.register(slab(20, -5, 30, 5));
    models.place(M, 'c', at(0), {}, 1, { model: P, placement: {} });
    const project = standOfModel(grid, models.mesh(P)!, at(0), {});
    expect(standAt(models, M)).toEqual([Math.fround(project.baseM), standFor(0)[1]]);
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
