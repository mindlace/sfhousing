// `npx tsx scripts/tower-views.ts <version> --out <dir> [--only <lot,…>] [--zooms <zoom,…>]`:
// pictures of the hand-made towers (pipeline/towers/) on the map, to look at and to compare two
// runs by. Each tower is seen at every zoom named, or at a zoom for each of the tiles it is in, z13
// to z15, and two closer; from above and tilted, in the light and the dark theme, with no labels,
// height limits or stage bars over it. Writes a PNG a view and an index.html with a row a tower.
// Builds with VITE_E2E=1 and serves <version>, which must be in local R2, on port 4174.
// (docs/dev/lot-solids.md, "Hand-made towers")
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import proj4 from 'proj4';
import { shortBid } from '../pipeline/lib/towers/drawn';
import { readShapeFiles, TOWERS_DIR, type ShapeFile } from '../pipeline/lib/towers/shape';
import { solidMeshes } from '../pipeline/lib/towers/solids';
import { EARTH_CIRCUMFERENCE_M } from '../src/lib/data/mesh-grid';
import type { Theme } from '../src/lib/map/types';
import { captureVersion, FRAME, type ReviewView } from './building-review';

/** The shape files' frame, EPSG:7131. */
const EPSG_7131 =
  '+proj=tmerc +lat_0=37.75 +lon_0=-122.45 +k=1.000007 +x_0=48000 +y_0=24000 +ellps=GRS80 +units=m +no_defs';

const THEMES: readonly Theme[] = ['light', 'dark'];
const TILTS = [
  { name: 'level', pitch: 0 },
  { name: 'tilted', pitch: 60 }
] as const;
/** From where a tower is a mark on the skyline to where it fills the frame. */
const ZOOMS: readonly number[] = [13, 14.5, 15.5, 16.6, 18];

/** MapLibre's camera stands 1.5 frame heights from the centre, in the pixels of the zoom. */
const CAMERA_PX = 1.5 * FRAME.height;
/** The furthest a tower's top or foot may be from the middle of the frame: 60 px of margin. */
const REACH_PX = FRAME.height / 2 - 60;
/** From above, the least share of the camera's distance left between it and a tower's top. */
const LEVEL_CLEAR = 0.5;

export type TowerView = ReviewView & { theme: Theme };

/** Metres above its ground. */
export function towerHeightM({ shape }: ShapeFile): number {
  let top = 0;
  for (const { mesh } of solidMeshes(shape))
    for (let i = 2; i < mesh.positions.length; i += 3) top = Math.max(top, mesh.positions[i]);
  return top;
}

/**
 * How to hold a tower in the frame. The centre stays on the ground, as a visitor's does, and moves
 * down the frame so that the tower is in the middle of it. Where the tower is too tall for that, or
 * the camera would be inside it, the centre is raised until the top is in the frame.
 */
