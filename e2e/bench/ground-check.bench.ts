// bench:map ground checks (docs/dev/map-perf.md "Ground checks"): the map on the city's real hills,
// positions and not times. At five places: no wall ends above the drawn ground, no simulated home is
// wholly under it, no press picks a lot through a hill, and a screenshot of every page. The lists go
// to `ground-check.json` and the pictures beside it, in the test's output folder.
// Needs a live dataset: SFH_BENCH_DATASET=<v> npm run bench:map -- 'ground-check\.bench'. With
// SFH_BENCH_HISTORY_KEY=<key> the history page reads that file, already in local R2.
import { writeFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { groundAt } from '../../src/lib/data/ground-codec';
import { EARTH_CIRCUMFERENCE_M } from '../../src/lib/data/mesh-grid';
import type { SfhFzpDebug } from '../../src/lib/fzp/debug';
import type { SfhMapDebug, SimStand } from '../../src/lib/map/debug';
import { groundErrorM } from '../../src/lib/map/ground/depth';
import type { SimDoc4 } from '../../src/lib/timeline/sim-doc4';
import { DEFAULT_VIEW, VIEW_KEY } from '../../src/lib/view/prefs';
import { newVisitor } from '../helpers/game';
import { meshSettled } from '../helpers/mesh';
import { waitFilled } from '../helpers/run';
import { toEnd } from '../helpers/play';
import { SIM_KEY } from '../helpers/sharing';
import { readCity, type Piece } from './ground-city';

type Win = Window & { __sfhMap?: SfhMapDebug; __sfhFzp?: SfhFzpDebug };
type LngLat = [number, number];

const DATASET = process.env.SFH_BENCH_DATASET;

interface Place {
  name: string;
  center: LngLat;
  bearing: number;
}
const PLACES: Place[] = [
  { name: 'russian-hill', center: [-122.4187, 37.8015], bearing: -20 },
  { name: 'nob-hill', center: [-122.4125, 37.7925], bearing: -60 },
  { name: 'twin-peaks', center: [-122.4477, 37.7544], bearing: 45 },
  { name: 'bernal', center: [-122.4155, 37.743], bearing: 0 },
  { name: 'downtown', center: [-122.399, 37.7915], bearing: -20 }
];
const ZOOMS = [12.2, 13, 14, 15.5, 17];
const PITCH = 60;
/** The history page's day: 1 July 2016, with sites cleared, building and stopped. */
const HISTORY_DAY = Date.UTC(2016, 6, 1) / 86_400_000;

interface Camera {
  center: LngLat;
  zoom: number;
  pitch: number;
  bearing: number;
}

test.skip(!DATASET, 'needs a live dataset (fixture-0 has 18 parcels)');

// ---- the page ------------------------------------------------------------------------------------

async function mapReady(page: Page): Promise<void> {
  await expect(page.getByTestId('map-root')).toHaveAttribute('data-state', 'ready', {
    timeout: 60_000
  });
  await page.waitForFunction(() => !!(window as Win).__sfhMap?.map?.getLayer('mesh-lots'));
  // a map that went flat would pass every check
  expect(await page.evaluate(() => !!(window as Win).__sfhMap!.map!.getTerrain())).toBe(true);
}

/** Moves the camera and waits for every tile, building and simulated cell to be drawn. */
async function jump(page: Page, camera: Camera): Promise<void> {
  await page.evaluate((c) => (window as Win).__sfhMap!.map!.jumpTo(c), camera);
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<boolean>((resolve) => {
              const hook = (window as Win).__sfhMap!;
              const map = hook.map!;
              map.once('render', () =>
                resolve(
                  map.areTilesLoaded() &&
                    hook.simStats()!.pending === 0 &&
                    (hook.timelinePending() ?? 0) === 0
                )
              );
              map.triggerRepaint();
            })
        ),
      { message: 'the map and the simulated cells finish loading', timeout: 60_000 }
    )
    .toBe(true);
  await meshSettled(page);
}

