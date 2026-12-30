import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Lock, LockEntry } from '../../pipeline/lib/lock';
import { storeBytes } from '../../pipeline/lib/raw';
import { loadInputs } from '../lib/build';
import { CannotRun } from '../lib/cannot-run';
import type { Claim } from '../lib/claim';
import { evidenceDir, MANIFEST } from '../lib/evidence';
import { keyOf } from '../lib/key';
import { writeBuckets, writeJson } from '../lib/store';
import { repoRoot } from '../test/fixture';
import { LOT_SOURCES, lotsInputs } from './key';
import { lotIdsOf, lotsCommand, readLotItems, readLots, readLotsManifest } from './run';

const dirs: string[] = [];
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'lots-run-'));
  dirs.push(d);
  return d;
};
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

const claim = (id: string, about: string, link?: string): Claim => ({
  id,
  origin: 'source',
  about: { type: 'lot', id: about },
  event: 'activity',
  when: null,
  rawWhen: null,
  implausible: null,
  figures: {},
  values: {},
  link: link ? { type: 'lot', id: link } : null,
  row: { source: 's', key: id, n: 0 },
  field: null,
  measure: 'permit-desk'
});

/** A small built evidence: claims that name lots (one untrimmed, one restored, one unknown). */
function evidenceIn(dataDir: string, more: Claim[] = []): void {
  const claims = [
    claim('s#b:x', '0001001'),
    claim('s#a:x', ' 3702803 ', '4002'),
    claim('s#c:x', '0009009', '0001001'),
    claim('s#d:x', 'ZZZ'),
    ...more
  ];
  const files = writeBuckets(join(evidenceDir(dataDir), 's'), new Map([['all', claims]]), []);
  writeJson(join(evidenceDir(dataDir), MANIFEST), {
    form: 2,
    key: 'ek',
    inputs: {},
    sources: [{ id: 's', rows: claims.length, claims: claims.length, files }]
  });
}

const HEAD = 'mapblklot,blklot,active,centroid_latitude,centroid_longitude';
const CSV =
  `${HEAD}\n0001001,0001001,true,0.5,0.5\n3702392,3702392,true,,\n3702392,3702803,true,,\n` +
  `0001001,0004002,false,,\n0009009,0009009,false,0.6,0.6\n,0600004A,true,,\n0011001,0011001,false,,\n0011001,0011002,true,,\n`;
const square = [
  [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
    [0, 0]
  ]
];
const feature = (b: string, m: string, g: unknown) => ({
  type: 'Feature',
  properties: { blklot: b, mapblklot: m },
  geometry: g
});
const GEO = JSON.stringify({
  type: 'FeatureCollection',
  features: [
    feature('0001001', '0001001', { type: 'Polygon', coordinates: square }),
    feature('3702392', '3702392', null)
  ]
});

function rawWith(): { rawDir: string; lock: Lock } {
  const rawDir = temp();
  const entry = (id: string, name: string, text: string): LockEntry => ({
    id,
    files: [storeBytes(rawDir, name, `fixture:${name}`, Buffer.from(text))],
    retrievedAt: '2026-12-04T00:00:00Z',
    upstreamVersion: 'f',
    rowCount: 0,
    license: 'f',
    homepage: 'f'
  });
  return {
    rawDir,
    lock: {
      sources: [
        entry(LOT_SOURCES.rows, 'attrs.csv', CSV),
        entry(LOT_SOURCES.outlines, 'parcels.geojson', GEO)
      ]
    }
  };
}

async function run(o: { dataDir: string; rawDir: string; lock: Lock; force?: boolean }) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await lotsCommand({
    repoRoot,
    dataDir: o.dataDir,
    rawDir: o.rawDir,
    force: o.force,
    buildLock: o.lock,
    out: (l) => out.push(l),
    err: (l) => err.push(l)
  });
  return { code, out, err };
}

describe('lotIdsOf', () => {
  it('names each lot id, about or link, once, with the smallest claim id', () => {
    const ids = lotIdsOf([claim('b', 'L1', 'L2'), claim('a', 'L2'), claim('c', 'L1')]);
    expect([...ids]).toEqual([
      ['L1', 'b'],
      ['L2', 'a']
    ]);
  });
});

