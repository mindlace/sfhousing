// `npx tsx scripts/scenario-diff.ts <datasetDir> --against <version> [--from <origin>]`: whether a
// built dataset gives the simulation the files a published one does (default origin staging).
// Compares every file under scenarios/fzp/ that either manifest names: JSON by its bytes, a .bin by
// its inflated bytes, each with its own dataset version replaced by the same text. One line a file.
// Exits 1 on a difference or a file only one side has, 2 when it cannot run.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { STAGING_ORIGIN } from '../pipeline/config';
import {
  DATASET_VERSION_RE,
  manifestFiles,
  manifestUrl,
  parseManifest,
  type ManifestFile
} from '../src/lib/data/manifest';

const USAGE =
  'usage: npx tsx scripts/scenario-diff.ts <datasetDir> --against <version> [--from <origin>]';

/** A dataset's version and its scenario files' bytes, by the name after scenarios/fzp/. */
interface Side {
  version: string;
  files: Map<string, Buffer>;
}

export function parseScenarioDiffArgs(
  argv: readonly string[]
): { dir: string; version: string; origin: string } | null {
  let dir: string | undefined;
  let version: string | undefined;
  let origin: string = STAGING_ORIGIN;
  for (let i = 0; i < argv.length; i++) {
    const value = argv[i + 1];
    if (argv[i] === '--against' || argv[i] === '--from') {
      if (value === undefined || value.startsWith('--')) return null;
      if (argv[i] === '--against') version = value;
      else origin = value;
      i++;
    } else if (argv[i].startsWith('--') || dir !== undefined) return null;
    else dir = argv[i];
  }
  if (dir === undefined || version === undefined || !DATASET_VERSION_RE.test(version)) return null;
  return { dir, version, origin: origin.replace(/\/$/, '') };
}

const SCENARIOS = 'scenarios/fzp/';

/** `read` gives one file of the dataset, which `manifestText` names. */
async function sideOf(
  manifestText: Buffer,
  read: (file: ManifestFile) => Promise<Buffer>
): Promise<Side> {
  const manifest = parseManifest(JSON.parse(manifestText.toString('utf8')));
  const files = new Map<string, Buffer>();
  for (const file of manifestFiles(manifest)) {
    if (!file.name.startsWith(SCENARIOS)) continue;
    const bytes = await read(file);
    const name = file.name.slice(SCENARIOS.length);
    files.set(name, name.endsWith('.bin') ? inflateRawSync(bytes) : bytes);
  }
  return { version: manifest.datasetVersion, files };
}

/** One character a byte, the side's version replaced. */
const comparable = (side: Side, bytes: Buffer): string =>
  bytes.toString('latin1').replaceAll(side.version, '<version>');

function lineOf(name: string, a: Side, b: Side): { same: boolean; line: string } {
  const [mine, theirs] = [a.files.get(name), b.files.get(name)];
  if (!mine || !theirs) return { same: false, line: `only in ${(mine ? a : b).version}  ${name}` };
  const [x, y] = [comparable(a, mine), comparable(b, theirs)];
  if (x === y) return { same: true, line: `same     ${name}` };
  let at = 0;
  while (at < x.length && x[at] === y[at]) at++;
  return {
    same: false,
    line: `differs  ${name}  first at byte ${at}, ${x.length} B against ${y.length} B`
  };
}

/** Prints the comparison and returns the exit code. */
export async function scenarioDiff(
  argv: readonly string[],
  get: (url: string) => Promise<Response> = fetch
): Promise<number> {
  const args = parseScenarioDiffArgs(argv);
  if (!args) {
    console.error(USAGE);
    return 2;
  }
  try {
    const inDir = (name: string): Buffer => readFileSync(join(args.dir, name));
    const built = await sideOf(inDir('manifest.json'), async (file) => inDir(file.name));
    const fetched = async (path: string, name: string): Promise<Buffer> => {
      const url = `${args.origin}${path}`;
      const res = await get(url);
      if (!res.ok) throw new Error(`${name} at ${url}: ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    };
    const published = await sideOf(
      await fetched(manifestUrl(args.version), 'manifest.json'),
      (file) => fetched(file.url, file.name)
    );
    const names = [...new Set([...built.files.keys(), ...published.files.keys()])].sort();
    if (names.length === 0) throw new Error('no scenario files in either dataset');
    const lines = names.map((name) => lineOf(name, built, published));
    for (const { line } of lines) console.log(line);
    return lines.every((l) => l.same) ? 0 : 1;
  } catch (e) {
    console.error(`scenario-diff: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  scenarioDiff(process.argv.slice(2)).then((code) => process.exit(code));
