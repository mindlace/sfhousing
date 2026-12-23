// GPU tests of the moved lot looks (spec sec-looks): cleared (sand with its dots), slab and
// stalled floors drawn by the mesh layer from the worker's looks mesh and the records texture.
// The oracle is look-state.ts: a record shows when lookShown(from, to, day) holds and the zoom at
// its gate point lies in lookZoomRange(kind). Fog is off; the lots stand about 1 km north of the
// fixture's buildings, where nothing else draws.
import type { CustomLayerInterface, CustomRenderMethodInput } from 'maplibre-gl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GroundGrid } from '$lib/data/ground-codec';
import { createMapGround, type MapGroundOwner } from '../ground/map-ground';
import { TOKENS } from '../palette';
import { floorsTopM, LOT_LOOK, type CameraFrame, type LotLookKind } from '../types';
import { lookShown, lookZoomRange, MARK_ZOOM } from '../timelapse/look-state';
import { hillGrid, offset } from '../test/hill-grid';
import { lotLooksOf, ringMean, squareLot, type Ring } from '../test/lot-looks';
import { createLotRuntime } from './lot-control';
import { lightUniform, type Vec3 } from './look';
import { MAP_PX, mountMeshMap, type MeshMap } from './test/gpu-map';
import { groundBody } from './test/ground-vertices';
import { MAPLIBRE_EXTENT } from './types';

type Rgb = [number, number, number];

const ORIGIN: [number, number] = [-122.42, 37.77];
const TOL = 6;

const hexRgb = (hex: string): Rgb => {
  const h = hex.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
};
const LAND = hexRgb(TOKENS.light.land);
const SAND = hexRgb(TOKENS.light['look-sand']);
const SAND_DOT = hexRgb(TOKENS.light['look-sand-dot']);
const STALLED = hexRgb(TOKENS.light['look-stalled']);
const diff = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** The shader's fill-extrusion lighting of a 0–255 colour on a face with outward normal n. */
function lit(rgb: Rgb, n: Vec3, bearing: number): Rgb {
  const c = rgb.map((v) => v / 255);
  const { dir, intensity } = lightUniform(undefined, bearing);
  const lum = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  const d = Math.min(1, Math.max(0, -n[0] * dir[0] - n[1] * dir[1] + n[2] * dir[2]));
  let directional = 1 - intensity + (Math.max(1 - lum + intensity, 1) - (1 - intensity)) * d;
  if (Math.abs(n[2]) < 0.01) directional *= 0.7 + (0.98 - 0.7) * (1 - intensity);
  return c.map((v) => Math.round(Math.min(1, Math.max(0, (v + 0.03) * directional)) * 255)) as Rgb;
}

let open: MeshMap | null = null;
afterEach(() => {
  open?.destroy();
  open = null;
});

async function mountLooks(camera: CameraFrame): Promise<MeshMap> {
  const m = await mountMeshMap({ fog: false, camera, runtime: createLotRuntime() });
  open = m;
  await m.settle();
  return m;
}

/** Sets the looks and frames until the worker's mesh is live. */
async function setLooks(m: MeshMap, l: Parameters<typeof lotLooksOf>[0]): Promise<void> {
  m.runtime.simBuildings.setLotLooks(lotLooksOf(l));
  for (let i = 0; i < 400 && m.runtime.simBuildings.pending > 0; i++) await m.frame();
  expect(m.runtime.simBuildings.pending).toBe(0);
  expect(m.runtime.simBuildings.looks()).not.toBeNull();
  await m.settle();
}

function onDay(m: MeshMap, day: number): Promise<void> {
  m.runtime.simBuildings.setClock({ day, theme: 'light', pulse: null });
  return m.frame();
}

/** The oracle: a record of `kind` on [from, to) shows on `day` at gate zoom `zoom`. */
function shown(kind: LotLookKind, from: number, to: number, day: number, zoom: number): boolean {
  const [min, max] = lookZoomRange(kind);
  return lookShown(from, to, day) && min <= zoom && zoom < max;
}

