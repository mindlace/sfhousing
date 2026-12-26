import { layers, namedFlavor } from '@protomaps/basemaps';
import type { LayerSpecification } from 'maplibre-gl';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseManifest, type Manifest } from '$lib/data/manifest';
import { TOKENS, TRANSIT_ACCESS_OPACITY } from './palette';
import {
  buildStyle,
  skySpec,
  themePaintDiff,
  OVERLAY_ANCHOR,
  FONT_RENAME,
  rewriteFont,
  firstSymbolLayerId,
  LC_ROADS_SOURCE_LAYER,
  TERRAIN_SOURCES,
  TRANSIT_ACCESS_LAYER,
  TRANSIT_ACCESS_SOURCE,
  TRANSIT_STOP_LAYERS,
  TRANSIT_STOPS_SOURCE
} from './style';
import type { Theme } from './types';

const raw = JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8')) as Record<
  string,
  unknown
>;
const base: Manifest = parseManifest(raw);
const withSprite: Manifest = parseManifest({ ...raw, sprite: '/data/fixture-0/sprite' });
const themes: Theme[] = ['light', 'dark'];

function fontStrings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => fontStrings(x, out));
  return out;
}

describe('buildStyle (U7)', () => {
  for (const [label, m] of [
    ['plain', base],
    ['with sprite', withSprite]
  ] as const) {
    for (const theme of themes) {
      describe(`${label} / ${theme}`, () => {
        const style = buildStyle(m, theme);
        const ids = style.layers.map((l) => l.id);

        it('has no sprite, uses manifest glyphs and sources', () => {
          expect(style.sprite).toBeUndefined();
          expect(style.glyphs).toBe(m.glyphs);
          const src = style.sources as Record<string, Record<string, unknown>>;
          expect(src.protomaps.url).toBe('pmtiles://' + m.basemapTiles);
        });

        it('drops pois and icon layers', () => {
          expect(ids).not.toContain('pois');
          const icons = style.layers.filter(
            (l) => (l as { layout?: Record<string, unknown> }).layout?.['icon-image'] !== undefined
          );
          expect(icons).toEqual([]);
          expect(ids.filter((i) => i === 'buildings')).toEqual([]);
        });

        it('draws no house numbers', () => {
          expect(ids).not.toContain('address_label');
        });

        it('has only renamed, space-free fonts', () => {
          let n = 0;
          for (const l of style.layers) {
            const tf = (l as { layout?: Record<string, unknown> }).layout?.['text-font'];
            if (tf === undefined) continue;
            for (const s of fontStrings(tf)) {
              if (['case', 'literal', 'get', '<=', 'min_zoom'].includes(s)) continue;
              n++;
              expect(s).toMatch(/^[A-Za-z0-9._-]+$/);
              expect(Object.values(FONT_RENAME)).toContain(s);
            }
          }
          expect(n).toBeGreaterThan(0);
        });

        it('the style has no buildings source or layer; chunk layers follow the roads', () => {
          expect((style.sources as Record<string, unknown>).buildings).toBeUndefined();
          expect(style.layers.some((l) => l.type === 'fill-extrusion')).toBe(false);
          // The mesh layer goes in at runtime before chunk-fill: right after the basemap's last
          // non-label layer, where existing-buildings stood.
          const c = ids.indexOf('chunk-fill');
          expect(ids.slice(c, c + 3)).toEqual([
            'chunk-fill',
            'chunk-loading-line',
            'chunk-error-line'
          ]);
          const lastRoad = ids.findLastIndex((id) => id.startsWith('roads_'));
          expect(lastRoad).toBeGreaterThan(0);
          for (const id of ids.slice(lastRoad + 1, c)) {
            expect(style.layers[ids.indexOf(id)].type).not.toBe('symbol');
          }
        });

        it('orders the stack', () => {
          const last = style.layers[style.layers.length - 1] as {
            id: string;
            layout: Record<string, unknown>;
          };
          expect(last.id).toBe(OVERLAY_ANCHOR);
          expect(last.layout.visibility).toBe('none');
          const c = ids.indexOf('chunk-fill');
          expect(c).toBeGreaterThan(0);
          const symbols = style.layers.filter((l) => l.type === 'symbol');
          expect(symbols.length).toBeGreaterThan(0);
          for (const s of symbols) expect(ids.indexOf(s.id)).toBeGreaterThan(c);
        });
      });
    }
  }
});

