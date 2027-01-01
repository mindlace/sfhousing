// Stand-ins for the build's parts that write a few small files, so that a test can build the
// mini lock as live data in no time and count which parts ran. A test file mocks the three modules
// and the invariants with them, and a site with `site`.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GroupName } from '../../groups/declare';
import type { GroupInput, MapPart, SharedPart, SimulationPart } from '../../groups/part';
import { recordText, type GroupList, type SavedRecord } from '../../groups/saved';
import { FRONTS_ID } from '../../lib/fronts/artifact';
import type { InvariantResult } from '../../lib/invariant-result';
import { readLock } from '../../lib/lock';
import { SOLIDS_ID } from '../../lib/solids/artifact';
import type { BuildOpts } from '../../steps/build';
import { MINI } from '../helpers';

type Part = 'shared' | GroupName;

export const fake = {
  /** The parts that ran, in order. */
  ran: [] as Part[],
  /** The folders the invariants ran on. */
  checked: [] as string[],
  /** What a part does on top of its files. */
  also: {} as Partial<Record<Part, (i: { outDir?: string }) => void>>,
  /** The text in the building tiles. */
  tiles: 'tiles',
  /** What the map says of the decks.bin it writes; without it, it writes none. */
  decks: undefined as MapPart['decks']
};

export function resetFakes(): void {
  fake.ran = [];
  fake.checked = [];
  fake.also = {};
  fake.tiles = 'tiles';
  fake.decks = undefined;
}

function write(dir: string, files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
}

export async function runShared(): Promise<SharedPart> {
  fake.ran.push('shared');
  fake.also.shared?.({});
  return { counts: { 'parcels.emitted': 1 }, warnings: ['one lot'], timings: { sql: 1 } };
}

export async function runSimulation(i: GroupInput, shared: SharedPart): Promise<SimulationPart> {
  fake.ran.push('simulation');
  write(i.outDir, {
    'neighborhoods.geojson': '{"n":1}',
    'transit.json': '{"t":1}',
    'parcels/10_20.json': '{"p":1}'
  });
  write(i.workingDir, {
    'record-targets.json': '{"r":1}',
    'project-histories.json': '{"h":1}',
    'permits.parquet': 'permits'
  });
  fake.also.simulation?.(i);
  return {
    counts: { ...shared.counts, 'units.total': 5 },
    warnings: [...shared.warnings, 'simulation: one row'],
    sharedWarnings: shared.warnings.length,
    timings: { scenario: 7 },
    chunks: [
      {
        cellId: '10_20',
        bbox: [-122.5, 37.7, -122.4, 37.8],
        path: 'parcels/10_20.json',
        parcelCount: 1,
        rawBytes: 7,
        gzipBytes: 7
      }
    ],
    reencodeIdentical: true,
    checks: [{ id: 'V20', ok: true, detail: 'one project' }],
    wrote: { transit: true, scenarios: false, policy: false, options: false, cars: false }
  };
}

export async function runMap(i: GroupInput, shared: SharedPart): Promise<MapPart> {
  fake.ran.push('map');
  write(i.outDir, {
    'buildings.pmtiles': fake.tiles,
    'basemap.pmtiles': 'basemap',
    'fonts/OFL.txt': 'licence',
    'fonts/NotoSans-Regular/0-255.pbf': 'regular',
    'fonts/NotoSans-Medium/0-255.pbf': 'medium',
    'fonts/NotoSans-Italic/0-255.pbf': 'italic',
    ...(fake.decks ? { 'decks.bin': 'decks' } : {})
  });
  write(i.workingDir, { 'render-pieces.parquet': 'pieces' });
  fake.also.map?.(i);
  return {
    counts: { ...shared.counts, 'tiles.buildings.bytes': 5 },
    warnings: [...shared.warnings, 'map: one tower'],
    sharedWarnings: shared.warnings.length,
    timings: { tiles: 9 },
    overtureContrib: [{ dataset: 'OpenStreetMap', n: 3 }],
    wrote: { meshTiles: false, ground: false },
    ...(fake.decks ? { decks: fake.decks } : {})
  };
}

export async function checkDataset(dir: string): Promise<InvariantResult[]> {
  fake.checked.push(dir);
  return [{ id: 'V1', ok: true, detail: 'one home' }];
}

/** What a map says of its decks. */
export const DECKS: NonNullable<MapPart['decks']> = {
  bounds: [-122.53, 37.68, -122.33, 37.84],
  lists: {
    workedOutLongest: [{ id: 'w1', paint: 'path', metres: 9, lngLat: [-122.4, 37.7] }],
    notSeen: [],
    lowCrossings: []
  }
};