async function viewPrefs(page: Page, heightLimits: boolean): Promise<void> {
  await page.addInitScript(([key, view]) => localStorage.setItem(key, view), [
    VIEW_KEY,
    JSON.stringify({ ...DEFAULT_VIEW, heightLimits })
  ] as const);
}

/** A policy of eight stories painted over the whole city, in force a year after `asOf`. */
function paintedCity(asOf: number): SimDoc4 {
  const [west, south, east, north] = [-122.515, 37.708, -122.357, 37.812];
  const rows = Array.from({ length: 14 }, (_, i) => south + ((north - south) * i) / 13);
  return {
    schema: 4,
    kind: 'sim',
    datasetVersion: DATASET!,
    policy: {
      schema: 4,
      kinds: {
        zoning: [
          {
            id: 'painted-city',
            label: 'Painted',
            preset: null,
            on: true,
            where: { tag: 'painted' },
            spans: [
              {
                from: asOf + 365,
                to: null,
                what: {
                  tag: 'brushes',
                  brushes: [
                    {
                      id: 'city',
                      kind: 'paint',
                      stories: 8,
                      strokes: rows.map((lat) => ({
                        radiusM: 500,
                        path: [
                          [west, Number(lat.toFixed(6))],
                          [east, Number(lat.toFixed(6))]
                        ] as LngLat[]
                      }))
                    }
                  ]
                }
              }
            ]
          }
        ],
        permitting: [],
        money: []
      }
    }
  };
}

/** The simulation with the whole city painted, run to its last month. */
async function openPaintedCity(page: Page): Promise<void> {
  await page.goto('/');
  await page.waitForFunction(() => (window as Win).__sfhFzp?.phase === 'ready');
  const asOf = await page.evaluate(() => (window as Win).__sfhFzp!.asOf);
  await page.addInitScript(([key, record]) => localStorage.setItem(key, record), [
    SIM_KEY,
    JSON.stringify({
      v: 1,
      savedAt: new Date().toISOString(),
      plan: JSON.stringify(paintedCity(asOf))
    })
  ] as const);
  await page.goto('/');
  await mapReady(page);
  await waitFilled(page);
  expect(
    await page.evaluate(() => (window as Win).__sfhFzp!.policy.kinds.zoning.map((z) => z.id))
  ).toContain('painted-city');
  await toEnd(page);
  await page.waitForFunction(() => {
    const w = window as Win;
    const s = w.__sfhMap!.timelineSnapshot();
    return !!s && s.day === w.__sfhFzp!.day && s.parts > 0;
  });
}

/** The ground the view shows, as a ring of its corners. */
const viewRing = (page: Page): Promise<LngLat[]> =>
  page.evaluate(() => {
    const map = (window as Win).__sfhMap!.map!;
    const { clientWidth: w, clientHeight: h } = map.getCanvas();
    const corners: [number, number][] = [
      [0, 0],
      [w, 0],
      [w, h],
      [0, h]
    ];
    return corners.map((c) => map.unproject(c).toArray() as [number, number]);
  });

function inRing([x, y]: LngLat, ring: LngLat[]): boolean {
  let inside = false;
  ring.forEach(([ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length];
    if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
  });
  return inside;
}

/** The drawn ground at each point, asked for in calls of a size Playwright takes. */
async function drawnAt(page: Page, points: LngLat[]): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < points.length; i += 100_000) {
    const heights = await page.evaluate(
      (some) => (window as Win).__sfhMap!.drawnGround(some),
      points.slice(i, i + 100_000)
    );
    for (const h of heights) out.push(h!);
  }
  return out;
}

// ---- the report ------------------------------------------------------------------------------------

function report(info: TestInfo, line: string): void {
  console.log(`bench:map ${line}`);
  info.annotations.push({ type: 'bench:map', description: line });
}