describe('bridge decks', () => {
  /** Taken before the style knew of decks, then again with the terrain's lowest zoom at 8. */
  const BEFORE = {
    light: '14881079d5ea8dda3f02595bf64c87eb434e96ca54599b8516b657d18782a13c',
    dark: '114d8cb91a019652bf22f5e0c24779abc33c34146f422522bc57890994c7606b'
  };
  const SPLIT_BEFORE = {
    light: '811604ecf4cbf4c8ad5f4927081084716ec18505e83ff0f0033ce70be222f72a',
    dark: 'c17bbfdcc714a057450e3f22b2b856e7e0fba0427278f7e947ce277c5ab7f32f'
  };
  /** The house numbers, which the style had then: the first of its labels. */
  const houseNumbers = (theme: Theme) => {
    const flavor = { ...namedFlavor(theme === 'light' ? 'white' : 'black') };
    flavor.address_label = TOKENS[theme].label;
    flavor.address_label_halo = TOKENS[theme].land;
    const numbers = layers('protomaps', flavor, { lang: 'en' }).find(
      (l) => l.id === 'address_label'
    ) as LayerSpecification & { layout: Record<string, unknown> };
    return {
      ...numbers,
      layout: { ...numbers.layout, 'text-font': [FONT_RENAME['Noto Sans Italic']] }
    } as LayerSpecification;
  };
  /**
   * The style's hash with the two changes made since undone: pedestrian areas over the water, and
   * house numbers.
   */
  const hash = (m: Manifest, theme: Theme) => {
    const style = buildStyle(m, theme);
    const [moved] = style.layers.splice(
      style.layers.findIndex((l) => l.id === 'landuse_pedestrian'),
      1
    );
    style.layers.splice(
      style.layers.findIndex((l) => l.id === 'landuse_pier'),
      0,
      moved
    );
    style.layers.splice(
      style.layers.findIndex((l) => l.id === 'water_waterway_label'),
      0,
      houseNumbers(theme)
    );
    return createHash('sha256').update(JSON.stringify(style)).digest('hex');
  };
  const { decks: _decks, ...plain } = raw;

  it('without decks is the style as it was, to the byte, but for pedestrian areas and house numbers', () => {
    const m = plain as unknown as Manifest;
    for (const theme of themes) {
      expect(hash(m, theme)).toBe(BEFORE[theme]);
      expect(hash({ ...m, splitRoads: true }, theme)).toBe(SPLIT_BEFORE[theme]);
    }
  });

  it('with them only the filters of the road layers change', () => {
    for (const theme of themes) {
      const [was, now] = [{ ...base, decks: undefined }, base].map((m) => buildStyle(m, theme));
      const changed = now.layers.filter(
        (l, i) => JSON.stringify(l) !== JSON.stringify(was.layers[i])
      );
      expect(changed.length).toBeGreaterThan(0);
      expect(changed.map((l) => (l as { 'source-layer'?: string })['source-layer'])).toEqual(
        changed.map(() => 'roads')
      );
      const filterless = (s: typeof was) => ({
        ...s,
        layers: s.layers.map((l) => ({ ...l, filter: null }))
      });
      expect(filterless(now)).toEqual(filterless(was));
    }
  });
});

