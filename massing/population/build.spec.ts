import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDuck } from '../../pipeline/lib/duck';
import type { Lock, LockEntry } from '../../pipeline/lib/lock';
import {
  OUTLINES_FILES,
  OUTLINES_ID,
  outlinesInputsOf,
  outlinesUpstreamVersion
} from '../../pipeline/lib/outlines/artifact';
import { answersNow } from '../../pipeline/lib/outlines/gate';
import { OUTLINES_COLUMNS } from '../../pipeline/lib/outlines/mapped';
import { rasterize } from '../geom/grid';
import { area, boundsNear, boundsOf, intersect, region } from '../geom/rings';
import { CannotRun } from '../lib/cannot-run';
import { createHash } from 'node:crypto';
import { plainForm } from '../geom/clean';
import { DETAIL, boxesToMassing } from '../geom/massing';
import { writeJsonGz } from '../lib/gz';
import { podiumTower, courtBuilding, cornerLot, skewLot, slab } from '../test/fixtures';
import { buildPopulation, loadPopulation, populationDir, populationKey, tableOf } from './build';
import { loadFootprints, POPULATION_SOURCES } from './sources';
import { BANDS, type RealBuilding } from './types';

const hex = (c: string) => c.repeat(64);

function entry(id: string, shas: string[]): LockEntry {
  return {
    id,
    files: shas.map((sha256, i) => ({
      url: `https://example.org/${id}/${i}`,
      sha256,
      bytes: 1,
      archiveKey: `sources/${sha256}`,
      name: `${id}.page-00${i}`
    })),
    retrievedAt: '2026-01-01',
    upstreamVersion: '1',
    rowCount: 1,
    license: 'PDDL-1.0',
    homepage: 'https://example.org'
  };
}

/** The entries of the population's sources, the outlines recorded as chosen from them. */
function lockWith(change: Record<string, string[]> = {}): Lock {
  const lock: Lock = {
    sources: [
      ...POPULATION_SOURCES.map((id, i) => entry(id, change[id] ?? [hex(String(i))])),
      entry('datasf-streets', change['datasf-streets'] ?? [hex('f')])
    ]
  };
  const inputs = outlinesInputsOf(lock, null, answersNow(false), hex('c'));
  for (const e of lock.sources)
    if (e.id === OUTLINES_ID) e.upstreamVersion = outlinesUpstreamVersion(inputs);
  return lock;
}

describe('the population key', () => {
  it("keys the population by the sources' sha256 and the rules version", () => {
    const key = populationKey(lockWith(), 1);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(populationKey(lockWith(), 1)).toBe(key);
    expect(populationKey(lockWith({ 'datasf-parcels': [hex('a')] }), 1)).not.toBe(key);
    expect(populationKey(lockWith({ 'building-boxes': [hex('5'), hex('b')] }), 1)).not.toBe(key);
    expect(populationKey(lockWith({ [OUTLINES_ID]: [hex('d')] }), 1)).not.toBe(key);
    expect(populationKey(lockWith(), 2)).not.toBe(key);
    // another detail level gives another key
    expect(populationKey(lockWith(), 1, 'flat-1m-5m2')).not.toBe(key);
    expect(populationKey(lockWith(), 1, DETAIL.id)).toBe(key);
    // a source the population does not read leaves the key alone
    expect(populationKey(lockWith({ 'datasf-streets': [hex('e')] }), 1)).toBe(key);
  });

  it('cannot run without one of its sources', () => {
    const lock = lockWith();
    lock.sources = lock.sources.filter((s) => s.id !== 'datasf-housing-production');
    expect(() => populationKey(lock, 1)).toThrow(CannotRun);
  });
});