function framing(
  heightM: number,
  zoom: number,
  pitch: number,
  lat: number
): Pick<ReviewView, 'raiseM' | 'paddingTop'> {
  const metresPerPx = (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / 512 / 2 ** zoom;
  const heightPx = heightM / metresPerPx;
  if (pitch === 0)
    return {
      raiseM: Math.max(0, heightPx - LEVEL_CLEAR * CAMERA_PX) * metresPerPx,
      paddingTop: 0
    };
  const [sin, cos] = [Math.sin((pitch * Math.PI) / 180), Math.cos((pitch * Math.PI) / 180)];
  const depth = CAMERA_PX - heightPx * cos;
  const seenPx = depth > 0 ? (CAMERA_PX * heightPx * sin) / depth : Infinity;
  if (seenPx <= 2 * REACH_PX) return { raiseM: 0, paddingTop: seenPx };
  const abovePx = (REACH_PX * CAMERA_PX) / (CAMERA_PX * sin + REACH_PX * cos);
  return { raiseM: (heightPx - abovePx) * metresPerPx, paddingTop: 0 };
}

/** Four views a zoom of each tower, in the files' order: light first, then from above first. */
export function towerViews(
  files: Iterable<ShapeFile>,
  zooms: readonly number[] = ZOOMS
): TowerView[] {
  return [...files].flatMap((file) => {
    const center = proj4(EPSG_7131, 'EPSG:4326', file.frame.origin) as [number, number];
    const heightM = towerHeightM(file);
    const tower = `${file.lots[0]}-${shortBid(file.bid)}`;
    const name = file.name?.text ?? `Lot ${file.lots[0]}`;
    return THEMES.flatMap((theme) =>
      TILTS.flatMap(({ name: tilt, pitch }) =>
        zooms.map((zoom) => ({
          id: `${tower}-${theme}-${tilt}-z${zoom}`,
          name: `${name}, zoom ${zoom}, ${tilt}, ${theme}`,
          center,
          zoom,
          pitch,
          bearing: 0,
          ...framing(heightM, zoom, pitch, center[1]),
          theme
        }))
      )
    );
  });
}

/** The files on the lots of `--only`, or all of them; a lot with no file is an error. */
export function shapesNamed(files: Iterable<ShapeFile>, only?: string): ShapeFile[] {
  const all = [...files];
  if (only === undefined) return all;
  const lots = only.split(',').filter(Boolean);
  const unknown = lots.filter((lot) => !all.some((f) => f.lots.includes(lot)));
  if (unknown.length) throw new Error(`no shape file stands on ${unknown.join(', ')}`);
  return all.filter((f) => f.lots.some((lot) => lots.includes(lot)));
}

/** The zooms of `--zooms`, in its order, or the usual ones. */
export function zoomsNamed(zooms?: string): readonly number[] {
  if (zooms === undefined) return ZOOMS;
  const named = zooms.split(',').map((z) => (z.trim() ? Number(z) : NaN));
  const isZoom = (z: number) => z >= 0 && z <= 22;
  if (!named.every(isZoom)) throw new Error(`--zooms ${zooms}: not a list of map zooms`);
  return [...new Set(named)];
}

const esc = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/** The contact sheet: a row a tower, a column a view, each picture a link to itself in full. */
export function renderTowersHtml(
  version: string,
  files: readonly ShapeFile[],
  zooms: readonly number[] = ZOOMS
): string {
  const columns = THEMES.flatMap((theme) =>
    TILTS.flatMap((tilt) => zooms.map((zoom) => `<th>zoom ${zoom}, ${tilt.name}, ${theme}</th>`))
  );
  const rows = files.map((file) => {
    const pictures = towerViews([file], zooms).map(
      ({ id, name }) =>
        `<td><a href="${id}.png"><img loading="lazy" src="${id}.png" alt="${esc(name)}"></a></td>`
    );
    const lots = `lots ${file.lots.join(', ')}`;
    const title = file.name ? `${esc(file.name.text)}<br>${lots}` : lots;
    return `<tr class="tower"><th>${title}</th>${pictures.join('')}</tr>`;
  });
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Towers: ${esc(version)}</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 1rem; }
  img { width: 400px; height: 250px; display: block; background: #eee; }
  table { border-collapse: collapse; } td, th { border: 1px solid #ccc; padding: 4px; }
  tr > th:first-child { position: sticky; left: 0; background: #fff; min-width: 9rem; }
</style></head><body>
<h1>Towers on the map</h1>
<p>dataset ${esc(version)}</p>
<table><tr><th>Tower</th>${columns.join('')}</tr>
${rows.join('\n')}
</table>
</body></html>
`;
}

const USAGE = 'usage: tower-views.ts <version> --out <dir> [--only <lot,…>] [--zooms <zoom,…>]';

async function main(argv: string[]): Promise<number> {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const [version, out] = [argv[0], flag('--out')];
  if (!version || version.startsWith('--') || !out) {
    console.error(USAGE);
    return 2;
  }
  const files = shapesNamed(readShapeFiles(TOWERS_DIR).values(), flag('--only'));
  const zooms = zoomsNamed(flag('--zooms'));
  const built = spawnSync('npm', ['run', 'build'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_E2E: '1' }
  });
  if (built.status !== 0) throw new Error('build failed');
  mkdirSync(out, { recursive: true });
  for (const theme of THEMES) {
    const views = towerViews(files, zooms).filter((v) => v.theme === theme);
    await captureVersion(
      version,
      out,
      views.map((v) => ({ file: `${v.id}.png`, v })),
      { theme, bare: true }
    );
  }
  writeFileSync(join(out, 'index.html'), renderTowersHtml(version, files, zooms));
  console.log(`wrote ${join(out, 'index.html')}`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e);
      process.exit(1);
    }
  );
