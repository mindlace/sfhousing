// Bridge roads leave the basemap where the map draws their decks, and come back if it cannot.
import { namedFlavor } from '@protomaps/basemaps';
import type { ExpressionSpecification, FilterSpecification, LayerSpecification } from 'maplibre-gl';
import type { Manifest } from '$lib/data/manifest';
import { M_PER_DEG_LAT, M_PER_DEG_LNG } from '$lib/plan/geometry';
import { basemapLayers, drawsRoads } from '../basemap';
import { groundFiles } from '../ground/map-ground';

export interface MapDecks {
  file: string;
  bounds: [w: number, s: number, e: number, n: number];
}

/** A tile's lines run a little past its edge, and so past the grid's. */
const PAST_BOUNDS_M = 30;

/** The dataset's decks when it has them and both ground files, else null. */
export function mapDecks(m: Manifest): MapDecks | null {
  return m.decks && groundFiles(m) ? m.decks : null;
}

/** Operators only an old-form filter reads as a property's name and values. */
const COMPARISONS = new Set(['==', '!=', '<', '<=', '>', '>=', 'in', '!in']);
const isValue = (v: unknown) => ['string', 'number', 'boolean'].includes(typeof v);

/**
 * An old-form filter as an expression; one already in that form comes back as it is. MapLibre reads
 * a filter whole as one form or the other, so the two must never be mixed.
 */
export function asExpression(f: FilterSpecification): ExpressionSpecification {
  const unknown = () => new Error(`map: a filter of no known form: ${JSON.stringify(f)}`);
  if (!Array.isArray(f) || f.length === 0) throw unknown();
  const same = f as ExpressionSpecification;
  const [op, key, ...values] = f as [string, ...unknown[]];
  if (op === 'all' || op === 'any') {
    const parts = f.slice(1) as FilterSpecification[];
    const now = parts.map(asExpression);
    if (now.every((part, i) => part === parts[i])) return same;
    // an old `any` reads a value of another type its own way
    if (op === 'any') throw unknown();
    return ['all', ...now] as ExpressionSpecification;
  }
  const compares = COMPARISONS.has(op);
  if (compares && (Array.isArray(key) || Array.isArray(values[0]))) return same;
  if (!compares && !['has', '!has', 'none'].includes(op)) return same;
  // `$type` and `$id` are not properties
  if (typeof key !== 'string' || key.startsWith('$') || !values.every(isValue)) throw unknown();
  switch (op) {
    case '==':
    case '!=':
      return [op, ['get', key], values[0]] as ExpressionSpecification;
    case 'in':
      return ['in', ['get', key], ['literal', values]] as ExpressionSpecification;
    case 'has':
      return same;
    case '!has':
      return ['!', ['has', key]];
    default:
      throw unknown();
  }
}

const filterOf = (l: LayerSpecification) => (l as { filter?: FilterSpecification }).filter;

/** Whether every road the filter picks is no bridge, or is a tunnel. In doubt, false. */
function picksNoBridge(f: ExpressionSpecification): boolean {
  const [op, ...parts] = f as [string, ...unknown[]];
  if (op === 'all') return parts.some((part) => picksNoBridge(part as ExpressionSpecification));
  if (op === '!') return Array.isArray(parts[0]) && isHas(parts[0], 'is_bridge');
  return isHas(f, 'is_tunnel');
}
const isHas = (f: readonly unknown[], key: string) =>
  f.length === 2 && f[0] === 'has' && f[1] === key;

/** Whether the layer draws roads that can be bridges. A layer of names never counts. */
function drawsBridges(l: LayerSpecification): boolean {
  const filter = filterOf(l);
  return drawsRoads(l) && l.type !== 'symbol' && !(filter && picksNoBridge(asExpression(filter)));
}

/**
 * The layers, each that draws roads without the bridges inside `bounds`. Names stay, on the ground
 * beside or under the deck. A layer that can draw no bridge is left alone: `within` makes MapLibre
 * decode every road's geometry before it filters. A merged feature that reaches past the bounds
 * stays on the ground whole.
 */
export function withoutBridges(
  layers: readonly LayerSpecification[],
  [west, south, east, north]: MapDecks['bounds']
): LayerSpecification[] {
  const [lng, lat] = [PAST_BOUNDS_M / M_PER_DEG_LNG, PAST_BOUNDS_M / M_PER_DEG_LAT];
  const [w, s, e, n] = [west - lng, south - lat, east + lng, north + lat];
  const ring = [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
    [w, s]
  ];
  const kept: ExpressionSpecification = [
    'any',
    ['!', ['has', 'is_bridge']],
    ['!', ['within', { type: 'Polygon', coordinates: [ring] }]]
  ];
  return layers.map((l) => {
    if (!drawsBridges(l)) return l;
    const filter = filterOf(l);
    return { ...l, filter: filter ? ['all', asExpression(filter), kept] : kept } as typeof l;
  });
}

/** What setFilter needs to undo it. */
export function bridgesBack(m: Manifest): { id: string; filter: FilterSpecification | null }[] {
  if (!mapDecks(m)) return [];
  // the filters are the same in every flavor
  return basemapLayers(namedFlavor('white'), m.splitRoads === true)
    .filter(drawsBridges)
    .map((l) => ({ id: l.id, filter: filterOf(l) ?? null }));
}
