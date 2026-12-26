// What the map group reads: an edit here moves its key only.
import type { Declaration } from './types.js';

export const MAP: Declaration = {
  entries: ['pipeline/groups/map.ts'],
  sources: [
    'bridge-decks',
    'building-boxes',
    'building-fronts',
    'building-solids',
    'ground-surface',
    'overture-roads',
    'protomaps-basemap',
    'protomaps-fonts'
  ],
  files: ['pipeline/sql/76_render_boxes.sql', 'pipeline/sql/77_low_export.sql'],
  tables: ['parcels', 'buildings', 'buildings_export', 'overture_contrib'],
  tools: ['tippecanoe']
};
