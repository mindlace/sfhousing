// Tagged `tools`: the tippecanoe/pmtiles tests skip with a message when the tool is absent.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BBOX, LIVE_PROFILE } from '../config';
import { which, run } from '../lib/exec';
import { runSql } from '../lib/sql';
import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import type { Duck } from '../lib/duck';
import { FRONTS_ID } from '../lib/fronts/artifact';
import { BOXES_ID, boxesFilesOf } from '../lib/lidar/artifact';
import { SOLIDS_ID } from '../lib/solids/artifact';
import { readLock, writeLock } from '../lib/lock';
import { NodeFileSource } from '../lib/pmtiles-file';
import { build } from '../steps/build';
import { writeRenderBoxes } from '../steps/render-boxes';
import {
  installFonts,
  parcelIdsAtZoom,
  SPLIT_MAX_TILE_BYTES,
  tileDropReports,
  writeBasemap,
  writeBuildingsTiles,
  z12TileBytes
} from '../steps/tiles';
import { MINI, miniDuck, openMiniDuck } from './helpers';

const lngX = (lng: number, z: number) => Math.floor(((lng + 180) / 360) * 2 ** z);
const latY = (lat: number, z: number) => {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};

const hasTippecanoe = !!(await which('tippecanoe'));
const hasPmtiles = !!(await which('pmtiles'));
if (!hasTippecanoe) console.warn('[tools] tippecanoe not found: skipping buildings tiles test');
if (!hasPmtiles) console.warn('[tools] pmtiles not found: skipping pmtiles-based tests');

describe.skipIf(!hasTippecanoe || !hasPmtiles)('tiles [tools]', () => {
  it('writes buildings.pmtiles whose features carry typed parcelId/heightM/baseM/hs', async () => {
    const db = await miniDuck();
    await runSql(db);
    const out = mkdtempSync(join(tmpdir(), 'sfh-tiles-'));
    await writeBuildingsTiles(db, out, out);
    const meta = JSON.parse(
      (await run('pmtiles', ['show', join(out, 'buildings.pmtiles'), '--metadata'])).stdout
    );
    const layer = meta.vector_layers.find((l: { id: string }) => l.id === 'buildings');
    expect(layer.minzoom).toBeLessThanOrEqual(12);
    expect(layer.fields).toMatchObject({
      parcelId: 'String',
      heightM: 'Number',
      baseM: 'Number',
      hs: 'Number'
    });
    const stats = meta.tilestats.layers.find((l: { layer: string }) => l.layer === 'buildings');
    const parcelAttr = stats.attributes.find(
      (a: { attribute: string }) => a.attribute === 'parcelId'
    );
    expect(parcelAttr.type).toBe('string');
    expect(parcelAttr.values).toContain('0026T001A');
    const seq = readFileSync(join(out, 'buildings.geojsonseq'), 'utf8').trim().split('\n');
    const props = seq.map((l) => JSON.parse(l).properties);
    expect(props.some((p: Record<string, unknown>) => !('parcelId' in p))).toBe(true); // pier
    for (const p of props) {
      expect(Object.keys(p).every((k) => ['parcelId', 'heightM', 'baseM', 'hs'].includes(k))).toBe(
        true
      );
    }
  });
});

/** Main's buildings tiles from before the boxes work (fixtures/mini/README.md): never regenerated. */
const NO_BOXES = join(MINI, 'tiles-no-boxes');
/** tippecanoe's argv on main (tiles.ts before the zoom split). */
const MAIN_ARGS = [
  '-o',
  'buildings.pmtiles',
  '-l',
  'buildings',
  '-Z',
  '12',
  '-z',
  '15',
  '-y',
  'parcelId',
  '-y',
  'heightM',
  '-y',
  'baseM',
  '-y',
  'hs',
  '-T',
  'parcelId:string',
  '-T',
  'heightM:float',
  '-T',
  'baseM:float',
  '-T',
  'hs:int',
  '--drop-smallest-as-needed',
  '--maximum-tile-bytes=400000',
  '--no-simplification-of-shared-nodes',
  '--force',
  'buildings.geojsonseq'
];
const TODAY_FIELDS = ['parcelId', 'heightM', 'baseM', 'hs'];
const SPLIT_FIELDS = [...TODAY_FIELDS, 'src', 'groundM', 'groundMinM'];
/** Label points of the mini lots the checks below look at. */
const LOT: Record<string, [number, number]> = {
  '3512001': [-122.4194432, 37.7601351],
  '3512010': [-122.4184219, 37.7601349],
  '3512011': [-122.4183084, 37.7601349],
  '3512014': [-122.4179679, 37.7601348],
  '3512015': [-122.4098382, 37.7601323]
};

