// `npx tsx scripts/content-form.ts <datasetDir> <version>` (`npm run data:fixture:content`): loads
// a small dataset folder into local R2 as `<version>`, its files stored by content, so the browser
// tests open a dataset of each form (e2e/dataset-forms.spec.ts).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  addressFiles,
  contentUrls,
  fontNames,
  type AddressedFile
} from '../pipeline/lib/content-address';
import { keyOfUrl } from '../src/lib/data/address';
import {
  DATASET_VERSION_RE,
  manifestFiles,
  manifestUrl,
  parseManifest,
  type Manifest
} from '../src/lib/data/manifest';
import { localState } from './local-state';
import { purgeLocalCache } from './r2-load-local';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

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
  const urlOf = contentUrls(addressed);
  const moved = new Map<unknown, string>();
  for (const { name, url } of manifestFiles(m)) {
    const to = urlOf.get(name);
    if (to !== undefined) moved.set(url, to);
  }
  const urls = JSON.parse(JSON.stringify(raw), (_, value) => moved.get(value) ?? value);
  return { ...urls, datasetVersion: version };
}

/**
 * The dataset in `dir` as `version`, every file stored by content: its manifest, and each object's
 * R2 key and body, the manifest last.
 */
export async function toContentForm(
  dir: string,
  version: string
): Promise<{ manifest: Manifest; files: { key: string; body: Uint8Array }[] }> {
  const raw: unknown = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const named = manifestFiles(parseManifest(raw))
    .filter((f) => f.key !== 'glyphs')
    .map((f) => f.name);
  const addressed = await addressFiles(dir, [...named, ...fontNames(dir)]);
  const stored = withContentUrls(raw, version, addressed);
  const manifest = parseManifest(stored);
  const bodies = new Map<string, Uint8Array>(
    addressed.map((f) => [keyOfUrl(f.url), readFileSync(join(dir, f.name))])
  );
  bodies.set(keyOfUrl(manifestUrl(version)), Buffer.from(JSON.stringify(stored)));
  return { manifest, files: [...bodies].map(([key, body]) => ({ key, body })) };
}

/** Puts every body into the local bucket through one binding, then drops the local cache. */
async function loadIntoLocalR2(files: { key: string; body: Uint8Array }[]): Promise<void> {
  const { getPlatformProxy } = await import('wrangler');
  const { env, dispose } = await getPlatformProxy<Env>({
    configPath: join(ROOT, 'wrangler.jsonc'),
    persist: { path: join(localState(), 'v3') }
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
