// The existing-buildings fill-extrusion layer the map drew before the mesh layer (style.ts
// `existingBuildingsLayer`, removed), kept as a test fixture only: the parity tests and benches
// hold the mesh layer's lighting to it. The app never uses it.
import type { LayerSpecification } from 'maplibre-gl';
import { TOKENS } from '../../palette';
import type { Theme } from '../../types';

export const REFERENCE_SOURCE = 'reference-buildings';
export const REFERENCE_LAYER = 'reference-buildings';

const REPLACED = ['boolean', ['feature-state', 'replaced'], false];

/** fill-extrusion of the buildings source layer, as the map drew it before the mesh layer. */
export function referenceFillExtrusion(theme: Theme): LayerSpecification {
  const t = TOKENS[theme];
  return {
    id: REFERENCE_LAYER,
    type: 'fill-extrusion',
    source: REFERENCE_SOURCE,
    'source-layer': 'buildings',
    minzoom: 12,
    paint: {
      'fill-extrusion-height': ['case', REPLACED, 0, ['coalesce', ['get', 'heightM'], 6]],
      'fill-extrusion-base': ['case', REPLACED, 0, ['coalesce', ['get', 'baseM'], 0]],
      'fill-extrusion-color': ['case', REPLACED, t.replaced, t.existing],
      'fill-extrusion-opacity': ['interpolate', ['linear'], ['zoom'], 12, 0, 13, 0.92]
    }
  } as unknown as LayerSpecification;
}
