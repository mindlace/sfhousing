import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Outline } from '../lots/file';
import { repoRoot } from '../test/fixture';
import { imagerySiteSchema } from './files';
import { readListRules, type ListEntry } from './list';
import { buildingLabel, prepareCommand, prepareSites, siteCache } from './prepare';

const rules = readListRules(repoRoot);

/** A square lot about 50 m a side at San Francisco's latitude. */
const square = (lot: string, lon: number, lat: number, side = 0.00045): Outline => ({
  blklot: lot,
  mapblklot: lot,
  bbox: [lon, lat, lon + side, lat + side],
  polygons: [[[lon, lat, lon + side, lat, lon + side, lat + side, lon, lat + side, lon, lat]]]
});

const entry: ListEntry = {
  site: '0001001',
  lots: ['0001001', '0001002'],
  buildings: ['201901010001'],
  things: ['permit:201901010001'],
  groups: ['stall-rule'],
  homes: 12,
  finished: false
};
const outlines = new Map([
  ['0001001', square('0001001', -122.4, 37.78)],
  ['0001002', square('0001002', -122.39955, 37.78)]
]);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'imagery-prepare-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const prepare = async (o: {
  entries?: ListEntry[];
  cacheOnly?: boolean;
  site?: string | null;
  buildingFacts?: Map<string, { lots: string[]; address: string | null }>;
}) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await prepareSites({
    entries: o.entries ?? [entry],
    names: new Map([['0001001', '1 Test St']]),
    outlines,
    rules,
    handDir: join(dir, 'hand'),
    cacheDir: join(dir, 'cache'),
    site: o.site ?? null,
    cacheOnly: o.cacheOnly ?? false,
    buildingFacts: o.buildingFacts ?? new Map(),
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
};
const handFile = () => join(dir, 'hand', '0001001.json');
const cacheFile = () => join(dir, 'cache', 'sites', '0001001.json');

describe('imagery prepare', () => {
  it('prepare writes a site file once and never rewrites its readings', async () => {
    const first = await prepare({});
    expect(first.code).toBe(0);
    const written = imagerySiteSchema.parse(JSON.parse(readFileSync(handFile(), 'utf8')));
    expect(written).toEqual({
      site: '0001001',
      name: '1 Test St',
      lots: ['0001001', '0001002'],
      buildings: ['201901010001'],
      groups: ['stall-rule'],
      readings: []
    });
    const read = {
      ...written,
      readings: [
        {
          source: 'naip',
          image: 'naip-2020',
          day: '2020-06-01',
          link: 'https://example.org/',
          ground: 'bare',
          work: 'not-seen',
          buildings: null,
          readBy: 'model',
          role: 'first',
          read: '2026-12-15',
          note: ''
        }
      ]
    };
    const text = JSON.stringify(read, null, 2) + '\n';
    writeFileSync(handFile(), text);
    const again = await prepare({ entries: [{ ...entry, groups: ['stall-rule', 'partner'] }] });
    expect(again.code).toBe(0);
    expect(readFileSync(handFile(), 'utf8')).toBe(text);

    const moved = await prepare({ entries: [{ ...entry, lots: ['0001001'] }] });
    expect(moved.code).toBe(1);
    expect(moved.out).toContain('differs 0001001');
    expect(readFileSync(handFile(), 'utf8')).toBe(text);
  });

  it('prepare --cache-only writes no site file', async () => {
    const r = await prepare({ cacheOnly: true });
    expect(r.code).toBe(0);
    expect(existsSync(handFile())).toBe(false);
    const cache = JSON.parse(readFileSync(cacheFile(), 'utf8'));
    expect(cache.site).toBe('0001001');
    expect(cache.outlines.type).toBe('FeatureCollection');
    expect(
      cache.outlines.features.map((f: { properties: { lot: string } }) => f.properties.lot)
    ).toEqual(['0001001', '0001002']);
  });

  it("makes the cache from an existing site file's lots, and reports a difference", async () => {
    await prepare({});
    for (const cacheOnly of [false, true]) {
      const r = await prepare({ entries: [{ ...entry, lots: ['0001001'] }], cacheOnly });
      expect(r.code).toBe(1);
      expect(r.out).toContain('differs 0001001');
      expect(JSON.parse(readFileSync(cacheFile(), 'utf8')).lots).toEqual(['0001001', '0001002']);
    }
  });

  it('labels each building A, B, ... by its smallest lot, and keeps permits apart', async () => {
    const three = { ...entry, buildings: ['201901010001', '201901010002', '201901010003'] };
    const facts = new Map([
      ['201901010001', { lots: ['0001002', '0009999'], address: '1 Test St' }],
      ['201901010003', { lots: ['0001001'], address: '3 Test St' }]
    ]);
    const r = await prepare({ entries: [three], cacheOnly: true, buildingFacts: facts });
    expect(r.code).toBe(0);
    const text = readFileSync(cacheFile(), 'utf8');
    expect(JSON.parse(text).buildings).toEqual([
      { label: 'A', lots: ['0001001'], address: '3 Test St' },
      { label: 'B', lots: ['0001002'], address: '1 Test St' },
      { label: 'C', lots: [], address: null }
    ]);
    // Nothing from the record a reader could date by: no permit number, no group.
    expect(text).not.toMatch(/20190101|stall-rule|groups/);
    expect(JSON.parse(readFileSync(join(dir, 'cache', 'labels', '0001001.json'), 'utf8'))).toEqual({
      site: '0001001',
      labels: { A: '201901010003', B: '201901010001', C: '201901010002' },
      buildings: JSON.parse(text).buildings
    });
  });

  it('labels past Z as AA, AB, ...', () => {
    expect(buildingLabel(0)).toBe('A');
    expect(buildingLabel(25)).toBe('Z');
    expect(buildingLabel(26)).toBe('AA');
    expect(buildingLabel(27)).toBe('AB');
  });

  it('limits prepare to the site --site names', async () => {
    const other = { ...entry, site: '0002001', lots: ['0002001'] };
    const r = await prepare({ entries: [entry, other], site: '0001001' });
    expect(r.code).toBe(0);
    expect(existsSync(join(dir, 'hand', '0002001.json'))).toBe(false);
    expect((await prepare({ site: '0009009' })).code).toBe(2);
  });

  it('writes the outlines, the box padded by 40 m, the area and whether it is large', () => {
    const cache = siteCache(entry, outlines, rules);
    const [west, south, east, north] = cache.bbox;
    expect(west).toBeCloseTo(-122.4 - 40 / (111_195 * Math.cos((37.780225 * Math.PI) / 180)), 6);
    expect(south).toBeCloseTo(37.78 - 40 / 111_195, 6);
    expect(east).toBeGreaterThan(-122.3991);
    expect(north).toBeGreaterThan(37.78045);
    // Two lots of about 50 by 40 m.
    expect(cache.areaSquareMetres).toBeGreaterThan(3500);
    expect(cache.areaSquareMetres).toBeLessThan(4500);
    expect(cache.large).toBe(true);
    expect(siteCache({ ...entry, lots: ['0001001'] }, outlines, rules).large).toBe(
      siteCache({ ...entry, lots: ['0001001'] }, outlines, rules).areaSquareMetres >= 2000
    );
    expect(siteCache({ ...entry, lots: ['0001001', '0009009'] }, outlines, rules).missing).toEqual([
      '0009009'
    ]);
  });

  it("exits 2 without the raw cache's lot file", async () => {
    const err: string[] = [];
    const code = await prepareCommand({
      repoRoot,
      dataDir: join(dir, 'data'),
      rawDir: join(dir, 'raw'),
      cacheDir: join(dir, 'cache'),
      site: null,
      cacheOnly: true,
      out: () => {},
      err: (l) => err.push(l)
    });
    expect(code).toBe(2);
    expect(err.join('\n')).toMatch(/lot file/);
    expect(existsSync(join(dir, 'cache'))).toBe(false);
  });
});
