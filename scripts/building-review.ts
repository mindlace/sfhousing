// Review script for the building boxes (docs/dev/building-boxes.md "Review a round"): before and
// after street-level captures of the spec's ten review areas, a phantom-step spot-check sample and
// the stats, as one static page; `--fitted-worst <lockPath>` adds the ten fitted buildings with the
// highest roof error (docs/dev/roof-fits.md). Drives the VITE_E2E build against two dataset
// versions already in local R2.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, type Page } from '@playwright/test';
import { sharedCache } from '../pipeline/lib/cache-root';
import { openDuck } from '../pipeline/lib/duck';
import { readLock } from '../pipeline/lib/lock';
import { roofFitsFileOf } from '../pipeline/lib/roofs/artifact';
import { shortBid } from '../pipeline/lib/towers/drawn';
import { manifestUrl, parseManifest } from '../src/lib/data/manifest';
import type { SfhMapDebug } from '../src/lib/map/debug';
import type { Theme } from '../src/lib/map/types';
import { worstFitted, type WorstFit } from './roof-fit-report';

export interface ReviewView {
  id: string;
  name: string;
  center: [number, number];
  zoom: number;
  pitch: number;
  bearing: number;
  /** Metres the centre is held above the ground under it; none leaves it on the ground. */
  raiseM?: number;
  /** CSS px of padding at the top, which moves the centre half as far down the frame. */
  paddingTop?: number;
}

const view = (
  id: string,
  name: string,
  center: [number, number],
  zoom = 16.5,
  pitch = 65,
  bearing = 0
): ReviewView => ({ id, name, center, zoom, pitch, bearing });

/**
 * The spec's ten review areas. Centres are approximate: nudge one when its buildings are out of
 * frame. The two towers' views sit north of the towers at zoom 16 so their tops stay in frame
 * (checked on the first live build, 2026-11-14).
 */
export const REVIEW_VIEWS: ReviewView[] = [
  view(
    'downtown-rincon',
    'Rincon Hill (Salesforce, 181 Fremont, Millennium)',
    [-122.3958, 37.7908],
    16
  ),
  view('transamerica-fidi', 'Transamerica and the Financial District', [-122.4028, 37.7958], 16),
  view('sutro', 'Sutro Tower', [-122.4528, 37.7552], 16, 65),
  view('civic-center', 'Civic Center (City Hall)', [-122.4193, 37.7793]),
  view('ferry-building', 'Ferry Building', [-122.3937, 37.7955], 17),
  view('ucsf-parnassus', 'UCSF Parnassus', [-122.458, 37.7631], 16),
  view(
    'noe-false-fronts',
    'Noe Valley false fronts (24th-25th, Noe-Sanchez)',
    [-122.431, 37.7505],
    17
  ),
  view('outer-sunset-rows', 'Outer Sunset rowhouses', [-122.49858, 37.7542], 17),
  view('presidio-heights-trees', 'Presidio Heights (tree cover)', [-122.449, 37.7895], 17),
  view('russian-hill-slope', 'Russian Hill slope', [-122.4187, 37.8015], 17, 68),
  // stage 2, fitted roofs
  view(
    'mission-false-fronts',
    'Mission false fronts (24th and Mission)',
    [-122.4132, 37.7543],
    17,
    65
  ),
  view(
    'noe-hillside-houses',
    'Noe Valley detached houses (hillside)',
    [-122.4305, 37.7518],
    17.5,
    60
  ),
  view('oracle-park', 'Oracle Park', [-122.3893, 37.7786]),
  view('california-345', '345 California', [-122.4006, 37.7929])
];

/**
 * `--fitted-worst`: a view on each of the fitted buildings with the highest roof error, in the
 * order given (`fitted-worst-1` is the worst).
 */
export function fittedWorstViews(worst: readonly WorstFit[]): ReviewView[] {
  return worst.map((w, i) =>
    view(
      `fitted-worst-${i + 1}`,
      `Fitted building ${shortBid(w.bid)}, roof error ${w.roofErrorM.toFixed(2)} m`,
      [w.lng, w.lat],
      18,
      55
    )
  );
}

/** The columns of building-roofs.parquet this script reads. */
export interface RoofRow {
  bid: string;
  lng: number;
  lat: number;
  n_step: number;
  n_front: number;
}

