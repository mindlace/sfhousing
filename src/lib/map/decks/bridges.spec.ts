import { fileURLToPath } from 'node:url';
import { VectorTile } from '@mapbox/vector-tile';
import { featureFilter } from '@maplibre/maplibre-gl-style-spec';
import type { FilterSpecification, LayerSpecification } from 'maplibre-gl';
import Pbf from 'pbf';
import { PMTiles } from 'pmtiles';
import { describe, expect, it } from 'vitest';
import { parseManifest, type Manifest } from '$lib/data/manifest';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import raw from '../../../../e2e/fixtures/data/fixture-0/manifest.json';
import { archiveTiles, NodeFileSource } from '../../../../pipeline/lib/pmtiles-file';
import { lngLatToTile } from '../mesh/test/fixture-tiles';
import { buildStyle } from '../style';
import { asExpression, bridgesBack, mapDecks, withoutBridges } from './bridges';

const manifest: Manifest = parseManifest(raw);
const split: Manifest = { ...manifest, splitRoads: true };
const [WEST, SOUTH, EAST, NORTH] = manifest.decks!.bounds;
const MIDDLE: LngLat = [(WEST + EAST) / 2, (SOUTH + NORTH) / 2];
const BASEMAP = fileURLToPath(
  new URL('../../../../e2e/fixtures/data/fixture-0/basemap.pmtiles', import.meta.url)
);
/** A MapLibre tile's own units across it. */
const EXTENT = 8192;

type LngLat = [lng: number, lat: number];
type Tags = Record<string, string | number | boolean>;
type RoadLayer = LayerSpecification & { filter?: FilterSpecification };
type Tile = { z: number; x: number; y: number };
type Point = { x: number; y: number };

const roadLayers = (layers: readonly LayerSpecification[]) =>
  layers.filter((l) =>
    ['roads', 'roads_lc'].includes((l as { 'source-layer'?: string })['source-layer'] ?? '')
  ) as RoadLayer[];
const isName = (l: LayerSpecification) => l.type === 'symbol';
/** The style's road layers with no decks: the old filters, clones too. */
const allBefore = roadLayers(buildStyle({ ...split, decks: undefined }, 'light').layers);
const allWithDecks = roadLayers(buildStyle(split, 'light').layers);
/** Those that draw the roads themselves. */
const asBefore = allBefore.filter((l) => !isName(l));
const withDecks = allWithDecks.filter((l) => !isName(l));

/** Whether MapLibre draws the line by this filter. */
function draws(filter: FilterSpecification | undefined, tags: Tags, line: Point[], tile: Tile) {
  const feature = { type: 2 as const, properties: tags, geometry: [line] };
  return featureFilter(filter, 'filter').filter(
    { zoom: tile.z },
    feature as unknown as Parameters<ReturnType<typeof featureFilter>['filter']>[1],
    tile as Parameters<ReturnType<typeof featureFilter>['filter']>[2]
  );
}

