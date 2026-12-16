import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format, resolveConfig } from 'prettier';
import { sharedCache } from '../../pipeline/lib/cache-root';
import { verifyRaw, type LockEntry } from '../../pipeline/lib/lock';
import { loadInputs } from '../lib/build';
import { CannotRun } from '../lib/cannot-run';
import { allClaims } from '../lib/evidence';
import { writeJson } from '../lib/store';
import { readOutlines, type Outline } from '../lots/file';
import { LOT_SOURCES } from '../lots/key';
import { imagerySiteSchema, type ImagerySite } from './files';
import type { ImageryListRules, ListEntry } from './list';
import { readList } from './list-command';
import { readSiteFile, SITE_FILES } from './load';

/**
 * `imagery prepare`: a site file for each listed site with none, and the outlines the image
 * fetch needs in the cache outside the repository. A site file is never rewritten.
 */

/** The image cache, outside the repository: `<shared cache>/imagery`. */
export function imageryCacheDir(): string {
  return join(sharedCache().root, 'imagery');
}

/** Metres in a degree of latitude, on a sphere of the Earth's mean radius. */
const METRES_PER_DEGREE = (Math.PI * 6_371_008.8) / 180;

export interface SiteCache {
  site: string;
  lots: string[];
  /** The lots' outlines as GeoJSON, one feature per lot, `properties.lot`. */
  outlines: {
    type: 'FeatureCollection';
    features: {
      type: 'Feature';
      properties: { lot: string };
      geometry: { type: 'MultiPolygon'; coordinates: number[][][][] };
    }[];
  };
  /** West, south, east, north, padded by `paddingMetres`. */
  bbox: [number, number, number, number];
  areaSquareMetres: number;
  large: boolean;
  /** The site's lots with no outline in the City's lot file. */
  missing: string[];
}

/** One outline per today's lot: the lot's own row first, else the first by blklot. */
export function outlinesByLot(outlines: Outline[]): Map<string, Outline> {
  const own = (o: Outline): boolean => o.blklot === o.mapblklot;
  const out = new Map<string, Outline>();
  for (const o of outlines) {
    const was = out.get(o.mapblklot);
    if (!was || (own(o) !== own(was) ? own(o) : o.blklot < was.blklot)) out.set(o.mapblklot, o);
  }
  return out;
}

/** A ring's area in square metres, flat at the latitude given (shoelace). */
function ringArea(ring: number[], latitude: number): number {
  const xScale = METRES_PER_DEGREE * Math.cos((latitude * Math.PI) / 180);
  let twice = 0;
  for (let i = 0; i + 3 < ring.length; i += 2)
    twice +=
      ring[i] * xScale * ring[i + 3] * METRES_PER_DEGREE -
      ring[i + 2] * xScale * ring[i + 1] * METRES_PER_DEGREE;
  return Math.abs(twice) / 2;
}

/** The cache file of one site: outlines, padded box, area (outer rings less holes), large. */
export function siteCache(
  entry: Pick<ListEntry, 'site' | 'lots'>,
  outlines: Map<string, Outline>,
  rules: Pick<ImageryListRules, 'paddingMetres' | 'largeSiteSquareMetres'>
): SiteCache {
  const found = entry.lots.flatMap((lot) => {
    const o = outlines.get(lot);
    return o ? [{ lot, outline: o }] : [];
  });
  const missing = entry.lots.filter((lot) => !outlines.has(lot));
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { outline } of found) {
    west = Math.min(west, outline.bbox[0]);
    south = Math.min(south, outline.bbox[1]);
    east = Math.max(east, outline.bbox[2]);
    north = Math.max(north, outline.bbox[3]);
  }
  const latitude = (south + north) / 2;
  let area = 0;
  for (const { outline } of found)
    for (const polygon of outline.polygons)
      polygon.forEach((ring, i) => {
        area += (i === 0 ? 1 : -1) * ringArea(ring, latitude);
      });
  const padLatitude = rules.paddingMetres / METRES_PER_DEGREE;
  const padLongitude = padLatitude / Math.cos((latitude * Math.PI) / 180);
  const pairs = (ring: number[]): number[][] => {
    const out: number[][] = [];
    for (let i = 0; i + 1 < ring.length; i += 2) out.push([ring[i], ring[i + 1]]);
    return out;
  };
  return {
    site: entry.site,
    lots: entry.lots,
    outlines: {
      type: 'FeatureCollection',
      features: found.map(({ lot, outline }) => ({
        type: 'Feature',
        properties: { lot },
        geometry: {
          type: 'MultiPolygon',
          coordinates: outline.polygons.map((p) => p.map(pairs))
        }
      }))
    },
    bbox: [west - padLongitude, south - padLatitude, east + padLongitude, north + padLatitude],
    areaSquareMetres: Math.round(area),
    large: area >= rules.largeSiteSquareMetres,
    missing
  };
}