export interface ReviewStats {
  buildings: number;
  /** Share of the five `src` values, over all boxes. */
  srcShares: Record<'box' | 'base' | 'front' | 'step' | 'part', number>;
  /** Registration outcome shares, over `boxes.reg.clusters`. */
  reg: Record<
    'survey' | 'fit' | 'none' | 'zero' | 'flagged' | 'frame_nad83' | 'frame_wgs84',
    number
  >;
  /** Fallback buildings over all buildings. */
  fallbackShare: number;
  stepBuildings: number;
  stepBoxes: number;
  frontBuildings: number;
  frontBoxes: number;
  uncoveredDropped: number;
  drops: number;
}

const SRC = ['box', 'base', 'front', 'step', 'part'] as const;
const REG = ['survey', 'fit', 'none', 'zero', 'flagged', 'frame_nad83', 'frame_wgs84'] as const;

/** The review numbers from a build's report.json counts. */
export function reviewStats(report: { counts: Record<string, number> }): ReviewStats {
  const c = report.counts;
  const n = (k: string): number => c[k] ?? 0;
  const ratio = (a: number, b: number): number => (b > 0 ? a / b : 0);
  const boxes = SRC.reduce((a, s) => a + n(`boxes.src.${s}`), 0);
  const fallback = Object.keys(c)
    .filter((k) => k.startsWith('boxes.fallback.'))
    .reduce((a, k) => a + c[k], 0);
  return {
    buildings: n('boxes.buildings'),
    srcShares: Object.fromEntries(SRC.map((s) => [s, ratio(n(`boxes.src.${s}`), boxes)])) as Record<
      (typeof SRC)[number],
      number
    >,
    reg: Object.fromEntries(
      REG.map((k) => [k, ratio(n(`boxes.reg.${k}`), n('boxes.reg.clusters'))])
    ) as Record<(typeof REG)[number], number>,
    fallbackShare: ratio(fallback, n('boxes.buildings')),
    stepBuildings: n('boxes.step.buildings'),
    stepBoxes: n('boxes.src.step'),
    frontBuildings: n('boxes.front.buildings'),
    frontBoxes: n('boxes.src.front'),
    uncoveredDropped: n('boxes.parts.uncovered_dropped'),
    drops: n('tiles.buildings.drops_z14plus')
  };
}

/** The named buildings, in `bids` order; throws naming any bid not in roofs. */
export function pickBuildings(roofs: RoofRow[], bids: string[]): RoofRow[] {
  const byBid = new Map(roofs.map((r) => [r.bid, r]));
  return bids.map((bid) => {
    const r = byBid.get(bid);
    if (!r) throw new Error(`unknown bid ${bid}`);
    return r;
  });
}

/**
 * `n` buildings with steps (or, with kind 'front', false fronts), in a fixed order per version:
 * sorted by md5(bid + version), so a re-run of the same round samples the same buildings.
 */
export function sampleBuildings(
  roofs: RoofRow[],
  version: string,
  n: number,
  kind: 'step' | 'front' = 'step'
): RoofRow[] {
  const key = (r: RoofRow): string =>
    createHash('md5')
      .update(r.bid + version)
      .digest('hex');
  return roofs
    .filter((r) => (kind === 'step' ? r.n_step : r.n_front) > 0)
    .map((r) => ({ r, k: key(r) }))
    .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
    .slice(0, n)
    .map((x) => x.r);
}

const esc = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

/** Relative image name of a sampled building's capture. */
export const sampleImage = (bid: string): string =>
  `sample-${bid.replace(/[^A-Za-z0-9_.-]/g, '_')}.png`;

