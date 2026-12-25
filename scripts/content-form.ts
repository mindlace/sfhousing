// `npx tsx scripts/content-form.ts <datasetDir> <version>` (`npm run data:fixture:content`): loads
// a small dataset folder into local R2 as `<version>`, its files stored by content and naming no
// dataset version, so the browser tests open a dataset of each form (e2e/dataset-forms.spec.ts).
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { addressFiles, fontNames, type AddressedFile } from '../pipeline/lib/content-address';
import { idsHash } from '../src/lib/data/column-file';
import {
  DATASET_VERSION_RE,
  manifestFiles,
  manifestUrl,
  parseManifest,
  type Manifest
} from '../src/lib/data/manifest';
import { decodeOptionPayload, encodeOptionPayload } from '../src/lib/data/option-table';
import { decodeParcelChunk, encodeParcelChunk } from '../src/lib/data/parcel-chunk';
import { decodePolicyPayload, encodePolicyPayload } from '../src/lib/data/policy-codec';
import { decodeScenarioPayload, encodeScenarioPayload } from '../src/lib/data/scenario-codec';
import { keyOfUrl } from './lib/dataset-files';
import { purgeLocalCache } from './r2-load-local';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FONTS = 'fonts/';

/**
 * The manifest JSON `raw` as the manifest of `version`, each file of `addressed` under its address
 * there. It works on the JSON as read, so what parsing drops stays: an older dataset's
 * `scenarios.lesscars` marks its split roads.
 */
export function withContentUrls(
  raw: unknown,
  version: string,
  addressed: readonly AddressedFile[]
): Record<string, unknown> {
  const m = parseManifest(raw);
  const urlOf = new Map(addressed.map((f) => [f.name, f.url]));
  const moved = new Map<unknown, string>();
  for (const { key, name, url } of manifestFiles(m)) {
    const to = urlOf.get(name);
    if (key !== 'glyphs' && to !== undefined) moved.set(url, to);
  }
  const font = addressed.find((f) => f.name.startsWith(FONTS));
  if (font) {
    const folder = font.url.slice(0, -font.name.slice(FONTS.length).length);
    moved.set(m.glyphs, `${folder}{fontstack}/{range}.pbf`);
  }
  const urls = JSON.parse(JSON.stringify(raw), (_, value) => moved.get(value) ?? value);
  return { ...urls, datasetVersion: version };
}

/** Writes the files of `dir` that name their dataset version again, without it. */
function dropVersionName(dir: string, m: Manifest): void {
  const pathOf = new Map(manifestFiles(m).map((f) => [f.key, join(dir, f.name)]));
  const rewrite = (key: string, encode: (payload: Uint8Array) => Uint8Array): void => {
    const path = pathOf.get(`scenarios.fzp.${key}`);
    if (path === undefined) return;
    const payload = encode(inflateRawSync(readFileSync(path)));
    writeFileSync(path, deflateRawSync(payload, { level: 9 }));
  };
  rewrite('parcels', (bytes) => {
    const parcels = decodeScenarioPayload(bytes);
    rewrite('policy', (b) =>
      encodePolicyPayload({ ...decodePolicyPayload(b, parcels), datasetVersion: null })
    );
    rewrite('options', (b) =>
      encodeOptionPayload({
        ...decodeOptionPayload(b),
        datasetVersion: null,
        idsHash: idsHash(parcels.id)
      })
    );
    return encodeScenarioPayload({ ...parcels, datasetVersion: null });
  });
  m.chunks.forEach(({ cellId }, i) => {
    const path = pathOf.get(`chunks.${i}.url`)!;
    const records = decodeParcelChunk(readFileSync(path, 'utf8'));
    writeFileSync(path, encodeParcelChunk(null, cellId, records));
  });
}

/**
 * The dataset in `dir` as `version`, every file stored by content: its manifest, and each object's
 * R2 key and body, the manifest last. The folder is left as it is.
 */
export async function toContentForm(
  dir: string,
  version: string
): Promise<{ manifest: Manifest; files: { key: string; body: Uint8Array }[] }> {
  const work = mkdtempSync(join(tmpdir(), 'sfh-content-form-'));
  try {
    // No dotfiles, as `data:fixture` loads none.
    cpSync(dir, work, {
      recursive: true,
      filter: (path) => path === dir || !basename(path).startsWith('.')
    });
    const raw: unknown = JSON.parse(readFileSync(join(work, 'manifest.json'), 'utf8'));
    const readable = parseManifest(raw);
    dropVersionName(work, readable);
    const named = manifestFiles(readable)
      .filter((f) => f.key !== 'glyphs')
      .map((f) => f.name);
    const addressed = await addressFiles(work, [...named, ...fontNames(work)]);
    const stored = withContentUrls(raw, version, addressed);
    const manifest = parseManifest(stored);
    const bodies = new Map<string, Uint8Array>(
      addressed.map((f) => [keyOfUrl(f.url), readFileSync(join(work, f.name))])
    );
    bodies.set(keyOfUrl(manifestUrl(version)), Buffer.from(JSON.stringify(stored)));
    return { manifest, files: [...bodies].map(([key, body]) => ({ key, body })) };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Puts every body into the local bucket through one binding, then drops the local cache. */
async function loadIntoLocalR2(files: { key: string; body: Uint8Array }[]): Promise<void> {
  const { getPlatformProxy } = await import('wrangler');
  const { env, dispose } = await getPlatformProxy<Env>({
    configPath: join(ROOT, 'wrangler.jsonc'),
    persist: { path: join(ROOT, '.wrangler/state/v3') }
  });
  try {
    for (const { key, body } of files) await env.BUCKET.put(key, body);
  } finally {
    await dispose();
  }
  purgeLocalCache(ROOT);
}

async function main(argv: string[]): Promise<number> {
  const [dir, version] = argv;
  if (!dir || !version || !DATASET_VERSION_RE.test(version)) {
    console.error('usage: content-form.ts <datasetDir> <version>');
    return 2;
  }
  const { files } = await toContentForm(dir, version);
  await loadIntoLocalR2(files);
  console.log(`Loaded ${files.length} object(s) of ${version} into local R2`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    }
  );
}