describe('themePaintDiff (U7)', () => {
  const diff = themePaintDiff(base);
  for (const t of themes) {
    const other: Theme = t === 'light' ? 'dark' : 'light';
    it(`turns ${other} into ${t}`, () => {
      expect(diff[t].length).toBeGreaterThan(0);
      expect(diff[t].map((p) => p[0])).toContain('background');
      const style = JSON.parse(JSON.stringify(buildStyle(base, other))) as ReturnType<
        typeof buildStyle
      >;
      for (const [id, prop, value] of diff[t]) {
        const layer = style.layers.find((l) => l.id === id) as {
          paint?: Record<string, unknown>;
        };
        layer.paint ??= {};
        if (value === null) delete layer.paint[prop];
        else layer.paint[prop] = JSON.parse(JSON.stringify(value));
      }
      const want = buildStyle(base, t);
      expect(style.layers.map((l) => [l.id, (l as { paint?: unknown }).paint ?? {}])).toEqual(
        want.layers.map((l) => [l.id, (l as { paint?: unknown }).paint ?? {}])
      );
    });
  }
});

describe('firstSymbolLayerId', () => {
  for (const theme of themes) {
    it(`returns the first label layer of the ${theme} style`, () => {
      const style = buildStyle(base, theme);
      const id = firstSymbolLayerId(style);
      const i = style.layers.findIndex((l) => l.id === id);
      expect(style.layers[i].type).toBe('symbol');
      expect(style.layers.slice(0, i).some((l) => l.type === 'symbol')).toBe(false);
      expect(i).toBeGreaterThan(style.layers.findIndex((l) => l.id === 'chunk-error-line'));
    });
  }

  it('is undefined for a style without symbol layers (or without a style)', () => {
    const style = buildStyle(base, 'light');
    expect(
      firstSymbolLayerId({ ...style, layers: style.layers.filter((l) => l.type !== 'symbol') })
    ).toBeUndefined();
    expect(firstSymbolLayerId(undefined)).toBeUndefined();
  });
});

describe('rewriteFont', () => {
  it('throws on an unknown font and renames expression literals', () => {
    expect(() => rewriteFont(['Noto Sans Bold'], true)).toThrow(/unknown text-font/);
    expect(
      rewriteFont(
        ['case', ['literal', ['Noto Sans Medium']], ['literal', ['Noto Sans Regular']]],
        false
      )
    ).toEqual(['case', ['literal', ['NotoSans-Medium']], ['literal', ['NotoSans-Regular']]]);
  });
});

