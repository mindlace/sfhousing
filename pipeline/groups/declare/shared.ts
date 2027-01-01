// What the shared part reads: an edit here moves both groups' keys.
import type { Declaration } from './types.js';

export const SHARED: Declaration = {
  entries: ['pipeline/groups/shared.ts'],
  sources: [
    'building-outlines',
    'datasf-assessor-roll',
    'datasf-city-lands',
    'datasf-landuse-2023',
    'datasf-neighborhoods',
    'datasf-parcel-attrs',
    'datasf-parcels',
    'datasf-streets',
    'overture-buildings',
    'protomaps-basemap'
  ],
  files: [
    'pipeline/sql/05_macros.sql',
    'pipeline/sql/10_parcels.sql',
    'pipeline/sql/20_landuse.sql',
    'pipeline/sql/30_buildings.sql',
    'pipeline/sql/35_outlines.sql',
    'pipeline/sql/40_heights.sql',
    'pipeline/sql/45_land.sql',
    'pipeline/sql/50_clip.sql',
    'pipeline/sql/55_road_lots.sql',
    'pipeline/sql/60_attributes.sql',
    'pipeline/sql/70_export.sql',
    'pipeline/enrichment/freeway-land.json',
    'pipeline/enrichment/road-lots.json'
  ],
  tables: [],
  tools: []
};
