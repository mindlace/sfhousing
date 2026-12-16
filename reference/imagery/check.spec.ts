import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkCommand, checkSites } from './check';
import type { ImageReading, ImagerySite, SiteDocument } from './files';

const PC = 'https://planetarycomputer.microsoft.com/api/stac/v1/collections/naip/items';

const naip = (day: string, more: Partial<ImageReading> = {}): ImageReading => ({
  source: 'naip',
  image: `ca_m_3712230_ne_10_060_${day.replaceAll('-', '')}`,
  day,
  link: `${PC}/ca_m_3712230_ne_10_060_${day.replaceAll('-', '')}`,
  ground: 'bare',
  work: 'not-seen',
  buildings: null,
  readBy: 'model',
  role: 'first',
  read: '2026-12-16',
  note: '',
  ...more
});

const site = (more: Partial<ImagerySite> = {}): ImagerySite => ({
  site: '0001001',
  name: '1 Test St',
  lots: ['0001001', '0001002'],
  buildings: ['201901010001', '201901010002'],
  groups: ['stall-rule'],
  readings: [naip('2020-06-01'), naip('2022-06-01')],
  ...more
});

const doc = (more: Partial<SiteDocument> = {}): SiteDocument => ({
  site: '0001001',
  lots: ['0001001'],
  buildings: null,
  stated: 'paused',
  day: '2023-03-01',
  address: '1 Test St',
  document: { title: 'Notice', url: 'https://example.org/notice', dated: '2023-03-02' },
  quote: 'Work on the site is paused.',
  checked: null,
  ...more
});

let repoRoot: string;
let cacheDir: string;
const dir = () => join(repoRoot, 'reference/hand/imagery');

const write = (path: string, value: unknown) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
};
const writeSite = (s: ImagerySite | Record<string, unknown>, name?: string) =>
  write(join(dir(), name ?? `${(s as ImagerySite).site}.json`), s);
const writeDocuments = (entries: SiteDocument[]) =>
  write(join(repoRoot, 'reference/hand/site-documents.json'), {
    keyed: '2026-12-15',
    entries,
    searches: []
  });
const writeCache = (
  siteId: string,
  items: { source: string; image: string; day: string; link: string; file: string }[],
  large = false
) => {
  write(join(cacheDir, siteId, 'items.json'), items);
  write(join(cacheDir, 'sites', `${siteId}.json`), { site: siteId, large });
};
const item = (day: string) => ({
  source: 'naip',
  image: `ca_m_3712230_ne_10_060_${day.replaceAll('-', '')}`,
  day,
  link: `${PC}/ca_m_3712230_ne_10_060_${day.replaceAll('-', '')}`,
  file: `naip-${day}.png`
});

const check = (withCache = false) =>
  checkSites({ repoRoot, dir: dir(), cacheDir: withCache ? cacheDir : null });

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), 'imagery-check-'));
  cacheDir = join(repoRoot, 'cache');
  writeDocuments([]);
});
afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