interface TileFeature {
  props: Record<string, string | number | boolean>;
  /** The feature's geometry as GeoJSON (lng/lat). */
  geometry: string;
}

/** The `buildings` features of the z tile holding `at`, or [] when the tile is absent. */
async function tileFeatures(file: string, z: number, at: [number, number]): Promise<TileFeature[]> {
  const [x, y] = [lngX(at[0], z), latY(at[1], z)];
  const t = await new PMTiles(new NodeFileSource(file)).getZxy(z, x, y);
  if (!t) return [];
  const layer = new VectorTile(new Pbf(new Uint8Array(t.data))).layers.buildings;
  return [...Array(layer?.length ?? 0).keys()].map((i) => {
    const f = layer.feature(i);
    return { props: f.properties, geometry: JSON.stringify(f.toGeoJSON(x, y, z).geometry) };
  });
}

/**
 * The parcel holding a point inside the feature (ST_PointOnSurface), or null. F14: never by
 * intersection, since a box of lot 11 shares its edge with lot 10.
 */
async function parcelOf(db: Duck, f: TileFeature): Promise<string | null> {
  const rows = await db.all<{ id: string }>(
    `SELECT id FROM parcels
     WHERE ST_Contains(ST_Transform(geom, 'EPSG:7131', 'EPSG:4326', always_xy := true),
                       ST_PointOnSurface(ST_GeomFromGeoJSON('${f.geometry}')))
     ORDER BY id`
  );
  expect(rows.length, f.geometry).toBeLessThanOrEqual(1);
  return rows[0]?.id ?? null;
}

const sortedFeatures = (fs: TileFeature[]) => fs.map((f) => JSON.stringify(f)).sort();