describe('transit layers', () => {
  const rest = { ...raw };
  delete rest.transit;
  const noTransit: Manifest = parseManifest(rest);
  const withTransit: Manifest = base;

  it('the fixture manifest names transit; the stripped one does not', () => {
    expect(withTransit.transit).toBe('/data/fixture-0/transit.json');
    expect(noTransit.transit).toBeUndefined();
  });

  for (const theme of themes) {
    it(`${theme}: are absent when the manifest has no transit`, () => {
      const s = buildStyle(noTransit, theme);
      expect(Object.keys(s.sources)).not.toContain(TRANSIT_STOPS_SOURCE);
      expect(Object.keys(s.sources)).not.toContain(TRANSIT_ACCESS_SOURCE);
      expect(s.layers.some((l) => l.id.startsWith('transit-'))).toBe(false);
    });

    it(`${theme}: the access fill uses TRANSIT_ACCESS_OPACITY`, () => {
      const s = buildStyle(withTransit, theme);
      const l = s.layers.find((x) => x.id === TRANSIT_ACCESS_LAYER) as {
        paint: Record<string, unknown>;
      };
      expect(l.paint['fill-opacity']).toBe(TRANSIT_ACCESS_OPACITY);
    });

    it(`${theme}: put the access fill and the stops flat under the roads, hidden`, () => {
      const s = buildStyle(withTransit, theme);
      const ids = s.layers.map((l) => l.id);
      const src = s.sources as Record<string, { type: string }>;
      expect(src[TRANSIT_ACCESS_SOURCE].type).toBe('geojson');
      expect(src[TRANSIT_STOPS_SOURCE].type).toBe('geojson');
      expect(ids.indexOf(TRANSIT_ACCESS_LAYER)).toBeGreaterThan(0);
      expect(ids.indexOf(TRANSIT_ACCESS_LAYER)).toBeLessThan(ids.indexOf('chunk-fill'));
      const water = ids.indexOf('water');
      const firstRoad = ids.findIndex((id, i) => i > water && id.startsWith('roads_'));
      for (const id of TRANSIT_STOP_LAYERS) {
        expect(ids.indexOf(id)).toBeGreaterThan(water);
        expect(ids.indexOf(id)).toBeLessThan(firstRoad);
        const paint = (s.layers.find((x) => x.id === id) as { paint: Record<string, unknown> })
          .paint;
        expect(paint['circle-pitch-alignment']).toBe('map');
      }
      expect(ids.at(-1)).toBe(OVERLAY_ANCHOR);
      for (const id of [TRANSIT_ACCESS_LAYER, ...TRANSIT_STOP_LAYERS]) {
        const l = s.layers.find((x) => x.id === id) as { layout?: { visibility?: string } };
        expect(l.layout?.visibility, id).toBe('none');
      }
      expect(firstSymbolLayerId(s)).toBe(firstSymbolLayerId(buildStyle(noTransit, theme)));
    });

    it(`${theme}: filter stops by class with the spec's zoom thresholds`, () => {
      const s = buildStyle(withTransit, theme);
      const got = TRANSIT_STOP_LAYERS.map((id) => {
        const l = s.layers.find((x) => x.id === id) as {
          minzoom?: number;
          filter: unknown;
          source: string;
          paint: Record<string, unknown>;
        };
        expect(l.source).toBe(TRANSIT_STOPS_SOURCE);
        return [l.minzoom, l.filter, l.paint['circle-color']];
      });
      const t = TOKENS[theme];
      expect(got).toEqual([
        [15, ['==', ['get', 'cls'], 'bus'], t['transit-bus']],
        [13, ['==', ['get', 'cls'], 'rail'], t['transit-rail']],
        [undefined, ['==', ['get', 'cls'], 'regional-rail'], t['transit-regional']]
      ]);
    });
  }

  it('theme-diff the transit paint', () => {
    const d = themePaintDiff(withTransit);
    expect(d.dark.some(([id]) => id === TRANSIT_ACCESS_LAYER)).toBe(true);
    for (const id of TRANSIT_STOP_LAYERS) expect(d.dark.some(([x]) => x === id)).toBe(true);
  });
});

describe('the roads_lc clones (datasets built before the less-cars removal)', () => {
  const split = { ...base, splitRoads: true as const };
  for (const theme of themes)
    it(`${theme}: without splitRoads no layer ends in __lc or reads roads_lc`, () => {
      const s = buildStyle(base, theme);
      expect(s.layers.filter((l) => l.id.endsWith('__lc'))).toEqual([]);
      expect(
        s.layers.filter(
          (l) => (l as { 'source-layer'?: string })['source-layer'] === LC_ROADS_SOURCE_LAYER
        )
      ).toEqual([]);
    });

  for (const theme of themes) {
    it(`${theme}: every roads layer has a roads_lc clone right after it`, () => {
      const s = buildStyle(split, theme);
      const ids = s.layers.map((l) => l.id);
      const of = (id: string) => s.layers.find((l) => l.id === id) as Record<string, unknown>;
      const roadIds = s.layers
        .filter((l) => (l as { 'source-layer'?: string })['source-layer'] === 'roads')
        .map((l) => l.id);
      expect(roadIds.length).toBeGreaterThan(0);
      for (const id of roadIds) {
        expect(ids[ids.indexOf(id) + 1]).toBe(`${id}__lc`);
        const { id: cloneId, 'source-layer': layer, ...rest } = of(`${id}__lc`);
        const { id: ownId, 'source-layer': ownLayer, ...own } = of(id);
        expect([cloneId, layer, ownId, ownLayer]).toEqual([
          `${id}__lc`,
          LC_ROADS_SOURCE_LAYER,
          id,
          'roads'
        ]);
        expect(rest).toEqual(own);
      }
    });
  }

  it('theme-diffs the clones as their roads layers', () => {
    const d = themePaintDiff(split);
    const own = d.dark.filter(([id]) => id === 'roads_highway').map(([, p, v]) => [p, v]);
    expect(own.length).toBeGreaterThan(0);
    expect(d.dark.filter(([id]) => id === 'roads_highway__lc').map(([, p, v]) => [p, v])).toEqual(
      own
    );
  });
});

