import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import {
  imagerySiteSchema,
  siteDocumentsSchema,
  type ImageReading,
  type ImageSource,
  type ImagerySite
} from './files';
import { SITE_FILES } from './load';

/**
 * `imagery check`: is every reading sound and every fetched aerial photo read? One line per
 * problem; the command exits 1 on any.
 */

export const SITE_DOCUMENTS = 'reference/hand/site-documents.json';

/** The host (and path) a source's links must have. */
const LINK_PLACES: Record<ImageSource, { host: string; path?: string }> = {
  naip: { host: 'planetarycomputer.microsoft.com' },
  'sentinel-2': { host: 'earth-search.aws.element84.com' },
  'google-earth': { host: 'earth.google.com' },
  'street-view': { host: 'www.google.com', path: '/maps' }
};

const cacheItemSchema = z.array(
  z.object({ source: z.string(), image: z.string(), day: z.string(), file: z.string() })
);
const cacheSiteSchema = z.object({ large: z.boolean() });

const posix = (p: string): string => p.split(sep).join('/');

/** A JSON file parsed by `schema`, or the problem in one line. */
function parseFile<T>(
  path: string,
  schema: z.ZodType<T>
): { data: T; problem: null } | { data: null; problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    return { data: null, problem: `cannot read (${(e as Error).message})` };
  }
  const parsed = schema.safeParse(raw);
  if (parsed.success) return { data: parsed.data, problem: null };
  const issues = parsed.error.issues.map((i) => `${i.path.join('.') || '(file)'} ${i.message}`);
  return { data: null, problem: issues.join('; ') };
}

/** The first day a reading's date covers: a day, a month's first, a year's first. */
function firstDay(r: ImageReading): string {
  if (r.day !== undefined) return r.day;
  if (r.month !== undefined) return `${r.month}-01`;
  return `${r.year}-01-01`;
}
const whenOf = (r: ImageReading): string => r.day ?? r.month ?? String(r.year);

function linkProblem(r: ImageReading): string | null {
  let url: URL;
  try {
    url = new URL(r.link);
  } catch {
    return `link ${r.link} does not read`;
  }
  const place = LINK_PLACES[r.source];
  if (url.host !== place.host) return `link host ${url.host} is not ${place.host}`;
  if (place.path && url.pathname !== place.path && !url.pathname.startsWith(`${place.path}/`))
    return `link ${url.origin}${url.pathname} is not ${place.host}${place.path}`;
  return null;
}

