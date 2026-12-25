import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contentFolderUrl, contentUrl } from './address';
import {
  fileNames,
  manifestFiles,
  ManifestSchema,
  ManifestSourcesSchema,
  manifestUrl,
  parseManifest,
  type Manifest
} from './manifest';

const validManifest = {
  datasetVersion: 'fixture-0',
  builtAt: '2026-10-10T00:00:00.000Z',
  sources: [
    {
      id: 'datasf-parcels',
      label: 'DataSF parcels',
      url: 'https://data.sfgov.org/',
      retrievedAt: '2026-10-10T00:00:00.000Z',
      license: 'PDDL'
    },
    {
      id: 'overture-buildings',
      url: 'https://overturemaps.org/',
      retrievedAt: '2026-10-10T00:00:00.000Z',
      license: 'ODbL'
    }
  ],
  chunks: [
    {
      cellId: '0_0',
      bbox: [-122.52, 37.7, -122.35, 37.83],
      url: '/data/fixture-0/parcels/0_0.json',
      parcelCount: 3
    }
  ],
  buildingsTiles: '/data/fixture-0/buildings.pmtiles',
  basemapTiles: '/data/fixture-0/basemap.pmtiles',
  glyphs: '/data/fixture-0/fonts/{fontstack}/{range}.pbf',
  neighborhoods: '/data/fixture-0/neighborhoods.geojson'
};

describe('ManifestSchema', () => {
  it('parses a valid I12 manifest', () => {
    expect(ManifestSchema.safeParse(validManifest).success).toBe(true);
  });

  it('still parses a manifest with an extra unknown top-level field', () => {
    expect(ManifestSchema.safeParse({ ...validManifest, extra: 1 }).success).toBe(true);
  });

  it('rejects datasetVersion that does not match the I12 pattern', () => {
    expect(ManifestSchema.safeParse({ ...validManifest, datasetVersion: 'test-v1' }).success).toBe(
      false
    );
  });
});

describe('the keys of the groups', () => {
  const parse = (groups: unknown) => ManifestSchema.safeParse({ ...validManifest, groups });
  const [simulation, map] = ['0123456789abcdef', 'fedcba9876543210'];

  it('names both keys, or neither', () => {
    expect(parseManifest(validManifest)).not.toHaveProperty('groups');
    expect(parse({ simulation, map }).data?.groups).toEqual({ simulation, map });
    for (const groups of [{ simulation }, { map }, {}, null])
      expect(parse(groups).success, JSON.stringify(groups)).toBe(false);
  });

  it.each(['0123456789abcde', '0123456789abcdef0', '0123456789ABCDEF', '../../../../../..'])(
    'refuses the key %s',
    (key) => {
      expect(parse({ simulation: key, map }).success).toBe(false);
      expect(parse({ simulation, map: key }).success).toBe(false);
    }
  );
});

describe('URL hardening', () => {
  const parse = (patch: object) => ManifestSchema.safeParse({ ...validManifest, ...patch });

  it('rejects traversal and empty segments in root-relative urls', () => {
    expect(parse({ neighborhoods: '/data/../x' }).success).toBe(false);
    expect(parse({ neighborhoods: '/data//x' }).success).toBe(false);
    expect(parse({ neighborhoods: '/data/fixture-0/./x' }).success).toBe(false);
    expect(parse({ buildingsTiles: '/data/fixture-0/../../etc/x' }).success).toBe(false);
  });

  it('still accepts the glyphs template', () => {
    expect(parse({ glyphs: '/data/fixture-0/fonts/{fontstack}/{range}.pbf' }).success).toBe(true);
  });

  it('rejects non-http(s) source urls', () => {
    const src = (url: string) => ({ ...validManifest.sources[0], url });
    expect(parse({ sources: [src('javascript:alert(1)')] }).success).toBe(false);
    expect(parse({ sources: [src('data:text/html,x')] }).success).toBe(false);
    expect(parse({ sources: [src('https://data.sfgov.org/')] }).success).toBe(true);
  });
});

describe('decks', () => {
  const decks = {
    file: '/data/fixture-0/decks.bin',
    bounds: [-122.52, 37.7, -122.35, 37.83]
  };

  it('takes a manifest with decks and one without, and lists decks after ground', () => {
    const ground = '/data/fixture-0/ground.bin';
    const m = parseManifest({ ...validManifest, ground, decks });
    expect(m.decks).toEqual(decks);
    const keys = manifestFiles(m).map((f) => f.key);
    expect(keys[keys.indexOf('ground') + 1]).toBe('decks');
    expect(manifestFiles(m)).toContainEqual({
      key: 'decks',
      url: decks.file,
      name: 'decks.bin',
      optional: false
    });
    const without = parseManifest({ ...validManifest, ground });
    expect(without.decks).toBeUndefined();
    expect(manifestFiles(without).some((f) => f.key === 'decks')).toBe(false);
  });

  it('refuses bounds with west not below east, or south not below north', () => {
    const [w, s, e, n] = decks.bounds;
    for (const bounds of [
      [e, s, w, n],
      [w, s, w, n],
      [w, n, e, s],
      [w, s, e, s]
    ]) {
      const parsed = ManifestSchema.safeParse({ ...validManifest, decks: { ...decks, bounds } });
      expect(
        parsed.error?.issues.map((i) => i.path),
        String(bounds)
      ).toEqual([['decks', 'bounds']]);
    }
  });

  it('refuses a decks url outside its own version', () => {
    const file = '/data/other/decks.bin';
    const parsed = ManifestSchema.safeParse({ ...validManifest, decks: { ...decks, file } });
    expect(parsed.error?.issues.map((i) => i.path)).toEqual([['decks']]);
  });
});

