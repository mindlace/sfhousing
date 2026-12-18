/**
 * The history page's build command (docs/dev/history-page.md, "Building the file").
 *
 *   build [--from <origin> | --dataset <dir>] [--version <v>] [--out <dir>]
 *     The committed history (reference/data) and a dataset into <out>/<key>/: history.json,
 *     panel/<n>.json and report.md. --dataset reads a built dataset directory; otherwise the
 *     version (default: the tree's) is read from <origin> (default production) by plain GETs into
 *     the cache outside the repository. Uploads nothing.
 *   load-local <dir>
 *     A key's folder, or a folder of them, into the local bucket under history/<key>/ (load.ts).
 *   upload <key folder> [--really-upload]
 *     Prints what would go to the remote bucket and sends nothing; only --really-upload sends.
 *   fixture
 *     The hand-built file (src/lib/history/fixtures/hand.json and hand-panel.json, its bucket 0)
 *     into e2e/fixtures/history/<key>/ as the browser tests serve it, any other key's folder
 *     there removed.
 */
import { CAMPUS_LOTS, type CampusLot } from './campus-lots';
import { OUTLIVES, type Outlives } from './outlives';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { cacheRoot } from '../../pipeline/lib/cache-root';
import { treeDatasetVersion } from '../../pipeline/lib/version';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import type { DayText } from '../../src/lib/history/days';
import { historyFeed } from '../../src/lib/history/feed';
import { stalledDrawnOnce } from '../../src/lib/history/feed-check';
import { parseHistoryFile, type HistoryFile } from '../../src/lib/history/file';
import { planHistory } from '../../src/lib/history/lots';
import { datasetFiles, versionOfDir, type DatasetFiles } from './dataset';
import { panelBuckets } from './panel';
import { buildRecord, committedRecordDate, historyInputOf, type HistoryInput } from './record';
import { historyReport } from './report';
import { lotsOfRecord, overlapsOf, shapesOf, shapesReport, type ShapeNotes } from './shapes';
import { tileBuildings, tileTwins } from './tiles';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_ORIGIN = 'https://sfhousing.mindlace.net';
/** Git-ignored, and no input to the dataset version. */
const DEFAULT_OUT = join(REPO_ROOT, 'scratch', 'history-page');

/** The files a key covers: those the page reads. The report is the builder's own. */
const SERVED = (path: string) => path === 'history.json' || /^panel\/\d+\.json$/.test(path);

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/**
 * The folder the files are published under: the first 16 hex of the sha256 of the listing of the
 * served files (history.json and panel/*.json), one line per file sorted by path,
 * `<sha256 of the file>  <path>`, as `sha256sum` prints it. The report does not count.
 */
