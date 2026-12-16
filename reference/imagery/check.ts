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
import { CannotRun } from '../lib/cannot-run';
import {
  judgePasses,
  aerialBracket,
  proposedPasses,
  readPasses,
  satelliteClearing,
  sentinelPath,
  type PassJudged
} from './greenness';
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

const fileItem = z.object({
  source: z.string(),
  image: z.string(),
  day: z.string(),
  link: z.string(),
  file: z.string()
});
/** A year fetch.py found no usable image of, and why. */
const missingItem = z.object({ source: z.string(), year: z.number().int(), reason: z.string() });
const cacheItemSchema = z.array(z.union([fileItem, missingItem]));
/** The NAIP years over San Francisco the spec names. */
export const NAIP_YEARS = [2012, 2014, 2016, 2018, 2020, 2022, 2024];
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

/**
 * Problems with readings of one image by one reader: read whole twice, whole beside named, a
 * building named twice, or (on a site of several) a building left out where others are named.
 */
function imageProblems(site: ImagerySite): string[] {
  const groups = new Map<string, ImageReading[]>();
  for (const r of site.readings) {
    const key = `${r.source} ${r.image} (${r.role})`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: string[] = [];
  for (const [key, readings] of groups) {
    const whole = readings.filter((r) => r.buildings === null).length;
    if (whole === readings.length) {
      if (whole > 1) out.push(`${site.site}: ${key}: read whole ${whole} times`);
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
    if (site.buildings.length > 1)
      for (const b of site.buildings)
        if (!seen.has(b)) out.push(`${site.site}: ${key}: building ${b} is not read`);
  }
  return out;
}

type CacheFile = z.infer<typeof fileItem>;

/** What the cache holds for one site: its large flag, its files and years, its passes. */
function siteCacheOf(siteId: string, cacheDir: string) {
  const siteProblems: string[] = [];
  const problems: string[] = [];
  let large: boolean | null = null;
  const sitePath = join(cacheDir, 'sites', `${siteId}.json`);
  if (!existsSync(sitePath)) siteProblems.push(`${siteId}: no site file in the image cache`);
  else {
    const parsed = parseFile(sitePath, cacheSiteSchema);
    if (parsed.data) large = parsed.data.large;
    else siteProblems.push(`${siteId}: cache site file ${parsed.problem}`);
  }
  let files: CacheFile[] | null = null;
  const reasons = new Set<number>();
  const itemsPath = join(cacheDir, siteId, 'items.json');
  if (!existsSync(itemsPath)) problems.push(`${siteId}: no items.json in the image cache`);
  else {
    const parsed = parseFile(itemsPath, cacheItemSchema);
    if (!parsed.data) problems.push(`${siteId}: items.json ${parsed.problem}`);
    else {
      files = [];
      for (const item of parsed.data)
        if ('file' in item) files.push(item);
        else if (item.source === 'naip') reasons.add(item.year);
    }
  }
  type Passes = { judged: PassJudged[] } | string;
  const byRole = new Map<string, Passes>();
  /** The passes of one role's own sentinel.csv (R30), judged. */
  const passesOf = (role: string): Passes => {
    const known = byRole.get(role);
    if (known !== undefined) return known;
    const csvPath = sentinelPath(cacheDir, siteId, role);
    let passes: Passes;
    if (!existsSync(csvPath)) passes = `no ${role}/sentinel.csv in the image cache`;
    else
      try {
        const judged = judgePasses(readPasses(csvPath));
        passes = { judged };
      } catch (e) {
        if (!(e instanceof CannotRun)) throw e;
        passes = `${role}/sentinel.csv ${e.message}`;
      }
    byRole.set(role, passes);
    return passes;
  };
  return { siteProblems, problems, large, files, reasons, passesOf };
}

/** The problems of one site file: alone, and with `cacheDir` against its images and passes. */
export function checkSite(site: ImagerySite, cacheDir: string | null): string[] {
  const out: string[] = [];
  const naip = site.readings.filter((r) => r.source === 'naip');
  if (naip.length < 2) {
    const n = naip.length;
    out.push(`${site.site}: ${n} NAIP reading${n === 1 ? '' : 's'}, at least 2 wanted`);
  }
  const cache = cacheDir === null ? null : siteCacheOf(site.site, cacheDir);
  out.push(...(cache?.siteProblems ?? []));
  /** What R34 proposes for one role: its aerial readings' bracket, its own passes. */
  type Proposal = {
    passes: Set<PassJudged>;
    ends: [PassJudged, PassJudged] | null;
    reason: string | null;
  };
  const proposals = new Map<string, Proposal>();
  const proposedFor = (role: string, judged: PassJudged[]) => {
    const known = proposals.get(role);
    if (known) return known;
    const own = site.readings.filter((x) => x.role === role);
    const { bracket, reason } = aerialBracket(own, site.buildings.length);
    const c = satelliteClearing(judged, bracket);
    const ends: Proposal['ends'] = c.clearing
      ? [c.clearing.lastBefore, c.clearing.firstAfter]
      : null;
    const made = { passes: new Set(proposedPasses(c)), ends, reason: bracket ? c.reason : reason };
    proposals.set(role, made);
    return made;
  };
  site.readings.forEach((r, i) => {
    const at = `${site.site}: reading ${i + 1} (${r.source} ${whenOf(r)})`;
    const link = linkProblem(r);
    if (link) out.push(`${at}: ${link}`);
    if (r.read < firstDay(r)) out.push(`${at}: read ${r.read} before the image`);
    if (r.source === 'naip' && cache?.files) {
      const item = cache.files.find((f) => f.source === 'naip' && f.image === r.image);
      if (!item) out.push(`${at}: no image ${r.image} in items.json`);
      else if (item.day !== r.day) out.push(`${at}: items.json gives day ${item.day}`);
      else if (item.link !== r.link) out.push(`${at}: items.json gives another link`);
    }
    if (r.source === 'sentinel-2') {
      if (cache?.large === false) out.push(`${at}: the site is not large`);
      if (!site.control || site.control.length === 0) out.push(`${at}: the site has no control`);
      if (cache) {
        const passes = cache.passesOf(r.role);
        if (typeof passes === 'string') out.push(`${at}: ${passes}`);
        else {
          const pass = passes.judged.find((p) => p.image === r.image);
          if (!pass) out.push(`${at}: no pass ${r.image} in sentinel.csv`);
          else if (pass.day !== r.day) out.push(`${at}: sentinel.csv gives day ${pass.day}`);
          else if (pass.link !== r.link) out.push(`${at}: sentinel.csv gives another link`);
          else if (!pass.kept) out.push(`${at}: the pass is dropped (${pass.why})`);
          else {
            const proposed = proposedFor(r.role, passes.judged);
            if (proposed.passes.size === 0)
              out.push(`${at}: no clearing proposed (${proposed.reason})`);
            else if (!proposed.passes.has(pass))
              out.push(`${at}: not a pass the clearing proposes`);
            else {
              const isLast = proposed.ends?.[0] === pass;
              const wanted = isLast ? 'overgrown' : 'bare';
              if (r.ground !== wanted && r.ground !== 'cannot-tell')
                out.push(
                  `${at}: ground ${r.ground}; the ${isLast ? 'last pass before' : 'first pass after'}` +
                    ` is ${wanted}`
                );
            }
          }
        }
      }
    }
    if (site.buildings.length === 1 && r.buildings !== null)
      out.push(`${at}: names a building; a site of one building is read whole`);
  });
  // Both proposed passes or neither (R37).
  for (const [role, proposal] of proposals) {
    if (!proposal.ends) continue;
    const read = proposal.ends.map((p) =>
      site.readings.some((x) => x.role === role && x.source === 'sentinel-2' && x.image === p.image)
    );
    if (read[0] !== read[1]) {
      const [had, lacked] = read[0] ? proposal.ends : [proposal.ends[1], proposal.ends[0]];
      out.push(
        `${site.site}: sentinel-2 (${role}): reads ${had.day} without ${lacked.day};` +
          ' read both or neither'
      );
    }
  }
  out.push(...imageProblems(site));
  if (cache) {
    out.push(...cache.problems);
    if (cache.files) {
      const read = new Set(naip.map((r) => r.image));
      const images = new Map<string, string>();
      for (const item of cache.files) if (item.source === 'naip') images.set(item.image, item.day);
      for (const [image, day] of images)
        if (!read.has(image)) out.push(`${site.site}: NAIP image ${image} (${day}) has no reading`);
      const years = new Set([...images.values()].map((day) => Number(day.slice(0, 4))));
      for (const year of NAIP_YEARS)
        if (!years.has(year) && !cache.reasons.has(year))
          out.push(`${site.site}: no NAIP image of ${year} and no reason in items.json`);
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
    out.push(...checkSite(parsed.data, o.cacheDir));
  }

  const documentsPath = join(o.repoRoot, SITE_DOCUMENTS);
  if (!existsSync(documentsPath)) return out;
  const documents = parseFile(documentsPath, siteDocumentsSchema);
  if (!documents.data) {
    out.push(`${SITE_DOCUMENTS}: ${documents.problem}`);
    return out;
  }
  const handDir = join(o.repoRoot, SITE_FILES);
  const sitesById = new Map<string, ImagerySite | null>();
  const siteOf = (siteId: string): ImagerySite | null => {
    if (!sitesById.has(siteId)) {
      const path = join(handDir, `${siteId}.json`);
      const parsed = existsSync(path) ? parseFile(path, imagerySiteSchema) : null;
      sitesById.set(siteId, parsed?.data ?? null);
    }
    return sitesById.get(siteId) ?? null;
  };
  documents.data.entries.forEach((e, i) => {
    const at = `site-documents entry ${i + 1} (${e.site})`;
    if (e.quote.trim() === '') out.push(`${at}: no quote`);
    if (!/^https:\/\//.test(e.document.url)) out.push(`${at}: url is not https`);
    if (e.checked && e.checked.day < e.document.dated)
      out.push(`${at}: checked ${e.checked.day} before the document is dated`);
    const held = siteOf(e.site);
    if (held === null) {
      out.push(`${at}: no site file ${e.site}.json`);
      return;
    }
    for (const lot of e.lots)
      if (!held.lots.includes(lot)) out.push(`${at}: the site holds no lot ${lot}`);
    for (const b of e.buildings ?? [])
      if (!held.buildings.includes(b)) out.push(`${at}: the site holds no building ${b}`);
  });
  documents.data.searches.forEach((search, i) => {
    if (siteOf(search.site) === null)
      out.push(`site-documents search ${i + 1} (${search.site}): no site file ${search.site}.json`);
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