const save = (info: TestInfo, name: string, value: unknown): void =>
  writeFileSync(info.outputPath(name), JSON.stringify(value, null, 1));

/** Nearest rank, of an ascending list. */
const share = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

// ---- the checks ------------------------------------------------------------------------------------

test('no gaps: no wall ends above the drawn ground', async ({ page, baseURL }, info) => {
  test.setTimeout(900_000);
  const { grid, pieces } = await readCity(baseURL!, DATASET!);
  await newVisitor(page);
  await page.goto('/');
  await mapReady(page);

  const gaps: { place: string; zoom: number; piece: string; metres: number }[] = [];
  const errors = [];
  for (const zoom of ZOOMS) {
    const off: number[] = [];
    let [checked, feetChecked, least] = [0, 0, Infinity];
    for (const { name, center, bearing } of PLACES) {
      await jump(page, { center, zoom, pitch: PITCH, bearing });
      const ring = await viewRing(page);
      const seen = pieces.filter((p) => inRing(p.center, ring));
      const feet = seen.flatMap((p) => p.feet);
      const drawn = await drawnAt(
        page,
        feet.map((f) => f.at)
      );
      let at = 0;
      for (const p of seen) {
        const metres = Math.max(...p.feet.map((f, i) => f.levelM - drawn[at + i]));
        at += p.feet.length;
        least = Math.min(least, -metres);
        if (metres > 0)
          gaps.push({ place: name, zoom, piece: p.parcelId ?? String(p.center), metres });
      }
      feet.forEach((f, i) => off.push(drawn[i] - groundAt(grid, ...f.at)));
      checked += seen.length;
      feetChecked += feet.length;
      expect(feet.length, `${name} z${zoom}: feet in view`).toBeGreaterThan(0);
    }
    off.sort((a, b) => a - b);
    const line = {
      zoom,
      pieces: checked,
      feet: feetChecked,
      leastWallInGroundM: least,
      drawnUnderGridM: off[0],
      p01: share(off, 0.01),
      p99: share(off, 0.99),
      drawnOverGridM: off[off.length - 1],
      tableM: groundErrorM(zoom)
    };
    errors.push(line);
    report(
      info,
      `case=ground-gaps zoom=${zoom} pieces=${checked} feet=${feetChecked} ` +
        `least_wall_in_ground_m=${least.toFixed(2)} drawn_less_grid_m=${off[0].toFixed(2)}..` +
        `${off[off.length - 1].toFixed(2)} p01=${line.p01.toFixed(2)} p99=${line.p99.toFixed(2)} ` +
        `table_m=${line.tableM.toFixed(1)}`
    );
  }
  save(info, 'ground-check.json', { gaps, errors });
  expect(gaps).toEqual([]);
});

/** The parts of one project at one level: a building. */
function buildingsOf(stands: SimStand[]): SimStand[][] {
  const out = new Map<string, SimStand[]>();
  for (const s of stands) {
    const key = `${s.projectId} ${s.baseM} ${s.footM}`;
    const parts = out.get(key);
    if (parts) parts.push(s);
    else out.set(key, [s]);
  }
  return [...out.values()];
}