/** The line in the units of the tile that holds its first point. */
function inTile(line: LngLat[], z: number): [Point[], Tile] {
  const tile = lngLatToTile(line[0], z);
  const points = line.map(([lng, lat]) => {
    const r = (lat * Math.PI) / 180;
    const down = (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
    return {
      x: ((lng + 180) / 360) * 2 ** z * EXTENT - tile.x * EXTENT,
      y: down * 2 ** z * EXTENT - tile.y * EXTENT
    };
  });
  return [points, tile];
}

/** The ids of the layers that draw the road, a line between these places. */
const drawnBy = (layers: RoadLayer[], tags: Tags, line: LngLat[], z = 15) =>
  layers.filter((l) => draws(l.filter, tags, ...inTile(line, z))).map((l) => l.id);

const NAMED = { name: 'Bayshore', shield_text: '101', oneway: 'yes' };
/** One road of every sort the basemap has. */
const ROADS: Tags[] = [
  { kind: 'highway', ...NAMED },
  { kind: 'highway', is_link: true },
  { kind: 'major_road', kind_detail: 'primary', ...NAMED },
  { kind: 'major_road', is_link: true },
  { kind: 'minor_road', kind_detail: 'residential', ...NAMED },
  { kind: 'minor_road', kind_detail: 'service' },
  { kind: 'path', kind_detail: 'footway', name: 'Greenway' },
  { kind: 'other', kind_detail: 'pier' },
  { kind: 'other', kind_detail: 'runway' },
  { kind: 'other', kind_detail: 'taxiway' },
  { kind: 'rail', kind_detail: 'light_rail' }
];
const bridge = (tags: Tags): Tags => ({ ...tags, is_bridge: true });

const INSIDE: LngLat[] = [MIDDLE, [MIDDLE[0] + 0.001, MIDDLE[1]]];
const PAST: LngLat[] = [
  [EAST + 0.002, MIDDLE[1]],
  [EAST + 0.003, MIDDLE[1]]
];
const ACROSS: LngLat[] = [
  [EAST - 0.001, MIDDLE[1]],
  [EAST + 0.001, MIDDLE[1]]
];

describe('asExpression', () => {
  it('picks the same features as the old filter', async () => {
    const archive = new PMTiles(new NodeFileSource(BASEMAP));
    const filters = allBefore.map(({ id, filter }) => {
      const [old, now] = [filter!, asExpression(filter!)].map((f) => featureFilter(f, id).filter);
      return { id, old, now };
    });
    let roads = 0;
    const picked = new Set<string>();
    const differ: string[] = [];
    for (const [z, x, y] of await archiveTiles(BASEMAP)) {
      const tile = await archive.getZxy(z, x, y);
      const layer = new VectorTile(new Pbf(new Uint8Array(tile!.data))).layers.roads;
      for (let i = 0; i < (layer?.length ?? 0); i++) {
        roads++;
        const feature = { type: 2 as const, properties: layer.feature(i).properties };
        for (const { id, old, now } of filters) {
          const drawn = old({ zoom: z }, feature);
          if (drawn) picked.add(id);
          if (now({ zoom: z }, feature) !== drawn) differ.push(`${id} ${z}/${x}/${y} ${i}`);
        }
      }
    }
    expect(differ).toEqual([]);
    expect(roads).toBeGreaterThan(500);
    expect([...picked]).toEqual(
      expect.arrayContaining(['roads_bridges_highway', 'roads_link', 'roads_rail', 'roads_minor'])
    );
    // the roads the extract lacks
    for (const { id, old, now } of filters)
      for (const tags of [...ROADS, ...ROADS.map(bridge), { is_tunnel: true, ...ROADS[0] }]) {
        const feature = { type: 2 as const, properties: tags };
        expect(now({ zoom: 15 }, feature), id).toBe(old({ zoom: 15 }, feature));
      }
  });

  it('writes each old form out', () => {
    expect(
      asExpression([
        'all',
        ['==', 'kind', 'rail'],
        ['!=', 'kind', 'rail'],
        ['in', 'kind', 'rail', 'path'],
        ['has', 'name'],
        ['!has', 'name']
      ] as unknown as FilterSpecification)
    ).toEqual([
      'all',
      ['==', ['get', 'kind'], 'rail'],
      ['!=', ['get', 'kind'], 'rail'],
      ['in', ['get', 'kind'], ['literal', ['rail', 'path']]],
      ['has', 'name'],
      ['!', ['has', 'name']]
    ]);
  });

  it('gives an expression back as it is, and one among old forms too', () => {
    const highway: FilterSpecification = ['==', ['get', 'kind'], 'highway'];
    const short: FilterSpecification = ['<=', ['length', ['get', 'shield_text']], 5];
    const either: FilterSpecification = ['any', highway, ['!', ['has', 'is_link']]];
    const all: FilterSpecification = ['all', ['has', 'is_tunnel'], highway, short, either];
    for (const f of [highway, short, either, all]) expect(asExpression(f)).toBe(f);
    const mixed = ['all', highway, ['!has', 'is_link']] as unknown as FilterSpecification;
    expect(asExpression(mixed)).toEqual(['all', highway, ['!', ['has', 'is_link']]]);
  });

  it('throws on any other old form', () => {
    const others = [
      ['<', 'min_zoom', 5],
      ['!in', 'kind', 'rail'],
      ['none', ['has', 'name']],
      ['any', ['==', 'kind', 'rail']],
      ['==', '$type', 'LineString'],
      ['==', 'name', null],
      ['has', '$id'],
      []
    ] as unknown as FilterSpecification[];
    for (const f of others) expect(() => asExpression(f), JSON.stringify(f)).toThrow(/filter/);
  });
});

describe('the style with decks', () => {
  it('draws no bridge inside the bounds: every kind, link and rail; and __lc’s', () => {
    const lost = new Set<string>();
    for (const tags of ROADS) {
      expect(drawnBy(withDecks, bridge(tags), INSIDE), JSON.stringify(tags)).toEqual([]);
      expect(drawnBy(withDecks, bridge(tags), INSIDE, 12)).toEqual([]);
      for (const id of drawnBy(asBefore, bridge(tags), INSIDE)) lost.add(id);
      // the same road on the ground
      expect(drawnBy(withDecks, tags, INSIDE)).toEqual(drawnBy(asBefore, tags, INSIDE));
    }
    const bridges = asBefore.map((l) => l.id).filter((id) => id.startsWith('roads_bridges_'));
    const others = ['link', 'rail', 'pier'];
    expect(bridges.length).toBeGreaterThan(10);
    expect([...lost]).toEqual(
      expect.arrayContaining([
        ...bridges,
        ...others.flatMap((kind) => [`roads_${kind}`, `roads_${kind}__lc`])
      ])
    );
  });

  it('names every road as before, bridges too', () => {
    const names = allWithDecks.filter(isName);
    expect(names.map((l) => l.id)).toEqual(
      expect.arrayContaining(
        ['roads_labels_major', 'roads_labels_minor'].flatMap((id) => [id, `${id}__lc`])
      )
    );
    expect(names).toEqual(allBefore.filter(isName));
    expect(drawnBy(names, bridge(ROADS[0]), INSIDE)).toContain('roads_labels_major');
    const back = bridgesBack(split).map((b) => b.id);
    expect(names.filter((l) => back.includes(l.id))).toEqual([]);
  });

  it('draws a bridge past the bounds, and one that crosses them, as before; tunnels too', () => {
    for (const tags of ROADS) {
      for (const line of [PAST, ACROSS])
        expect(drawnBy(withDecks, bridge(tags), line)).toEqual(
          drawnBy(asBefore, bridge(tags), line)
        );
      const tunnel = { ...tags, is_tunnel: true };
      expect(drawnBy(withDecks, tunnel, INSIDE)).toEqual(drawnBy(asBefore, tunnel, INSIDE));
    }
    expect(drawnBy(withDecks, bridge(ROADS[0]), PAST)).toContain('roads_bridges_highway');
    expect(drawnBy(withDecks, bridge(ROADS[0]), ACROSS)).toContain('roads_bridges_highway');
  });

  it('counts a line as inside up to 30 m past the bounds, on every side', () => {
    const reaches = (m: number): LngLat[][] => [
      [MIDDLE, [EAST + m / M_PER_DEG_LNG, MIDDLE[1]]],
      [MIDDLE, [WEST - m / M_PER_DEG_LNG, MIDDLE[1]]],
      [MIDDLE, [MIDDLE[0], NORTH + m / M_PER_DEG_LAT]],
      [MIDDLE, [MIDDLE[0], SOUTH - m / M_PER_DEG_LAT]]
    ];
    const highway = bridge(ROADS[0]);
    for (const line of reaches(28)) expect(drawnBy(withDecks, highway, line)).toEqual([]);
    for (const line of reaches(32)) expect(drawnBy(withDecks, highway, line)).not.toEqual([]);
  });

  it('leaves alone the layers that can draw no bridge: the same roads as with the rule on all', async () => {
    const bare = {
      id: 'bare',
      type: 'line',
      source: 'protomaps',
      'source-layer': 'roads'
    } as const;
    const [{ filter: rule }] = withoutBridges([bare], manifest.decks!.bounds) as RoadLayer[];
    const onAll = asBefore.map((l) => ({
      ...l,
      filter: ['all', asExpression(l.filter!), rule] as FilterSpecification
    })) as RoadLayer[];
    const alone = withDecks.filter(
      (l, i) => JSON.stringify(l.filter) === JSON.stringify(asBefore[i].filter)
    );
    // half of these are the clones
    expect([alone.length, withDecks.length]).toEqual([42, 74]);
    for (const l of withDecks)
      expect(featureFilter(l.filter, l.id).needGeometry, l.id).toBe(!alone.includes(l));

    for (const tags of ROADS)
      for (const line of [INSIDE, PAST, ACROSS])
        for (const road of [tags, bridge(tags), { ...tags, is_tunnel: true }])
          expect(drawnBy(withDecks, road, line)).toEqual(drawnBy(onAll, road, line));

    const compiled = withDecks.map((l, i) => {
      const [now, all] = [l, onAll[i]].map((x) => featureFilter(x.filter, l.id).filter);
      return { id: l.id, now, all };
    });
    let bridges = 0;
    const differ: string[] = [];
    const archive = new PMTiles(new NodeFileSource(BASEMAP));
    for (const [z, x, y] of await archiveTiles(BASEMAP)) {
      const tile = await archive.getZxy(z, x, y);
      const layer = new VectorTile(new Pbf(new Uint8Array(tile!.data))).layers.roads;
      for (let i = 0; i < (layer?.length ?? 0); i++) {
        const road = layer.feature(i);
        if (road.properties.is_bridge) bridges++;
        const scale = EXTENT / road.extent;
        const geometry = road
          .loadGeometry()
          .map((line) => line.map((p) => ({ x: p.x * scale, y: p.y * scale })));
        const feature = { type: 2, properties: road.properties, geometry } as unknown as Parameters<
          (typeof compiled)[number]['now']
        >[1];
        const at = { z, x, y } as Parameters<(typeof compiled)[number]['now']>[2];
        for (const { id, now, all } of compiled)
          if (now({ zoom: z }, feature, at) !== all({ zoom: z }, feature, at))
            differ.push(`${id} ${z}/${x}/${y} ${i}`);
      }
    }
    expect(differ).toEqual([]);
    expect(bridges).toBeGreaterThan(20);
  });

  it('applies the rule where a filter only might leave bridges out', () => {
    const doubtful = [
      ['any', ['!', ['has', 'is_bridge']], ['has', 'is_link']],
      ['any', ['has', 'is_tunnel'], ['has', 'is_link']],
      ['!', ['has', 'is_tunnel']],
      ['==', ['get', 'kind'], 'rail']
    ] as FilterSpecification[];
    for (const filter of doubtful) {
      const road = { id: 'r', type: 'line', source: 'p', 'source-layer': 'roads', filter } as const;
      const [now] = withoutBridges([road as LayerSpecification], manifest.decks!.bounds);
      expect(now, JSON.stringify(filter)).not.toEqual(road);
    }
  });

  it('gives back the exact filters', () => {
    for (const m of [manifest, split]) {
      const plain = buildStyle({ ...m, decks: undefined }, 'light').layers;
      const back = new Map(bridgesBack(m).map((b) => [b.id, b.filter]));
      const decked = buildStyle(m, 'light').layers;
      expect(decked).not.toEqual(plain);
      const changed = decked.filter((l, i) => JSON.stringify(l) !== JSON.stringify(plain[i]));
      expect([...back.keys()]).toEqual(changed.map((l) => l.id));
      const undone = decked.map((l) => (back.has(l.id) ? { ...l, filter: back.get(l.id) } : l));
      expect(undone).toEqual(plain);
    }
    expect(bridgesBack({ ...manifest, decks: undefined })).toEqual([]);
  });

  it('needs both ground files: decks without terrain changes nothing', () => {
    expect(mapDecks(manifest)).toEqual(manifest.decks);
    for (const gone of [{ terrain: undefined }, { ground: undefined }, { decks: undefined }]) {
      const m: Manifest = { ...split, ...gone };
      expect(mapDecks(m)).toBeNull();
      expect(buildStyle(m, 'light')).toEqual(buildStyle({ ...m, decks: undefined }, 'light'));
    }
  });

  it('withoutBridges leaves every other layer alone, and a road layer with no filter has one', () => {
    const land: LayerSpecification = {
      id: 'land',
      type: 'fill',
      source: 'protomaps',
      'source-layer': 'landuse',
      filter: ['==', 'kind', 'park']
    };
    const road: LayerSpecification = {
      id: 'all roads',
      type: 'line',
      source: 'protomaps',
      'source-layer': 'roads'
    };
    const [sameLand, noBridges] = withoutBridges([land, road], manifest.decks!.bounds);
    expect(sameLand).toBe(land);
    expect(drawnBy([noBridges as RoadLayer], bridge(ROADS[0]), INSIDE)).toEqual([]);
    expect(drawnBy([noBridges as RoadLayer], ROADS[0], INSIDE)).toEqual(['all roads']);
  });
});