const sameList = (a: string[], b: string[]): boolean =>
  JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/**
 * Writes each entry's site file under `handDir` when it has none (unless `cacheOnly`) and its
 * cache file under `<cacheDir>/sites/`, from an existing site file's own lots. An existing site
 * file is never rewritten; one whose lots or buildings differ from the entry prints
 * `differs <site>`, with or without `cacheOnly`. 0 done, 1 a site differs or has no outline, 2 no
 * entry for `site`.
 */
export async function prepareSites(o: {
  entries: ListEntry[];
  names: Map<string, string>;
  outlines: Map<string, Outline>;
  rules: ImageryListRules;
  handDir: string;
  cacheDir: string;
  site: string | null;
  cacheOnly: boolean;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  const entries = o.site === null ? o.entries : o.entries.filter((e) => e.site === o.site);
  if (entries.length === 0) {
    o.err(`no site ${o.site} on the reading list`);
    return 2;
  }
  let code = 0;
  for (const e of entries) {
    // A site file's own lots make its cache, so the images match the readings' site.
    let lots = e.lots;
    const existing = readSiteFile(o.handDir, e.site);
    if (existing) {
      lots = existing.lots;
      if (!sameList(existing.lots, e.lots) || !sameList(existing.buildings, e.buildings)) {
        o.out(`differs ${e.site}`);
        code = 1;
      }
    } else if (!o.cacheOnly) {
      const file: ImagerySite = imagerySiteSchema.parse({
        site: e.site,
        name: o.names.get(e.site) ?? e.site,
        lots: e.lots,
        buildings: e.buildings,
        groups: e.groups,
        readings: []
      });
      const path = join(o.handDir, `${e.site}.json`);
      const options = (await resolveConfig(path)) ?? {};
      mkdirSync(o.handDir, { recursive: true });
      writeFileSync(path, await format(JSON.stringify(file), { ...options, filepath: path }));
      o.out(`wrote ${e.site}`);
    }
    const cache = siteCache({ site: e.site, lots }, o.outlines, o.rules);
    for (const lot of cache.missing) o.out(`no outline ${e.site} ${lot}`);
    if (cache.outlines.features.length === 0) {
      code = 1;
      continue;
    }
    writeJson(join(o.cacheDir, 'sites', `${e.site}.json`), cache);
  }
  return code;
}

/** The first address the evidence gives for each entry's things, by claim id. */
function namesOf(dataDir: string, entries: ListEntry[]): Map<string, string> {
  const siteOf = new Map<string, string>();
  for (const e of entries) for (const t of e.things) siteOf.set(t, e.site);
  const best = new Map<string, { id: string; text: string }>();
  for (const c of allClaims(dataDir)) {
    const site = siteOf.get(`${c.about.type}:${c.about.id}`);
    if (site === undefined) continue;
    const v = c.values;
    const text =
      v.address ?? [v.streetNumber, v.streetName, v.streetSuffix].filter(Boolean).join(' ');
    if (!text) continue;
    const was = best.get(site);
    if (!was || c.id < was.id) best.set(site, { id: c.id, text });
  }
  return new Map([...best].map(([site, b]) => [site, b.text]));
}

/**
 * `imagery prepare [--site <lot>] [--cache-only]`. Needs the raw cache's lot file (exit 2
 * without it, before anything is read or written); reads the committed history for the list.
 */
export async function prepareCommand(o: {
  repoRoot: string;
  dataDir: string;
  rawDir: string;
  cacheDir: string;
  site?: string | null;
  cacheOnly?: boolean;
  out: (l: string) => void;
  err: (l: string) => void;
}): Promise<number> {
  try {
    const buildLock = loadInputs(o.repoRoot).buildLock;
    const entry = buildLock.sources.find((s) => s.id === LOT_SOURCES.outlines) as
      LockEntry | undefined;
    if (!entry) throw new CannotRun(`${LOT_SOURCES.outlines}: not in the build lock`);
    const problems = await verifyRaw({ sources: [entry] }, o.rawDir);
    if (problems.length > 0)
      throw new CannotRun(
        `cannot read the City's lot file:\n${problems.map((p) => `  ${p}`).join('\n')}\n` +
          '  run npm run pipeline -- fetch --restore'
      );
    const { rules, list } = readList(o.repoRoot, o.dataDir);
    const cacheOnly = o.cacheOnly ?? false;
    const site = o.site ?? null;
    const entries = site === null ? list.entries : list.entries.filter((e) => e.site === site);
    const outlines = outlinesByLot(readOutlines(entry, o.rawDir).outlines);
    return await prepareSites({
      entries: list.entries,
      names: cacheOnly ? new Map() : namesOf(o.dataDir, entries),
      outlines,
      rules,
      handDir: join(o.repoRoot, SITE_FILES),
      cacheDir: o.cacheDir,
      site,
      cacheOnly,
      out: o.out,
      err: o.err
    });
  } catch (e) {
    if (!(e instanceof CannotRun)) throw e;
    o.err(e.message);
    return 2;
  }
}
