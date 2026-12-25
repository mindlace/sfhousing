// `npx tsx scripts/front-views.ts <read version> <guessed version> --out <dir> [--only <street,…>]`:
// pictures of the house fronts on the map, from which their look is judged. Twelve streets, then
// four blocks of the same streets where most houses were read from photos, each seen from three
// zooms in the light and the dark theme, from the dataset as it is beside one made with the same
// blocks' readings hidden (`fronts --hide`); and a pair a street across the change from zoom 14
// tiles to zoom 15. Writes a PNG a view and an index.html, where every row carries the line that
// opens its view on the map. Builds with VITE_E2E=1 and serves both versions, which must be in
// local R2, on port 4174. (docs/dev/house-fronts.md, "Pictures")
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Theme } from '../src/lib/map/types';
import { captureVersion, type ReviewView } from './building-review';

export interface FrontStreet {
  name: string;
  center: [number, number];
  /** Which way the camera looks: at the fronts, across the street. */
  bearing: number;
  /** The assessor's blocks whose houses face the camera: what `fronts --hide` is given. */
  blocks: string[];
}

/** The houses of the blocks that face the camera within 150 m of the centre. */
interface Counted extends FrontStreet {
  houses: { read: number; all: number };
}

const street = (
  name: string,
  center: [number, number],
  bearing: number,
  blocks: string[],
  read: number,
  all: number
): Counted => ({ name, center, bearing, blocks, houses: { read, all } });

/** The streets the design's trial drew, from where it saw them. */
export const FRONT_STREETS: Counted[] = [
  street('Waller', [-122.433933, 37.770574], 171, ['0863', '0864', '0865', '0866'], 0, 23),
  street('Palm Avenue', [-122.45771, 37.783217], 87, ['1062', '1039'], 21, 23),
  street('Grove', [-122.445383, 37.774891], 170, ['1196', '1197', '1198'], 0, 16),
  street('11th Avenue', [-122.469553, 37.777554], -93, ['1554', '1633'], 10, 30),
  street('16th Avenue', [-122.473072, 37.754002], 87, ['2052'], 0, 27),
  street('Buena Vista Terrace', [-122.438174, 37.768392], 86, ['2609', '2612'], 0, 23),
  street('Castro', [-122.435088, 37.760032], -95, ['2647', '2695', '2696'], 17, 24),
  street('Lunado Way', [-122.471448, 37.724766], -89, ['6911', '6924'], 0, 16),
  street('Orizaba', [-122.462827, 37.720582], -92, ['6989', '7010'], 0, 19),
  street('Thrift', [-122.460941, 37.717353], 180, ['7055'], 0, 28),
  street('Marina, block 0928', [-122.442093, 37.80188], 171, ['0927', '0928'], 11, 13),
  street('Marina, block 1138', [-122.455152, 37.778177], 81, ['1135', '1138'], 11, 20)
];

/**
 * Blocks of the same streets where most houses were read. The readings hold none for eight of the
 * twelve above, so there both pictures show guesses, and a guess can be held to a photo only here
 * and on the other four.
 */
export const READ_BLOCKS: Counted[] = [
  street('Waller, block 0862', [-122.434444, 37.770749], -9, ['0862'], 10, 13),
  street('Grove, block 1184', [-122.442246, 37.775493], -10, ['1184'], 9, 10),
  street('11th Avenue, block 1653', [-122.469026, 37.774253], 87, ['1653'], 20, 22),
  street('16th Avenue, block 1558', [-122.474769, 37.77768], 87, ['1558'], 19, 22)
];

const THEMES: readonly Theme[] = ['light', 'dark'];
const ZOOMS = [15.5, 17, 18] as const;
/** Either side of zoom 15, where tiles with full fronts take over from zoom 14's plain walls. */
const CHANGE_ZOOMS = [14.4, 15.1] as const;
const SIDES = ['read', 'guessed'] as const;
const PITCH = 60;

export type FrontView = ReviewView & {
  street: string;
  theme: Theme;
  side: (typeof SIDES)[number];
};

const view = (
  { name, center, bearing }: FrontStreet,
  zoom: number,
  theme: Theme,
  side: FrontView['side']
): FrontView => ({
  id: `${name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-')}-${theme}-z${zoom}-${side}`,
  name: `${name}, zoom ${zoom}, ${theme}, ${side}`,
  center,
  zoom,
  pitch: PITCH,
  bearing,
  street: name,
  theme,
  side
});

/** Twelve views a street: light first, then from afar first, the read one before the guessed. */
export const frontViews = (streets: readonly FrontStreet[]): FrontView[] =>
  streets.flatMap((s) =>
    THEMES.flatMap((theme) =>
      ZOOMS.flatMap((zoom) => SIDES.map((side) => view(s, zoom, theme, side)))
    )
  );

/** Two views a street, as read and light: the last of zoom 14's tiles, then the first of 15's. */
export const changeViews = (streets: readonly FrontStreet[]): FrontView[] =>
  streets.flatMap((s) => CHANGE_ZOOMS.map((zoom) => view(s, zoom, 'light', 'read')));