describe('lotsCommand', () => {
  it('maps every lot id the evidence names, once, and reads them back', async () => {
    const dataDir = temp();
    evidenceIn(dataDir);
    const { rawDir, lock } = rawWith();
    const r = await run({ dataDir, rawDir, lock });
    expect(r.code).toBe(0);
    const m = readLotsManifest(dataDir);
    expect(m.lots).toBe(5);
    expect(m.byHow).toEqual({
      active: 1,
      'sub-lot': 1,
      'retired-stated': 1,
      'retired-inside': 1,
      unmatched: 1
    });
    expect(m.restored).toBe(1);
    expect(m.noGeometry).toBe(1);
    expect(r.out).toEqual([
      'lots 5',
      'active 1',
      'sub-lot 1',
      'retired-stated 1',
      'retired-inside 1',
      'unmatched 1',
      'restored 1',
      'no geometry 1',
      'no lot stated 0',
      'stated lot retired 0',
      m.key
    ]);
    const items = [...readLotItems(dataDir)];
    expect(items.map((i) => i.id).sort()).toEqual([
      'lot# 3702803 ',
      'lot#0001001',
      'lot#0009009',
      'lot#4002',
      'lot#ZZZ'
    ]);
    const lots = readLots(dataDir);
    expect(lots.get('0001001')).toBe('0001001');
    expect(lots.get(' 3702803 ')).toBe('3702392');
    expect(lots.get('4002')).toBe('0001001');
    expect(lots.get('0009009')).toBe('0001001');
    expect(lots.get('ZZZ')).toBe('ZZZ');
    expect(items.find((i) => i.about.id === ' 3702803 ')?.from).toEqual([
      's#a:x',
      'datasf-parcel-attrs#3702803:row'
    ]);
    expect(items.find((i) => i.about.id === 'ZZZ')?.from).toEqual(['s#d:x']);
    expect(m.files.every((f) => /^[0-9]$|^other$/.test(f.bucket))).toBe(true);
    expect(m.files.reduce((a, f) => a + f.items, 0)).toBe(5);
  });

  it('counts and names a lot the file states no lot for', async () => {
    const dataDir = temp();
    evidenceIn(dataDir, [claim('s#e:x', '0600004A')]);
    const { rawDir, lock } = rawWith();
    const r = await run({ dataDir, rawDir, lock });
    expect(r.code).toBe(0);
    expect(r.out).toContain('no lot stated 1: 0600004A');
    const m = readLotsManifest(dataDir);
    expect(m.noLotStated).toEqual(['0600004A']);
    expect(m.byHow.unmatched).toBe(2);
    expect(readLots(dataDir).get('0600004A')).toBe('0600004A');
  });

  it('counts and names a lot whose stated lot is retired', async () => {
    const dataDir = temp();
    evidenceIn(dataDir, [claim('s#e:x', '0011002')]);
    const { rawDir, lock } = rawWith();
    const r = await run({ dataDir, rawDir, lock });
    expect(r.out).toContain('stated lot retired 1: 0011002');
    const m = readLotsManifest(dataDir);
    expect(m.baseRetired).toEqual(['0011002']);
    expect(m.byHow['sub-lot']).toBe(2);
    expect(readLots(dataDir).get('0011002')).toBe('0011001');
  });

  it('gives the same bytes, manifest included, in two folders', async () => {
    const a = temp();
    const b = temp();
    evidenceIn(a);
    evidenceIn(b);
    const { rawDir, lock } = rawWith();
    await run({ dataDir: a, rawDir, lock });
    await run({ dataDir: b, rawDir, lock });
    const names = readdirSync(join(a, 'lots')).sort();
    expect(names).toContain('manifest.json');
    expect(readdirSync(join(b, 'lots')).sort()).toEqual(names);
    for (const n of names) {
      expect(readFileSync(join(a, 'lots', n)).equals(readFileSync(join(b, 'lots', n)))).toBe(true);
    }
  });

  it('is up to date for the same key, and runs again with force', async () => {
    const dataDir = temp();
    evidenceIn(dataDir);
    const { rawDir, lock } = rawWith();
    await run({ dataDir, rawDir, lock });
    const key = readLotsManifest(dataDir).key;
    // Nothing from the raw cache is needed when the key holds.
    const again = await run({ dataDir, rawDir: temp(), lock });
    expect(again.code).toBe(0);
    expect(again.out).toEqual([`lots ${key} is up to date`]);
    const forced = await run({ dataDir, rawDir, lock, force: true });
    expect(forced.out[0]).toBe('lots 5');
    expect(forced.out.at(-1)).toBe(key);
  });

  it('writes again when a bucket file is gone', async () => {
    const dataDir = temp();
    evidenceIn(dataDir);
    const { rawDir, lock } = rawWith();
    await run({ dataDir, rawDir, lock });
    const file = join(dataDir, 'lots', `${readLotsManifest(dataDir).files[0].bucket}.ndjson.br`);
    rmSync(file);
    const again = await run({ dataDir, rawDir, lock });
    expect(again.out[0]).toBe('lots 5');
    expect(existsSync(file)).toBe(true);
  });

  it('cannot run when the lot file is not in the raw cache, naming the source', async () => {
    const dataDir = temp();
    evidenceIn(dataDir);
    const { lock } = rawWith();
    const r = await run({ dataDir, rawDir: temp(), lock });
    expect(r.code).toBe(2);
    expect(r.err.join('\n')).toContain(LOT_SOURCES.rows);
    expect(r.err.join('\n')).toContain('run npm run pipeline -- fetch --restore');
    expect(existsSync(join(dataDir, 'lots'))).toBe(false);
  });

  it('cannot run without evidence, or when the lock lacks a lot source', async () => {
    const { rawDir, lock } = rawWith();
    const none = await run({ dataDir: temp(), rawDir, lock });
    expect(none.code).toBe(2);
    expect(none.err.join('\n')).toContain('no evidence under reference/data');
    const dataDir = temp();
    evidenceIn(dataDir);
    const r = await run({
      dataDir,
      rawDir,
      lock: { sources: lock.sources.filter((s) => s.id !== LOT_SOURCES.outlines) }
    });
    expect(r.code).toBe(2);
    expect(r.err.join('\n')).toContain(LOT_SOURCES.outlines);
  });
});