describe('terrain and hillshade', () => {
  const rest = { ...raw };
  delete rest.terrain;
  delete rest.ground;
  const plain: Manifest = parseManifest(rest);
  const withGround: Manifest = base;
  const paintOf = (s: ReturnType<typeof buildStyle>, id: string) =>
    (s.layers.find((l) => l.id === id) as { paint?: Record<string, unknown> }).paint;

  it('draws terrain at true height, shaded under water and roads', () => {
    const s = buildStyle(withGround, 'light');
    const ids = s.layers.map((l) => l.id);
    expect(s.terrain).toEqual({ source: 'terrain', exaggeration: 1 });
    expect(TERRAIN_SOURCES).toEqual(['terrain', 'hillshade']);
    // One archive, two sources: MapLibre warns when terrain and hillshade share one. The url's
    // TileJSON carries the archive's bounds.
    for (const id of TERRAIN_SOURCES)
      expect(s.sources[id]).toEqual({
        type: 'raster-dem',
        url: 'pmtiles:///data/fixture-0/terrain.pmtiles',
        encoding: 'terrarium',
        tileSize: 256,
        minzoom: 8,
        maxzoom: 15
      });
    expect(ids.indexOf('hillshade')).toBe(ids.indexOf('water') - 1);
    expect(s.layers.find((l) => l.id === 'hillshade')).toMatchObject({
      type: 'hillshade',
      source: 'hillshade'
    });
    // The buildings' light (mesh/look.ts lightUniform).
    expect(paintOf(s, 'hillshade')).toEqual({
      'hillshade-illumination-anchor': 'viewport',
      'hillshade-illumination-direction': 210,
      'hillshade-exaggeration': 0.35,
      'hillshade-shadow-color': '#5b5648',
      'hillshade-highlight-color': '#ffffff',
      'hillshade-accent-color': '#8a8370'
    });
  });

  it('changes paint at once: the terrain keeps the picture of the first frame', () => {
    expect(buildStyle(withGround, 'light').transition).toEqual({ duration: 0, delay: 0 });
  });

  it('changes nothing without both files', () => {
    const flat = buildStyle(plain, 'light');
    expect(buildStyle({ ...plain, terrain: '/data/v/t' }, 'light')).toEqual(flat);
    expect(buildStyle({ ...plain, ground: '/data/v/g' }, 'light')).toEqual(flat);
    expect('terrain' in flat).toBe(false);
    for (const id of TERRAIN_SOURCES) expect(Object.keys(flat.sources)).not.toContain(id);
    expect(flat.layers.map((l) => l.id)).not.toContain('hillshade');
  });

  it('recolours the shading with the theme', () => {
    const shading = themePaintDiff(withGround).dark.filter(([id]) => id === 'hillshade');
    expect(shading).toEqual([
      ['hillshade', 'hillshade-shadow-color', '#000000'],
      ['hillshade', 'hillshade-highlight-color', '#b5b4ad'],
      ['hillshade', 'hillshade-accent-color', '#10141a']
    ]);
  });
});

describe('sky', () => {
  it('the style carries the sky in both themes', () => {
    for (const t of ['light', 'dark'] as const) {
      expect(buildStyle(base, t).sky).toEqual(skySpec(t));
    }
  });
  it('the sky carries the spike blends', () => {
    expect(skySpec('light')).toMatchObject({
      'fog-ground-blend': 0.1,
      'horizon-fog-blend': 0.5,
      'sky-horizon-blend': 0.6
    });
  });
  it('the horizon takes the fog colour, not MapLibre’s white', () => {
    for (const t of ['light', 'dark'] as const) {
      expect(skySpec(t)['horizon-color']).toBe(TOKENS[t].fog);
    }
  });
});