test('no buried homes: no simulated building wholly under the drawn ground', async ({
  page
}, info) => {
  test.setTimeout(900_000);
  await viewPrefs(page, false);
  await openPaintedCity(page);
  const buried: { place: string; zoom: number; project: string; metres: number }[] = [];
  const gaps: typeof buried = [];
  const counts = [];
  for (const zoom of ZOOMS) {
    let [checked, sunkParts, lowestRoof, leastWall] = [0, 0, Infinity, Infinity];
    let under = 0;
    for (const { name, center, bearing } of PLACES) {
      await jump(page, { center, zoom, pitch: PITCH, bearing });
      const ring = await viewRing(page);
      const stands = await page.evaluate(() => (window as Win).__sfhMap!.simStands());
      const seen = buildingsOf(stands.filter((s) => inRing(s.ring[0], ring)));
      const drawn = await drawnAt(
        page,
        seen.flat().flatMap((s) => s.ring)
      );
      let at = 0;
      for (const parts of seen) {
        // how far the building's top is over the lowest ground at its walls, at its best part
        let best = -Infinity;
        let gap = -Infinity;
        for (const s of parts) {
          const lowest = Math.min(...drawn.slice(at, at + s.ring.length));
          at += s.ring.length;
          best = Math.max(best, s.baseM + s.topM - lowest);
          gap = Math.max(gap, s.footM - lowest);
          if (s.baseM + s.topM <= lowest) sunkParts++;
        }
        lowestRoof = Math.min(lowestRoof, best);
        leastWall = Math.min(leastWall, -gap);
        if (gap > 0) gaps.push({ place: name, zoom, project: parts[0].projectId, metres: gap });
        if (best > 0) continue;
        under++;
        if (zoom >= 15)
          buried.push({ place: name, zoom, project: parts[0].projectId, metres: -best });
      }
      checked += seen.length;
      if (zoom >= 15) expect(seen.length, `${name} z${zoom}: homes in view`).toBeGreaterThan(0);
    }
    counts.push({ zoom, buildings: checked, under, sunkParts, lowestRoofM: lowestRoof, leastWall });
    report(
      info,
      `case=buried-homes zoom=${zoom} buildings=${checked} under=${under} parts_under=${sunkParts} ` +
        `lowest_roof_over_ground_m=${lowestRoof.toFixed(2)} ` +
        `least_wall_in_ground_m=${leastWall.toFixed(2)}`
    );
  }
  save(info, 'ground-check.json', { buried, gaps, counts });
  expect(buried).toEqual([]);
  expect(gaps).toEqual([]);
});

const PRESSES: { name: string; camera: Camera }[] = [
  { name: 'bernal', camera: { center: [-122.4155, 37.741], zoom: 16, pitch: 70, bearing: 0 } },
  {
    name: 'twin-peaks',
    camera: { center: [-122.4495, 37.7515], zoom: 15.5, pitch: 70, bearing: 45 }
  },
  {
    name: 'russian-hill',
    camera: { center: [-122.4187, 37.8015], zoom: 16, pitch: 60, bearing: 180 }
  }
];
const GRID_PX = 16;