/** The review page: view pairs, then the sample with a phantom-step column, then the stats. */
export function renderReviewHtml(r: {
  before: string;
  after: string;
  views: ReviewView[];
  sample: RoofRow[];
  stats: ReviewStats;
  tiles: { before: number; after: number };
}): string {
  const pair = (name: string, file: string, extra = ''): string => `
    <figure><figcaption>${esc(name)}${extra}</figcaption>
      <div class="pair">
        <div><b>before</b> ${esc(r.before)}<img loading="lazy" src="before/${file}" alt="before: ${esc(name)}"></div>
        <div><b>after</b> ${esc(r.after)}<img loading="lazy" src="after/${file}" alt="after: ${esc(name)}"></div>
      </div></figure>`;
  const views = r.views.map((v) => pair(v.name, `${v.id}.png`)).join('');
  const sample = r.sample
    .map((s) => {
      const kind = s.n_step > 0 ? `${s.n_step} step(s)` : `${s.n_front} front(s)`;
      const lnglat = `${s.lng.toFixed(5)}, ${s.lat.toFixed(5)}`;
      return `<tr><td>${esc(s.bid)}<br>${kind}<br>${lnglat}</td>
        <td><img loading="lazy" src="before/${sampleImage(s.bid)}" alt="before"></td>
        <td><img loading="lazy" src="after/${sampleImage(s.bid)}" alt="after"></td>
        <td><label><input type="checkbox"> phantom step</label></td></tr>`;
    })
    .join('');
  const s = r.stats;
  const change = r.tiles.before > 0 ? (r.tiles.after - r.tiles.before) / r.tiles.before : 0;
  const rows: [string, string][] = [
    ['buildings', String(s.buildings)],
    ...SRC.map((k): [string, string] => [`src ${k}`, pct(s.srcShares[k])]),
    ['fallback buildings', pct(s.fallbackShare)],
    ...REG.map((k): [string, string] => [`registration ${k}`, pct(s.reg[k])]),
    ['step buildings / boxes', `${s.stepBuildings} / ${s.stepBoxes}`],
    ['front buildings / boxes', `${s.frontBuildings} / ${s.frontBoxes}`],
    ['uncovered area dropped (m2)', String(s.uncoveredDropped)],
    ['tile drops at z14+', String(s.drops)],
    ['buildings.pmtiles before (bytes)', String(r.tiles.before)],
    ['buildings.pmtiles after (bytes)', String(r.tiles.after)],
    ['buildings.pmtiles change', `${change >= 0 ? '+' : ''}${(change * 100).toFixed(1)}%`]
  ];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Building review: ${esc(r.after)}</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 1rem 2rem; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
  img { width: 100%; height: auto; display: block; background: #eee; }
  figure { margin: 0 0 2rem; }
  table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 4px 8px; vertical-align: top; }
  .sample img { width: 480px; }
</style></head><body>
<h1>Building review</h1>
<p>before ${esc(r.before)}, after ${esc(r.after)}</p>
<h2>Review areas</h2>${views}
<h2>Spot-check sample</h2>
<table class="sample"><tr><th>Building</th><th>Before</th><th>After</th><th>Check</th></tr>${sample}</table>
<h2>Stats</h2>
<table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</table>
</body></html>
`;
}

// ---- capture ------------------------------------------------------------------------------------

const PORT = 4174;
const BASE = `http://localhost:${PORT}`;

type Win = Window & { __sfhMap?: SfhMapDebug };

/** wrangler dev serving `version` on PORT; stop() always kills the whole process group. */
async function startServer(version: string): Promise<{ stop: () => void }> {
  if (
    await fetch(`${BASE}/about`).then(
      () => true,
      () => false
    )
  )
    throw new Error(`port ${PORT} is already serving something`);
  const child: ChildProcess = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--port',
      String(PORT),
      '--var',
      'ENVIRONMENT:development',
      '--var',
      `PUBLIC_DATASET_VERSION:${version}`
    ],
    { stdio: 'ignore', detached: true }
  );
  const stop = (): void => {
    try {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    } catch {
      // already gone
    }
  };
  process.once('exit', stop);
  try {
    for (let i = 0; i < 180; i++) {
      if (child.exitCode !== null) throw new Error(`wrangler dev exited (${child.exitCode})`);
      if (
        await fetch(`${BASE}/about`).then(
          (r) => r.ok,
          () => false
        )
      )
        return { stop };
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error('wrangler dev did not start in 180 s');
  } catch (e) {
    stop();
    throw e;
  }
}

/** On a Mac headless Chromium draws in software unless told to use the graphics card. */
const GPU_ARGS = process.platform === 'darwin' ? ['--use-angle=metal', '--enable-gpu'] : [];

/** The captured frame, CSS px. */
export const FRAME = { width: 1280, height: 800 };

type Camera = Pick<ReviewView, 'center' | 'zoom' | 'pitch' | 'bearing'> & {
  padding?: { top: number; right: number; bottom: number; left: number };
};

/**
 * Moves there, and waits until the map is still and every building asked for is drawn. The centre
 * stands on the ground, or at `elevation`, metres above sea level. Gives the centre's elevation.
 */