/** Counts of the canvas pixels inside the ring's screen box (inset 3 px) near each colour. */
function census(m: MeshMap, ring: Ring, colours: Record<string, Rgb>): Record<string, number> {
  const pts = ring.map((p) => m.screen(p as [number, number]));
  const x0 = Math.ceil(Math.min(...pts.map((p) => p[0]))) + 3;
  const x1 = Math.floor(Math.max(...pts.map((p) => p[0]))) - 3;
  const y0 = Math.ceil(Math.min(...pts.map((p) => p[1]))) + 3;
  const y1 = Math.floor(Math.max(...pts.map((p) => p[1]))) - 3;
  const buf = m.pixels();
  const w = Math.sqrt(buf.length / 4);
  const out: Record<string, number> = { other: 0, total: 0 };
  for (const k of Object.keys(colours)) out[k] = 0;
  for (let y = Math.max(0, y0); y <= Math.min(w - 1, y1); y++)
    for (let x = Math.max(0, x0); x <= Math.min(w - 1, x1); x++) {
      const i = ((w - 1 - y) * w + x) * 4;
      const px = [buf[i], buf[i + 1], buf[i + 2]];
      out.total++;
      const hit = Object.entries(colours).find(([, c]) => diff(px, c) <= TOL);
      if (hit) out[hit[0]]++;
      else out.other++;
    }
  return out;
}

