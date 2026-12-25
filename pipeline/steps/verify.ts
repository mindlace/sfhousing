import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { manifestFiles, parseManifest, type Manifest } from '../../src/lib/data/manifest';
import { FONT_STACKS } from '../config/map';
import type { GroupName } from '../groups/declare';
import { listProblems } from '../groups/list-problems';
import { groupListUrl, publishedList } from '../groups/published';
import type { GroupList } from '../groups/saved';
import { fontNames, type AddressedFile } from '../lib/content-address';
import { PLAIN, REQUESTS_AT_ONCE, pastCaches, plainSize, pool } from '../lib/content-upload';

export interface VerifyArgs {
  datasetVersion: string;
  origin: string;
  /**
   * Where this machine's build of the version would be. A version that names its groups does not
   * need it: their published lists give every file's size. For another, when the build there is the
   * published one (its manifest is the served one), every file's served size is held to the built
   * one's, every font and the fonts' licence too, and otherwise only the answers are checked.
   */
  outDir?: string;
  log?: (s: string) => void;
  fetch?: typeof fetch;
}

/** A file to ask for, with its size where that is known. */
interface Asked {
  name: string;
  url: string;
  bytes?: () => number;
  /** Where `bytes` is from, as a failure says it. */
  source?: 'built' | 'listed';
}

/**
 * Spec §4.10: check a published version through a running origin. For one that names its groups,
 * also that their lists are served and name the manifest's files. Collects all failures.
 */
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

  const named: Asked[] = manifestFiles(m, {
    stacks: Object.values(FONT_STACKS),
    ranges: ['0-255']
  })
    .filter((f) => !f.optional && f.key !== 'scenarios.fzp.frontage')
    .map(({ name, url }) => ({ name, url }));
  let heads = named;
  if (m.groups) {
    const { groups } = m;
    const listOf = async (group: GroupName): Promise<GroupList | null> => {
      const key = groups[group];
      try {
        const list = await publishedList(group, key, { origin: base, fetchImpl: f });
        if (!list) failures.push(`${group}: its list ${groupListUrl(group, key)} is not published`);
        return list;
      } catch (e) {
        failures.push(`${group}: its list ${(e as Error).message}`);
        return null;
      }
    };
    const [simulation, map] = [await listOf('simulation'), await listOf('map')];
    if (simulation && map) failures.push(...listProblems(m, { simulation, map }));
    const listed = [simulation, map].flatMap((l) => (l ? [...l.files, ...l.checkFiles] : []));
    heads = withListed(named, listed);
  } else if (a.outDir !== undefined) {
    if (!existsSync(join(a.outDir, 'manifest.json')))
      log(`no build of ${a.datasetVersion} at ${a.outDir}: sizes are not compared`);
    else if (isBuildOf(a.outDir, served)) heads = withBuilt(named, m, a.outDir);
    else log(`${a.outDir} is another build of ${a.datasetVersion}: sizes are not compared`);
  }
  const problems = new Map<Asked, string>();
  await pool(heads, REQUESTS_AT_ONCE, async (file) => {
    const init = { method: 'HEAD', headers: PLAIN };
    const problem = await problemOf(pastCaches(file.url), init, 200, (r) => {
      if (!file.bytes) return null;
      const bytes = file.bytes();
      const size = plainSize(r);
      return size === bytes ? null : `${size} bytes, ${file.source} with ${bytes}`;
    });
    if (problem !== null) problems.set(file, problem);
  });
  for (const file of heads) {
    const problem = problems.get(file);
    if (problem === undefined) continue;
    const { name, url } = file;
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
const isBuildOf = (outDir: string, served: string): boolean =>
  readFileSync(join(outDir, 'manifest.json'), 'utf8') === served;

/** `named` and the other files of the groups' lists, each with the size its list gives. */
function withListed(named: readonly Asked[], listed: readonly AddressedFile[]): Asked[] {
  const urls = new Set(listed.map((f) => f.url));
  return [
    ...listed.map(({ name, url, bytes }) => ({
      name,
      url,
      bytes: () => bytes,
      source: 'listed' as const
    })),
    ...named.filter((f) => !urls.has(f.url))
  ];
}

/** `named` and every other font of `outDir`, each with the size it has there. */
function withBuilt(named: readonly Asked[], m: Manifest, outDir: string): Asked[] {
  const folder = m.glyphs.replace('{fontstack}/{range}.pbf', '');
  const names = new Set(named.map((f) => f.name));
  const fonts = fontNames(outDir)
    .filter((name) => !names.has(name))
    .map((name) => ({ name, url: folder + name.slice('fonts/'.length) }));
  return [...named, ...fonts].map((f) => ({
    ...f,
    bytes: () => statSync(join(outDir, f.name)).size,
    source: 'built' as const
  }));
}
