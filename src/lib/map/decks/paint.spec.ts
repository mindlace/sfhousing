import { readFileSync } from 'node:fs';
import type { LayerSpecification } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import { DECK_PAINTS, type DeckPaint } from '$lib/data/decks-codec';
import { parseManifest } from '$lib/data/manifest';
import { SIDES } from '../../../../pipeline/lib/decks/sides';
import { metersPerPixel } from '../height/labels';
import { TOKENS } from '../palette';
import { baseLayers, buildStyle } from '../style';
import type { Theme } from '../types';
import { DECK_LAYERS, deckPaint, deckPaintAt } from './paint';

const manifest = parseManifest(
  JSON.parse(readFileSync('e2e/fixtures/data/fixture-0/manifest.json', 'utf8'))
);
const themes: Theme[] = ['light', 'dark'];
const layersOf = (theme: Theme) => buildStyle(manifest, theme).layers;

/** A kind's paint at a zoom, a metre being a pixel. */
function paintAt(kind: DeckPaint, zoom: number, layers = layersOf('light')) {
  const at = 12 * DECK_PAINTS.indexOf(kind);
  const values = [...deckPaintAt(deckPaint(layers), zoom, 1)].slice(at, at + 12);
  const [halfFill, halfCasing, dashOn, dashOff] = values.slice(8);
  return {
    fill: values.slice(0, 4),
    casing: values.slice(4, 8),
    widthPx: 2 * halfFill,
    casingPx: 2 * halfCasing,
    dashOn,
    dashOff
  };
}
/** The layers with one layer's paint changed. */
const withPaint = (id: string, paint: Record<string, unknown>): LayerSpecification[] =>
  layersOf('light').map((l) =>
    l.id === id ? ({ ...l, paint: { ...l.paint, ...paint } } as LayerSpecification) : l
  );
const rgba = (hex: string, alpha = 1) => [
  ...[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255),
  alpha
];
const expectClose = (got: number[], want: number[], note: string) =>
  got.forEach((v, i) => expect(v, `${note} ${i}`).toBeCloseTo(want[i], 5));