/** A site that serves `files` by path, and 404 for the rest; `asked` lists what was asked for. */
export function site(files: Record<string, string | Uint8Array> = {}): {
  asked: string[];
  fetchImpl: typeof fetch;
} {
  const asked: string[] = [];
  return {
    asked,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      asked.push(url.pathname + url.search);
      const body = files[url.pathname];
      return body === undefined
        ? new Response('Not found', { status: 404 })
        : new Response(body as BodyInit);
    }
  };
}

/** What a site serves once every group kept under the cache folder `cache` is published. */
export function publishedFrom(cache: string): Record<string, string | Uint8Array> {
  const files: Record<string, string | Uint8Array> = {};
  for (const group of readdirSync(join(cache, 'products'))) {
    for (const key of readdirSync(join(cache, 'products', group))) {
      const dir = join(cache, 'products', group, key);
      const { list } = JSON.parse(readFileSync(join(dir, 'group.json'), 'utf8')) as {
        list: GroupList;
      };
      files[`/data/groups/${group}/${key}.json`] = JSON.stringify(list);
      for (const f of list.files) files[f.url] = readFileSync(join(dir, 'files', f.name));
      for (const f of list.checkFiles) files[f.url] = readFileSync(join(dir, 'working', f.name));
    }
  }
  return files;
}

/** What every list says at least of the machine that made it. */
export const MADE_WITH = { node: '24.0.0', platform: 'darwin-arm64' };

export const tmp = (name: string): string => mkdtempSync(join(tmpdir(), `sfh-${name}-`));

/** Points the shared cache at a new folder. */
export function newCache(): string {
  const cache = tmp('products');
  process.env.SFH_CACHE_DIR = cache;
  return cache;
}

/**
 * The mini lock as a live one, with the entry `refetched` as if fetched again: without its house
 * fronts, which no live build takes, and with its solids as made without them.
 */
export function liveLock(refetched?: string): string {
  const lock = readLock(join(MINI, 'sources.lock.json'));
  const path = join(tmp('lock'), 'sources.lock.json');
  const sources = lock.sources
    .filter((s) => s.id !== FRONTS_ID)
    .map((s) => (s.id === refetched ? { ...s, retrievedAt: '2026-10-01T00:00:00.000Z' } : s))
    .map((s) => {
      const upstreamVersion = s.upstreamVersion.replace(
        / building-fronts=\w{12}/,
        ' building-fronts=-'
      );
      return s.id === SOLIDS_ID ? { ...s, upstreamVersion } : s;
    });
  writeFileSync(path, JSON.stringify({ ...lock, sources }));
  return path;
}

/** Options of a build of the mini lock as live data, into folders of its own. */
export function liveBuild(over: Partial<BuildOpts> = {}): BuildOpts & { lines: string[] } {
  const outRoot = tmp('out');
  const lines: string[] = [];
  return {
    lockPath: liveLock(),
    rawDir: join(MINI, 'raw'),
    rawByName: true,
    outRoot,
    derivedRoot: tmp('derived'),
    builtAt: '2026-10-10T00:00:00.000Z',
    fetchImpl: site().fetchImpl,
    log: (line) => void lines.push(line),
    lines,
    ...over
  };
}

/** Every file under `dir` with its text, the report without its timings and what was reused. */
export function contents(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const e of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    const text = readFileSync(path, 'utf8');
    if (e.name === 'report.json') {
      const { timings: _, groupsFrom: __, ...report } = JSON.parse(text) as Record<string, unknown>;
      files[e.name] = JSON.stringify(report);
    } else files[path.slice(dir.length + 1)] = text;
  }
  return files;
}

/** Changes a kept group's `group.json` as if the group had been saved so. */
export function resaved(dir: string, edit: (list: GroupList) => void): void {
  const file = join(dir, 'group.json');
  const { sha256: _, ...record } = JSON.parse(readFileSync(file, 'utf8')) as {
    sha256: string;
    list: GroupList;
    hasWorkingFiles: boolean;
    working: SavedRecord['working'];
  };
  edit(record.list);
  writeFileSync(file, recordText(record));
}

/** The one key kept of a group in the cache folder `cache`. */
export function keptKey(cache: string, group: GroupName): string {
  const keys = readdirSync(join(cache, 'products', group)).filter((k) => !k.startsWith('.'));
  if (keys.length !== 1) throw new Error(`${keys.length} copies of ${group} are kept`);
  return keys[0];
}