/** What to paste in the browser's console to stand where a picture was taken. */
export const jumpLine = ({
  center,
  zoom,
  pitch,
  bearing
}: Pick<ReviewView, 'center' | 'zoom' | 'pitch' | 'bearing'>): string =>
  `__sfhMap.map.jumpTo({ center: [${center.join(', ')}], zoom: ${zoom}, pitch: ${pitch}, bearing: ${bearing} })`;

/** The streets of `--only`, by name and in the page's order, or all of them. */
export function streetsNamed(only?: string): Counted[] {
  const all = [...FRONT_STREETS, ...READ_BLOCKS];
  if (only === undefined) return all;
  // A name can hold a comma ("Marina, block 0928"): its block names it as well.
  const keysOf = ({ name }: FrontStreet): string[] =>
    name.includes(', block ') ? [name.split(', block ')[1]] : [name.toLowerCase()];
  const asked = only
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const known = new Set(all.flatMap(keysOf));
  const unknown = asked.filter((s) => !known.has(s));
  if (unknown.length || !asked.length)
    throw new Error(`--only ${only}: no such street: ${unknown.join(', ')}`);
  return all.filter((s) => keysOf(s).some((key) => asked.includes(key)));
}

const esc = (s: string): string =>
  s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const picture = ({ id, name }: FrontView): string =>
  `<td><a href="${id}.png"><img loading="lazy" src="${id}.png" alt="${esc(name)}"></a></td>`;

function row(kind: 'pair' | 'change', label: string, views: FrontView[], opens: FrontView[]) {
  const lines = opens.map((v) => `<code>${esc(jumpLine(v))}</code>`).join('');
  return (
    `<tr class="${kind}"><th>${label}</th>${views.map(picture).join('')}</tr>` +
    `<tr class="line"><td colspan="3">${lines}</td></tr>`
  );
}

function readNote({ houses: { read, all } }: Counted): string {
  if (read === 0)
    return `None of the ${all} houses here was read from a photo: both pictures show guesses.`;
  return `${read} of ${all} houses here were read from photos.`;
}

function streetPart(s: Counted): string {
  const views = frontViews([s]);
  const pairs = THEMES.flatMap((theme) =>
    ZOOMS.map((zoom) => {
      const pair = views.filter((v) => v.theme === theme && v.zoom === zoom);
      return row('pair', `${theme}<br>zoom ${zoom}`, pair, pair.slice(0, 1));
    })
  );
  const change = changeViews([s]);
  return `<section class="street" id="${view(s, 18, 'light', 'read').id}">
<h2>${esc(s.name)}</h2>
<p>${readNote(s)}</p>
<table><tr><th></th><th>As it is</th><th>Guessed, readings hidden</th></tr>
${pairs.join('\n')}
<tr><th></th><th>Zoom ${CHANGE_ZOOMS[0]}</th><th>Zoom ${CHANGE_ZOOMS[1]}</th></tr>
${row('change', 'the change<br>between tiles', change, change)}
</table></section>`;
}

/** The page: a part a street, a row a view, each picture a link to itself in full. */
export function renderFrontsHtml(
  readVersion: string,
  guessedVersion: string,
  streets: readonly Counted[]
): string {
  const links = streets.map(
    (s) => `<a href="#${view(s, 18, 'light', 'read').id}">${esc(s.name)}</a>`
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>House fronts on the map</title>
<style>
  body { font: 15px system-ui, sans-serif; margin: 1rem; }
  nav { display: flex; flex-wrap: wrap; gap: .4rem 1rem; margin: 1rem 0; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  tr > th:first-child { width: 7rem; } th { text-align: left; padding: 4px; }
  td { padding: 4px; } img { width: 100%; aspect-ratio: 16 / 10; display: block; background: #eee; }
  code { display: block; font-size: 12px; user-select: all; }
  .line td { padding: 0 4px 1rem 7.3rem; }
</style></head><body>
<h1>House fronts on the map</h1>
<p>Left: dataset ${esc(readVersion)}, as it is. Right: dataset ${esc(guessedVersion)}, made with
these blocks' photo readings hidden, so that every house here is guessed. Press a picture for its
full size. To stand where one was taken, paste the line under it in the browser's console.</p>
<nav>${links.join('')}</nav>
${streets.map(streetPart).join('\n')}
</body></html>
`;
}

const USAGE =
  'usage: front-views.ts <read version> <guessed version> --out <dir> [--only <street,…>]';

async function main(argv: string[]): Promise<number> {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const [read, guessed] = argv;
  const out = flag('--out');
  if (!read || !guessed || read.startsWith('--') || guessed.startsWith('--') || !out) {
    console.error(USAGE);
    return 2;
  }
  const streets = streetsNamed(flag('--only'));
  const built = spawnSync('npm', ['run', 'build'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_E2E: '1' }
  });
  if (built.status !== 0) throw new Error('build failed');
  mkdirSync(out, { recursive: true });
  const views = [...frontViews(streets), ...changeViews(streets)];
  for (const side of SIDES)
    for (const theme of THEMES)
      await captureVersion(
        side === 'read' ? read : guessed,
        out,
        views
          .filter((v) => v.side === side && v.theme === theme)
          .map((v) => ({ file: `${v.id}.png`, v })),
        { theme, bare: true }
      );
  // The page always has every street: with --only, the others' pictures are those of the last run.
  writeFileSync(join(out, 'index.html'), renderFrontsHtml(read, guessed, streetsNamed()));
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