/** Problems with readings of one image by one reader: a building twice, or whole beside named. */
function imageProblems(site: ImagerySite): string[] {
  const groups = new Map<string, ImageReading[]>();
  for (const r of site.readings) {
    const key = `${r.source} ${r.image} (${r.role})`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: string[] = [];
  for (const [key, readings] of groups) {
    if (readings.length < 2) continue;
    const whole = readings.filter((r) => r.buildings === null).length;
    if (whole === readings.length) {
      out.push(`${site.site}: ${key}: read whole ${whole} times`);
      continue;
    }
    if (whole > 0) {
      out.push(`${site.site}: ${key}: a whole-site reading beside readings that name buildings`);
      continue;
    }
    const seen = new Set<string>();
    const twice = new Set<string>();
    for (const r of readings)
      for (const b of r.buildings ?? []) (seen.has(b) ? twice : seen).add(b);
    for (const b of [...twice].sort())
      out.push(`${site.site}: ${key}: building ${b} is read twice`);
  }
  return out;
}

function siteProblems(site: ImagerySite, cacheDir: string | null): string[] {
  const out: string[] = [];
  const naip = site.readings.filter((r) => r.source === 'naip');
  if (naip.length < 2) {
    const n = naip.length;
    out.push(`${site.site}: ${n} NAIP reading${n === 1 ? '' : 's'}, at least 2 wanted`);
  }
  let large: boolean | null = null;
  if (cacheDir !== null) {
    const sitePath = join(cacheDir, 'sites', `${site.site}.json`);
    if (existsSync(sitePath)) {
      const parsed = parseFile(sitePath, cacheSiteSchema);
      if (parsed.data) large = parsed.data.large;
      else out.push(`${site.site}: cache site file ${parsed.problem}`);
    }
  }
  site.readings.forEach((r, i) => {
    const at = `${site.site}: reading ${i + 1} (${r.source} ${whenOf(r)})`;
    const link = linkProblem(r);
    if (link) out.push(`${at}: ${link}`);
    if (r.read < firstDay(r)) out.push(`${at}: read ${r.read} before the image`);
    if (r.source === 'sentinel-2') {
      if (large === false) out.push(`${at}: the site is not large`);
      if (!site.control || site.control.length === 0) out.push(`${at}: the site has no control`);
    }
  });
  out.push(...imageProblems(site));
  if (cacheDir !== null) {
    const itemsPath = join(cacheDir, site.site, 'items.json');
    if (!existsSync(itemsPath)) out.push(`${site.site}: no items.json in the image cache`);
    else {
      const parsed = parseFile(itemsPath, cacheItemSchema);
      if (!parsed.data) out.push(`${site.site}: items.json ${parsed.problem}`);
      else {
        const read = new Set(naip.map((r) => r.image));
        const images = new Map<string, string>();
        for (const item of parsed.data)
          if (item.source === 'naip') images.set(item.image, item.day);
        for (const [image, day] of images)
          if (!read.has(image))
            out.push(`${site.site}: NAIP image ${image} (${day}) has no reading`);
      }
    }
  }
  return out;
}

/**
 * Every site file under `dir` (relative to `repoRoot` or absolute) and the committed site
 * documents, against the site files under reference/hand/imagery. With `cacheDir`, each site's
 * fetched aerial photos must each have a reading, and a Sentinel-2 reading needs a large site.
 */
export function checkSites(o: {
  repoRoot: string;
  dir: string;
  cacheDir: string | null;
}): string[] {
  const out: string[] = [];
  const dir = resolve(o.repoRoot, o.dir);
  const shown = (path: string): string => posix(relative(o.repoRoot, path));
  const files = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .sort()
    : [];
  for (const name of files) {
    const path = join(dir, name);
    const parsed = parseFile(path, imagerySiteSchema);
    if (!parsed.data) {
      out.push(`${shown(path)}: ${parsed.problem}`);
      continue;
    }
    if (name !== `${parsed.data.site}.json`) {
      out.push(`${shown(path)}: a site file is named ${parsed.data.site}.json`);
      continue;
    }
    out.push(...siteProblems(parsed.data, o.cacheDir));
  }

  const documentsPath = join(o.repoRoot, SITE_DOCUMENTS);
  if (!existsSync(documentsPath)) return out;
  const documents = parseFile(documentsPath, siteDocumentsSchema);
  if (!documents.data) {
    out.push(`${SITE_DOCUMENTS}: ${documents.problem}`);
    return out;
  }
  const handDir = join(o.repoRoot, SITE_FILES);
  const buildingsOf = new Map<string, Set<string> | null>();
  const siteBuildings = (siteId: string): Set<string> | null => {
    if (!buildingsOf.has(siteId)) {
      const path = join(handDir, `${siteId}.json`);
      const parsed = existsSync(path) ? parseFile(path, imagerySiteSchema) : null;
      buildingsOf.set(siteId, parsed?.data ? new Set(parsed.data.buildings) : null);
    }
    return buildingsOf.get(siteId) ?? null;
  };
  documents.data.entries.forEach((e, i) => {
    const at = `site-documents entry ${i + 1} (${e.site})`;
    if (e.quote.trim() === '') out.push(`${at}: no quote`);
    if (!/^https:\/\//.test(e.document.url)) out.push(`${at}: url is not https`);
    const held = siteBuildings(e.site);
    if (held === null) {
      out.push(`${at}: no site file ${e.site}.json`);
      return;
    }
    for (const b of e.buildings ?? [])
      if (!held.has(b)) out.push(`${at}: the site holds no building ${b}`);
  });
  return out;
}

/** `imagery check [--dir <dir>]`: each problem, then a count. 0 none, 1 any. */
export function checkCommand(o: {
  repoRoot: string;
  dir: string;
  cacheDir: string | null;
  out: (l: string) => void;
}): number {
  const problems = checkSites(o);
  for (const p of problems) o.out(p);
  const dir = resolve(o.repoRoot, o.dir);
  const sites = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).length : 0;
  const n = problems.length;
  o.out(
    `${sites} site file${sites === 1 ? '' : 's'}, ` +
      (n === 0 ? 'no problem' : `${n} problem${n === 1 ? '' : 's'}`)
  );
  return n === 0 ? 0 : 1;
}
