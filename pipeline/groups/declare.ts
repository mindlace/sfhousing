// What each part of the build reads: its modules, sources, files, shared tables and pinned tools.
// Plain lists with no import, so that they can be read without loading the build.

export type GroupName = 'simulation' | 'map';

export interface Declaration {
  /** Repo-relative modules the part starts from, its workers too. */
  entries: readonly string[];
  /** Lock ids; one may be missing from a lock. */
  sources: readonly string[];
  /** Repo-relative files read by path (a live build's); one may be absent. */
  files: readonly string[];
  /** The shared tables handed to the group; any other does not exist there. */
  tables: readonly string[];
  tools: readonly ('tippecanoe' | 'pmtiles')[];
}

/** The tables both groups start from. */
export const SHARED: Declaration = {
  entries: ['pipeline/groups/shared.ts'],
  sources: [
    'datasf-assessor-roll',
    'datasf-city-lands',
    'datasf-footprints',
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

export const GROUPS: Record<GroupName, Declaration> = {
  simulation: {
    entries: ['pipeline/groups/simulation.ts', 'pipeline/steps/options-worker.ts'],
    sources: [
      'ca-dmv-vehicles-zip',
      'census-acs5-bg-2009',
      'census-acs5-bg-2010',
      'census-acs5-bg-2011',
      'census-acs5-bg-2012',
      'census-acs5-bg-2013',
      'census-acs5-bg-2014',
      'census-acs5-bg-2015',
      'census-acs5-bg-2016',
      'census-acs5-bg-2017',
      'census-acs5-bg-2018',
      'census-acs5-bg-2019',
      'census-acs5-bg-2020',
      'census-acs5-bg-2021',
      'census-acs5-bg-2022',
      'census-acs5-bg-2023',
      'census-acs5-bg-2024',
      'census-acs5-bg-moe-2024',
      'census-puma-2010',
      'census-puma-2020',
      'census-pums5-2013',
      'census-pums5-2024',
      'census-sf3-2000-bg',
      'census-tiger-bg-2000',
      'census-tiger-bg-2010',
      'census-tiger-bg-2020',
      'census-xwalk-2000-2010',
      'census-xwalk-2010-2020',
      'ctcac-list-of-projects',
      'datasf-dev-pipeline',
      'datasf-height-bulk',
      'datasf-historic-status',
      'datasf-housing-production',
      'datasf-mohcd-pipeline',
      'datasf-mohcd-portfolio',
      'datasf-permits-named',
      'datasf-permits-newcon',
      'datasf-planning-projects',
      'datasf-planning-records',
      'datasf-planning-review',
      'datasf-unit-completions',
      'dgs-ccci',
      'gtfs-archive-bart-2008',
      'gtfs-archive-bart-2010',
      'gtfs-archive-bart-2011',
      'gtfs-archive-bart-2012',
      'gtfs-archive-bart-2013',
      'gtfs-archive-bart-2015',
      'gtfs-archive-bart-2016',
      'gtfs-archive-bart-2017',
      'gtfs-archive-bart-2018',
      'gtfs-archive-bart-2019',
      'gtfs-archive-bart-2020',
      'gtfs-archive-bart-2021',
      'gtfs-archive-bart-2022',
      'gtfs-archive-bart-2023',
      'gtfs-archive-caltrain-2009',
      'gtfs-archive-caltrain-2010',
      'gtfs-archive-caltrain-2011',
      'gtfs-archive-caltrain-2012',
      'gtfs-archive-caltrain-2013',
      'gtfs-archive-caltrain-2015',
      'gtfs-archive-caltrain-2016',
      'gtfs-archive-caltrain-2017',
      'gtfs-archive-caltrain-2018',
      'gtfs-archive-caltrain-2019',
      'gtfs-archive-caltrain-2020',
      'gtfs-archive-caltrain-2021',
      'gtfs-archive-caltrain-2022',
      'gtfs-archive-caltrain-2023',
      'gtfs-archive-caltrain-2024',
      'gtfs-archive-muni-2009',
      'gtfs-archive-muni-2010',
      'gtfs-archive-muni-2011',
      'gtfs-archive-muni-2012',
      'gtfs-archive-muni-2013',
      'gtfs-archive-muni-2015',
      'gtfs-archive-muni-2016',
      'gtfs-archive-muni-2017',
      'gtfs-archive-muni-2018',
      'gtfs-archive-muni-2019',
      'gtfs-archive-muni-2020',
      'gtfs-archive-muni-2021',
      'gtfs-archive-muni-2022',
      'gtfs-bart',
      'gtfs-caltrain',
      'gtfs-muni',
      'sfbos-sb79-exemptions'
    ],
    files: [
      'pipeline/sql/80_scenario.sql',
      'pipeline/sql/81_scenario_features.sql',
      'pipeline/sql/82_policy.sql',
      'pipeline/sql/86_location_value.sql',
      'pipeline/enrichment/affordable-links.json',
      'pipeline/enrichment/ami.json',
      'pipeline/enrichment/bonus-law.json',
      'pipeline/enrichment/construction-verified.json',
      'pipeline/enrichment/cost-parts.json',
      'pipeline/enrichment/cpi.json',
      'pipeline/enrichment/ctcac-sf-awards.csv',
      'pipeline/enrichment/freeway-land.json',
      'pipeline/enrichment/funding-dates.json',
      'pipeline/enrichment/funding.json',
      'pipeline/enrichment/market.json',
      'pipeline/enrichment/mohcd-reports.json',
      'pipeline/enrichment/multiphase.json',
      'pipeline/enrichment/outlooks.json',
      'pipeline/enrichment/parking.json',
      'pipeline/enrichment/refiles.json',
      'pipeline/enrichment/rounds.json',
      'pipeline/enrichment/sb79-exemptions.csv',
      'pipeline/enrichment/staff-reports.json'
    ],
    tables: [
      'parcels',
      'parcel_out',
      'parcel_land',
      'neighborhoods_out',
      'road_lots',
      'road_lot_eval',
      'src_parcels',
      'src_parcel_attrs',
      'src_roll',
      'report_counts',
      'quality_tally',
      'quality_sample'
    ],
    tools: []
  },
  map: {
    entries: ['pipeline/groups/map.ts'],
    sources: [
      'building-boxes',
      'building-solids',
      'ground-surface',
      'protomaps-basemap',
      'protomaps-fonts'
    ],
    files: ['pipeline/sql/76_render_boxes.sql', 'pipeline/sql/77_low_export.sql'],
    tables: ['parcels', 'buildings', 'buildings_export', 'overture_contrib'],
    tools: ['tippecanoe']
  }
};