describe('readLotsManifest', () => {
  it('cannot run when there are no lots', () => {
    const dir = temp();
    expect(() => readLotsManifest(dir)).toThrow(CannotRun);
    expect(() => readLotsManifest(dir)).toThrow(
      'no lots under reference/data: run npx tsx reference/cli.ts lots'
    );
  });
});

describe('lotsInputs', () => {
  const { buildLock } = loadInputs(repoRoot);

  it("moves its key with the lot file and with the evidence's key, and not with a grouping file", () => {
    const files = lotsInputs(repoRoot, 'k', buildLock).files.map((f) => f.path);
    expect(files).toEqual(
      expect.arrayContaining(['reference/lots/map.ts', 'reference/lib/store.ts'])
    );
    expect(
      files.filter((f) => f.startsWith('reference/group/') || f.startsWith('reference/readers/'))
    ).toEqual([]);
    expect(keyOf(lotsInputs(repoRoot, 'k2', buildLock))).not.toBe(
      keyOf(lotsInputs(repoRoot, 'k', buildLock))
    );
    const moved: Lock = {
      sources: buildLock.sources.map((s) =>
        s.id === LOT_SOURCES.rows
          ? { ...s, files: s.files.map((f) => ({ ...f, sha256: 'x'.repeat(64) })) }
          : s
      )
    };
    expect(keyOf(lotsInputs(repoRoot, 'k', moved))).not.toBe(
      keyOf(lotsInputs(repoRoot, 'k', buildLock))
    );
  });

  it('names the source when the lock lacks it', () => {
    expect(() => lotsInputs(repoRoot, 'k', { sources: [] })).toThrow(LOT_SOURCES.rows);
  });
});
