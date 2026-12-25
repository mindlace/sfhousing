import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { manifestFiles, parseManifest, type Manifest } from '../../src/lib/data/manifest';
import { FONT_STACKS } from '../config/map';
import { fontNames } from '../lib/content-address';
import { PLAIN, REQUESTS_AT_ONCE, pastCaches, plainSize, pool } from '../lib/content-upload';

export interface VerifyArgs {
  datasetVersion: string;
  origin: string;
  /**
   * This machine's build of the version, if any. When it is the published one (its manifest is the
   * served one), every file's served size is held to the built one's, every font and the fonts'
   * licence too. Otherwise only the answers are checked: another build's files may differ.
   */
  outDir?: string;
  log?: (s: string) => void;
  fetch?: typeof fetch;
}

/** Spec §4.10: check a published version through a running origin. Collects all failures. */
export async function verify(a: VerifyArgs): Promise<{ ok: boolean; failures: string[] }> {
  const f = a.fetch ?? fetch;
  const log = a.log ?? ((s: string) => console.log(s));
  const failures: string[] = [];
  const base = a.origin.replace(/\/+$/, '');
  const abs = (p: string) => `${base}${p}`;

  const manifestPath = `/data/${a.datasetVersion}/manifest.json`;
  let m: Manifest;
  let served: string;
  try {
    const r = await f(abs(manifestPath));
    if (r.status !== 200) {
      return { ok: false, failures: [`manifest ${manifestPath}: expected 200, got ${r.status}`] };
    }
    served = await r.text();
    m = parseManifest(JSON.parse(served));
  } catch (e) {
    return { ok: false, failures: [`manifest ${manifestPath}: ${(e as Error).message}`] };
  }
  if (m.datasetVersion !== a.datasetVersion) {
    failures.push(`manifest declares ${m.datasetVersion}, expected ${a.datasetVersion}`);
  }

  /** One request's problem, or null. */
  const problemOf = async (
    path: string,
    init: RequestInit,
    expected: number,
    alsoCheck: (r: Response) => string | null = () => null
  ): Promise<string | null> => {
    try {
      const r = await f(abs(path), init);
      await r.arrayBuffer().catch(() => undefined);
      return r.status === expected ? alsoCheck(r) : `expected ${expected}, got ${r.status}`;
    } catch (e) {
      return (e as Error).message;
    }
  };

  const named = manifestFiles(m, { stacks: Object.values(FONT_STACKS), ranges: ['0-255'] })
    .filter((f) => !f.optional && f.key !== 'scenarios.fzp.frontage')
    .map(({ name, url }) => ({ name, url }));
  let outDir = a.outDir;
  if (outDir !== undefined && !isBuildOf(outDir, served)) {
    log(`${outDir} is another build of ${a.datasetVersion}: sizes are not compared`);
    outDir = undefined;
  }
  const heads = outDir === undefined ? named : withFonts(named, m, outDir);
  const problems = new Map<string, string>();
  await pool(heads, REQUESTS_AT_ONCE, async ({ name, url }) => {
    const problem = await problemOf(
      pastCaches(url),
      { method: 'HEAD', headers: PLAIN },
      200,
      (r) => {
        if (outDir === undefined) return null;
        const built = statSync(join(outDir, name)).size;
        const size = plainSize(r);
        return size === built ? null : `${size} bytes, built with ${built}`;
      }
    );
    if (problem !== null) problems.set(name, problem);
  });
  for (const { name, url } of heads) {
    const problem = problems.get(name);
    if (problem === undefined) continue;
    failures.push(`HEAD ${url}${url.endsWith(name) ? '' : ` (${name})`}: ${problem}`);
  }
  for (const p of [m.buildingsTiles, m.meshTiles, m.terrain, m.basemapTiles]) {
    if (p === undefined) continue;
    const problem = await problemOf(p, { method: 'GET', headers: { Range: 'bytes=0-126' } }, 206);
    if (problem !== null) failures.push(`GET ${p}: ${problem}`);
  }
  return { ok: failures.length === 0, failures };
}

/** Whether `outDir` is the build whose manifest was published as `served`. */
function isBuildOf(outDir: string, served: string): boolean {
  const file = join(outDir, 'manifest.json');
  return existsSync(file) && readFileSync(file, 'utf8') === served;
}

/** `named` and every other file of the font folder of `outDir`, at its address in `m`. */
function withFonts(
  named: { name: string; url: string }[],
  m: Manifest,
  outDir: string
): { name: string; url: string }[] {
  const folder = m.glyphs.replace('{fontstack}/{range}.pbf', '');
  const names = new Set(named.map((f) => f.name));
  const fonts = fontNames(outDir)
    .filter((name) => !names.has(name))
    .map((name) => ({ name, url: folder + name.slice('fonts/'.length) }));
  return [...named, ...fonts];
}