describe('the mesh layer draws the moved lot looks', () => {
  it('sand shows on its days and from MARK_ZOOM at its gate point, with dots', async () => {
    const ring = squareLot(ORIGIN, 40, -20, -20);
    const centre = ringMean(ring);
    // z19: the dots stand about 9 px apart, well past their fade.
    const m = await mountLooks({ center: centre, zoom: 19, pitch: 0, bearing: 0 });
    await setLooks(m, [{ kind: LOT_LOOK.cleared, ring, from: 100, to: 200, parcelId: 'sand-lot' }]);
    const got: string[] = [];
    const want: string[] = [];
    const look = (zoom: number, day: number) => {
      const c = census(m, ring, { sand: SAND, dot: SAND_DOT, land: LAND });
      const sand = c.sand / c.total > 0.6 && c.dot > 20 && c.land === 0;
      const bare = c.land === c.total;
      got.push(`z${zoom} day ${day}: ${sand ? 'sand' : bare ? 'land' : JSON.stringify(c)}`);
      want.push(
        `z${zoom} day ${day}: ${shown(LOT_LOOK.cleared, 100, 200, day, zoom) ? 'sand' : 'land'}`
      );
    };
    for (const day of [50, 100, 150, 199, 200, 250]) {
      await onDay(m, day);
      look(19, day);
    }
    // Top down, the zoom at the gate point is the map's: hidden below MARK_ZOOM, shown above.
    expect(MARK_ZOOM).toBe(15.5);
    for (const zoom of [15.3, 15.7]) {
      m.map.jumpTo({ center: centre, zoom, pitch: 0, bearing: 0 });
      await onDay(m, 150);
      const c = census(m, ring, { sand: SAND, dot: SAND_DOT, land: LAND });
      // The dots fade into the sand at these zooms: the lot reads as sand alone.
      const sand = c.sand + c.dot === c.total && c.total > 0;
      got.push(`z${zoom}: ${sand ? 'sand' : c.land === c.total ? 'land' : JSON.stringify(c)}`);
      want.push(`z${zoom}: ${shown(LOT_LOOK.cleared, 100, 200, 150, zoom) ? 'sand' : 'land'}`);
    }
    expect(got).toEqual(want);
  });

  it('a slab shows on its days; stalled floors stand to topM', async () => {
    const slab = squareLot(ORIGIN, 20, -40, -10);
    const floors = squareLot(ORIGIN, 20, 20, -10);
    const topM = floorsTopM(3);
    const m = await mountLooks({ center: ORIGIN, zoom: 17, pitch: 0, bearing: 0 });
    await setLooks(m, [
      { kind: LOT_LOOK.slab, ring: slab, from: 100, to: 200, parcelId: 'slab-lot' },
      {
        kind: LOT_LOOK.stalledFloors,
        ring: floors,
        from: 150,
        to: 300,
        baseM: 0,
        topM,
        floors: 3,
        parcelId: 'floors-lot'
      }
    ]);
    const got: string[] = [];
    const want: string[] = [];
    const roof = lit(STALLED, [0, 0, 1], 0);
    for (const day of [50, 120, 170, 250, 350]) {
      await onDay(m, day);
      const s = m.pixelAt(ringMean(slab), 0.25);
      const f = m.pixelAt(ringMean(floors), topM);
      const name = (px: Rgb, c: Rgb) =>
        diff(px, c) <= TOL ? 'look' : diff(px, LAND) <= TOL ? 'land' : `rgb(${px})`;
      got.push(`${day}: slab ${name(s, STALLED)}, floors ${name(f, roof)}`);
      want.push(
        `${day}: slab ${shown(LOT_LOOK.slab, 100, 200, day, 17) ? 'look' : 'land'}, floors ${
          shown(LOT_LOOK.stalledFloors, 150, 300, day, 17) ? 'look' : 'land'
        }`
      );
    }
    expect(got).toEqual(want);

    // Seen from the south at pitch 60: the south wall stands lit, and the roof's far (north)
    // edge sits at topM: just below it the sight line meets the roof, just above it the ground.
    const south: [number, number] = [ringMean(floors)[0], floors[0][1]];
    const north: [number, number] = [ringMean(floors)[0], floors[1][1]];
    m.map.jumpTo({ center: ringMean(floors), zoom: 18, pitch: 60, bearing: 0 });
    await onDay(m, 250);
    const wall = lit(STALLED, [0, 1, 0], 0);
    const seen = [
      ['south wall 1 m', m.pixelAt(south, 1), wall],
      ['south wall topM - 1', m.pixelAt(south, topM - 1), wall],
      ['north edge topM - 1', m.pixelAt(north, topM - 1), roof],
      ['north edge topM + 2', m.pixelAt(north, topM + 2), LAND]
    ] as const;
    expect(
      seen.map(([name, px, c]) => `${name}: ${diff(px, c) <= TOL ? 'ok' : `rgb(${px})`}`)
    ).toEqual(seen.map(([name]) => `${name}: ok`));
  });

  it('stalled floors sit behind a deck path drawn at the same height', async () => {
    const ring = squareLot(ORIGIN, 30, -15, -15);
    const centre = ringMean(ring);
    const topM = floorsTopM(4);
    const m = await mountLooks({ center: centre, zoom: 18, pitch: 50, bearing: 20 });
    await setLooks(m, [
      {
        kind: LOT_LOOK.stalledFloors,
        ring,
        from: 0,
        to: 1000,
        baseM: 0,
        topM,
        floors: 4,
        parcelId: 'floors-lot'
      }
    ]);
    await onDay(m, 500);
    const roof = m.pixelAt(centre, topM);
    expect(diff(roof, lit(STALLED, [0, 0, 1], 20)), `${roof}`).toBeLessThanOrEqual(TOL);
    // A deck path stands in: a quad on the floors' roof plane, drawn after the mesh layer with
    // deck's depth test (less-equal) and depth writes, in red.
    const line = new CoplanarQuad(ring, topM);
    m.map.addLayer(line);
    await m.frame();
    // The ring's corners on the roof (SW, NW, NE, SE), on the canvas.
    const [p0, p1, p2, p3] = ring.slice(0, 4).map((p) => m.screen(p as [number, number], topM));
    const lerp = (a: [number, number], b: [number, number], t: number): [number, number] => [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t
    ];
    const buf = m.pixels();
    const w = Math.sqrt(buf.length / 4);
    const hits = new Set<number>();
    let red = 0;
    // Every pixel well inside the roof: the middle 70% of the quad each way.
    for (let u = 0.15; u <= 0.85; u += 0.01)
      for (let v = 0.15; v <= 0.85; v += 0.01) {
        const [x, y] = lerp(lerp(p0, p3, u), lerp(p1, p2, u), v).map(Math.floor);
        const i = ((w - 1 - y) * w + x) * 4;
        if (hits.has(i)) continue;
        hits.add(i);
        if (diff([buf[i], buf[i + 1], buf[i + 2]], [255, 0, 0]) <= 2) red++;
      }
    const total = hits.size;
    expect(total).toBeGreaterThan(500);
    expect(`${red} of ${total}`).toBe(`${total} of ${total}`);
  });
  it('new looks replace the old on the GPU and null clears them', async () => {
    const a = squareLot(ORIGIN, 20, -40, -10);
    const b = squareLot(ORIGIN, 20, 20, -10);
    const m = await mountLooks({ center: ORIGIN, zoom: 17, pitch: 0, bearing: 0 });
    const at = (ring: Ring) => {
      const px = m.pixelAt(ringMean(ring), 0.25);
      return diff(px, STALLED) <= TOL ? 'slab' : diff(px, LAND) <= TOL ? 'land' : `rgb(${px})`;
    };
    await setLooks(m, [{ kind: LOT_LOOK.slab, ring: a, parcelId: 'lot-a' }]);
    const first = m.runtime.simBuildings.looks();
    await onDay(m, 10);
    expect([at(a), at(b)]).toEqual(['slab', 'land']);
    await setLooks(m, [{ kind: LOT_LOOK.slab, ring: b, parcelId: 'lot-b' }]);
    expect(m.runtime.simBuildings.looks()).not.toBe(first);
    await onDay(m, 10);
    expect([at(a), at(b)]).toEqual(['land', 'slab']);
    m.runtime.simBuildings.setLotLooks(null);
    await m.frame();
    expect([at(a), at(b)]).toEqual(['land', 'land']);
  });
});

