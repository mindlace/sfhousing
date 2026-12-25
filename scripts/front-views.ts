// `npx tsx scripts/front-views.ts <read version> <guessed version> --out <dir> [--only <street,…>]`:
// pictures of the house fronts on the map, from which their look is judged. Twelve streets, then
// four blocks of the same streets where most houses were read from photos, each seen from three
// zooms in the light and the dark theme, from the dataset as it is beside one made with the same
// blocks' readings hidden (`fronts --hide`); a pair a street across the change from zoom 14 tiles to
// zoom 15; and one a named point (`FRONT_DETAILS`), as read, which `--only` leaves out. Writes a PNG
// a view and an index.html, where every picture has the line that opens its view on the map. Builds
// with VITE_E2E=1 and serves both versions, which must be in local R2, on port 4174.
// (docs/dev/house-fronts.md, "Pictures")
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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

/** One part of a front, or one doubt about it, on a house that shows it. */
interface FrontDetail {
  name: string;
  center: [number, number];
  bearing: number;
  theme?: Theme;
}
const detail = (
  name: string,
  center: [number, number],
  bearing: number,
  theme?: Theme
): FrontDetail => ({ name, center, bearing, theme });

export const FRONT_DETAILS: FrontDetail[] = [
  detail('Window frames and cornices in the dark theme', [-122.433933, 37.770574], 171, 'dark'),
  detail('Gables, bays and stairs', [-122.433691, 37.770629], 171),
  detail('Shopfronts and awnings', [-122.435105, 37.760424], -94),
  detail('Arched entries over a stair', [-122.455262, 37.778647], 81),
  detail('Arched doors at the pavement', [-122.441586, 37.801508], -93),
  detail('Balconies', [-122.474766, 37.77744], 87),
  detail('Eaves', [-122.45787, 37.785414], 87),
  detail('A sliver at a lot line, 30th Avenue', [-122.489518, 37.773786], 87),
  detail('The foot of houses on a slope, Hill Street', [-122.428539, 37.755558], 180),
  detail('The long side of a corner house', [-122.443029, 37.793394], 36),
  detail('A Craftsman house', [-122.469338, 37.778448], 87),
  detail('A garage in a half-sunk basement', [-122.469718, 37.77982], -93),
  detail('A balcony over a stair, Greenwich Street', [-122.442083, 37.798259], -8),
  detail('Blank towers before the entry, Orizaba', [-122.462826, 37.720769], -92),
  detail('Floors 4.5 m high', [-122.433934, 37.770583], 171)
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

const slugOf = (name: string): string => name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-');

const view = (
  { name, center, bearing }: FrontStreet,
  zoom: number,
  theme: Theme,
  side: FrontView['side']
): FrontView => ({
  id: `${slugOf(name)}-${theme}-z${zoom}-${side}`,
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

/** One view a named point, as read, at the map's nearest zoom: the page shows its middle. */
export const detailViews = (details: readonly FrontDetail[]): FrontView[] =>
  details.map(({ theme = 'light', ...d }) => ({
    ...view({ ...d, blocks: [] }, 18, theme, 'read'),
    id: `detail-${slugOf(d.name)}`,
    name: d.name
  }));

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

const detailPart = (views: readonly FrontView[]): string =>
  `<section id="details"><h2>Named points</h2>
<p>The middle of each picture, four times as large. Press one for all of it.</p>
<div class="details">${views
    .map(
      (v) =>
        `<figure><a href="${v.id}.png"><img loading="lazy" src="${v.id}.png" alt="${esc(v.name)}"></a>` +
        `<figcaption>${esc(v.name)}<code>${esc(jumpLine(v))}</code></figcaption></figure>`
    )
    .join('\n')}</div></section>`;

/**
 * The page: a part for the named points, then a part a street, a row a view, each picture a link to
 * itself in full. A street or a point with a picture that is not there (`isTaken`) is left out.
 */
export function renderFrontsHtml(
  readVersion: string,
  guessedVersion: string,
  streets: readonly Counted[],
  isTaken: (id: string) => boolean = () => true
): string {
  const shown = streets.filter((s) =>
    [...frontViews([s]), ...changeViews([s])].every((v) => isTaken(v.id))
  );
  const details = detailViews(FRONT_DETAILS).filter((v) => isTaken(v.id));
  const links = shown.map(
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
  .details { display: grid; grid-template-columns: repeat(auto-fill, minmax(28rem, 1fr)); gap: 1rem; }
  figure { margin: 0; } figure a { display: block; overflow: hidden; aspect-ratio: 16 / 10; }
  figure img { transform: scale(4); image-rendering: auto; }
  .line td { padding: 0 4px 1rem 7.3rem; }
</style></head><body>
<h1>House fronts on the map</h1>
<p>Left: dataset ${esc(readVersion)}, as it is. Right: dataset ${esc(guessedVersion)}, made with
these blocks' photo readings hidden, so that every house here is guessed. Press a picture for its
full size. To stand where one was taken, paste the line under it in the browser's console.</p>
<nav>${details.length ? '<a href="#details">Named points</a>' : ''}${links.join('')}</nav>
${details.length ? detailPart(details) : ''}
${shown.map(streetPart).join('\n')}
</body></html>
`;
}

const USAGE =
  'usage: front-views.ts <read version> <guessed version> --out <dir> [--only <street,…>]';

interface Options {
  read: string;
  guessed: string;
  out: string;
  only?: string;
}

/** What the command line asks for; null for one that is not as `USAGE` has it. */
export function optionsOf([read, guessed, ...rest]: string[]): Options | null {
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const [name, value] = [rest[i], rest[i + 1]];
    if (!['--out', '--only'].includes(name) || !value || value.startsWith('--')) return null;
    flags.set(name, value);
  }
  const [out, only] = [flags.get('--out'), flags.get('--only')];
  if (!read || !guessed || read.startsWith('--') || guessed.startsWith('--') || !out) return null;
  return { read, guessed, out, ...(only !== undefined && { only }) };
}

async function main(argv: string[]): Promise<number> {
  const options = optionsOf(argv);
  if (!options) {
    console.error(USAGE);
    return 2;
  }
  const { read, guessed, out, only } = options;
  const streets = streetsNamed(only);
  const built = spawnSync('npm', ['run', 'build'], {
    stdio: 'inherit',
    env: { ...process.env, VITE_E2E: '1' }
  });
  if (built.status !== 0) throw new Error('build failed');
  mkdirSync(out, { recursive: true });
  const views = [
    ...frontViews(streets),
    ...changeViews(streets),
    ...(only === undefined ? detailViews(FRONT_DETAILS) : [])
  ];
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
  // With --only the other streets' pictures are those of an earlier run, where there was one.
  writeFileSync(
    join(out, 'index.html'),
    renderFrontsHtml(read, guessed, streetsNamed(), (id) => existsSync(join(out, `${id}.png`)))
  );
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