describe('building the population', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  const refusalOf = async (lock: Lock): Promise<unknown> => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-population-'));
    dirs.push(dir);
    const lockPath = join(dir, 'sources.lock.json');
    writeFileSync(lockPath, JSON.stringify(lock));
    return buildPopulation({ rawDir: dir, lockPath, cacheDir: join(dir, 'cache') }).catch((e) => e);
  };

  it('refuses a lock with no outlines, naming the command', async () => {
    const lock = lockWith();
    lock.sources = lock.sources.filter((s) => s.id !== OUTLINES_ID);
    const refusal = await refusalOf(lock);
    expect(refusal).toBeInstanceOf(CannotRun);
    expect(String(refusal)).toContain(
      'no building-outlines in the lock: run npm run pipeline -- outlines'
    );
  });

  it('refuses outlines made from other sources', async () => {
    const lock = lockWith();
    lock.sources.push(entry('overture-buildings', [hex('e')]));
    const refusal = await refusalOf(lock);
    expect(refusal).toBeInstanceOf(CannotRun);
    expect(String(refusal)).toMatch(/derived from overture-buildings .* pipeline -- outlines$/);
  });

  it('takes the placed outlines as footprints, none for a building taken off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-population-'));
    dirs.push(dir);
    const db = await openDuck();
    try {
      const square = 'POLYGON((10 20, 14 20, 14 23, 10 23, 10 20))';
      await db.run(`CREATE TABLE made(${OUTLINES_COLUMNS});
        INSERT INTO made (bid, source, geom) VALUES
          ('kept', 'city', ST_AsWKB(ST_GeomFromText('${square}'))::BLOB),
          ('off', 'none', NULL);
        COPY made TO '${join(dir, hex('7'))}' (FORMAT parquet)`);
      const outlines = entry(OUTLINES_ID, [hex('7')]);
      outlines.files[0].name = OUTLINES_FILES.outlines;
      await loadFootprints(db, { sources: [outlines] }, dir);
      const rows = await db.all<{ bid: string; x0: number; y0: number; m2: number }>(
        `SELECT bid, ST_XMin(geom) AS x0, ST_YMin(geom) AS y0, ST_Area(geom) AS m2
         FROM footprints ORDER BY bid`
      );
      expect(rows).toEqual([{ bid: 'kept', x0: 10, y0: 20, m2: 12 }]);
    } finally {
      await db.close();
    }
  });

  it('refuses a raw file that does not match the lock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-population-'));
    dirs.push(dir);
    const lock = lockWith();
    for (const e of lock.sources)
      for (const f of e.files) writeFileSync(join(dir, f.sha256), 'not the locked bytes');
    const lockPath = join(dir, 'sources.lock.json');
    writeFileSync(lockPath, JSON.stringify(lock));
    const badRaw = { rawDir: dir, lockPath, cacheDir: join(dir, 'cache') };
    await expect(buildPopulation(badRaw)).rejects.toThrow(/npm run pipeline -- fetch --restore/);
    await expect(buildPopulation(badRaw)).rejects.toBeInstanceOf(CannotRun);
  });

  it('refuses a population drawn at another detail level', () => {
    const dir = mkdtempSync(join(tmpdir(), 'massing-population-'));
    dirs.push(dir);
    const key = hex('9');
    writeJsonGz(join(populationDir(dir, key), 'population.json.gz'), {
      key,
      source: 'building-boxes',
      detail: 'flat-1m-5m2',
      buildings: [],
      counts: {}
    });
    expect(() => loadPopulation(dir, key)).toThrow(CannotRun);
    expect(() => loadPopulation(dir, key)).toThrow(/flat-1m-5m2/);
  });

  it('cannot load a population that was never built', () => {
    expect(() => loadPopulation(join(tmpdir(), 'massing-none'), hex('0'))).toThrow(
      /massing\/cli\.ts build/
    );
  });
});

interface Sample {
  key: string;
  source: string;
  detail: string;
  buildings: RealBuilding[];
}

const samplePath = resolve(import.meta.dirname, '../test/sample.json');