describe('the moved lot looks on the ground', () => {
  /** A ridge running east through ORIGIN, 1 in 3 down either side. */
  const ridge = (byM = 0) =>
    hillGrid((_, n) => 80 + byM - Math.abs(n) / 3, { at: ORIGIN, spanM: 900 });
  const slope = (byM = 0) => hillGrid((_, n) => 80 + byM + n / 3, { at: ORIGIN, spanM: 900 });
  const FROM_SOUTH: CameraFrame = { center: ORIGIN, zoom: 15.8, pitch: 45, bearing: 0 };
  const LOT = squareLot(ORIGIN, 80, -40, -40);

  let urls: string[] = [];
  afterEach(() => {
    for (const url of urls) URL.revokeObjectURL(url);
    urls = [];
    vi.restoreAllMocks();
  });

  type Lifted = MeshMap & { ground: MapGroundOwner };
  /** The mesh layer on `grid`, the map drawing `terrain`; null: on a flat map. */
  async function mountOn(
    grid: GroundGrid | null,
    terrain?: GroundGrid,
    camera = FROM_SOUTH
  ): Promise<Lifted> {
    const ground = createMapGround(grid ? { terrain: 't', ground: 'g' } : null);
    let groundUrl: string | null = null;
    if (grid) urls.push((groundUrl = URL.createObjectURL(new Blob([await groundBody(grid)]))));
    const m = await mountMeshMap({
      fog: false,
      camera,
      terrain,
      runtime: createLotRuntime({ ground }),
      layerOptions: { ground, groundUrl }
    });
    open = m;
    return Object.assign(m, { ground });
  }
  /** The canvas pixels, by index, of the colour. */
  function pixelsOf(m: MeshMap, colour: Rgb): Set<number> {
    const px = m.pixels();
    const out = new Set<number>();
    for (let i = 0; i < px.length; i += 4)
      if (diff([px[i], px[i + 1], px[i + 2]], colour) <= TOL) out.add(i / 4);
    return out;
  }
  const slab = { kind: LOT_LOOK.slab, ring: LOT, parcelId: 'lot' };
  const floors = {
    kind: LOT_LOOK.stalledFloors,
    ring: squareLot(ORIGIN, 30, -15, -15),
    topM: floorsTopM(3),
    floors: 3,
    parcelId: 'lot'
  };

  // The map draws its ground over the grid's: 2 m on a slope seen from below, and at a crest 1 m
  // more than its mesh, whose points are 8 m apart there, already is.
  for (const [place, ground, overM, bearing] of [
    ['slope', slope, 2, 0],
    ['crest', ridge, 1, 90]
  ] as const)
    it(`shows all of the sand on a ${place}`, async () => {
      const m = await mountOn(ground(), ground(overM), { ...FROM_SOUTH, zoom: 15.6, bearing });
      await setLooks(m, [{ kind: LOT_LOOK.cleared, ring: LOT, parcelId: 'lot' }]);
      const heightM = (n: number) => (place === 'slope' ? 80 + n / 3 : 80 - Math.abs(n) / 3);
      const missing = () => {
        const out: string[] = [];
        for (let e = -36; e <= 36; e += 4)
          for (let n = -36; n <= 36; n += 4) {
            const px = m.pixelAt(offset(e, n, ORIGIN), heightM(n) + 0.3);
            if (diff(px, SAND) > TOL && diff(px, SAND_DOT) > TOL) out.push(`${e},${n}: ${px}`);
          }
        return out;
      };
      expect(missing()).toEqual([]);
      // and no more than the lot
      for (const n of [-46, 46])
        expect(diff(m.pixelAt(offset(0, n, ORIGIN), heightM(n)), LAND)).toBeLessThanOrEqual(2);
      // it is the nearness that shows it
      Object.defineProperty(m.ground.view, 'nearerShare', { get: () => 0, set: () => {} });
      await m.frame();
      expect(missing().length).toBeGreaterThan(100);
    });

  it('stands the stalled floors on their base, down to their foot', async () => {
    const m = await mountOn(slope());
    await setLooks(m, [floors]);
    const px = m.pixels();
    const rows: number[] = [];
    for (let i = 0; i < px.length; i += 4)
      if (diff([px[i], px[i + 1], px[i + 2]], LAND) > 2)
        rows.push(MAP_PX - 1 - Math.floor(i / 4 / MAP_PX));
    const north = m.screen(offset(0, 15, ORIGIN), 80 + floorsTopM(3))[1];
    const foot = m.screen(offset(0, -15, ORIGIN), 80 - 5 - 10)[1];
    expect(Math.abs(Math.min(...rows) - north)).toBeLessThanOrEqual(0.7);
    expect(Math.abs(Math.max(...rows) + 1 - foot)).toBeLessThanOrEqual(0.7);
    expect(m.layer!.pick(...m.screen(ORIGIN, 80 + floorsTopM(3)), null)).toEqual({
      kind: 'look',
      record: 0
    });
  });

  for (const [from, bearing] of [
    ['downhill', 0],
    ['uphill', 180]
  ] as const)
    it(`a slab does not cut through what stands on it, seen from ${from}`, async () => {
      const m = await mountOn(slope(), slope(), { ...FROM_SOUTH, pitch: 60, bearing });
      await setLooks(m, [slab]);
      const under = m.pixels();
      await setLooks(m, [floors]);
      const alone = m.pixels();
      await setLooks(m, [slab, floors]);
      const both = m.pixels();
      const want = under.slice();
      for (let i = 0; i < alone.length; i += 4)
        if (diff([alone[i], alone[i + 1], alone[i + 2]], LAND) > 2)
          want.set(alone.subarray(i, i + 4), i);
      expect(under).not.toEqual(want);
      expect(both).toEqual(want);
    });

  it('is the same picture as today when flat, and when the ground goes', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const flat = await mountOn(null);
    await setLooks(flat, [slab, floors]);
    const want = flat.pixels();
    expect(pixelsOf(flat, STALLED).size).toBeGreaterThan(1000);
    flat.destroy();
    const m = await mountOn(hillGrid(() => 80, { at: ORIGIN, spanM: 900 }));
    await setLooks(m, [slab, floors]);
    expect(m.pixels()).not.toEqual(want);
    m.ground.fail('terrain failed');
    await m.frame();
    // but for the odd pixel on an edge, which is cut where the ground's squares meet
    const px = m.pixels();
    let changed = 0;
    for (let i = 0; i < px.length; i += 4)
      if (diff([...px.subarray(i, i + 3)], [...want.subarray(i, i + 3)]) > 2) changed++;
    expect(changed).toBeLessThan(10);
  });
});

