import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkCommand, checkSite, checkSites } from './check';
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
const NAIP_YEARS = [2012, 2014, 2016, 2018, 2020, 2022, 2024];
/** items.json with the files given and, unless `reasons` is false, a reason for each other year. */
const writeCache = (
  siteId: string,
  items: { source: string; image: string; day: string; link: string; file: string }[],
  large = false,
  reasons = true
) => {
  const held = new Set(items.map((i) => Number(i.day.slice(0, 4))));
  const missing = reasons
    ? NAIP_YEARS.filter((y) => !held.has(y)).map((year) => ({
        source: 'naip',
        year,
        reason: 'no NAIP item over the box'
      }))
    : [];
  write(join(cacheDir, siteId, 'items.json'), [...items, ...missing]);
  write(join(cacheDir, 'sites', `${siteId}.json`), { site: siteId, large });
};
const ES = 'https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items';
/** A pass every 10 days from January 2019 to February 2022. */
const sentinelDays = Array.from({ length: 115 }, (_, i) => {
  const d = new Date(Date.UTC(2019, 0, 5) + i * 10 * 86_400_000);
  return d.toISOString().slice(0, 10);
});
/** The last pass before `fall` and the first on or after it: what R34 proposes. */
const around = (fall: string): [string, string] => {
  const i = sentinelDays.findIndex((d) => d >= fall);
  return [sentinelDays[i - 1], sentinelDays[i]];
};
/** The role's own sentinel.csv: ratio 0.8 before `fall`, then 0.5, one control point. */
const writeSentinel = (siteId: string, extra = '', role = 'first', fall = '2021-06-10') => {
  mkdirSync(join(cacheDir, siteId, role), { recursive: true });
  writeFileSync(
    join(cacheDir, siteId, role, 'sentinel.csv'),
    'day,image,link,site_greenness,control_greenness,control_1,cloud_share\n' +
      sentinelDays
        .map((day) => `${day},S2A_${day},${ES}/S2A_${day},${day < fall ? 0.4 : 0.25},0.5,0.5,0`)
        .join('\n') +
      '\n' +
      extra
  );
};
const sentinelReading = (day: string, more: Partial<ImageReading> = {}): ImageReading =>
  naip(day, {
    source: 'sentinel-2',
    image: `S2A_${day}`,
    link: `${ES}/S2A_${day}`,
    ground: 'cannot-tell',
    work: 'cannot-tell',
    note: 'ratio 0.8',
    ...more
  });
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
      '0001001: reading 3 (sentinel-2 2021-03-01): the site has no control',
      '0001001: reading 3 (sentinel-2 2021-03-01): no first/sentinel.csv in the image cache'
    ]);
  });

  it('holds a NAIP reading to its image in items.json: day and link', () => {
    writeSite(
      site({
        readings: [
          naip('2020-06-01', { day: '2020-06-02' }),
          naip('2022-06-01', { link: `${PC}/other` }),
          naip('2024-06-01')
        ]
      })
    );
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')]);
    expect(check(true)).toEqual([
      '0001001: reading 1 (naip 2020-06-02): items.json gives day 2020-06-01',
      '0001001: reading 2 (naip 2022-06-01): items.json gives another link',
      '0001001: reading 3 (naip 2024-06-01): no image ca_m_3712230_ne_10_060_20240601 in items.json'
    ]);
  });

  it('names a year from 2012 to 2024 with no image and no reason in items.json', () => {
    writeSite(site());
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')], false, false);
    expect(check(true)).toEqual(
      NAIP_YEARS.filter((y) => y !== 2020 && y !== 2022).map(
        (y) => `0001001: no NAIP image of ${y} and no reason in items.json`
      )
    );
  });

  it('holds a satellite reading to the clearing the passes propose in the aerial bracket', () => {
    const control = [{ lat: 37.7, lon: -122.4 }];
    const [lastBefore, firstAfter] = around('2021-06-10');
    const later = sentinelDays[sentinelDays.indexOf(firstAfter) + 1];
    writeSite(
      site({
        control,
        readings: [
          naip('2020-06-01', { ground: 'overgrown' }),
          naip('2022-06-01', { work: 'seen' }),
          sentinelReading(lastBefore),
          sentinelReading(firstAfter),
          sentinelReading(later),
          sentinelReading('2018-12-01'),
          sentinelReading('2018-12-15', { image: 'S2A_2018-12-15', link: `${ES}/S2A_2018-12-15` }),
          sentinelReading(firstAfter, { image: `S2A_${firstAfter}`, link: `${ES}/x` })
        ]
      })
    );
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')], true);
    writeSentinel('0001001', `2018-12-15,S2A_2018-12-15,${ES}/S2A_2018-12-15,0.25,0.5,0.5,0.4\n`);
    expect(check(true)).toEqual([
      `0001001: reading 5 (sentinel-2 ${later}): not a pass the clearing proposes`,
      '0001001: reading 6 (sentinel-2 2018-12-01): no pass S2A_2018-12-01 in sentinel.csv',
      '0001001: reading 7 (sentinel-2 2018-12-15): the pass is dropped (cloud)',
      `0001001: reading 8 (sentinel-2 ${firstAfter}): sentinel.csv gives another link`,
      `0001001: sentinel-2 S2A_${firstAfter} (first): read whole 2 times`
    ]);
  });

  it('wants both proposed passes or neither, overgrown then bare (or cannot-tell)', () => {
    const [lastBefore, firstAfter] = around('2021-06-10');
    const aerial = [
      naip('2020-06-01', { ground: 'overgrown' }),
      naip('2022-06-01', { work: 'seen' })
    ];
    const control = [{ lat: 37.7, lon: -122.4 }];
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')], true);
    writeSentinel('0001001');
    writeSite(site({ control, readings: [...aerial, sentinelReading(firstAfter)] }));
    expect(check(true)).toEqual([
      `0001001: sentinel-2 (first): reads ${firstAfter} without ${lastBefore}; read both or neither`
    ]);
    writeSite(
      site({
        control,
        readings: [
          ...aerial,
          sentinelReading(lastBefore, { ground: 'bare' }),
          sentinelReading(firstAfter, { ground: 'overgrown' })
        ]
      })
    );
    expect(check(true)).toEqual([
      `0001001: reading 3 (sentinel-2 ${lastBefore}): ground bare; the last pass before is overgrown`,
      `0001001: reading 4 (sentinel-2 ${firstAfter}): ground overgrown; the first pass after is bare`
    ]);
    writeSite(
      site({
        control,
        readings: [
          ...aerial,
          sentinelReading(lastBefore, { ground: 'overgrown' }),
          sentinelReading(firstAfter, { ground: 'cannot-tell' })
        ]
      })
    );
    expect(check(true)).toEqual([]);
  });

  it('refuses any satellite reading where the aerial readings give no bracket', () => {
    const [lastBefore, firstAfter] = around('2021-06-10');
    writeSite(
      site({
        control: [{ lat: 37.7, lon: -122.4 }],
        readings: [
          naip('2020-06-01'),
          naip('2022-06-01', { work: 'seen' }),
          sentinelReading(lastBefore),
          sentinelReading(firstAfter)
        ]
      })
    );
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')], true);
    writeSentinel('0001001');
    const why = 'no aerial photo with plants before one with bare ground or work seen';
    expect(check(true)).toEqual([
      `0001001: reading 3 (sentinel-2 ${lastBefore}): no clearing proposed (${why})`,
      `0001001: reading 4 (sentinel-2 ${firstAfter}): no clearing proposed (${why})`
    ]);
  });

  it("holds each role's satellite readings to that role's own passes", () => {
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')], true);
    writeSentinel('0001001', '', 'first', '2021-06-10');
    writeSentinel('0001001', '', 'second', '2021-03-12');
    const byRole = (role: 'first' | 'second', days: string[], lat: number) =>
      site({
        control: [{ lat, lon: -122.4 }],
        readings: [
          naip('2020-06-01', { role, ground: 'overgrown' }),
          naip('2022-06-01', { role, work: 'seen' }),
          ...days.map((d) => sentinelReading(d, { role }))
        ]
      });
    const first = around('2021-06-10');
    const second = around('2021-03-12');
    expect(checkSite(byRole('first', first, 37.7), cacheDir)).toEqual([]);
    expect(checkSite(byRole('second', second, 37.71), cacheDir)).toEqual([]);
    expect(checkSite(byRole('second', first, 37.71), cacheDir)).toEqual([
      `0001001: reading 3 (sentinel-2 ${first[0]}): not a pass the clearing proposes`,
      `0001001: reading 4 (sentinel-2 ${first[1]}): not a pass the clearing proposes`
    ]);
  });

  it('refuses a day the calendar does not have, and an empty buildings list', () => {
    writeSite(
      site({
        readings: [naip('2020-06-01'), naip('2022-06-01', { day: '2022-02-30', buildings: [] })]
      })
    );
    const problems = check();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^reference\/hand\/imagery\/0001001\.json: .*readings\.1\.day/);
    expect(problems[0]).toMatch(/readings\.1\.buildings/);
  });

  it('takes a building that stands elsewhere only when the site holds it and says why', () => {
    const why = 'filed on the parent lot 0001000; stands on another parcel of it';
    writeSite(site({ elsewhere: [{ building: '201901010001', why }] }));
    expect(check()).toEqual([]);
    writeSite(
      site({
        elsewhere: [
          { building: '201901019999', why },
          { building: '201901010002', why: '  ' }
        ]
      })
    );
    const problems = check();
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/the site holds no building 201901019999 it says stands elsewhere/);
    expect(problems[0]).toMatch(/elsewhere\.1\.why/);
  });

  it('names a cache with items.json but no site file', () => {
    writeSite(site());
    writeCache('0001001', [item('2020-06-01'), item('2022-06-01')]);
    rmSync(join(cacheDir, 'sites'), { recursive: true });
    expect(check(true)).toEqual(['0001001: no site file in the image cache']);
  });

  it('names an image whose readings leave a building out, or name the one building', () => {
    writeSite(
      site({
        readings: [
          naip('2020-06-01', { buildings: ['201901010001'] }),
          naip('2022-06-01'),
          naip('2024-06-01')
        ]
      })
    );
    writeSite(
      site({
        site: '0002001',
        lots: ['0002001'],
        buildings: ['201901020001'],
        readings: [naip('2020-06-01', { buildings: ['201901020001'] }), naip('2022-06-01')]
      })
    );
    expect(check()).toEqual([
      '0001001: naip ca_m_3712230_ne_10_060_20200601 (first): building 201901010002 is not read',
      '0002001: reading 1 (naip 2020-06-01): names a building; a site of one building is read whole'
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

  it("names a document's lot off its site, a search with no site, a check before the date", () => {
    writeSite(site());
    write(join(repoRoot, 'reference/hand/site-documents.json'), {
      keyed: '2026-12-15',
      entries: [
        doc({ lots: ['0001001', '0009009'] }),
        doc({ checked: { by: 'person', day: '2023-03-01' } })
      ],
      searches: [
        { site: '0001001', searched: '2026-12-15', for: 'pause', found: 'nothing' },
        { site: '0009001', searched: '2026-12-15', for: 'pause', found: 'nothing' }
      ]
    });
    expect(check()).toEqual([
      'site-documents entry 1 (0001001): the site holds no lot 0009009',
      'site-documents entry 2 (0001001): checked 2023-03-01 before the document is dated',
      'site-documents search 2 (0009001): no site file 0009001.json'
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
    expect(check(true)).toEqual([
      '0001001: no site file in the image cache',
      '0001001: no items.json in the image cache'
    ]);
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