test('picking matches sight', async ({ page, baseURL }, info) => {
  test.setTimeout(600_000);
  const { pieces } = await readCity(baseURL!, DATASET!);
  // a press on a building with no lot says no more than that: '' holds them all
  const byLot = new Map<string, Piece[]>();
  for (const p of pieces) {
    const own = byLot.get(p.parcelId ?? '');
    if (own) own.push(p);
    else byLot.set(p.parcelId ?? '', [p]);
  }
  await newVisitor(page);
  await page.goto('/');
  await mapReady(page);
  const through: { place: string; x: number; y: number; lot: string; metres: number | null }[] = [];
  const counts = [];
  for (const { name, camera } of PRESSES) {
    await jump(page, camera);
    const { view, presses } = await page.evaluate((step) => {
      const hook = (window as Win).__sfhMap!;
      const map = hook.map!;
      const { clientWidth: width, clientHeight: height } = map.getCanvas();
      const presses = [];
      // the middle of a device pixel, which is what the pick reads
      const first = step / 2 + 0.5 / devicePixelRatio;
      for (let y = first; y < height; y += step)
        for (let x = first; x < width; x += step) {
          const hit = hook.pickAt(x, y);
          const at = map.unproject([x, y]).toArray() as [number, number];
          const back = map.project(at);
          // no ground in the sky: MapLibre gives a place that projects elsewhere
          const onGround = Math.hypot(back.x - x, back.y - y) <= 3;
          presses.push({ x, y, hit, at, groundM: onGround ? hook.drawnGround([at])[0] : null });
        }
      return {
        view: {
          center: map.getCenter().toArray() as [number, number],
          centerM: map.getCenterElevation(),
          zoom: map.getZoom(),
          pitch: map.getPitch(),
          bearing: map.getBearing(),
          fov: map.getVerticalFieldOfView(),
          height
        },
        presses
      };
    }, GRID_PX);
    const eye = eyeOf(view);
    let [lots, noLot, sky, beside] = [0, 0, 0, 0];
    for (const { x, y, hit, at, groundM } of presses) {
      if (groundM === null) sky++;
      if (!hit) continue;
      expect(hit.kind).toBe('existing');
      if (hit.parcelId) lots++;
      else noLot++;
      if (groundM === null) continue;
      const ground = eye.toMetres([...at, groundM]);
      const own = (byLot.get(hit.parcelId ?? '') ?? []).filter((p) =>
        nearRay(ground, eye.toMetres([...p.center, p.groundMinM]))
      );
      // Along the ray to the ground at the pixel: the picked lot has a face before it.
      const face = Math.min(...own.map((p) => faceAlong(ground, p, eye.toMetres)));
      const groundFar = Math.hypot(...ground);
      const past = (face - 1) * groundFar;
      if (past <= THROUGH_M) continue;
      // The pixel is on the lot's edge, or the lot shows nowhere near it.
      const pixelM = (groundFar * 2 * Math.tan((view.fov * Math.PI) / 360)) / view.height;
      const nearM = Math.min(...own.map((p) => missBefore(ground, p, eye.toMetres)));
      if (nearM <= EDGE_PX * pixelM) beside++;
      else
        through.push({
          place: name,
          x,
          y,
          lot: hit.parcelId ?? 'none',
          metres: Number.isFinite(past) ? past : null
        });
    }
    counts.push({ name, presses: presses.length, sky, lots, noLot, edge: beside });
    report(
      info,
      `case=picks place=${name} presses=${presses.length} sky=${sky} lots=${lots} ` +
        `no_lot=${noLot} on_an_edge=${beside}`
    );
    expect(lots, `${name}: lots picked`).toBeGreaterThan(0);
  }
  save(info, 'ground-check.json', { through, counts });
  expect(through).toEqual([]);
});

/** A face this far behind the ground at the pixel is behind the hill. */
const THROUGH_M = 1;
/** A press this near a lot's drawn edge is on it. */
const EDGE_PX = 2;

/** Half the length of the longest building, and more. */
const REACH_M = 400;

type XYZ = [number, number, number];

/** Metres east, south and up from the camera, on the map's flat projection. */
function eyeOf(v: {
  center: LngLat;
  centerM: number;
  zoom: number;
  pitch: number;
  bearing: number;
  fov: number;
  height: number;
}): { toMetres(p: number[]): XYZ } {
  const mercator = ([lng, lat]: number[]): [number, number] => [
    (lng + 180) / 360,
    0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)
  ];
  const worldM = EARTH_CIRCUMFERENCE_M * Math.cos((v.center[1] * Math.PI) / 180);
  const farM = ((v.height / 2 / Math.tan((v.fov * Math.PI) / 360)) * worldM) / (512 * 2 ** v.zoom);
  const [pitch, bearing] = [(v.pitch * Math.PI) / 180, (v.bearing * Math.PI) / 180];
  const [cx, cy] = mercator(v.center);
  const back = Math.sin(pitch) * farM;
  const eye: XYZ = [
    cx * worldM - Math.sin(bearing) * back,
    cy * worldM + Math.cos(bearing) * back,
    v.centerM + Math.cos(pitch) * farM
  ];
  return {
    toMetres(p) {
      const [x, y] = mercator(p);
      return [x * worldM - eye[0], y * worldM - eye[1], p[2] - eye[2]];
    }
  };
}

const cross = (a: XYZ, b: XYZ): XYZ => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const dot = (a: XYZ, b: XYZ) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const less = (a: XYZ, b: XYZ): XYZ => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

