import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { manifestFiles, type Manifest } from '../../src/lib/data/manifest';
import { FONT_STACKS } from '../config';
import { gridBounds } from '../lib/ground/terrain';
import type { Lock } from '../lib/lock';
import {
  CARS_BIN,
  CAR_ZONES_JSON,
  OPTIONS_BIN,
  PARCELS_BIN,
  POLICY_BIN
} from '../lib/scenario-files';
import { buildManifest, contentAddress, versionAddress, writeManifest } from '../steps/manifest';

const lock: Lock = {
  sources: [
    {
      id: 'overture-buildings',
      files: [],
      retrievedAt: '2026-10-09T00:00:00.000Z',
      upstreamVersion: '2026-09-17.0',
      rowCount: 1,
      license: 'ODbL-1.0',
      label: 'Overture Maps Buildings',
      homepage: 'https://overturemaps.org'
    }
  ]
};

describe('buildManifest', () => {
  it('expands Overture contributors with SPDX licences and warns on an unknown dataset', () => {
    const warnings: string[] = [];
    const m = buildManifest({
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock,
      chunks: [
        {
          cellId: '48_24',
          bbox: [-122.42, 37.75, -122.41, 37.76],
          path: 'parcels/48_24.json',
          parcelCount: 2,
          rawBytes: 1,
          gzipBytes: 1
        }
      ],
      overtureContrib: [
        { dataset: 'Esri Community Maps', n: 1 },
        { dataset: 'Mystery Source', n: 2 },
        { dataset: 'OpenStreetMap', n: 3 }
      ],
      warn: (w) => warnings.push(w)
    });
    expect(m.sources.map((s) => [s.id, s.license])).toEqual([
      ['overture-buildings', 'ODbL-1.0'],
      ['overture:Esri Community Maps', 'CC-BY-4.0'],
      ['overture:Mystery Source', 'ODbL-1.0'],
      ['overture:OpenStreetMap', 'ODbL-1.0']
    ]);
    expect(m.sources[1]).toMatchObject({
      label: 'Esri Community Maps via Overture Maps',
      url: 'https://docs.overturemaps.org/attribution',
      retrievedAt: '2026-10-09T00:00:00.000Z'
    });
    expect(m.sources[0].url).toBe('https://overturemaps.org');
    expect(warnings).toEqual([
      "unknown Overture dataset 'Mystery Source': licence assumed ODbL-1.0"
    ]);
    expect(m.chunks[0].url).toBe('/data/fixture-3/parcels/48_24.json');
    expect(m.glyphs).toBe('/data/fixture-3/fonts/{fontstack}/{range}.pbf');
    expect('sprite' in m).toBe(false);
  });

  it('names transit.json when the build wrote one', () => {
    const m = buildManifest({
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: [],
      transit: true
    });
    expect(m.transit).toBe('/data/fixture-3/transit.json');
  });

  it("names the groups' keys last, and none when it is given none", () => {
    const base = {
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: []
    };
    const groups = { simulation: '0123456789abcdef', map: 'fedcba9876543210' };
    const m = buildManifest({ ...base, groups });
    expect(m.groups).toEqual(groups);
    expect(Object.keys(m).at(-1)).toBe('groups');
    expect('groups' in buildManifest(base)).toBe(false);
  });

  it('names mesh-tiles.pmtiles after buildings.pmtiles only when the build wrote it', () => {
    const base = {
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: []
    };
    const m = buildManifest({ ...base, meshTiles: true });
    expect(m.meshTiles).toBe('/data/fixture-3/mesh-tiles.pmtiles');
    expect(Object.keys(m).indexOf('meshTiles')).toBe(Object.keys(m).indexOf('buildingsTiles') + 1);
    expect('meshTiles' in buildManifest(base)).toBe(false);
    expect('meshTiles' in buildManifest({ ...base, meshTiles: false })).toBe(false);
  });

  it('names terrain.pmtiles and ground.bin after mesh tiles only when the build wrote them', () => {
    const base = {
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: []
    };
    const m = buildManifest({ ...base, meshTiles: true, ground: true });
    expect(m.terrain).toBe('/data/fixture-3/terrain.pmtiles');
    expect(m.ground).toBe('/data/fixture-3/ground.bin');
    const keys = Object.keys(m);
    const at = keys.indexOf('meshTiles');
    expect(keys.slice(at, at + 3)).toEqual(['meshTiles', 'terrain', 'ground']);
    for (const none of [buildManifest(base), buildManifest({ ...base, ground: false })]) {
      expect('terrain' in none || 'ground' in none).toBe(false);
    }
  });

  it('names decks.bin after ground.bin, with the grid’s bounds, only when the build wrote it', () => {
    const base = {
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: []
    };
    const grid = {
      x0: 5240 * 256,
      y0: 12666 * 256,
      width: 768,
      height: 768,
      dm: new Int16Array(0)
    };
    const bounds = gridBounds(grid);
    const m = buildManifest({ ...base, ground: true, decks: bounds });
    expect(m.decks).toEqual({ file: '/data/fixture-3/decks.bin', bounds });
    const keys = Object.keys(m);
    expect(keys.indexOf('decks')).toBe(keys.indexOf('ground') + 1);
    for (const none of [buildManifest(base), buildManifest({ ...base, decks: null })])
      expect('decks' in none).toBe(false);
  });

  it('buildManifest omits scenarios by default', () => {
    const m = buildManifest({
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: []
    });
    expect('scenarios' in m).toBe(false);
  });

  it('never names frontage', () => {
    const m = buildManifest({
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: [],
      scenarios: true,
      policy: true
    });
    expect(m.scenarios?.fzp.policy).toBe('/data/fixture-3/scenarios/fzp/policy.bin');
    expect('frontage' in m.scenarios!.fzp).toBe(false);
  });

  it('ignores policy without scenarios', () => {
    const m = buildManifest({
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: [],
      policy: true
    });
    expect('scenarios' in m).toBe(false);
  });

  it('emits the three urls under /data/<v>/scenarios/fzp/ when scenarios is true', () => {
    const m = buildManifest({
      datasetVersion: 'fixture-3',
      address: versionAddress('fixture-3'),
      builtAt: '2026-10-10T00:00:00.000Z',
      lock: { sources: [] },
      chunks: [],
      overtureContrib: [],
      scenarios: true
    });
    expect(m.scenarios).toEqual({
      fzp: {
        parcels: '/data/fixture-3/scenarios/fzp/parcels.bin',
        projects: '/data/fixture-3/scenarios/fzp/projects.json',
        calibration: '/data/fixture-3/scenarios/fzp/calibration.json'
      }
    });
  });

  it('names cars.bin and car-zones.json only with scenarios and cars', () => {
    const at = (scenarios: boolean, cars: boolean) =>
      buildManifest({
        datasetVersion: 'fixture-3',
        address: versionAddress('fixture-3'),
        builtAt: '2026-10-10T00:00:00.000Z',
        lock: { sources: [] },
        chunks: [],
        overtureContrib: [],
        scenarios,
        cars
      });
    expect(at(true, true).scenarios?.fzp.cars).toBe('/data/fixture-3/scenarios/fzp/cars.bin');
    expect(at(true, true).scenarios?.fzp.carZones).toBe(
      '/data/fixture-3/scenarios/fzp/car-zones.json'
    );
    expect('cars' in at(true, false).scenarios!.fzp).toBe(false);
    expect('carZones' in at(true, false).scenarios!.fzp).toBe(false);
    expect('scenarios' in at(false, true)).toBe(false);
  });
});