/** A flat red quad over a ring at height zM, through the z15 tile matrix, depth func LEQUAL. */
class CoplanarQuad implements CustomLayerInterface {
  readonly id = 'coplanar-quad';
  readonly type = 'custom';
  readonly renderingMode = '3d';
  #program: WebGLProgram | null = null;
  #vbo: WebGLBuffer | null = null;
  readonly #tile: { z: number; x: number; y: number };
  readonly #verts: Float32Array;

  constructor(ring: Ring, zM: number) {
    const n = 2 ** 15;
    const merc = ([lng, lat]: [number, number]) => {
      const r = (lat * Math.PI) / 180;
      return [
        ((lng + 180) / 360) * n,
        ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n
      ];
    };
    const c = merc(ringMean(ring));
    this.#tile = { z: 15, x: Math.floor(c[0]), y: Math.floor(c[1]) };
    const q = ring.slice(0, 4).map((p) => {
      const [x, y] = merc(p as [number, number]);
      return [(x - this.#tile.x) * MAPLIBRE_EXTENT, (y - this.#tile.y) * MAPLIBRE_EXTENT, zM];
    });
    this.#verts = new Float32Array([...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]]);
  }

  onAdd(_map: unknown, gl: WebGL2RenderingContext): void {
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(
      p,
      sh(
        gl.VERTEX_SHADER,
        `#version 300 es
        layout(location = 0) in vec3 a_pos;
        uniform mat4 u_matrix;
        void main() { gl_Position = u_matrix * vec4(a_pos, 1.0); }`
      )
    );
    gl.attachShader(
      p,
      sh(
        gl.FRAGMENT_SHADER,
        `#version 300 es
        precision highp float;
        out vec4 o;
        void main() { o = vec4(1.0, 0.0, 0.0, 1.0); }`
      )
    );
    gl.linkProgram(p);
    this.#program = p;
    this.#vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#vbo);
    gl.bufferData(gl.ARRAY_BUFFER, this.#verts, gl.STATIC_DRAW);
  }

  render(gl: WebGL2RenderingContext, input: CustomRenderMethodInput): void {
    const m = input.getProjectionData({ tileID: { wrap: 0, canonical: this.#tile } }).mainMatrix;
    gl.useProgram(this.#program);
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#vbo);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.uniformMatrix4fv(
      gl.getUniformLocation(this.#program!, 'u_matrix'),
      false,
      m as Float32Array
    );
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.disableVertexAttribArray(0);
  }
}
