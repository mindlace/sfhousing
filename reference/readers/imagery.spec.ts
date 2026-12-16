import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { commit } from '../lib/claim';
import { imageReadingSchema, imagerySiteSchema, readingWhen } from '../imagery/files';
import { handInput, repoRoot } from '../test/fixture';
import { tempRepoWithHand } from '../test/temp-repo';
import { imageryReader, siteDocumentsReader } from './imagery';

const fixture = (name: string): string =>
  readFileSync(join(repoRoot, 'reference/test/fixtures/imagery', name), 'utf8');
type SiteJson = { readings: Record<string, unknown>[] } & Record<string, unknown>;
const site = (): SiteJson => JSON.parse(fixture('4591D146.json'));
const reading = (over: Record<string, unknown> = {}) => ({ ...site().readings[0], ...over });

/** Reads a record whose only image reading files are these. */
async function readSite(files: Record<string, string>) {
  const root = tempRepoWithHand({});
  try {
    const dir = join(root, 'reference/hand/imagery');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return await imageryReader.read({ ...handInput('hand-imagery'), repoRoot: root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('the image reading files', () => {
  it('refuses a reading with both a day and a month', () => {
    expect(imageReadingSchema.safeParse(reading()).success).toBe(true);
    expect(imageReadingSchema.safeParse(reading({ month: '2018-05' })).success).toBe(false);
    expect(imageReadingSchema.safeParse(reading({ day: undefined })).success).toBe(false);
  });

  it('refuses a Sentinel-2 reading that says work is seen', () => {
    const s2 = { source: 'sentinel-2', work: 'seen' };
    expect(imageReadingSchema.safeParse(reading(s2)).success).toBe(false);
    expect(imageReadingSchema.safeParse(reading({ ...s2, work: 'not-seen' })).success).toBe(true);
  });

  it('refuses a reading naming a building the site does not hold', () => {
    const s = site();
    s.readings[1].buildings = ['999999999999'];
    expect(imagerySiteSchema.safeParse(s).success).toBe(false);
    expect(imagerySiteSchema.safeParse(site()).success).toBe(true);
  });

  it('refuses a site file whose site is not its smallest lot or whose file is not named for it', async () => {
    expect(imagerySiteSchema.safeParse({ ...site(), site: '4591D156' }).success).toBe(false);
    const text = fixture('4591D146.json');
    await expect(readSite({ '4591D156.json': text })).rejects.toThrow(/named for its site/);
  });

  it("makes one image-reading claim per reading, about the site's smallest lot, keyed by site", async () => {
    const r = await readSite({ '4591D146.json': fixture('4591D146.json') });
    expect(r.rows).toBe(3);
    const claims = commit(r.claims);
    expect(claims.map((c) => c.id)).toEqual([
      'hand-imagery#4591D146:reading',
      'hand-imagery#4591D146~1:reading',
      'hand-imagery#4591D146~2:reading'
    ]);
    expect(claims.every((c) => c.measure === 'imagery' && c.event === 'image-reading')).toBe(true);
    expect(claims.every((c) => c.about.type === 'lot' && c.about.id === '4591D146')).toBe(true);
    expect(claims[0]).toMatchObject({
      when: { day: '2018-05-07' },
      rawWhen: '2018-05-07',
      field: 'ground'
    });
    expect(claims[0].values).toMatchObject({
      site: '4591D146',
      lots: '4591D156,4591D146',
      siteBuildings: '201412163800,201602129567',
      source: 'naip',
      ground: 'bare',
      work: 'not-seen',
      readBy: 'model',
      role: 'first',
      read: '2026-12-16'
    });
    expect(claims[0].values).not.toHaveProperty('buildings');
    expect(claims[1].values.buildings).toBe('201412163800');
  });

  it('carries the buildings that stand elsewhere, with why, on every reading of the site', async () => {
    const plain = await readSite({ '4591D146.json': fixture('4591D146.json') });
    expect(plain.claims.every((c) => !('siteElsewhere' in c.values))).toBe(true);
    const elsewhere = [{ building: '201602129567', why: 'filed on the parent lot' }];
    const r = await readSite({ '4591D146.json': JSON.stringify({ ...site(), elsewhere }) });
    expect(r.claims).toHaveLength(3);
    for (const c of r.claims) expect(JSON.parse(c.values.siteElsewhere)).toEqual(elsewhere);
  });

  it('keeps a month-only reading as its year with the month in rawWhen', async () => {
    expect(readingWhen({ month: '2020-06' })).toEqual({ when: { year: 2020 }, rawWhen: '2020-06' });
    const r = await readSite({ '4591D146.json': fixture('4591D146.json') });
    expect(r.claims[1]).toMatchObject({ when: { year: 2020 }, rawWhen: '2020-06' });
    expect(r.claims[1].values.month).toBe('2020-06');
  });

  it('makes no claim for an unchecked document or a search, and counts each', async () => {
    const entry = (checked: unknown) => ({
      site: '4591D146',
      lots: ['4591D146'],
      buildings: null,
      stated: 'paused',
      month: '2019-03',
      address: '1 Test St',
      document: { title: 'T', url: 'https://example.org/t', dated: '2019-03-05' },
      quote: 'Work is paused.',
      checked
    });
    const file = JSON.stringify({
      keyed: '2026-12-15',
      entries: [entry(null), entry({ by: 'person', day: '2026-12-16' })],
      searches: [
        { site: '4591D146', searched: '2026-12-16', for: 'a stop notice', found: 'nothing' }
      ]
    });
    const root = tempRepoWithHand({ 'site-documents.json': file });
    try {
      const got = await siteDocumentsReader.read({
        ...handInput('hand-site-documents'),
        repoRoot: root
      });
      expect(got.rows).toBe(3);
      expect(got.skipped).toEqual({ 'not-checked': 1, 'search-found-nothing': 1 });
      expect(got.claims).toHaveLength(1);
      expect(got.claims[0]).toMatchObject({
        event: 'site-document',
        when: { year: 2019 },
        rawWhen: '2019-03'
      });
      expect(got.claims[0].values).toMatchObject({ stated: 'paused', checkedBy: 'person' });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