function corners(p: Piece, i: number, toMetres: (p: number[]) => XYZ): [XYZ, XYZ, XYZ] {
  const t = p.triangles;
  return [0, 3, 6].map((k) => toMetres([t[i + k], t[i + k + 1], t[i + k + 2]])) as [XYZ, XYZ, XYZ];
}

/** Whether the ray passes near a piece's middle at all: no piece is this far across. */
const nearRay = (ray: XYZ, middle: XYZ): boolean =>
  Math.hypot(...cross(ray, middle)) / Math.hypot(...ray) < REACH_M;

/** Where a ray from the camera first meets the piece, as a share of `ray`; Infinity: nowhere. */
function faceAlong(ray: XYZ, p: Piece, toMetres: (p: number[]) => XYZ): number {
  let first = Infinity;
  for (let i = 0; i < p.triangles.length; i += 9) {
    const [a, b, c] = corners(p, i, toMetres);
    const [ab, ac] = [less(b, a), less(c, a)];
    const n = cross(ray, ac);
    const det = dot(ab, n);
    if (Math.abs(det) < 1e-9) continue;
    const from: XYZ = [-a[0], -a[1], -a[2]];
    const u = dot(from, n) / det;
    const q = cross(from, ab);
    const w = dot(ray, q) / det;
    if (u < 0 || w < 0 || u + w > 1) continue;
    const t = dot(ac, q) / det;
    if (t > 0) first = Math.min(first, t);
  }
  return first;
}

/** How near the ray to the ground passes the piece's edges, metres, before it gets there. */
function missBefore(ray: XYZ, p: Piece, toMetres: (p: number[]) => XYZ): number {
  let near = Infinity;
  for (let i = 0; i < p.triangles.length; i += 9) {
    const three = corners(p, i, toMetres);
    three.forEach((a, k) => {
      const b = three[(k + 1) % 3];
      for (let s = 0; s <= 8; s++) {
        const at = a.map((v, axis) => v + ((b[axis] - v) * s) / 8) as XYZ;
        const along = dot(at, ray) / dot(ray, ray);
        if (along > 1) continue;
        near = Math.min(near, Math.hypot(...less(at, ray.map((v) => v * along) as XYZ)));
      }
    });
  }
  return near;
}

const PAGES: Record<string, { open(page: Page): Promise<void> }> = {
  brush: {
    async open(page) {
      await newVisitor(page);
      await page.goto('/');
      await mapReady(page);
    }
  },
  sim: {
    async open(page) {
      await viewPrefs(page, false);
      await openPaintedCity(page);
    }
  },
  lids: {
    async open(page) {
      await viewPrefs(page, true);
      await page.goto('/');
      await mapReady(page);
      await waitFilled(page);
    }
  },
  history: {
    async open(page) {
      await page.goto('/history');
      await mapReady(page);
      await page.waitForFunction(() => {
        const s = (window as Win).__sfhMap?.timelineSnapshot();
        return !!s && s.looks > 0 && s.pending === 0;
      });
      await page.evaluate((day) => (window as Win).__sfhMap!.setTime(day), HISTORY_DAY);
    }
  }
};

for (const scheme of ['light', 'dark'] as const)
  for (const [name, { open }] of Object.entries(PAGES))
    test(`screenshots: ${name}, ${scheme}`, async ({ page }, info) => {
      test.setTimeout(600_000);
      await page.emulateMedia({ colorScheme: scheme });
      await open(page);
      for (const place of PLACES)
        for (const zoom of ZOOMS) {
          await jump(page, { center: place.center, zoom, pitch: PITCH, bearing: place.bearing });
          await page.screenshot({
            path: info.outputPath(`${place.name}-${name}-z${zoom}-${scheme}.png`),
            animations: 'disabled'
          });
        }
      expect(await page.evaluate(() => !!(window as Win).__sfhMap!.map!.getTerrain())).toBe(true);
    });