describe.skipIf(!hasTippecanoe || !hasPmtiles)('buildings tiles zoom split [tools]', () => {
  let db: Duck;
  /** The outlines as the mini chose them, with no boxes. */
  const chosenOut = mkdtempSync(join(tmpdir(), 'sfh-tiles-chosen-'));
  const plainOut = mkdtempSync(join(tmpdir(), 'sfh-tiles-plain-'));
  const splitOut = mkdtempSync(join(tmpdir(), 'sfh-tiles-split-'));
  const calls: { cmd: string; args: string[] }[] = [];
  let plain: { dropsAtSplit: number };
  let split: { dropsAtSplit: number };
  const chosenFile = join(chosenOut, 'buildings.pmtiles');
  const plainFile = join(plainOut, 'buildings.pmtiles');
  const splitFile = join(splitOut, 'buildings.pmtiles');

  beforeAll(async () => {
    db = await openMiniDuck();
    await runSql(db);
    // Before writeRenderBoxes: the db of a lock without the artifact.
    await writeBuildingsTiles(db, chosenOut, chosenOut);
    // Main's archive had Overture's outlines as mapped.
    const before = await openMiniDuck();
    await runSql(before, undefined, 'mapped');
    plain = await writeBuildingsTiles(before, plainOut, plainOut, undefined, {
      run: (cmd, args, opts) => {
        calls.push({ cmd, args });
        return run(cmd, args, opts);
      }
    });
    before.close();
    const files = boxesFilesOf(readLock(join(MINI, 'sources.lock.json')), join(MINI, 'raw'), true);
    expect((await writeRenderBoxes({ db, files, derivedDir: splitOut })).written).toBe(true);
    split = await writeBuildingsTiles(db, splitOut, splitOut, { split: true });
  });
  afterAll(() => db?.close());

  it('without the boxes is one run, as before', () => {
    expect(plain).toEqual({ dropsAtSplit: 0 });
    expect(
      readFileSync(join(plainOut, 'buildings.geojsonseq')).equals(
        readFileSync(join(NO_BOXES, 'buildings.geojsonseq'))
      )
    ).toBe(true);
    expect(calls).toEqual([{ cmd: 'tippecanoe', args: MAIN_ARGS }]);
    expect(readFileSync(plainFile).equals(readFileSync(join(NO_BOXES, 'buildings.pmtiles')))).toBe(
      true
    );
  });

  it('a build whose lock has no building-boxes entry draws the outlines as they are', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sfh-tiles-nobox-'));
    cpSync(MINI, root, { recursive: true });
    const lockPath = join(root, 'sources.lock.json');
    const lock = readLock(lockPath);
    // the solids and the fronts sit on the boxes: a lock without boxes has neither
    const made = [BOXES_ID, SOLIDS_ID, FRONTS_ID];
    lock.sources = lock.sources.filter((s) => !made.includes(s.id));
    writeLock(lockPath, lock);
    const outRoot = mkdtempSync(join(tmpdir(), 'sfh-tiles-nobox-out-'));
    const { outDir, results } = await build({
      lockPath,
      rawDir: join(root, 'raw'),
      rawByName: true,
      outRoot,
      derivedRoot: mkdtempSync(join(tmpdir(), 'sfh-tiles-nobox-derived-')),
      datasetVersion: 'fixture-0',
      builtAt: '2026-10-10T00:00:00.000Z'
    });
    expect(
      readFileSync(join(outDir, 'buildings.pmtiles')).equals(
        readFileSync(join(chosenOut, 'buildings.pmtiles'))
      )
    ).toBe(true);
    const counts = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')).counts;
    expect(
      Object.keys(counts).filter((k) =>
        /^(boxes|render|solids|mesh_tiles)\.|^tiles\.buildings/.test(k)
      )
    ).toEqual([]);
    expect(existsSync(join(outDir, 'mesh-tiles.pmtiles'))).toBe(false);
    const report = JSON.parse(readFileSync(join(outDir, 'report.json'), 'utf8')) as {
      warnings: string[];
    };
    expect(report.warnings).toContain(
      'no building-solids artifact: mesh-tiles.pmtiles not written (run npm run pipeline -- solids)'
    );
    const manifest = JSON.parse(readFileSync(join(outDir, 'manifest.json'), 'utf8')) as object;
    expect('meshTiles' in manifest).toBe(false);
    expect(results.find((r) => r.id === 'V37')).toEqual({
      id: 'V37',
      ok: true,
      detail: 'no boxes artifact'
    });
  }, 300_000);

  it('z12-13 draw a parts building as its render boxes, every other building as before', async () => {
    // F3: every mini lot lies in one z12 and one z13 tile, so compare by parcel, not by tile.
    const partParcels = (
      await db.all<{ parcel_id: string }>(
        `SELECT DISTINCT parcel_id FROM render_export
         WHERE parcel_id IS NOT NULL AND bid IN (SELECT bid FROM render_boxes WHERE src = 'part')`
      )
    ).map((r) => r.parcel_id);
    expect(partParcels).toEqual(expect.arrayContaining(['3512010', '3512011', '3512014']));
    const pairs = (fs: TileFeature[], id: string) =>
      fs.filter((f) => f.props.parcelId === id).map((f) => `${f.props.heightM}/${f.props.baseM}`);
    const z15 = pairs(await tileFeatures(splitFile, 15, LOT['3512014']), '3512014');
    expect(z15.length).toBe(8);
    for (const z of [12, 13]) {
      const fs = await tileFeatures(splitFile, z, LOT['3512014']);
      expect(fs.length, `z${z}`).toBeGreaterThan(0);
      for (const f of fs)
        expect(Object.keys(f.props).filter((k) => !TODAY_FIELDS.includes(k))).toEqual([]);
      // b14's z13 features are a subset of its z15 boxes (F9: tippecanoe may merge or drop some).
      const b14 = pairs(fs, '3512014');
      expect(b14.length, `z${z}`).toBeGreaterThan(1);
      for (const p of b14) expect(z15, `z${z}`).toContain(p);
      expect(b14, `z${z}`).toEqual(expect.arrayContaining(['20/0', '52/20']));
      // b10 (part + LiDAR step) and b11 by parcel.
      const heights = (id: string) =>
        new Set(fs.filter((f) => f.props.parcelId === id).map((f) => f.props.heightM));
      expect(heights('3512010'), `z${z}`).toEqual(new Set([18]));
      expect(heights('3512011'), `z${z}`).toEqual(new Set([18, 26]));
      // Every other building (no part boxes) is as in the archive without the artifact.
      const rest = (fs: TileFeature[]) =>
        sortedFeatures(
          fs.filter(
            (f) =>
              f.props.parcelId !== undefined && !partParcels.includes(f.props.parcelId as string)
          )
        );
      for (const at of Object.values(LOT)) {
        const r = rest(await tileFeatures(chosenFile, z, at));
        expect(r.length, `z${z}`).toBeGreaterThan(0);
        expect(rest(await tileFeatures(splitFile, z, at)), `z${z}`).toEqual(r);
      }
    }
  });

  it('parcelIdsAtZoom counts the decoded parcel ids', async () => {
    for (const z of [12, 13]) {
      const ids = new Set<string>();
      for (const at of Object.values(LOT)) {
        for (const f of await tileFeatures(splitFile, z, at))
          if (f.props.parcelId !== undefined) ids.add(String(f.props.parcelId));
      }
      const n = await parcelIdsAtZoom(splitFile, z, BBOX);
      expect(n, `z${z}`).toBeGreaterThan(0);
      expect(n, `z${z}`).toBe(ids.size);
    }
  });

  it('z14+ carry the new boxes', async () => {
    for (const z of [14, 15]) {
      for (const at of Object.values(LOT)) {
        const fs = await tileFeatures(splitFile, z, at);
        expect(fs.length, `z${z}`).toBeGreaterThan(0);
        for (const f of fs) {
          expect(Object.keys(f.props).filter((k) => !SPLIT_FIELDS.includes(k))).toEqual([]);
          expect(['box', 'base', 'front', 'step', 'part']).toContain(f.props.src);
        }
      }
    }
    const z15 = await tileFeatures(splitFile, 15, LOT['3512014']);
    const of = (id: string) => z15.filter((f) => f.props.parcelId === id).map((f) => f.props);
    const b14 = of('3512014');
    expect(new Set(b14.map((p) => p.src))).toEqual(new Set(['part']));
    expect(new Set(b14.map((p) => `${p.heightM}/${p.baseM}`)).size).toBe(8);
    const b01 = of('3512001');
    expect(b01.length).toBeGreaterThan(0);
    for (const p of b01) {
      expect(p.src).toBe('base');
      expect(p.groundM as number).toBeCloseTo(20, 1);
      expect(p.groundMinM as number).toBeCloseTo(20, 1);
    }
    const bbay = (await tileFeatures(splitFile, 15, LOT['3512015']))
      .filter((f) => f.props.parcelId === '3512015')
      .map((f) => f.props);
    expect(bbay.length).toBeGreaterThan(0);
    for (const p of bbay) {
      expect(p.src).toBe('box');
      // bbay has no ground (null): the key is left out, never written as null.
      expect('groundM' in p || 'groundMinM' in p).toBe(false);
    }
  });

  it('every z14+ feature of a parcel carries its parcelId (Review Focus 5)', async () => {
    const perLot = new Map<string, number>();
    for (const z of [14, 15]) {
      const seen = new Set<string>();
      for (const at of Object.values(LOT)) {
        const key = `${lngX(at[0], z)}/${latY(at[1], z)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        for (const f of await tileFeatures(splitFile, z, at)) {
          const lot = await parcelOf(db, f);
          expect(f.props.parcelId, `z${z} ${f.geometry}`).toBe(lot ?? undefined);
          if (z === 15 && lot) perLot.set(lot, (perLot.get(lot) ?? 0) + 1);
        }
      }
    }
    // Every box of a parcel shares its parcelId, so the `replaced` feature-state (keyed by
    // promoteId) hides them all: lot 10's part, lot 11's base and step, lot 14's 8 parts.
    expect(perLot.get('3512010')).toBe(1);
    expect(perLot.get('3512011')).toBe(2);
    expect(perLot.get('3512014')).toBe(8);
  });

  /** A `run` that records its calls and reports, as tippecanoe would, `stderr` per input run. */
  const recorded = (stderr: (args: string[]) => string = () => '') => {
    const seen: { cmd: string; args: string[] }[] = [];
    return {
      seen,
      run: async (cmd: string, args: string[]) => {
        seen.push({ cmd, args });
        return { code: 0, stdout: '', stderr: cmd === 'tippecanoe' ? stderr(args) : '' };
      }
    };
  };
  const valueOf = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

  it('cuts zoom 12 at 400,000 bytes, and zoom 13 and zooms 14 to 15 at 1,000,000, in three runs', async () => {
    // Live 2026-11-14: 13 of 52 z14 tiles were over 400 KB (max 680 KB), while main's z12 tiles
    // already fill 400 KB. At 400 KB z13 kept 63,820 of the 151,172 parcels z14 draws.
    expect(SPLIT_MAX_TILE_BYTES).toBe(1_000_000);
    const dir = mkdtempSync(join(tmpdir(), 'sfh-tiles-limit-'));
    const fake = recorded();
    await writeBuildingsTiles(db, dir, dir, { split: true }, fake);
    expect(fake.seen.map((c) => c.cmd)).toEqual([
      'tippecanoe',
      'tippecanoe',
      'tippecanoe',
      'tile-join'
    ]);
    expect(
      fake.seen
        .slice(0, 3)
        .map(({ args }) => [
          valueOf(args, '-Z'),
          valueOf(args, '-z'),
          args.find((a) => a.startsWith('--maximum-tile-bytes=')),
          args.at(-1)
        ])
    ).toEqual([
      ['12', '12', '--maximum-tile-bytes=400000', 'buildings.geojsonseq'],
      ['13', '13', '--maximum-tile-bytes=1000000', 'buildings.geojsonseq'],
      ['14', '15', '--maximum-tile-bytes=1000000', 'boxes.geojsonseq']
    ]);
    // z12-13 features only in the first input, the z14+ boxes only in the second.
    const zooms = (f: string) =>
      new Set(
        readFileSync(join(dir, f), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.stringify(JSON.parse(l).tippecanoe))
      );
    expect(zooms('buildings.geojsonseq')).toEqual(new Set(['{"minzoom":12,"maxzoom":13}']));
    expect(zooms('boxes.geojsonseq')).toEqual(new Set(['{"minzoom":14,"maxzoom":15}']));
  });

  it('joins the three with no zoom missing or doubled', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-tiles-join-'));
    const fake = recorded();
    await writeBuildingsTiles(db, dir, dir, { split: true }, fake);
    const outputs = fake.seen.slice(0, 3).map(({ args }) => valueOf(args, '-o'));
    expect(new Set(outputs).size).toBe(3);
    expect(fake.seen[3].args).toEqual(['-pk', '-f', '-o', 'buildings.pmtiles', ...outputs]);
    // The real archive: every zoom of 12 to 15, each feature once, and no run's file left over.
    const header = await new PMTiles(new NodeFileSource(splitFile)).getHeader();
    expect([header.minZoom, header.maxZoom]).toEqual([12, 15]);
    for (const z of [12, 13, 14, 15]) {
      const fs = await tileFeatures(splitFile, z, LOT['3512010']);
      expect(fs.filter((f) => f.props.parcelId === '3512010').length, `z${z}`).toBe(1);
      expect(new Set(sortedFeatures(fs)).size, `z${z}`).toBe(fs.length);
    }
    expect(readdirSync(splitOut).filter((f) => f.endsWith('.pmtiles'))).toEqual([
      'buildings.pmtiles'
    ]);
  });

  it.each([14, 15])('covers each zoom by exactly one run, splitZoom %i', async (splitZoom) => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-tiles-cover-'));
    // every run reports a dropped tile at each of its zooms
    const report = (z: number) => `tile ${z}/1/1 size is 600 with detail 12, >500\n`;
    const range = (args: string[]) => {
      const [from, to] = [Number(valueOf(args, '-Z')), Number(valueOf(args, '-z'))];
      return Array.from({ length: to - from + 1 }, (_, i) => from + i);
    };
    const fake = recorded((args) => range(args).map(report).join(''));
    const result = await writeBuildingsTiles(db, dir, dir, { split: true, splitZoom }, fake);
    const runs = fake.seen.filter((c) => c.cmd === 'tippecanoe');
    expect(runs.flatMap((c) => range(c.args))).toEqual([12, 13, 14, 15]);
    expect([runs[2].args.at(-1), valueOf(runs[2].args, '-Z')]).toEqual([
      'boxes.geojsonseq',
      String(splitZoom)
    ]);
    // and each run's input holds features of every zoom the run makes
    for (const { args } of runs) {
      const [first] = readFileSync(join(dir, args.at(-1)!), 'utf8').split('\n');
      const { minzoom, maxzoom } = JSON.parse(first).tippecanoe;
      for (const z of range(args)) expect(z >= minzoom && z <= maxzoom, `z${z}`).toBe(true);
    }
    // z14 and z15 count wherever they are cut
    expect(result).toEqual({ dropsAtSplit: 2 });
  });

  it('counts dropped tiles from zoom 14 up only', async () => {
    // V37 reads this count as tiles.buildings.drops_z14plus: z12 and z13 may drop.
    const report = (z: number) => `tile ${z}/1/1 size is 600 with detail 12, >500\n`;
    const fake = recorded((args) => {
      const [from, to] = [Number(valueOf(args, '-Z')), Number(valueOf(args, '-z'))];
      return Array.from({ length: to - from + 1 }, (_, i) => report(from + i)).join('');
    });
    const dir = mkdtempSync(join(tmpdir(), 'sfh-tiles-drops-'));
    expect(await writeBuildingsTiles(db, dir, dir, { split: true }, fake)).toEqual({
      dropsAtSplit: 2
    });
  });

  it('drop detection works (Review Focus 3)', async () => {
    expect(split).toEqual({ dropsAtSplit: 0 });
    const tiny = mkdtempSync(join(tmpdir(), 'sfh-tiles-tiny-'));
    const r = await writeBuildingsTiles(db, tiny, tiny, { split: true, maxTileBytes: 200 });
    expect(r.dropsAtSplit).toBeGreaterThan(0);
  });

  it('counts only z14+ tile reports', () => {
    const stderr = [
      '  81.2%  12/655/1583  \rtile 12/655/1583 size is 360 with detail 12, >200    ',
      'Going to try keeping the biggest 41.67% of the features to make it fit',
      '  87.4%  13/1310/3166  \rtile 13/1310/3166 has 250000 features, >200000    ',
      '  93.6%  14/2620/6333  \rtile 14/2620/6333 size is 631 with detail 12, >200    ',
      'Going to try keeping the biggest 23.77% of the features to make it fit',
      '  99.9%  15/5241/12667  \rtile 15/5241/12667 has 250000 features, >200000    ',
      '  100.0%  15/5241/12667  \r'
    ].join('\n');
    expect(tileDropReports(stderr, 14)).toBe(2);
    expect(tileDropReports(stderr, 12)).toBe(4);
    expect(tileDropReports('  100.0%  15/5241/12667  \r', 14)).toBe(0);
  });
});

describe.skipIf(!hasPmtiles)('basemap [tools]', () => {
  const raw = join(MINI, 'raw/protomaps-basemap.pmtiles');
  it('copies the basemap byte for byte, z12 bytes within the budget', async () => {
    const out = mkdtempSync(join(tmpdir(), 'sfh-basemap-'));
    writeBasemap(raw, out);
    expect(readFileSync(join(out, 'basemap.pmtiles')).equals(readFileSync(raw))).toBe(true);
    const bytes = await z12TileBytes(join(out, 'basemap.pmtiles'), BBOX);
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(LIVE_PROFILE.z12BasemapMax);
  });
});

describe('fonts', () => {
  it('renames stacks without spaces and the glyphs template resolves to existing files', () => {
    const out = mkdtempSync(join(tmpdir(), 'sfh-fonts-'));
    const stacks = installFonts(join(MINI, 'raw/protomaps-fonts'), out);
    expect(stacks.sort()).toEqual(['NotoSans-Italic', 'NotoSans-Medium', 'NotoSans-Regular']);
    for (const s of readdirSync(join(out, 'fonts'))) expect(s).toMatch(/^[A-Za-z0-9._-]+$/);
    const template = 'fonts/{fontstack}/{range}.pbf';
    expect(
      existsSync(
        join(out, template.replace('{fontstack}', 'NotoSans-Regular').replace('{range}', '0-255'))
      )
    ).toBe(true);
    // OFL-1.1 redistribution condition: the licence travels with the glyphs (ruling R7).
    expect(readFileSync(join(out, 'fonts/OFL.txt'), 'utf8')).toBe(
      readFileSync(join(MINI, 'raw/protomaps-fonts/OFL.txt'), 'utf8')
    );
  });
});
