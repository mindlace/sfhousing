import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ImagerySite } from './files';
import { takeCommand } from './take';

const PC = 'https://planetarycomputer.microsoft.com/api/stac/v1/collections/naip/items';
const YEARS = [2012, 2014, 2016, 2018, 2020, 2022, 2024];
const image = (day: string) => `ca_m_3712230_ne_10_060_${day.replaceAll('-', '')}`;

/** A reader's reading: labels for buildings, no role and no readBy. */
const reading = (day: string, more: Record<string, unknown> = {}) => ({
  source: 'naip',
  image: image(day),
  day,
  link: `${PC}/${image(day)}`,
  ground: 'bare',
  work: 'not-seen',
  buildings: null,
  read: '2026-12-16',
  note: '',
  ...more
});

const siteFile = (more: Partial<ImagerySite> = {}): ImagerySite => ({
  site: '0001001',
  name: '1 Test St',
  lots: ['0001001', '0001002'],
  buildings: ['201901010001', '201901010002'],
  groups: ['stall-rule'],
  readings: [],
  ...more
});

let repoRoot: string;
let cacheDir: string;
const handPath = () => join(repoRoot, 'reference/hand/imagery/0001001.json');
const write = (path: string, value: unknown) => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
};
const writeReadings = (role: string, value: unknown) =>
  write(join(cacheDir, '0001001', `readings-${role}.json`), value);
const readSite = (path = handPath()): ImagerySite => JSON.parse(readFileSync(path, 'utf8'));

const take = async (role: 'first' | 'second' | 'earth', dir?: string) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await takeCommand({
    repoRoot,
    cacheDir,
    site: '0001001',
    role,
    dir: dir ?? null,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
};

beforeEach(() => {
  repoRoot = mkdtempSync(join(tmpdir(), 'imagery-take-'));
  cacheDir = join(repoRoot, 'cache');
  write(handPath(), siteFile());
  write(join(cacheDir, 'labels', '0001001.json'), {
    site: '0001001',
    labels: { A: '201901010001', B: '201901010002' }
  });
  write(join(cacheDir, 'sites', '0001001.json'), { site: '0001001', large: false });
  write(join(cacheDir, '0001001', 'items.json'), [
    ...['2020-06-01', '2022-06-01'].map((day) => ({
      source: 'naip',
      image: image(day),
      day,
      link: `${PC}/${image(day)}`,
      file: `naip-${day}.png`
    })),
    ...YEARS.filter((y) => y !== 2020 && y !== 2022).map((year) => ({
      source: 'naip',
      year,
      reason: 'no NAIP item over the box'
    }))
  ]);
});
afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

describe('imagery take', () => {
  it('maps labels to permits, sets role and readBy, and merges into the site file', async () => {
    writeReadings('first', {
      readings: [
        reading('2020-06-01', { buildings: ['A'], ground: 'overgrown' }),
        reading('2020-06-01', { buildings: ['B'] }),
        reading('2022-06-01', { work: 'seen' })
      ]
    });
    const r = await take('first');
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const site = readSite();
    expect(site.groups).toEqual(['stall-rule']);
    expect(site.readings.map((x) => [x.day, x.buildings, x.role, x.readBy, x.ground])).toEqual([
      ['2020-06-01', ['201901010001'], 'first', 'model', 'overgrown'],
      ['2020-06-01', ['201901010002'], 'first', 'model', 'bare'],
      ['2022-06-01', null, 'first', 'model', 'bare']
    ]);
  });

  it('never drops or changes a reading already there; taking again adds nothing', async () => {
    writeReadings('first', { readings: [reading('2020-06-01'), reading('2022-06-01')] });
    expect((await take('first')).code).toBe(0);
    const before = readFileSync(handPath(), 'utf8');
    expect((await take('first')).code).toBe(0);
    expect(readFileSync(handPath(), 'utf8')).toBe(before);
    writeReadings('first', {
      readings: [reading('2020-06-01', { ground: 'overgrown' }), reading('2022-06-01')]
    });
    const changed = await take('first');
    expect(changed.code).toBe(1);
    expect(changed.err.join('\n')).toMatch(/would change reading 1/);
    expect(readFileSync(handPath(), 'utf8')).toBe(before);
  });

  it('refuses a label the site does not have, a permit number, or a role of its own', async () => {
    for (const bad of [
      reading('2020-06-01', { buildings: ['C'] }),
      reading('2020-06-01', { buildings: ['201901010001'] }),
      reading('2020-06-01', { role: 'first' })
    ]) {
      writeReadings('first', { readings: [bad, reading('2022-06-01')] });
      const r = await take('first');
      expect(r.code).toBe(1);
      expect(readSite().readings).toEqual([]);
    }
  });

  it('refuses what imagery check would, and writes nothing', async () => {
    writeReadings('first', { readings: [reading('2020-06-01', { day: '2020-06-02' })] });
    const r = await take('first');
    expect(r.code).toBe(1);
    expect(r.err).toEqual([
      '0001001: 1 NAIP reading, at least 2 wanted',
      '0001001: reading 1 (naip 2020-06-02): items.json gives day 2020-06-01',
      '0001001: NAIP image ca_m_3712230_ne_10_060_20220601 (2022-06-01) has no reading'
    ]);
    expect(readSite().readings).toEqual([]);
  });

  it('sets control from the readings file, and refuses one that differs', async () => {
    const control = [{ lat: 37.7, lon: -122.4 }];
    writeReadings('first', { control, readings: [reading('2020-06-01'), reading('2022-06-01')] });
    expect((await take('first')).code).toBe(0);
    expect(readSite().control).toEqual(control);
    writeReadings('first', {
      control: [{ lat: 37.8, lon: -122.4 }],
      readings: [reading('2020-06-01'), reading('2022-06-01')]
    });
    const r = await take('first');
    expect(r.code).toBe(1);
    expect(r.err.join('\n')).toMatch(/control/);
  });

  it('with --dir, writes a copy of the site file with only that role readings', async () => {
    writeReadings('first', { readings: [reading('2020-06-01'), reading('2022-06-01')] });
    expect((await take('first')).code).toBe(0);
    writeReadings('second', {
      readings: [reading('2020-06-01', { ground: 'overgrown' }), reading('2022-06-01')]
    });
    const second = join(repoRoot, 'reference/known/imagery-second');
    const r = await take('second', second);
    expect(r.err).toEqual([]);
    expect(r.code).toBe(0);
    const copy = readSite(join(second, '0001001.json'));
    expect(copy.buildings).toEqual(['201901010001', '201901010002']);
    expect(copy.readings.map((x) => [x.role, x.ground])).toEqual([
      ['second', 'overgrown'],
      ['second', 'bare']
    ]);
    expect(readSite().readings.every((x) => x.role === 'first')).toBe(true);
  });

  it('needs the readings file, the labels and a site file', async () => {
    const r = await take('first');
    expect(r.code).toBe(2);
    expect(r.err[0]).toMatch(/readings-first\.json/);
    expect(existsSync(join(cacheDir, '0001001', 'readings-first.json'))).toBe(false);
  });
});