export function folderKey(files: { path: string; bytes: Uint8Array }[]): string {
  const listing = files
    .filter((f) => SERVED(f.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((f) => `${sha256(f.bytes)}  ${f.path}\n`)
    .join('');
  return sha256(new TextEncoder().encode(listing)).slice(0, 16);
}

export interface BuiltFile {
  /** Relative to the key's folder. */
  path: string;
  bytes: number;
  gzipBytes: number;
}

/** The dataset's lot records for the lots named, from every chunk. */
function lotRecords(dataset: DatasetFiles, wanted: Set<string>): Map<string, ParcelRecord> {
  const out = new Map<string, ParcelRecord>();
  for (const c of dataset.manifest.chunks)
    for (const rec of dataset.records(c.cellId)) if (wanted.has(rec.id)) out.set(rec.id, rec);
  return out;
}

/** Every file under `dir`, relative, sorted. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)))
    .sort();
}

/**
 * Writes the files into a temporary folder beside `<out>/<key>` and renames it at the end, so a
 * key's folder is whole or absent. A folder already there must hold the same served files, byte
 * for byte: that is success, and its report is replaced; anything else is an error and nothing is
 * changed.
 */
function writeWhole(out: string, key: string, contents: { path: string; bytes: Uint8Array }[]) {
  const dir = join(out, key);
  if (existsSync(dir)) {
    const served = contents.filter((c) => SERVED(c.path));
    const have = filesUnder(dir).filter(SERVED);
    const want = served.map((c) => c.path).sort();
    const same =
      have.length === want.length &&
      have.every((p, i) => p === want[i]) &&
      served.every((c) => Buffer.from(c.bytes).equals(readFileSync(join(dir, c.path))));
    if (!same) throw new Error(`${dir} exists and differs from this build; nothing was written`);
    // The served files are the same: the report, the builder's own, is replaced whole.
    for (const c of contents.filter((c) => !SERVED(c.path))) {
      const temporary = join(dir, `.${c.path}-${process.pid}`);
      writeFileSync(temporary, c.bytes);
      renameSync(temporary, join(dir, c.path));
    }
    return dir;
  }
  mkdirSync(out, { recursive: true });
  const temporary = mkdtempSync(join(out, `.${key}-`));
  try {
    for (const c of contents) {
      mkdirSync(dirname(join(temporary, c.path)), { recursive: true });
      writeFileSync(join(temporary, c.path), c.bytes);
    }
    renameSync(temporary, dir);
  } catch (err) {
    rmSync(temporary, { recursive: true, force: true });
    throw err;
  }
  return dir;
}

/**
 * Builds the page file, its panel buckets and the report from `input` and `dataset`, checks the
 * file against the contract, and writes them whole under `<out>/<key>/`. The same inputs give the
 * same bytes, so the same key.
 */
export async function buildHistory(o: {
  input: HistoryInput;
  recordDate: DayText;
  dataset: DatasetFiles;
  out: string;
  /** The lots counted shared by hand (ruling R81); each must be in the file. */
  campus?: CampusLot[];
  /** The buildings a neighbour's demolition does not end (ruling R85); each must be in the file. */
  outlives?: Outlives[];
}): Promise<{
  key: string;
  dir: string;
  files: BuiltFile[];
  notes: ShapeNotes;
  file: HistoryFile;
  largestOverlapM2: number;
}> {
  const record = buildRecord(o.input, o.recordDate);
  const lots = new Set(lotsOfRecord(record));
  const parcels = lotRecords(o.dataset, lots);
  const tiles = await tileBuildings(o.dataset.tiles, lots);
  const { shapes, notes } = shapesOf(record, parcels, tiles, o.dataset.manifest.datasetVersion, {
    campus: o.campus ?? CAMPUS_LOTS,
    outlives: o.outlives ?? OUTLIVES,
    twins: await tileTwins(o.dataset.tiles, lots)
  });
  const file: HistoryFile = { record, shapes };
  parseHistoryFile(file);
  // The map's input itself: every stalled building drawn once (ruling R92).
  const plan = planHistory(file);
  const faults = stalledDrawnOnce(file, plan, historyFeed(file, plan));
  if (faults.length > 0)
    throw new Error(`history feed: ${faults.length} faults, ${faults.slice(0, 3).join('; ')}`);
  const overlaps = overlapsOf(file);
  const text = (t: string) => new TextEncoder().encode(t);
  const contents = [{ path: 'history.json', bytes: text(JSON.stringify(file)) }];
  for (const [bucket, projects] of panelBuckets(o.input, record))
    contents.push({ path: `panel/${bucket}.json`, bytes: text(JSON.stringify(projects)) });
  contents.push({
    path: 'report.md',
    bytes: text(
      historyReport(file, o.input.cityCounts()) +
        '\n' +
        shapesReport(record, shapes, notes, overlaps)
    )
  });
  const key = folderKey(contents);
  const dir = writeWhole(o.out, key, contents);
  const files = contents.map((c) => ({
    path: c.path,
    bytes: c.bytes.length,
    gzipBytes: gzipSync(c.bytes, { level: 9 }).length
  }));
  return { key, dir, files, notes, file, largestOverlapM2: overlaps[0]?.areaM2 ?? 0 };
}

/** The hand-built file and its one panel bucket, and where the browser tests read them. */
export const HAND_FIXTURE = {
  history: join(REPO_ROOT, 'src', 'lib', 'history', 'fixtures', 'hand.json'),
  panel: join(REPO_ROOT, 'src', 'lib', 'history', 'fixtures', 'hand-panel.json'),
  out: join(REPO_ROOT, 'e2e', 'fixtures', 'history')
};

/**
 * The hand-built file's served files, byte for byte: `history.json` and `panel/0.json`, and their
 * key (`folderKey`).
 */
export function handFixture(o: { history: string; panel: string } = HAND_FIXTURE): {
  key: string;
  files: { path: string; bytes: Uint8Array }[];
} {
  const files = [
    { path: 'history.json', bytes: new Uint8Array(readFileSync(o.history)) },
    { path: 'panel/0.json', bytes: new Uint8Array(readFileSync(o.panel)) }
  ];
  return { key: folderKey(files), files };
}

/**
 * Writes the hand-built file under `<out>/<key>/` and removes every other key's folder in `out`,
 * so the folder holds the one the browser tests load. Returns the key.
 */
export function writeHandFixture(o: { history: string; panel: string; out: string }): string {
  const { key, files } = handFixture(o);
  if (existsSync(o.out))
    for (const d of readdirSync(o.out, { withFileTypes: true }))
      if (d.isDirectory() && /^[0-9a-f]{16}$/.test(d.name) && d.name !== key)
        rmSync(join(o.out, d.name), { recursive: true, force: true });
  writeWhole(o.out, key, files);
  return key;
}

export type BuildArgs = { from?: string; dataset?: string; version?: string; out: string };

/** The build command's flags, or the reason they are refused. */
export function parseBuildArgs(argv: string[]): BuildArgs | { error: string } {
  const args: BuildArgs = { out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!['--from', '--dataset', '--version', '--out'].includes(flag))
      return { error: `unknown argument ${flag}` };
    if (value === undefined || value === '' || value.startsWith('--'))
      return { error: `${flag} needs a value` };
    if (flag === '--from') args.from = value;
    else if (flag === '--dataset') args.dataset = resolve(value);
    else if (flag === '--version') args.version = value;
    else args.out = resolve(value);
    i++;
  }
  if (args.from !== undefined && args.dataset !== undefined)
    return { error: '--from and --dataset cannot both be given' };
  return args;
}

const USAGE = [
  'usage: cli.ts build [--from <origin> | --dataset <dir>] [--version <v>] [--out <dir>]',
  '       cli.ts load-local <key folder | folder of key folders>',
  '       cli.ts upload <key folder> [--really-upload]   (without the flag nothing is sent)',
  '       cli.ts fixture'
].join('\n');

const megabytes = (n: number) => `${(n / 1e6).toFixed(2)} MB`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'upload') {
    // Imported here: load.ts imports folderKey from this file.
    const { uploadCommand } = await import('./load');
    return uploadCommand(rest);
  }
  if (command === 'load-local') {
    const { keyFolders, loadLocal } = await import('./load');
    if (rest.length !== 1 || rest[0].startsWith('-')) {
      console.error(USAGE);
      return 2;
    }
    for (const dir of keyFolders(rest[0])) {
      loadLocal(dir, basename(dir));
      console.log(`Loaded ${dir} into local R2 under history/${basename(dir)}/`);
    }
    return 0;
  }
  if (command === 'fixture') {
    if (rest.length > 0) {
      console.error(USAGE);
      return 2;
    }
    const key = writeHandFixture(HAND_FIXTURE);
    console.log(`key ${key}`);
    console.log(`folder ${join(HAND_FIXTURE.out, key)}`);
    return 0;
  }
  if (command !== 'build') {
    console.error(USAGE);
    return 2;
  }
  const args = parseBuildArgs(rest);
  if ('error' in args) {
    console.error(`${args.error}\n${USAGE}`);
    return 2;
  }
  const started = performance.now();
  const version =
    args.version ??
    (args.dataset ? versionOfDir(args.dataset) : await treeDatasetVersion(REPO_ROOT));
  const dataset = await datasetFiles(version, {
    dir: args.dataset,
    from: args.dataset ? undefined : (args.from ?? DEFAULT_ORIGIN),
    cache: join(cacheRoot(), 'history-page', 'datasets')
  });
  const dataDir = join(REPO_ROOT, 'reference', 'data');
  const built = await buildHistory({
    input: historyInputOf(dataDir, REPO_ROOT),
    recordDate: committedRecordDate(dataDir),
    dataset,
    out: args.out
  });
  const seconds = (performance.now() - started) / 1000;
  const history = built.files.find((f) => f.path === 'history.json')!;
  const panels = built.files.filter((f) => f.path.startsWith('panel/'));
  const largest = panels.reduce((a, b) => (b.gzipBytes > a.gzipBytes ? b : a), panels[0]);
  console.log(`key ${built.key}`);
  console.log(`dataset ${version}`);
  console.log(`folder ${built.dir}`);
  for (const f of built.files)
    console.log(`  ${f.path}: ${megabytes(f.bytes)}, gzip ${megabytes(f.gzipBytes)}`);
  console.log(
    `history.json ${megabytes(history.bytes)}, gzip ${megabytes(history.gzipBytes)}; ` +
      `${panels.length} panel buckets, ${megabytes(panels.reduce((s, f) => s + f.bytes, 0))}, ` +
      `the largest ${largest?.path} gzip ${megabytes(largest?.gzipBytes ?? 0)}`
  );
  const shapeCounts = Object.values(built.file.shapes.buildings).reduce<Record<string, number>>(
    (n, s) => ({ ...n, [s.by]: (n[s.by] ?? 0) + 1 }),
    {}
  );
  console.log(`shapes ${JSON.stringify(shapeCounts)}`);
  console.log(
    `lots without a ring ${built.notes.lotsWithoutRing.length}; lots with twins ` +
      `${built.notes.twins.length}, left apart ${built.notes.twinsApart.length}; tile slivers left on ` +
      `${built.notes.sliverLots.length} lots; ${built.notes.sharedLots.length} lots shared; ` +
      `generator errors ${built.notes.generatorErrors.length}; largest overlap left ` +
      `${built.largestOverlapM2.toFixed(2)} m² (named in report.md)`
  );
  console.log(
    `time ${seconds.toFixed(1)} s; peak memory ${megabytes(process.resourceUsage().maxRSS * 1024)}`
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(1);
    }
  );