function moveAndIdle(page: Page, camera: Camera, elevation?: number): Promise<number> {
  return page.evaluate(
    ([to, heldAt]) =>
      new Promise<number>((resolve, reject) => {
        const hook = (window as Win).__sfhMap!;
        const map = hook.map!;
        const t = setTimeout(() => reject(new Error('map did not go idle in 60 s')), 60_000);
        const idle = map.on('idle', () => {
          if (hook.meshStats()?.pending) return map.triggerRepaint();
          clearTimeout(t);
          idle.unsubscribe();
          resolve(map.getCenterElevation());
        });
        map.setCenterClampedToGround(heldAt === undefined);
        map.jumpTo(heldAt === undefined ? to : { ...to, elevation: heldAt });
      }),
    [camera, elevation] as const
  );
}

async function show(page: Page, v: Omit<ReviewView, 'id' | 'name'>): Promise<void> {
  const { center, zoom, pitch, bearing, raiseM = 0, paddingTop } = v;
  const padding =
    paddingTop === undefined ? undefined : { top: paddingTop, right: 0, bottom: 0, left: 0 };
  const camera = { center, zoom, pitch, bearing, ...(padding && { padding }) };
  // The ground's height is known once the terrain there has loaded: go there, then up.
  const groundM = await moveAndIdle(page, camera);
  if (raiseM > 0) await moveAndIdle(page, camera, groundM + raiseM);
}

export interface CaptureOptions {
  theme?: Theme;
  /** The map without what is drawn over its buildings: labels, height limits and stage bars. */
  bare?: boolean;
}

/** Takes off the labels and the stage bars; the height limits are off from the page's start. */
function clearLabels(page: Page): Promise<void> {
  return page.evaluate(() => {
    const { map, setBarMode } = (window as Win).__sfhMap!;
    setBarMode('off');
    for (const { id, type } of map!.getStyle().layers)
      if (type === 'symbol') map!.setLayoutProperty(id, 'visibility', 'none');
  });
}

/** The picture once two in a row are the same: some layers come in after the map is idle. */
async function stillPicture(page: Page): Promise<Buffer> {
  const canvas = page.locator('canvas.maplibregl-canvas');
  let last = await canvas.screenshot();
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(300);
    const next = await canvas.screenshot();
    if (next.equals(last)) return next;
    last = next;
  }
  throw new Error('the picture did not settle');
}

/** Captures every frame of `frames` into `out`; returns the buildings.pmtiles byte size. */
export async function captureVersion(
  version: string,
  out: string,
  frames: { file: string; v: Omit<ReviewView, 'id' | 'name'> }[],
  { theme = 'light', bare = false }: CaptureOptions = {}
): Promise<number> {
  const server = await startServer(version);
  const browser = await chromium.launch({ args: GPU_ARGS });
  try {
    const ctx = await browser.newContext({
      viewport: FRAME,
      deviceScaleFactor: 2,
      colorScheme: theme
    });
    if (bare)
      await ctx.addInitScript(() =>
        localStorage.setItem('sfhousing:view', JSON.stringify({ heightLimits: false }))
      );
    const page = await ctx.newPage();
    await page.goto(`${BASE}/`);
    await page.waitForSelector('[data-testid=map-root][data-state=ready]', { timeout: 30_000 });
    await page.waitForFunction(() => !!(window as Win).__sfhMap?.map);
    // The page's panels sit over the map and beside it: the map takes the whole frame, alone.
    await page.addStyleTag({
      content: `body * { visibility: hidden !important; }
        [data-testid=map-root], [data-testid=map-root] * { visibility: visible !important; }
        [data-testid=map-root] { position: fixed !important; inset: 0 !important;
          width: auto !important; height: auto !important; }
        .maplibregl-control-container { display: none !important; }`
    });
    await page.waitForFunction(({ width, height }) => {
      const canvas = (window as Win).__sfhMap!.map!.getCanvas();
      return canvas.clientWidth === width && canvas.clientHeight === height;
    }, FRAME);
    if (bare) {
      // The simulation's own buildings come in after the map; every picture is to have them.
      await page.waitForFunction(() => (window as Win).__sfhMap!.timelinePending() === 0);
      await clearLabels(page);
    }
    mkdirSync(out, { recursive: true });
    for (const f of frames) {
      await show(page, f.v);
      writeFileSync(join(out, f.file), await stillPicture(page));
    }
    const manifest = parseManifest(await (await fetch(`${BASE}${manifestUrl(version)}`)).json());
    const tiles = `${BASE}${manifest.buildingsTiles}`;
    const head = await fetch(tiles, { method: 'HEAD' });
    const len = Number(head.headers.get('content-length'));
    if (Number.isFinite(len) && len > 0) return len;
    return (await (await fetch(tiles)).arrayBuffer()).byteLength;
  } finally {
    await browser.close();
    server.stop();
  }
}

