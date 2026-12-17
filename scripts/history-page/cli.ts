/**
 * The history page's build command (docs/dev/history-page.md, "Building the file").
 *
 *   build [--from <origin> | --dataset <dir>] [--version <v>] [--out <dir>]
 *     The committed history (reference/data) and a dataset into <out>/<key>/: history.json,
 *     panel/<n>.json and report.md. --dataset reads a built dataset directory; otherwise the
 *     version (default: the tree's) is read from <origin> (default production) by plain GETs into
 *     the cache outside the repository. Uploads nothing.
 *   load-local <dir>, upload <dir> [--really-upload]: not there yet (Task 12).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { cacheRoot } from '../../pipeline/lib/cache-root';
import { treeDatasetVersion } from '../../pipeline/lib/version';
import type { ParcelRecord } from '../../src/lib/data/parcel';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
import type { DayText } from '../../src/lib/history/days';
import { parseHistoryFile, type HistoryFile } from '../../src/lib/history/file';
import { datasetFiles, versionOfDir, type DatasetFiles } from './dataset';
import { panelBuckets } from './panel';
import { buildRecord, committedRecordDate, historyInputOf, type HistoryInput } from './record';
import { historyReport } from './report';
import { buildShapes, lotsOfRecord, shapesReport } from './shapes';
import { tileBuildings } from './tiles';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const DEFAULT_ORIGIN = 'https://sfhousing.mindlace.net';
/** Git-ignored, and no input to the dataset version. */
const DEFAULT_OUT = join(REPO_ROOT, 'scratch', 'history-page');

/** The folder a page file is published under: the first 16 hex of its bytes' sha256. */
export function folderKey(historyJson: Uint8Array): string {
  return createHash('sha256').update(historyJson).digest('hex').slice(0, 16);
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
    for (const rec of decodeParcelChunk(dataset.chunk(c.cellId)))
      if (wanted.has(rec.id)) out.set(rec.id, rec);
  return out;
}

/**
 * Builds the page file, its panel buckets and the report from `input` and `dataset`, checks the
 * file against the contract, and writes them under `<out>/<key>/`. The same inputs give the same
 * bytes, so the same key.
 */
export async function buildHistory(o: {
  input: HistoryInput;
  recordDate: DayText;
  dataset: DatasetFiles;
  out: string;
}): Promise<{ key: string; dir: string; files: BuiltFile[]; lotsWithoutRing: number }> {
  const record = buildRecord(o.input, o.recordDate);
  const lots = new Set(lotsOfRecord(record));
  const parcels = lotRecords(o.dataset, lots);
  const tiles = await tileBuildings(o.dataset.tiles, lots);
  const shapes = buildShapes(record, parcels, tiles, o.dataset.manifest.datasetVersion);
  const file: HistoryFile = { record, shapes };
  parseHistoryFile(file);
  const historyJson = new TextEncoder().encode(JSON.stringify(file));
  const key = folderKey(historyJson);
  const contents: [string, Uint8Array | string][] = [['history.json', historyJson]];
  for (const [bucket, projects] of panelBuckets(o.input, record))
    contents.push([`panel/${bucket}.json`, JSON.stringify(projects)]);
  contents.push([
    'report.md',
    historyReport(file, o.input.cityCounts()) + '\n' + shapesReport(record, shapes, parcels)
  ]);
  const dir = join(o.out, key);
  const files: BuiltFile[] = [];
  for (const [path, body] of contents) {
    const bytes = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), bytes);
    files.push({ path, bytes: bytes.length, gzipBytes: gzipSync(bytes, { level: 9 }).length });
  }
  return { key, dir, files, lotsWithoutRing: lots.size - parcels.size };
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
  '       cli.ts load-local <dir>              (not there yet: Task 12)',
  '       cli.ts upload <dir> [--really-upload] (not there yet: Task 12)'
].join('\n');

const megabytes = (n: number) => `${(n / 1e6).toFixed(2)} MB`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === 'load-local' || command === 'upload') {
    console.error(`${command} is not there yet (Task 12); nothing was sent.`);
    return 2;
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
  console.log(`lots without a ring: ${built.lotsWithoutRing} (named in report.md)`);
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