describe('checkSites', () => {
  it('finds nothing wrong with a sound site', () => {
    writeSite(site());
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')]);
    expect(check(true)).toEqual([]);
  });

  it('check refuses a site with one NAIP reading', () => {
    writeSite(site({ readings: [naip('2020-06-01')] }));
    expect(check()).toEqual(['0001001: 1 NAIP reading, at least 2 wanted']);
  });

  it('check names a NAIP image in the cache that has no reading', () => {
    writeSite(site());
    writeCache('0001001', [item('2018-06-01'), item('2020-06-01'), item('2022-06-01')]);
    expect(check(true)).toEqual([
      '0001001: NAIP image ca_m_3712230_ne_10_060_20180601 (2018-06-01) has no reading'
    ]);
  });

  it("check refuses a Google Earth reading whose link is not Google Earth's", () => {
    const earth = (link: string, image: string): ImageReading =>
      naip('2023-04-01', { source: 'google-earth', image, link, role: 'earth' });
    writeSite(
      site({
        readings: [
          naip('2020-06-01'),
          naip('2022-06-01'),
          earth('https://www.google.com/maps/@37.7,-122.4,100m', 'e1'),
          earth('https://earth.google.com/web/@37.7,-122.4,10a,100d', 'e2')
        ]
      })
    );
    expect(check()).toEqual([
      '0001001: reading 3 (google-earth 2023-04-01): link host www.google.com is not' +
        ' earth.google.com'
    ]);
  });

  it('takes Street View links only under www.google.com/maps', () => {
    const street = (link: string, image: string): ImageReading =>
      naip('2023-04-01', { source: 'street-view', image, link, role: 'earth' });
    writeSite(
      site({
        readings: [
          naip('2020-06-01'),
          naip('2022-06-01'),
          street('https://www.google.com/maps/@37.7,-122.4,3a', 'sv1'),
          street('https://www.google.com/search?q=x', 'sv2')
        ]
      })
    );
    expect(check()).toEqual([
      '0001001: reading 4 (street-view 2023-04-01): link https://www.google.com/search is not' +
        ' www.google.com/maps'
    ]);
  });

  it('names a file the schema refuses and a file not named for its site', () => {
    writeSite({ site: '0001009', readings: 'none' }, '0001009.json');
    writeSite(site(), 'other.json');
    const problems = check();
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/^reference\/hand\/imagery\/0001009\.json: /);
    expect(problems[1]).toBe(
      'reference/hand/imagery/other.json: a site file is named 0001001.json'
    );
  });

  it('names a Sentinel-2 reading on a site that is not large, or has no control', () => {
    const pass = naip('2021-03-01', {
      source: 'sentinel-2',
      image: 'S2A_10SEG_20210301_0_L2A',
      link: 'https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/S2A',
      note: 'ratio 0.41'
    });
    writeSite(site({ readings: [naip('2020-06-01'), naip('2022-06-01'), pass] }));
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')], false);
    expect(check(true)).toEqual([
      '0001001: reading 3 (sentinel-2 2021-03-01): the site is not large',
      '0001001: reading 3 (sentinel-2 2021-03-01): the site has no control'
    ]);
  });

  it("names a read day before the image's day, a month taken as its first day", () => {
    writeSite(
      site({
        readings: [
          naip('2020-06-01', { read: '2020-05-31' }),
          naip('2022-06-01'),
          {
            ...naip('2022-06-01'),
            source: 'google-earth',
            image: 'e',
            day: undefined,
            month: '2023-04',
            link: 'https://earth.google.com/web/',
            role: 'earth',
            read: '2023-04-01'
          }
        ]
      })
    );
    expect(check()).toEqual([
      '0001001: reading 1 (naip 2020-06-01): read 2020-05-31 before the image'
    ]);
  });

  it('takes several readings of one image that name different buildings', () => {
    writeSite(
      site({
        readings: [
          naip('2020-06-01', { buildings: ['201901010001'] }),
          naip('2020-06-01', { buildings: ['201901010002'] }),
          naip('2022-06-01')
        ]
      })
    );
    expect(check()).toEqual([]);
  });

  it('names a building read twice in one image, and a whole-site reading beside named ones', () => {
    writeSite(
      site({
        readings: [
          naip('2020-06-01', { buildings: ['201901010001'] }),
          naip('2020-06-01', { buildings: ['201901010001', '201901010002'] }),
          naip('2022-06-01', { buildings: ['201901010002'] }),
          naip('2022-06-01'),
          naip('2024-06-01'),
          naip('2024-06-01')
        ]
      })
    );
    expect(check()).toEqual([
      '0001001: naip ca_m_3712230_ne_10_060_20200601 (first): building 201901010001 is read twice',
      '0001001: naip ca_m_3712230_ne_10_060_20220601 (first): a whole-site reading beside' +
        ' readings that name buildings',
      '0001001: naip ca_m_3712230_ne_10_060_20240601 (first): read whole 2 times'
    ]);
  });

  it('lets two readers each read one image whole', () => {
    writeSite(site({ readings: [naip('2020-06-01'), naip('2022-06-01')] }));
    const second = join(repoRoot, 'reference/known/imagery-second');
    write(
      join(second, '0001001.json'),
      site({ readings: [naip('2020-06-01', { role: 'second' }), naip('2022-06-01')] })
    );
    expect(checkSites({ repoRoot, dir: second, cacheDir: null })).toEqual([]);
    expect(check()).toEqual([]);
  });

  it('names a document with no quote, a site with no file, or a building its site lacks', () => {
    writeSite(site());
    writeDocuments([
      doc(),
      doc({ quote: '   ' }),
      doc({ site: '0009001', lots: ['0009001'] }),
      doc({ buildings: ['201901019999'] })
    ]);
    expect(check()).toEqual([
      'site-documents entry 2 (0001001): no quote',
      'site-documents entry 3 (0009001): no site file 0009001.json',
      'site-documents entry 4 (0001001): the site holds no building 201901019999'
    ]);
  });

  it('names a document the schema refuses', () => {
    writeSite(site());
    write(join(repoRoot, 'reference/hand/site-documents.json'), {
      keyed: '2026-12-15',
      entries: [
        { ...doc(), document: { title: 'x', url: 'http://example.org', dated: '2023-01-01' } }
      ],
      searches: []
    });
    const problems = check();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^reference\/hand\/site-documents\.json: /);
  });

  it('names a site whose images are not in the cache', () => {
    writeSite(site());
    expect(check(true)).toEqual(['0001001: no items.json in the image cache']);
  });
});

describe('checkCommand', () => {
  it('prints each problem and exits 1, or says all is sound and exits 0', () => {
    const out: string[] = [];
    const run = () =>
      checkCommand({ repoRoot, dir: dir(), cacheDir: null, out: (l) => out.push(l) });
    writeSite(site());
    expect(run()).toBe(0);
    expect(out).toEqual(['1 site file, no problem']);
    writeSite(site({ readings: [naip('2020-06-01')] }));
    out.length = 0;
    expect(run()).toBe(1);
    expect(out).toEqual(['0001001: 1 NAIP reading, at least 2 wanted', '1 site file, 1 problem']);
  });
});