describe('deckPaint', () => {
  it('reads every kind’s layers from the style', () => {
    for (const theme of themes) {
      const t = TOKENS[theme];
      const layers = layersOf(theme);
      for (const kind of DECK_PAINTS) {
        const { fill, casing, widthPx, casingPx } = paintAt(kind, 17, layers);
        const road = ['highway', 'major', 'link'].includes(kind) ? t.road : t.roadMinor;
        expectClose(fill, rgba(road, kind === 'rail' ? 0.5 : 1), `${theme} ${kind}`);
        expect(widthPx).toBeGreaterThan(1);
        if (DECK_LAYERS[kind].casing === null) {
          expect(casingPx).toBe(0);
          continue;
        }
        expectClose(casing, rgba(t.roadMinor), `${theme} ${kind} casing`);
        expect(casingPx).toBeGreaterThan(widthPx);
      }
      // the map's own copy is the style's
      expect(deckPaint(baseLayers(theme))).toEqual(deckPaint(layers));
    }
  });

  it.each([
    [15, 5],
    [18, 15]
  ])('at zoom %i a highway is %f px wide', (zoom, widthPx) => {
    expect(paintAt('highway', zoom).widthPx).toBeCloseTo(widthPx, 5);
    const [style, at] = [deckPaint(layersOf('light')), 12 * DECK_PAINTS.indexOf('highway') + 8];
    expect(deckPaintAt(style, zoom, 0.4)[at]).toBeCloseTo((0.4 * widthPx) / 2, 5);
  });

  it('interpolates as the style does between its zooms, and holds past the last', () => {
    // exponential 1.6, 5 px at zoom 15 and 15 at 18
    const share = (1.6 ** 1.5 - 1) / (1.6 ** 3 - 1);
    expect(paintAt('highway', 16.5).widthPx).toBeCloseTo(5 + 10 * share, 5);
    expect(paintAt('highway', 19).widthPx).toBeCloseTo(15, 5);
  });

  it('takes the ground’s layers, not roads_bridges_*: a major casing of 1 px at zoom 13', () => {
    const { widthPx, casingPx } = paintAt('major', 13);
    expect((casingPx - widthPx) / 2).toBeCloseTo(1, 5);
  });

  it('has no casing where the ground’s has no width yet, or is not drawn', () => {
    expect(paintAt('minor', 12).casingPx).toBe(0);
    expect(paintAt('minor', 12).widthPx).toBeGreaterThan(0);
    expect(paintAt('highway', 11.9).casingPx).toBe(0);
    expect(paintAt('highway', 12).casingPx).toBeGreaterThan(paintAt('highway', 12).widthPx);
  });

  it('draws no link under zoom 13, rail at half opacity, dashed 0.3 and 0.75 widths', () => {
    expect(paintAt('link', 12.9)).toMatchObject({ widthPx: 0, casingPx: 0 });
    expect(paintAt('link', 13.5).widthPx).toBeCloseTo(1, 5);
    const rail = paintAt('rail', 16);
    expect(rail.fill[3]).toBe(0.5);
    expect(rail.dashOn).toBeCloseTo(0.3 * rail.widthPx, 5);
    expect(rail.dashOff).toBeCloseTo(0.75 * rail.widthPx, 5);
    for (const kind of DECK_PAINTS)
      if (kind !== 'rail') expect(paintAt(kind, 16)).toMatchObject({ dashOn: 0, dashOff: 0 });
  });

  it('keeps a dash as long on the ground from one whole zoom to the next, as MapLibre does', () => {
    const style = deckPaint(layersOf('light'));
    const at = 12 * DECK_PAINTS.indexOf('rail') + 10;
    const metresPerPixel = (zoom: number) => 1000 / 2 ** (zoom - 8);
    const [on16, on169, on17] = [16, 16.9, 17].map(
      (zoom) => deckPaintAt(style, zoom, metresPerPixel(zoom))[at]
    );
    expect(on169).toBeCloseTo(on16, 5);
    expect(on17).toBeLessThan(0.9 * on16);
  });

  it('throws on a width written another way', () => {
    const linear = ['interpolate', ['linear'], ['zoom'], 6, 0, 18, 13];
    const byKind = ['interpolate', ['exponential', 1.6], ['get', 'w'], 6, 0, 18, 13];
    for (const width of [linear, byKind, ['get', 'width'], { stops: [[6, 0]] }, undefined])
      expect(() => deckPaint(withPaint('roads_major', { 'line-width': width }))).toThrow(
        /^deck paint: roads_major line-width/
      );
    expect(() =>
      deckPaint(withPaint('roads_major_casing_late', { 'line-gap-width': linear }))
    ).toThrow(/^deck paint: roads_major_casing_late line-gap-width/);
  });

  it('is one line where the casing leaves no gap, as MapLibre draws it', () => {
    const casingPx = (gapPx: number) =>
      paintAt(
        'major',
        16,
        withPaint('roads_major_casing_late', { 'line-width': 3, 'line-gap-width': gapPx })
      ).casingPx;
    expect([0, 4].map(casingPx)).toEqual([3, 10]);
  });

  it('throws on a top zoom or a layout, which it does not read', () => {
    const withMore = (more: Partial<LayerSpecification>) =>
      layersOf('light').map((l) =>
        l.id === 'roads_major' ? ({ ...l, ...more } as LayerSpecification) : l
      );
    for (const [more, name] of [
      [{ maxzoom: 15 }, 'maxzoom'],
      [{ layout: { visibility: 'none' } }, 'visibility'],
      [{ layout: { 'line-cap': 'round' } }, 'line-cap']
    ] as const)
      expect(() => deckPaint(withMore(more))).toThrow(`deck paint: roads_major ${name}`);
  });

  it('throws on a layer, colour, dash or line property it does not know', () => {
    const none = layersOf('light').filter(({ id }) => id !== 'roads_link_casing');
    expect(() => deckPaint(none)).toThrow('deck paint: no line layer roads_link_casing');
    for (const paint of [
      { 'line-color': 'white' },
      { 'line-dasharray': [1, 2, 3] },
      { 'line-opacity': ['get', 'o'] },
      { 'line-blur': 1 }
    ])
      expect(() => deckPaint(withPaint('roads_rail', paint))).toThrow(
        `deck paint: roads_rail ${Object.keys(paint)[0]}`
      );
  });

  it.each(DECK_PAINTS)('the build keeps a %s deck as wide as it is painted at zoom 18', (kind) => {
    const [zoom, at] = [18, 12 * DECK_PAINTS.indexOf(kind) + 8];
    const paint = deckPaintAt(deckPaint(layersOf('light')), zoom, metersPerPixel(zoom));
    // rounded up to a decimetre
    const moreM = SIDES.paintM[kind] - Math.max(paint[at], paint[at + 1]);
    expect(moreM).toBeGreaterThanOrEqual(0);
    expect(moreM).toBeLessThan(0.1);
  });
});
