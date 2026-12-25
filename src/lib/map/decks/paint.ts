// The road painted on a deck: read from the style's own road layers, so that it cannot differ from
// the road on the ground.
import type { LayerSpecification } from 'maplibre-gl';
import { DECK_PAINTS, type DeckPaint } from '$lib/data/decks-codec';

/** The ground layers that draw each kind; null: that kind has no casing on the ground. */
export const DECK_LAYERS: Record<DeckPaint, { fill: string; casing: string | null }> = {
  highway: { fill: 'roads_highway', casing: 'roads_highway_casing_late' },
  major: { fill: 'roads_major', casing: 'roads_major_casing_late' },
  minor: { fill: 'roads_minor', casing: 'roads_minor_casing' },
  service: { fill: 'roads_minor_service', casing: 'roads_minor_service_casing' },
  link: { fill: 'roads_link', casing: 'roads_link_casing' },
  path: { fill: 'roads_other', casing: null },
  rail: { fill: 'roads_rail', casing: null }
};

/** Floats a kind in what `deckPaintAt` gives. */
export const DECK_PAINT_FLOATS = 12;

/** Values at some zooms, exponential between them and held outside; one stop: the same at all. */
interface ByZoom {
  base: number;
  stops: { zoom: number; values: number[] }[];
}

interface LinePaint {
  minZoom: number;
  rgb: ByZoom;
  opacity: number;
  widthPx: ByZoom;
  /** The room a casing leaves between its two lines; 0: one line. */
  gapPx: ByZoom;
  /** In line widths; both 0: whole. */
  dash: [on: number, off: number];
}

/** By DECK_PAINTS. */
export type DeckPaintStyle = readonly { fill: LinePaint; casing: LinePaint | null }[];

/** What `readLine` reads: any other property would change the ground's road and not the deck's. */
const READ = ['line-color', 'line-width', 'line-gap-width', 'line-dasharray', 'line-opacity'];

function fail(message: string): never {
  throw new Error(`deck paint: ${message}`);
}

const numberOf = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? [v] : null);
const colourOf = (v: unknown) =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)
    ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255)
    : null;

/** A constant, or `['interpolate', ['exponential', base], ['zoom'], zoom, value, ...]`. */
function readByZoom(value: unknown, read: (v: unknown) => number[] | null, what: string): ByZoom {
  const constant = read(value);
  if (constant) return { base: 1, stops: [{ zoom: 0, values: constant }] };
  const no = () => fail(`${what} is written another way: ${JSON.stringify(value)}`);
  if (!Array.isArray(value)) return no();
  const [op, curve, input, ...rest] = value as unknown[];
  const base = Array.isArray(curve) && curve[0] === 'exponential' ? numberOf(curve[1]) : null;
  if (op !== 'interpolate' || !base || JSON.stringify(input) !== '["zoom"]') return no();
  if (rest.length === 0 || rest.length % 2 !== 0) return no();
  const stops: ByZoom['stops'] = [];
  for (let i = 0; i < rest.length; i += 2) {
    const [zoom, values] = [numberOf(rest[i]), read(rest[i + 1])];
    if (!zoom || !values) return no();
    stops.push({ zoom: zoom[0], values });
  }
  return { base: base[0], stops };
}

function readLine(layers: readonly LayerSpecification[], id: string): LinePaint {
  const layer = layers.find((l) => l.id === id);
  if (layer?.type !== 'line') return fail(`no line layer ${id}`);
  if (layer.maxzoom !== undefined) fail(`${id} maxzoom is not read`);
  const shape = Object.keys(layer.layout ?? {})[0];
  if (shape) fail(`${id} ${shape} is not read`);
  const paint = (layer.paint ?? {}) as Record<string, unknown>;
  const other = Object.keys(paint).find((name) => !READ.includes(name));
  if (other) fail(`${id} ${other} is not read`);
  const number = (name: string, value: unknown) => readByZoom(value, numberOf, `${id} ${name}`);
  const opacity = paint['line-opacity'] ?? 1;
  if (typeof opacity !== 'number') fail(`${id} line-opacity is not a number`);
  const dash = paint['line-dasharray'] ?? [0, 0];
  if (!Array.isArray(dash) || dash.length !== 2 || !dash.every((v) => typeof v === 'number'))
    fail(`${id} line-dasharray is not two numbers`);
  return {
    minZoom: layer.minzoom ?? 0,
    rgb: readByZoom(paint['line-color'], colourOf, `${id} line-color`),
    opacity,
    widthPx: number('line-width', paint['line-width']),
    gapPx: number('line-gap-width', paint['line-gap-width'] ?? 0),
    dash: dash as [number, number]
  };
}

/** Read once a theme from the style's base layers; throws on a layer or value it cannot read. */
export function deckPaint(layers: readonly LayerSpecification[]): DeckPaintStyle {
  return DECK_PAINTS.map((kind) => {
    const { fill, casing } = DECK_LAYERS[kind];
    return {
      fill: readLine(layers, fill),
      casing: casing === null ? null : readLine(layers, casing)
    };
  });
}

function valuesAt({ base, stops }: ByZoom, zoom: number): number[] {
  const next = stops.findIndex((s) => s.zoom > zoom);
  if (next < 0) return stops[stops.length - 1].values;
  if (next === 0) return stops[0].values;
  const [from, to] = [stops[next - 1], stops[next]];
  const [gone, whole] = [zoom - from.zoom, to.zoom - from.zoom];
  const share = base === 1 ? gone / whole : (base ** gone - 1) / (base ** whole - 1);
  return from.values.map((v, i) => v + (to.values[i] - v) * share);
}

const widthAt = (line: LinePaint, zoom: number) =>
  zoom < line.minZoom ? 0 : valuesAt(line.widthPx, zoom)[0];

/** The outside of a casing: of its two lines, or of the one it is where it leaves no gap. */
function casingAt(line: LinePaint, zoom: number): number {
  const widthPx = widthAt(line, zoom);
  const gapPx = valuesAt(line.gapPx, zoom)[0];
  return widthPx === 0 || gapPx === 0 ? widthPx : gapPx + 2 * widthPx;
}

/**
 * 12 floats a kind, DECK_PAINTS order: fill rgba, casing rgba, then metres: half the fill, half
 * the casing's outside, dash on, dash off. A width or dash the kind does not have is 0.
 */
export function deckPaintAt(
  style: DeckPaintStyle,
  zoom: number,
  metresPerPixel: number
): Float32Array {
  const out = new Float32Array(DECK_PAINT_FLOATS * style.length);
  // MapLibre lays dashes out for the last whole zoom, so that they hold still between two
  const dashZoom = Math.floor(zoom);
  const dashMetresPerPixel = metresPerPixel * 2 ** (zoom - dashZoom);
  style.forEach(({ fill, casing }, kind) => {
    const at = kind * DECK_PAINT_FLOATS;
    out.set([...valuesAt(fill.rgb, zoom), fill.opacity], at);
    if (casing) out.set([...valuesAt(casing.rgb, zoom), casing.opacity], at + 4);
    const dashWidthM = widthAt(fill, dashZoom) * dashMetresPerPixel;
    out.set(
      [
        (widthAt(fill, zoom) * metresPerPixel) / 2,
        casing ? (casingAt(casing, zoom) * metresPerPixel) / 2 : 0,
        fill.dash[0] * dashWidthM,
        fill.dash[1] * dashWidthM
      ],
      at + 8
    );
  });
  return out;
}