describe('the addresses of a build', () => {
  const GLYPHS = { stacks: Object.values(FONT_STACKS), ranges: ['0-255'] };
  const NAMES = [
    'basemap.pmtiles',
    'buildings.pmtiles',
    'decks.bin',
    'ground.bin',
    'mesh-tiles.pmtiles',
    'neighborhoods.geojson',
    'parcels/48_24.json',
    'terrain.pmtiles',
    'transit.json',
    'scenarios/fzp/calibration.json',
    'scenarios/fzp/projects.json',
    PARCELS_BIN,
    POLICY_BIN,
    OPTIONS_BIN,
    CARS_BIN,
    CAR_ZONES_JSON,
    'fonts/OFL.txt',
    ...GLYPHS.stacks.map((stack) => `fonts/${stack}/0-255.pbf`)
  ];
  const BOUNDS: [number, number, number, number] = [-122.53, 37.68, -122.33, 37.84];
  /** A folder with `names`, each file holding its own name. */
  const folder = (names: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-addresses-'));
    for (const name of names) {
      mkdirSync(dirname(join(dir, name)), { recursive: true });
      writeFileSync(join(dir, name), name);
    }
    return dir;
  };
  const whole = (datasetVersion: string, address: (name: string) => string): Manifest =>
    buildManifest({
      datasetVersion,
      address,
      builtAt: '2026-10-10T00:00:00.000Z',
      lock,
      chunks: [
        {
          cellId: '48_24',
          bbox: [-122.42, 37.75, -122.41, 37.76],
          path: 'parcels/48_24.json',
          parcelCount: 2,
          rawBytes: 1,
          gzipBytes: 1
        }
      ],
      overtureContrib: [],
      meshTiles: true,
      ground: true,
      decks: BOUNDS,
      transit: true,
      scenarios: true,
      policy: true,
      options: true,
      cars: true
    });

  it('gives every file its content address in a live build', async () => {
    const v = '2026-10-10-abcdef12';
    const m = whole(v, await contentAddress(folder(NAMES), v));
    const files = manifestFiles(m, GLYPHS);
    for (const f of files) expect(f.url).toMatch(/^\/data\/files\/[0-9a-f]{64}/);
    expect(files.map((f) => f.name).sort()).toEqual(
      NAMES.filter((name) => name !== 'fonts/OFL.txt').sort()
    );
    expect(m.glyphs).toMatch(/^\/data\/files\/[0-9a-f]{64}\/\{fontstack\}\/\{range\}\.pbf$/);
    // Each file holds its own name here, so no two share an address.
    const apart = files.filter((f) => f.key !== 'glyphs').map((f) => f.url);
    expect(new Set(apart).size).toBe(apart.length);
  });

  it('names decks.bin by its content, its bounds as they are', async () => {
    const v = '2026-10-10-abcdef12';
    const m = whole(v, await contentAddress(folder(NAMES), v));
    const hash = createHash('sha256').update('decks.bin').digest('hex');
    expect(m.decks).toEqual({ file: `/data/files/${hash}.bin`, bounds: BOUNDS });
  });

  it('gives a fixture readable paths', () => {
    const m = whole('fixture-3', versionAddress('fixture-3'));
    for (const f of manifestFiles(m, GLYPHS)) expect(f.url).toBe(`/data/fixture-3/${f.name}`);
  });

  it('keeps the version path of a file the build did not write', async () => {
    const v = '2026-10-10-abcdef12';
    const names = NAMES.filter((name) => name !== 'buildings.pmtiles');
    const m = whole(v, await contentAddress(folder(names), v));
    expect(m.buildingsTiles).toBe(`/data/${v}/buildings.pmtiles`);
    expect(m.meshTiles).toMatch(/^\/data\/files\//);
  });
});

describe('writeManifest', () => {
  const m = buildManifest({
    datasetVersion: 'fixture-3',
    address: versionAddress('fixture-3'),
    builtAt: '2026-10-10T00:00:00.000Z',
    lock,
    chunks: [],
    overtureContrib: []
  });
  const written = (scratch?: boolean) => {
    const d = mkdtempSync(join(tmpdir(), 'sfh-manifest-'));
    writeManifest(d, m, { scratch });
    return JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')) as Record<string, unknown>;
  };
  it('marks a manifest built from a scratch lock', () => {
    expect(written(true)).toEqual({ ...m, scratch: true });
  });
  it('writes no scratch field for the committed lock', () => {
    expect('scratch' in written(false)).toBe(false);
    expect('scratch' in written()).toBe(false);
  });
});

describe('the mini manifest', () => {
  it('the manifest lists building-boxes', () => {
    for (const f of [
      'pipeline/test/fixtures/mini/golden/manifest.json',
      'e2e/fixtures/data/fixture-0/manifest.json'
    ]) {
      const m = JSON.parse(readFileSync(f, 'utf8')) as { sources: { id: string }[] };
      expect(m.sources).toContainEqual(
        expect.objectContaining({
          id: 'building-boxes',
          license: 'ODbL-1.0',
          label: 'Building boxes (USGS 3DEP LiDAR 2023 and Overture)'
        })
      );
    }
  });
});
