// `npx tsx scripts/map-stream-live.ts <version> <outDir> [--from <origin>]`: copies a published
// dataset's manifest, scenario files and parcel chunks into <outDir>, each under its readable
// name, so `liveInput(dir)` and `dirRecords(dir)` read it. Skips files already present.
// Default origin https://sfhousing.mindlace.net. Not part of the bundle.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isDatasetUrl } from '../src/lib/data/address';
import { manifestFiles, manifestUrl, parseManifest, type Manifest } from '../src/lib/data/manifest';

const SCENARIO_KEYS = ['parcels', 'projects', 'calibration', 'policy', 'options'].map(
  (field) => `scenarios.fzp.${field}`
);

/**
 * The URL and readable name of the manifest, the scenario's parcels, projects and calibration (and
 * policy, options when present), and every parcel chunk. Throws on a URL outside the version.
 */
export function liveFiles(manifest: Manifest): { url: string; name: string }[] {
  const version = manifest.datasetVersion;
  const files = manifestFiles(manifest)
    .filter((f) => SCENARIO_KEYS.includes(f.key) || f.key.startsWith('chunks.'))
    .map(({ url, name }) => ({ url, name }));
  for (const { url } of files)
    if (!isDatasetUrl(url, version)) throw new Error(`${url} is outside version ${version}`);
  return [{ url: manifestUrl(version), name: 'manifest.json' }, ...files];
}

async function main(argv: string[]): Promise<void> {
  const args = argv.filter((a, i) => a !== '--from' && argv[i - 1] !== '--from');
  const [version, outDir] = args;
  const fromAt = argv.indexOf('--from');
  const origin = fromAt >= 0 ? argv[fromAt + 1] : 'https://sfhousing.mindlace.net';
  if (!version || !outDir)
    throw new Error('usage: map-stream-live.ts <version> <outDir> [--from <origin>]');
  const get = async (url: string): Promise<Buffer> => {
    const res = await fetch(origin + url);
    if (!res.ok) throw new Error(`${origin + url}: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  };
  const save = (path: string, bytes: Buffer) => {
    const to = join(outDir, path);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, bytes);
  };
  const manifestPath = join(outDir, 'manifest.json');
  if (!existsSync(manifestPath)) save('manifest.json', await get(manifestUrl(version)));
  const manifest = parseManifest(
    JSON.parse(await (await import('node:fs/promises')).readFile(manifestPath, 'utf8'))
  );
  if (manifest.datasetVersion !== version) {
    throw new Error(`manifest says ${manifest.datasetVersion}, asked for ${version}`);
  }
  const files = liveFiles(manifest);
  let fetched = 0;
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const { url, name } = files[next++];
      if (existsSync(join(outDir, name))) continue;
      save(name, await get(url));
      fetched++;
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  console.log(`${files.length} files, ${fetched} fetched, into ${outDir}`);
}

if (process.argv[1]?.endsWith('map-stream-live.ts')) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
