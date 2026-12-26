// The basemap's own layers, before the page's fonts and its order.
import { layers, type Flavor } from '@protomaps/basemaps';
import type { LayerSpecification } from 'maplibre-gl';

/**
 * Datasets built before the less-cars removal move some freeway stretches into this source layer;
 * their manifests have `scenarios.lesscars` (`manifest.splitRoads`). Each `roads` layer then has a
 * clone, `${id}__lc`, right after it, drawing that layer as roads.
 */
export const LC_ROADS_SOURCE_LAYER = 'roads_lc';
export const LC_CLONE_SUFFIX = '__lc';

const ROADS_SOURCE_LAYER = 'roads';

const sourceLayerOf = (l: LayerSpecification) => (l as { 'source-layer'?: string })['source-layer'];

/** Whether the layer draws roads: a `roads` layer or its clone. */
export function drawsRoads(l: LayerSpecification): boolean {
  const from = sourceLayerOf(l);
  return from === ROADS_SOURCE_LAYER || from === LC_ROADS_SOURCE_LAYER;
}

function roadsClone(l: LayerSpecification): LayerSpecification {
  return {
    ...structuredClone(l),
    id: `${l.id}${LC_CLONE_SUFFIX}`,
    'source-layer': LC_ROADS_SOURCE_LAYER
  } as LayerSpecification;
}

/**
 * The layers with pedestrian areas directly under the water, not over it. They hold the bridges'
 * outlines, which would lie on the bay as a pale strip; on land they are the land's own colour.
 */
function pedestrianUnderWater(all: LayerSpecification[]): LayerSpecification[] {
  const pedestrian = all.filter((l) => l.id === 'landuse_pedestrian');
  const others = all.filter((l) => l.id !== 'landuse_pedestrian');
  return others.flatMap((l) => (l.id === 'water' ? [...pedestrian, l] : [l]));
}

/**
 * The basemap's layers but pois, buildings, house numbers and every icon, with pedestrian areas
 * under the water; the roads' clones with `splitRoads`.
 */
export function basemapLayers(flavor: Flavor, splitRoads: boolean): LayerSpecification[] {
  const all = layers('protomaps', flavor, { lang: 'en' }) as LayerSpecification[];
  const kept = all.filter((l) => {
    if (l.id === 'pois' || l.id === 'buildings' || l.id === 'address_label') return false;
    const layout = (l as { layout?: Record<string, unknown> }).layout;
    return layout?.['icon-image'] === undefined;
  });
  const ordered = pedestrianUnderWater(kept);
  if (!splitRoads) return ordered;
  return ordered.flatMap((l) =>
    sourceLayerOf(l) === ROADS_SOURCE_LAYER ? [l, roadsClone(l)] : [l]
  );
}