/** A manifest with every file field, each file's URL given by `url` and the fonts' by `fonts`. */
function fullManifest(url: (name: string) => string, fonts: string): Manifest {
  return parseManifest({
    ...validManifest,
    chunks: [{ ...validManifest.chunks[0], url: url('parcels/0_0.json') }],
    buildingsTiles: url('buildings.pmtiles'),
    meshTiles: url('mesh-tiles.pmtiles'),
    terrain: url('terrain.pmtiles'),
    ground: url('ground.bin'),
    decks: { file: url('decks.bin'), bounds: [-122.52, 37.7, -122.35, 37.83] },
    basemapTiles: url('basemap.pmtiles'),
    glyphs: `${fonts}/{fontstack}/{range}.pbf`,
    neighborhoods: url('neighborhoods.geojson'),
    transit: url('transit.json'),
    scenarios: {
      fzp: {
        parcels: url('scenarios/fzp/parcels.bin'),
        projects: url('scenarios/fzp/projects.json'),
        calibration: url('scenarios/fzp/calibration.json'),
        policy: url('scenarios/fzp/policy.bin'),
        gross: url('scenarios/fzp/gross.bin'),
        options: url('scenarios/fzp/options.bin'),
        cars: url('scenarios/fzp/cars.bin'),
        carZones: url('scenarios/fzp/car-zones.json'),
        frontage: url('scenarios/fzp/frontage.bin')
      }
    }
  });
}

/** One distinct 64-hex hash per name. */
const hashOf = (name: string) => Buffer.from(name).toString('hex').padStart(64, '0').slice(-64);

describe('fileNames', () => {
  const readable = () => fullManifest((n) => `/data/fixture-0/${n}`, '/data/fixture-0/fonts');
  const content = () =>
    fullManifest(
      (n) => contentUrl(hashOf(n), n.slice(n.lastIndexOf('.') + 1)),
      contentFolderUrl(hashOf('fonts'))
    );
  const glyphs = { stacks: ['NotoSans-Regular'], ranges: ['0-255', '256-511'] };

  it('names every file the same in both forms', () => {
    expect([...fileNames(content()).values()]).toEqual([...fileNames(readable()).values()]);
    expect([...fileNames(content(), glyphs).values()]).toEqual([
      ...fileNames(readable(), glyphs).values()
    ]);
    expect([...fileNames(content()).keys()]).toEqual(manifestFiles(content()).map((f) => f.url));
  });

  it('gives each content URL its readable path', () => {
    const names = fileNames(content(), glyphs);
    const h = hashOf('scenarios/fzp/car-zones.json');
    expect(names.get(`/data/files/${h}.json`)).toBe('scenarios/fzp/car-zones.json');
    expect(names.get(`/data/files/${hashOf('parcels/0_0.json')}.json`)).toBe('parcels/0_0.json');
    expect(names.get(`/data/files/${hashOf('fonts')}/NotoSans-Regular/256-511.pbf`)).toBe(
      'fonts/NotoSans-Regular/256-511.pbf'
    );
  });

  it('refuses a URL of another version', () => {
    const bad = { ...validManifest, neighborhoods: '/data/fixture-1/neighborhoods.geojson' };
    expect(() => parseManifest(bad)).toThrow(/neighborhoods: url must start with/);
  });
});

describe('ManifestSourcesSchema', () => {
  it('parses an object whose chunks are malformed (attribution ignores chunk shape)', () => {
    const parsed = ManifestSourcesSchema.safeParse({
      datasetVersion: 'fixture-0',
      builtAt: '2026-10-10T00:00:00.000Z',
      sources: validManifest.sources,
      chunks: 'not-an-array'
    });
    expect(parsed.success).toBe(true);
  });

  it('keeps scenarios.fzp from the fixture-0 manifest', () => {
    const raw = JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8'));
    const parsed = ManifestSourcesSchema.parse(raw);
    expect(parsed.scenarios?.fzp.calibration).toBe(
      '/data/fixture-0/scenarios/fzp/calibration.json'
    );
  });

  it('still parses a manifest without scenarios', () => {
    const parsed = ManifestSourcesSchema.parse({
      datasetVersion: 'fixture-0',
      builtAt: '2026-10-10T00:00:00.000Z',
      sources: validManifest.sources
    });
    expect(parsed.scenarios).toBeUndefined();
  });
});

describe('manifestUrl', () => {
  it('builds the root-relative manifest path for a version', () => {
    expect(manifestUrl('fixture-0')).toBe('/data/fixture-0/manifest.json');
  });
});

describe('fixture dataset', () => {
  it('e2e/fixtures/data/fixture-0/manifest.json parses against the I12 schema', () => {
    const raw = JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8'));
    expect(ManifestSchema.safeParse(raw).success).toBe(true);
  });
});