describe('the committed sample', () => {
  it('loads the committed sample: 3 buildings a band, each with a massing, frame and neighbours', () => {
    expect(statSync(samplePath).size).toBeLessThan(400 * 1024);
    const sample = JSON.parse(readFileSync(samplePath, 'utf8')) as Sample;
    expect(sample.key).toMatch(/^[0-9a-f]{64}$/);
    expect(sample.source).toBe('building-boxes');
    expect(sample.buildings).toHaveLength(12);
    BANDS.forEach((_, band) => {
      const inBand = sample.buildings.filter((b) => b.band === band);
      expect(inBand).toHaveLength(3);
      expect(new Set(inBand.map((b) => b.group)).size).toBe(3);
    });
    // a lot with streets all round (4715012) has no neighbours; the rest do
    expect(sample.buildings.filter((b) => b.lot.neighbours.columns.length === 0).length).toBe(1);
    for (const b of sample.buildings) {
      expect(b.massing.columns.length).toBeGreaterThan(0);
      // each neighbour column names the map lot it stands on, never the building's own
      expect(b.lot.neighbourLots).toHaveLength(b.lot.neighbours.columns.length);
      for (const lotId of b.lot.neighbourLots) {
        expect(lotId).toMatch(/^[0-9A-Z]{7,9}$/);
        expect([b.id, ...b.twinIds]).not.toContain(lotId);
      }
      // neighbours stand beside the lot in its frame, never on it
      const beside = b.lot.neighbours.columns.flatMap((c) => c.rings);
      if (beside.length) {
        expect(area(intersect(region(beside), region(b.lot.rings)))).toBeLessThan(1);
        expect(boundsNear(boundsOf(beside), boundsOf(b.lot.rings), 0)).toBe(true);
      }
      expect(Math.hypot(...b.lot.frame.u)).toBeCloseTo(1, 9);
      expect(b.lot.streetSides).toHaveLength(b.lot.outer.length);
      expect(b.lot.streetSides.some(Boolean)).toBe(true);
      expect(b.floorAreaM2).toBeGreaterThanOrEqual(BANDS[b.band].minM2);
      expect(b.floorAreaM2).toBeLessThan(BANDS[b.band].maxM2);
      const perHome = b.floorAreaM2 / b.homesRoll;
      expect(perHome).toBeGreaterThanOrEqual(15);
      expect(perHome).toBeLessThanOrEqual(320);
      const grid = rasterize(b.massing, b.lot.outer, b.lot.streetSides);
      let inLot = 0;
      let built = 0;
      grid.inLot.forEach((v, k) => {
        inLot += v;
        if (v && grid.stories[k]) built++;
      });
      expect(built / inLot).toBeGreaterThanOrEqual(0.2);
    }
  });

  it('tables the sample by band and era', () => {
    const sample = JSON.parse(readFileSync(samplePath, 'utf8')) as Sample;
    const table = tableOf(sample.buildings);
    expect(table.total).toBe(12);
    expect(table.byBandEra.map((row) => row.reduce((s, v) => s + v))).toEqual([3, 3, 3, 3]);
  });
});

/**
 * The geometry every cached population was built with: fixture boxes through boxesToMassing,
 * the plain form (detail level and tidy) and rasterize, rounded to the centimetre and hashed. A change in any of them
 * changes the population without changing the sources, so the key must change too.
 */
const GEOMETRY_PIN = 'ed2cde313dd98df8';

describe('the geometry behind the cache', () => {
  it('pins boxes to massing, DETAIL and raster on fixture lots', () => {
    const cases = [
      { lot: cornerLot(), boxes: podiumTower() },
      { lot: cornerLot(), boxes: courtBuilding() },
      { lot: skewLot(), boxes: slab() }
    ];
    const cm = (v: number) => Math.round(v * 100);
    const parts = cases.map(({ lot, boxes }) => {
      const massing = plainForm(boxesToMassing(lot.rings, boxes, lot.rings), lot.rings);
      const grid = rasterize(massing, lot.outer, lot.streetSides);
      return {
        columns: massing.columns.map((c) => ({
          top: cm(c.topM),
          area: cm(area(c.rings)),
          rings: c.rings.map((r) => r.map(([x, y]) => [cm(x), cm(y)]))
        })),
        stories: Array.from(grid.stories),
        toStreet: Array.from(grid.toStreet, (v) => Math.round(v * 10))
      };
    });
    const digest = createHash('sha256')
      .update(JSON.stringify({ detail: DETAIL.id, parts }))
      .digest('hex')
      .slice(0, 16);
    expect(
      digest,
      'the geometry under the population changed: raise POPULATION_RULES_VERSION, rebuild ' +
        '(npx tsx massing/cli.ts build --force), then re-pin GEOMETRY_PIN'
    ).toBe(GEOMETRY_PIN);
  });
});
