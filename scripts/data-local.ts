import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDatasetUrl, keyOfUrl } from '../src/lib/data/address';
import {
  DATASET_VERSION_RE,
  GLYPH_RANGES,
  ManifestSchema,
  manifestFiles,
  manifestUrl,
  type Manifest,
  type ManifestFile
} from '../src/lib/data/manifest';
import { FONT_STACKS } from '../pipeline/config';
import { groupListUrl, publishedList } from '../pipeline/groups/published';
import { dataKey } from '../src/lib/server/data/key';
import { putLocal } from './r2-put-local';

const FONT_FILE = '/{fontstack}/{range}.pbf';

/** The fonts' licence, which the manifest does not name: it lies beside the font stacks. */
function fontLicence(m: Manifest): ManifestFile[] {
  return manifestFiles(m)
    .filter((f) => f.key === 'glyphs' && f.url.endsWith(FONT_FILE) && f.name.endsWith(FONT_FILE))
    .map(({ url, name }) => {
      const beside = (path: string) => `${path.slice(0, -FONT_FILE.length)}/OFL.txt`;
      return { key: 'fontLicence', url: beside(url), name: beside(name), optional: true };
    });
}

/**
 * Every file `m` names and the fonts' licence, with the entries a 404 is tolerated for: sprite
 * variants, glyphs and the licence.
 */
function dataFiles(m: Manifest, version: string): ManifestFile[] {
  const glyphs = { stacks: Object.values(FONT_STACKS), ranges: GLYPH_RANGES };
  return [...manifestFiles(m, glyphs), ...fontLicence(m)].map((f) => {
    if (!isDatasetUrl(f.url, version))
      throw new Error(`URL ${f.url} is outside version ${version}`);
    // Sprite variants (`@2x`) are never checked: the data route would refuse them either way.
    const [, , first, ...rest] = f.url.split('/');
    if (!f.optional && dataKey(first, rest.join('/')) === null)
      throw new Error(`URL ${f.url} is not a servable data path`);
    return { ...f, optional: f.optional || f.key === 'glyphs' };
  });
}

/** The readable names of the files a complete local copy of the dataset needs. */
export function collectDataPaths(manifest: Manifest, version: string): string[] {
  const names = new Set<string>(['manifest.json']);
  for (const f of dataFiles(manifest, version)) names.add(f.name);
  return [...names].sort();
}

/** True for sprite variants, glyph ranges and their licence, any of which a source may lack. */
export function isOptionalPath(manifest: Manifest, version: string, name: string): boolean {
  return dataFiles(manifest, version).some((f) => f.optional && f.name === name);
}

/**
 * Copies a published dataset, the manifest last: into the folder `out` under readable names, or,
 * with `out` null, to `put` at the key each URL has. A URL several files share is fetched once.
 * A site also gets the lists of the version's groups, when it has any, and the record check's
 * files, for `verify` and `record-check --version`; a folder holds what the manifest names, as the
 * one a build makes does.
 */
export async function copyDataset(
  { version, origin, out }: { version: string; origin: string; out: string | null },
  fetchImpl: typeof fetch = globalThis.fetch,
  put: (key: string, file: string) => void = putLocal
): Promise<{ loaded: number; skippedGlyphs: number }> {
  const base = origin.replace(/\/$/, '');
  const mres = await fetchImpl(`${base}${manifestUrl(version)}`);
  if (!mres.ok) throw new Error(`manifest fetch failed: ${mres.status}`);
  const manifestBytes = Buffer.from(await mres.arrayBuffer());
  const manifest = ManifestSchema.parse(JSON.parse(manifestBytes.toString('utf8')));
  if (manifest.datasetVersion !== version)
    throw new Error(`the manifest of ${version} names ${manifest.datasetVersion}`);
  const byUrl = new Map<string, ManifestFile[]>();
  for (const f of dataFiles(manifest, version)) byUrl.set(f.url, [...(byUrl.get(f.url) ?? []), f]);

  const dir = out ?? mkdtempSync(join(tmpdir(), 'sfhousing-data-'));
  let loaded = 0;
  let skippedGlyphs = 0;
  const store = (url: string, names: Iterable<string>, bytes: Buffer): void => {
    for (const name of out === null ? [keyOfUrl(url)] : names) {
      const file = join(dir, name);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
      if (out === null) put(name, file);
      loaded++;
    }
  };
  try {
    for (const [url, files] of byUrl) {
      const res = await fetchImpl(`${base}${url}`);
      if (res.status === 404 && files.every((f) => f.optional)) {
        if (files[0].key === 'glyphs') skippedGlyphs++;
        continue;
      }
      if (!res.ok) throw new Error(`fetch ${files[0].name} failed: ${res.status}`);
      store(url, new Set(files.map((f) => f.name)), Buffer.from(await res.arrayBuffer()));
    }
    for (const group of out === null && manifest.groups ? (['simulation', 'map'] as const) : []) {
      const url = groupListUrl(group, manifest.groups![group]);
      const list = await publishedList(group, manifest.groups![group], { origin, fetchImpl });
      if (!list) throw new Error(`${base}${url} is not published`);
      for (const f of list.checkFiles) {
        const res = await fetchImpl(`${base}${f.url}`);
        if (!res.ok) throw new Error(`fetch ${f.name} failed: ${res.status}`);
        store(f.url, [f.name], Buffer.from(await res.arrayBuffer()));
      }
      store(url, [], Buffer.from(JSON.stringify(list)));
    }
    store(manifestUrl(version), ['manifest.json'], manifestBytes);
  } finally {
    if (out === null) rmSync(dir, { recursive: true, force: true });
  }
  return { loaded, skippedGlyphs };
}

const USAGE = 'usage: data-local.ts <version> [--from <origin>] [--out <dir>]';

/** `<version> [--from <origin>] [--out <dir>]`, flags in either order; or the reason it is refused. */
export function parseDataLocalArgs(
  argv: string[]
): { version: string; origin: string; out: string | null } | { error: string } {
  let version: string | null = null;
  let origin = 'https://sfhousing.mindlace.net';
  let out: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--from' || a === '--out') {
      const v = argv[i + 1];
      if (v === undefined || v === '' || v.startsWith('--')) return { error: `${a} needs a value` };
      if (a === '--from') origin = v;
      else out = v;
      i += 1;
    } else if (a.startsWith('-')) {
      return { error: `unknown flag ${a}` };
    } else if (version !== null) {
      return { error: `unexpected argument ${a}` };
    } else version = a;
  }
  if (version === null || !DATASET_VERSION_RE.test(version)) return { error: USAGE };
  return { version, origin, out };
}

async function main(): Promise<void> {
  const args = parseDataLocalArgs(process.argv.slice(2));
  if ('error' in args) {
    console.error(args.error);
    process.exit(1);
  }
  const { version, out } = args;
  const { loaded, skippedGlyphs } = await copyDataset(args);
  if (skippedGlyphs > 0)
    console.log(`Skipped ${skippedGlyphs} glyph range(s) the source does not ship`);
  console.log(
    out === null
      ? `Loaded ${loaded} object(s) of ${version} into local R2`
      : `Wrote ${loaded} file(s) into ${out}`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