async function readRoofs(path: string): Promise<RoofRow[]> {
  if (!existsSync(path)) {
    console.warn(`no ${path}: the sample is empty (run the build with the building-boxes lock)`);
    return [];
  }
  const db = await openDuck();
  try {
    return await db.all<RoofRow>(
      `SELECT bid, lng, lat, n_step::INTEGER AS n_step, n_front::INTEGER AS n_front
       FROM read_parquet('${path.replaceAll("'", "''")}') ORDER BY bid`
    );
  } finally {
    db.close();
  }
}

function readReport(version: string): { counts: Record<string, number> } {
  for (const p of [
    `pipeline/out/${version}/report.json`,
    `e2e/fixtures/data/${version}/report.json`
  ]) {
    if (existsSync(p))
      return JSON.parse(readFileSync(p, 'utf8')) as { counts: Record<string, number> };
  }
  console.warn(`no report.json for ${version}: stats are zero`);
  return { counts: {} };
}

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const before = flag(args, '--before');
  const after = flag(args, '--after');
  if (!before || !after) {
    console.error(
      'usage: building-review.ts --before <v> --after <v> [--out <dir>] [--sample 20] ' +
        '[--roofs <parquet>] [--bids a,b,c] [--fitted-worst <lockPath>]'
    );
    process.exit(2);
  }
  const out = flag(args, '--out') ?? `pipeline/.cache/review/${after}`;
  const n = Number(flag(args, '--sample') ?? 20);
  const roofs = await readRoofs(
    flag(args, '--roofs') ?? `pipeline/.cache/derived/${after}/building-roofs.parquet`
  );
  // --bids: the named buildings are captured (zoom 17, pitch 65, as the sample) ahead of it.
  const bids = (flag(args, '--bids') ?? '').split(',').filter(Boolean);
  const named = pickBuildings(roofs, bids);
  const sample = [
    ...named,
    ...[
      ...sampleBuildings(roofs, after, n, 'step'),
      ...sampleBuildings(roofs, after, 10, 'front')
    ].filter((s) => !bids.includes(s.bid))
  ];

  console.log('building (VITE_E2E=1 npm run build)');
  const built = spawnSync('npm', ['run', 'build'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_E2E: '1' }
  });
  if (built.status !== 0) throw new Error('build failed');

  const lockPath = flag(args, '--fitted-worst');
  const fits = lockPath ? roofFitsFileOf(readLock(lockPath), sharedCache().raw, false) : null;
  if (lockPath && (!fits || !existsSync(fits)))
    throw new Error(`no building-roof-fits for ${lockPath}: run npm run pipeline -- roofs`);
  const views = [...REVIEW_VIEWS, ...(fits ? fittedWorstViews(await worstFitted(fits)) : [])];

  const frames = [
    ...views.map((v) => ({ file: `${v.id}.png`, v })),
    ...sample.map((s) => ({
      file: sampleImage(s.bid),
      v: { center: [s.lng, s.lat] as [number, number], zoom: 17, pitch: 65, bearing: 0 }
    }))
  ];
  const tiles = { before: 0, after: 0 };
  tiles.before = await captureVersion(before, join(out, 'before'), frames);
  tiles.after = await captureVersion(after, join(out, 'after'), frames);

  const stats = reviewStats(readReport(after));
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, 'index.html'),
    renderReviewHtml({ before, after, views, sample, stats, tiles })
  );
  writeFileSync(
    join(out, 'stats.json'),
    JSON.stringify({ before, after, tiles, stats, sample: sample.map((s) => s.bid) }, null, 2)
  );
  console.log(`wrote ${join(out, 'index.html')}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().then(
    () => process.exit(0),
    (e: unknown) => {
      console.error(e);
      process.exit(1);
    }
  );
