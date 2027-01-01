/**
 * Generates the mini fixture raw sources + sources.lock.json (deterministic; output committed).
 * Run: npm run pipeline:... no — `npx tsx pipeline/test/fixtures/mini/make-fixture.ts`.
 * Shapes are placed in local metres relative to O, projected through EPSG:7131.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import prettier from 'prettier';
import proj4 from 'proj4';
import { BASEMAP_BUILD, FONTS_COMMIT, FONT_STACKS } from '../../../config';
import {
  archiveKeyFor,
  type Lock,
  type LockEntry,
  readLock,
  sha256File,
  writeLock
} from '../../../lib/lock';
import { PROJECT_SOURCE_IDS } from '../../../project-records/types';
import { EXEMPTION_HOMEPAGE, EXEMPTION_LICENSE } from '../../../sb79-config';
import { encodeGround } from '../../../../src/lib/data/ground-codec';
import { encodeLidarTile, lidarTileName, tilesForBbox } from '../../../lib/lidar/tile';
import { DATASF } from '../../../sources/datasf';
import { LIDAR_ID, lidarUpstreamVersion } from '../../../sources/lidar';
import { SFBOS_EXEMPTIONS_ID, SFBOS_EXEMPTIONS_LABEL } from '../../../sources/sfbos';
import { GTFS_FEEDS } from '../../../transit-config';
import { every, tripTables, type TripSpec } from '../../gtfs-builder';
import { synthTile, type SynthScene } from '../../lidar-synth';
import { CENSUS_SOURCES } from '../../../census-config';
import { censusPages } from './census-raw';
import { CCCI_CSV } from './ccci-raw';
import { DGS_CCCI_ID, DGS_CCCI_LABEL, DGS_CCCI_LICENSE, DGS_CCCI_URL } from '../../../sources/dgs';
import { AFFORDABLE_ROWS, PORTFOLIO_RAW } from './affordable-raw';
import { miniDeckLines } from './mini-decks';
import { E, miniGround, miniGroundGrid, OX, OY } from './mini-ground';
import { MOHCD_RAW, PROJECT_RAW } from './projects-raw';

type Ring = [number, number][];
type Poly = Ring[];
type Props = Record<string, unknown>;

const r7 = (v: number) => Math.round(v * 1e7) / 1e7;
const ll = ([x, y]: [number, number]): [number, number] => {
  const [lng, lat] = proj4('EPSG:7131', 'EPSG:4326', [OX + x, OY + y]);
  return [r7(lng), r7(lat)];
};
const ringLL = (r: Ring) => r.map(ll);
/** Outer ring CCW, closed. */
const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0]
];
/** Hole ring CW, closed. */
const hole = (x0: number, y0: number, x1: number, y1: number): Ring =>
  rect(x0, y0, x1, y1).reverse();
const polygon = (...rings: Ring[]) => ({
  type: 'Polygon' as const,
  coordinates: rings.map(ringLL)
});
const multi = (...polys: Poly[]) => ({
  type: 'MultiPolygon' as const,
  coordinates: polys.map((p) => p.map(ringLL))
});
/** MultiLineString from local-metre polylines. */
const multiLine = (...lines: [number, number][][]) => ({
  type: 'MultiLineString' as const,
  coordinates: lines.map((l) => l.map(ll))
});
type Geom = ReturnType<typeof polygon> | ReturnType<typeof multi> | ReturnType<typeof multiLine>;
const feature = (properties: Props, geometry: Geom) => ({ type: 'Feature', properties, geometry });
/** SODA serialises numbers as strings. */
const s = (v: number) => String(v);

/** Lot i spans x in [10(i-1), 10i], y in [0, 30]. */
const lotRect = (i: number) => rect(10 * (i - 1), 0, 10 * i, 30);
const lotId = (i: number) => `35120${String(i).padStart(2, '0')}`;
// Lots 3 and 4 use the odd-shaped (alphanumeric) ids; the rest are 35120NN.
const LOT_IDS: Record<number, string> = {
  ...Object.fromEntries(Array.from({ length: 19 }, (_, k) => [k + 1, lotId(k + 1)])),
  3: '8711023C',
  4: '0026T001A',
  ...Object.fromEntries([20, 21, 22, 23, 24].map((i) => [i, lotId(i)])),
  25: '3513001'
};
const nhoodOf = (i: number) => (i <= 8 ? 'Mission' : 'Noe Valley');
/** Lot 18: directly behind lot 13 (x[120, 130], y[30, 60]), in Noe Valley. */
const LOT18 = rect(120, 30, 130, 60);
/** Lot 19: freeway land beside the fixture I-80 (y = 75), x[-40, 40] y[62, 72], in Mission. */
const LOT19 = rect(-40, 62, 40, 72);
/**
 * Lots 20-25: public strips and yards for the road-like rule, all in Mission (plan "Fixture
 * layout"). 20 a 5 m strip off Mission St; 21 straddles Mission St (VPUB roll); 22 south of
 * I-80 with a small building, 7 m below the hwy band (y 60 to 90): outside the 6 m access strip
 * (lc_access_m) so the freed sites keep their shape, but within 40 m (lc_neighbour_m) of them;
 * 23 and 24 outlined by City Lands rows (23 stops 7 m short of lot 19, outside its access
 * strip); 25 a 5 m strip on block 3513 (kept by the override
 * file).
 */
const ROAD_LOTS: Record<number, Ring> = {
  20: rect(-58, 10, -53, 50),
  21: rect(-50, -16, -30, 0),
  22: rect(45, 40, 73, 53),
  23: rect(-59, 60, -47, 80),
  24: rect(-58, 84, -40, 100),
  25: rect(-58, -60, -53, -20)
};

// ---- shoreline (lots 15-17) ----
const BAYVIEW = 'Bayview Hunters Point';
/** Lots 15-17: across the shoreline, wholly in the water, and grazing it by 0.1 m. */
const SHORE_LOTS: Record<number, Ring> = {
  15: rect(E - 30, 0, E + 10, 30),
  16: rect(E + 20, 0, E + 40, 30),
  17: rect(E - 30, 40, E + 0.1, 70)
};

function parcelProps(mapblklot: string | null, blklot: string, active: boolean, nh?: string) {
  const p: Props = {};
  if (mapblklot !== null) p.mapblklot = mapblklot;
  p.blklot = blklot;
  if (mapblklot !== null) {
    p.block_num = mapblklot.slice(0, 4);
    p.lot_num = mapblklot.slice(4);
  }
  p.active = active;
  if (nh !== undefined) p.analysis_neighborhood = nh;
  return p;
}

/** Area-weighted planar centroid in local metres (hole rings are CW, so they subtract). */
function centroid(polys: Poly[]): [number, number] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (const ring of polys.flat()) {
    for (let k = 0; k + 1 < ring.length; k++) {
      const [x0, y0] = ring[k];
      const [x1, y1] = ring[k + 1];
      const c = x0 * y1 - x1 * y0;
      a += c;
      cx += (x0 + x1) * c;
      cy += (y0 + y1) * c;
    }
  }
  return [cx / (3 * a), cy / (3 * a)];
}

// ---- parcels ----
// One row per acdm-wktn row; `polys` in local metres, `multi` writes a MultiPolygon.
interface ParcelRow {
  mapblklot: string | null;
  blklot: string;
  active: boolean;
  nh?: string;
  polys: Poly[];
  multi?: boolean;
}
const parcelRows: ParcelRow[] = [];
for (let i = 1; i <= 14; i++) {
  const id = LOT_IDS[i];
  if (i === 2) {
    const nh = nhoodOf(2);
    parcelRows.push({ mapblklot: id, blklot: '3512101', active: true, nh, polys: [[lotRect(2)]] });
    parcelRows.push({ mapblklot: id, blklot: '3512102', active: true, nh, polys: [[lotRect(2)]] });
    // slightly different polygon (warning): 0.2 m shorter
    parcelRows.push({
      mapblklot: id,
      blklot: '3512103',
      active: true,
      nh,
      polys: [[rect(10, 0, 20, 29.8)]]
    });
  } else if (i === 5) {
    parcelRows.push({
      mapblklot: id,
      blklot: id,
      active: true,
      nh: nhoodOf(5),
      polys: [[rect(40, 0, 50, 18)], [rect(40, 22, 50, 30)]],
      multi: true
    });
  } else if (i === 6) {
    parcelRows.push({
      mapblklot: id,
      blklot: id,
      active: true,
      nh: nhoodOf(6),
      polys: [[lotRect(6), hole(53, 10, 57, 20)]]
    });
  } else {
    const nh = i === 9 ? undefined : nhoodOf(i);
    parcelRows.push({ mapblklot: id, blklot: id, active: true, nh, polys: [[lotRect(i)]] });
  }
}
for (let i = 15; i <= 17; i++) {
  const id = LOT_IDS[i];
  parcelRows.push({
    mapblklot: id,
    blklot: id,
    active: true,
    nh: BAYVIEW,
    polys: [[SHORE_LOTS[i]]]
  });
}
parcelRows.push({
  mapblklot: LOT_IDS[18],
  blklot: LOT_IDS[18],
  active: true,
  nh: nhoodOf(18),
  polys: [[LOT18]]
});
parcelRows.push({
  mapblklot: LOT_IDS[19],
  blklot: LOT_IDS[19],
  active: true,
  nh: 'Mission',
  polys: [[LOT19]]
});
for (let i = 20; i <= 25; i++) {
  parcelRows.push({
    mapblklot: LOT_IDS[i],
    blklot: LOT_IDS[i],
    active: true,
    nh: 'Mission',
    polys: [[ROAD_LOTS[i]]]
  });
}
// retired parcels
parcelRows.push({
  mapblklot: '3512099',
  blklot: '3512099',
  active: false,
  nh: 'Noe Valley',
  polys: [[rect(111, 26, 119, 29)]]
});
parcelRows.push({
  mapblklot: '3512098',
  blklot: '3512098',
  active: false,
  nh: 'Mission',
  polys: [[rect(1, 26, 9, 29)]]
});
// retired, centroid in lot 15's water part (lineage must match on the original polygon)
parcelRows.push({
  mapblklot: '3512096',
  blklot: '3512096',
  active: false,
  nh: BAYVIEW,
  polys: [[rect(E + 3, 22, E + 7, 28)]]
});
// active parcel with null mapblklot
parcelRows.push({
  mapblklot: null,
  blklot: '3512097',
  active: true,
  nh: 'Noe Valley',
  polys: [[rect(150, 0, 160, 30)]]
});
const parcels = parcelRows.map((r) =>
  feature(
    parcelProps(r.mapblklot, r.blklot, r.active, r.nh),
    r.multi ? multi(...r.polys) : polygon(...r.polys[0])
  )
);

// ---- height and bulk districts (h9wh-cg3m; scenario-data spec §4.11) ----
// The shoreline 65-X stops at y = 35; above it lot 17 lies in a 30-X district (a height limit
// under 40 ft, for §207.11(c)(2)).
const heightBulk = (
  [
    [-60, 44, -100, 100, '40//65-R-4', '65'],
    [44, 97, -100, 100, '65-X', '65'],
    [97, 110, -100, 100, '85//120-R-4', '120'],
    [110, 120, -100, 100, 'Special Height District', '4444'],
    [120, 130, -100, 100, '120/400-R-2  //  140/520-R-2', '520'],
    [130, 140, -100, 100, '120/400//120/650-R4', '650'],
    [E - 50, E + 50, -100, 35, '65-X', '65'],
    [E - 50, E + 50, 35, 100, '30-X', '30']
  ] as const
).map(([x0, x1, y0, y1, height, gen]) =>
  feature({ height, gen_hght: gen }, polygon(rect(x0, y0, x1, y1)))
);

// ---- addresses (ramy-di5m CSV; house fronts) ----
// One address on Mission St for each of lots 1 to 14 with a building, at the middle of its front.
// Lot 2's names a condominium lot, and lot 4's has no lot, as about a third of the City's do.
const ADDRESS_HEADER = [
  'eas_baseid',
  'parcel_number',
  'address_number',
  'address_number_suffix',
  'street_full_street_name',
  'cnn',
  'longitude',
  'latitude'
];
const ADDRESS_PARCEL: Record<number, string | null> = { 2: '3512101', 4: null };
const addresses = [1, 2, 3, 4, 6, 10, 11, 13, 14].map((i) => {
  const x = 10 * i - 5;
  const [lng, lat] = ll([x, 5]);
  return [
    s(500000 + i),
    i in ADDRESS_PARCEL ? ADDRESS_PARCEL[i] : LOT_IDS[i],
    s(2 * i - 1),
    null,
    'MISSION ST',
    x < 95 ? '1000' : '1001',
    s(lng),
    s(lat)
  ];
});

/** SODA CSV: every header and value quoted, null as an empty unquoted field, LF line ends. */
function sodaCsv(header: string[], rows: (string | null)[][]): string {
  const cell = (v: string | null) => (v === null ? '' : `"${v.replaceAll('"', '""')}"`);
  return [header, ...rows].map((r) => r.map(cell).join(',')).join('\n') + '\n';
}
/** SODA number style for numeric columns: `2` -> `"2.0"`. */
const n1 = (v: number) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

// ---- parcel attributes (acdm-wktn CSV, active and retired) ----
const ZONING: Record<number, string> = {
  1: 'RH-2',
  2: 'RH-2',
  3: 'NCT',
  4: 'NC-1',
  5: 'RH-1',
  6: 'RM-1',
  7: 'P',
  8: 'RH-2',
  9: 'P',
  10: 'RH-3',
  11: 'RH-3',
  12: 'P',
  13: 'C-3-O',
  14: 'C-3-G',
  15: 'RH-2',
  16: 'RH-2',
  17: 'RH-2',
  18: 'RM-1',
  19: 'P',
  20: 'P',
  21: 'RH-2',
  22: 'P',
  23: 'RH-1',
  24: 'P',
  25: 'P'
};
const lotOfId = Object.fromEntries(Object.entries(LOT_IDS).map(([i, id]) => [id, Number(i)]));
const DROPPED: Record<string, string> = {
  '3512099': '2024-06-30T00:00:00.000',
  '3512098': '2019-03-01T00:00:00.000',
  '3512096': '2024-06-30T00:00:00.000'
};
const ATTR_HEADER = [
  'mapblklot',
  'blklot',
  'active',
  'zoning_code',
  'date_rec_add',
  'date_rec_drop',
  'centroid_latitude',
  'centroid_longitude'
];
const parcelAttrs = parcelRows.map((r) => {
  const zoning = r.mapblklot === null ? 'P' : r.active ? ZONING[lotOfId[r.mapblklot]] : 'RH-2';
  const [lng, lat] = ll(centroid(r.polys));
  // date_rec_add is mostly empty in live acdm-wktn; the fixture leaves it empty throughout.
  return [
    r.mapblklot,
    r.blklot,
    String(r.active),
    zoning,
    null,
    r.active ? null : DROPPED[r.blklot],
    String(lat),
    String(lng)
  ];
});

// ---- assessor secured roll (wv5m-vpq2 CSV, roll years 2025, 2024 and 2023) ----
const ROLL_HEADER = [
  'closed_roll_year',
  'parcel_number',
  'use_code',
  'property_class_code',
  'year_property_built',
  'number_of_stories',
  'number_of_units',
  'property_area',
  'assessed_land_value',
  'assessed_improvement_value',
  'status_code'
];
/**
 * One roll row per year in `years`; `built` is SODA text (null = empty), `builtIn` overrides it,
 * and `unitsIn` overrides `units` for one year.
 */
interface RollSpec {
  p: string;
  use: string;
  cls: string;
  built: string | null;
  stories: number;
  units: number;
  area: number;
  land: number;
  impr: number;
  years: number[];
  status: string;
  builtIn: Record<number, string>;
  unitsIn: Record<number, number>;
}
/** Roll years in file order. 2023 has rows for lots 3 and 4 only (spec §4.11, RA1 cases). */
const ROLL_YEARS = [2025, 2024, 2023];
const BOTH = [2025, 2024];
function rr(
  p: string,
  useCls: string,
  built: string | null,
  [stories, units, area]: [number, number, number],
  [land, impr]: [number, number],
  opts: Partial<Pick<RollSpec, 'years' | 'status' | 'builtIn' | 'unitsIn'>> = {}
): RollSpec {
  const [use, cls] = useCls.split('/');
  const { years = BOTH, status = 'NA', builtIn = {}, unitsIn = {} } = opts;
  return { p, use, cls, built, stories, units, area, land, impr, years, status, builtIn, unitsIn };
}
// Scenario-data plan Task 6 table (spec §4.11; lot 2 built 1975, ruled). Lots 3 and 4 carry the
// RA1 units cases: lot 3 has 5,000 units in 2023 and 2025 (no 2024 row) on a 300 m², 3-story lot
// (capacity 90), so no year is plausible; lot 4 has 3, 900, 3 in 2023-2025.
const ROLL: RollSpec[] = [
  rr('3512001', 'SRES/F', '1912', [2, 2, 2000], [400000, 300000]),
  rr('3512101', 'SRES/Z', '1975', [3, 1, 800], [200000, 300000]),
  rr('3512102', 'SRES/Z', '1975', [3, 1, 800], [200000, 300000]),
  rr('3512103', 'SRES/Z', '1975', [3, 1, 800], [200000, 300000]),
  rr('8711023C', 'COMH/H1', '1920', [3, 5000, 3000], [500000, 500000], { years: [2025, 2023] }),
  rr('0026T001A', 'MRES/A', '1925', [3, 3, 3000], [300000, 600000], {
    years: ROLL_YEARS,
    unitsIn: { 2024: 900 }
  }),
  rr('3512005', 'SRES/D', '1950', [1, 1, 1000], [300000, 100000], { builtIn: { 2024: '0' } }),
  rr('3512006', 'MRES/F', '1940', [2, 2, 2200], [350000, 250000]),
  rr('3512007', 'MISC/V', null, [0, 0, 0], [100000, 0]),
  rr('3512008', 'MRES/A', '1960', [4, 12, 10000], [800000, 1200000]),
  rr('3512010', 'MRES/F', '1930', [2, 3, 3000], [400000, 400000]),
  rr('3512011', 'GOVT/X', '1955', [3, 0, 6000], [0, 0], { status: 'N' }),
  rr('3512013', 'MRES/A', '1970', [3, 5, 5000], [500000, 500000], { years: [2024] }),
  rr('3512014', 'MRES/A', '2015', [6, 40, 30000], [3000000, 9000000]),
  rr('3512015', 'MISC/V', null, [0, 0, 0], [100000, 0]),
  rr('3512016', 'SRES/D', '1950', [1, 2, 1200], [300000, 100000]),
  rr('3512017', 'MISC/V', null, [0, 0, 0], [100000, 0]),
  rr('3512018', 'MRES/A', '2001', [2, 2, 1600], [300000, 400000]),
  rr('3512019', 'MISC/V', null, [0, 0, 0], [100000, 0]),
  // Lot 21: public by its roll class only (VPUB), not by zoning or City Lands.
  rr('3512021', 'MISC/VPUB', null, [0, 0, 0], [0, 0]),
  rr('3512099', 'MRES/A', '1910', [2, 7, 5600], [300000, 200000], { years: [2024] })
];
const roll = ROLL_YEARS.flatMap((year) =>
  ROLL.filter((r) => r.years.includes(year)).map((r) => [
    String(year),
    r.p,
    r.use,
    r.cls,
    r.builtIn[year] ?? r.built,
    n1(r.stories),
    n1(r.unitsIn[year] ?? r.units),
    n1(r.area),
    n1(r.land),
    n1(r.impr),
    r.status
  ])
);

// ---- land use ----
function lu(
  mapblklot: string,
  landuse: string | null,
  resunits: number,
  res: number,
  totalcomm: number,
  g: Geom
) {
  const p: Props = { mapblklot };
  if (landuse !== null) p.landuse = landuse;
  p.resunits = s(resunits);
  p.res = s(res);
  p.totalcomm = s(totalcomm);
  return feature(p, g);
}
const lot = (i: number) => polygon(lotRect(i));
const landuse = [
  lu(LOT_IDS[1], 'RESIDENT', 2, 2000, 0, lot(1)),
  lu(LOT_IDS[2], 'RESIDENT', 6, 0, 0, lot(2)),
  lu(LOT_IDS[3], 'MIXRES', 4, 3000, 500, lot(3)),
  lu(LOT_IDS[3], 'RETAIL/ENT', 0, 0, 4000, lot(3)),
  lu(LOT_IDS[4], 'MIXED', 3, 0, 0, lot(4)),
  lu(LOT_IDS[5], 'RESIDENT', 1, 0, 0, multi([rect(40, 0, 50, 18)], [rect(40, 22, 50, 30)])),
  lu(LOT_IDS[6], 'RESIDENT', 2, 0, 0, polygon(lotRect(6), hole(53, 10, 57, 20))),
  lu(LOT_IDS[7], 'OPENSPACE', 0, 0, 0, lot(7)),
  lu(LOT_IDS[8], null, 12, 0, 0, lot(8)),
  lu(LOT_IDS[10], 'RESIDENT', 3, 0, 0, lot(10)),
  lu(LOT_IDS[11], 'RESIDENT', 3, 0, 0, lot(11)),
  lu(LOT_IDS[13], 'RESIDENT', 5, 0, 0, lot(13)),
  lu(LOT_IDS[14], 'MIXRES', 40, 30000, 5000, lot(14)),
  ...[15, 16, 17].map((i) => lu(LOT_IDS[i], 'VACANT', 0, 0, 0, polygon(SHORE_LOTS[i]))),
  lu(LOT_IDS[18], 'RESIDENT', 2, 1600, 0, polygon(LOT18)),
  lu(LOT_IDS[19], 'VACANT', 0, 0, 0, polygon(LOT19)),
  ...[20, 21, 22, 23, 24, 25].map((i) => lu(LOT_IDS[i], 'VACANT', 0, 0, 0, polygon(ROAD_LOTS[i]))),
  lu('3512099', 'RESIDENT', 7, 0, 0, polygon(rect(111, 26, 119, 29))),
  lu('3512098', 'RESIDENT', 9, 0, 0, polygon(rect(1, 26, 9, 29)))
];

// ---- DataSF footprints ----
// The mini has too few sure buildings for an offset of its own, so `outlines` moves the City's by
// OUTLINES.startOffsetM, (1.15, -0.28). b01's and b02's are published 0.15 m west and 0.02 m south
// of Overture's, so that they come to stand on the LiDAR, which sits at Overture's + (1.0, -0.3).
const b13 = rect(122, 5, 128, 25);
const footprints = [
  feature(
    { mblr: 'SF' + LOT_IDS[13], sf16_bldgid: '201006.0000013', hgt_median_m: '21.3' },
    polygon(b13)
  ),
  feature(
    { mblr: 'SF' + LOT_IDS[1], sf16_bldgid: '201006.0000001', hgt_median_m: '30.5' },
    polygon(rect(1.85, 4.98, 7.85, 24.98))
  ),
  // b02 in two halves that touch, both on lot 2: one building.
  feature(
    { mblr: 'SF' + LOT_IDS[2], sf16_bldgid: '201006.0000002', hgt_median_m: '15' },
    polygon(rect(11.85, 4.98, 17.85, 14.98))
  ),
  feature(
    { mblr: 'SF' + LOT_IDS[2], sf16_bldgid: '201006.0000003', hgt_median_m: '15' },
    polygon(rect(11.85, 14.98, 17.85, 24.98))
  ),
  // Only the City has this one, on the open space of lot 7; outlines/answers.tsv adds it.
  feature(
    { mblr: 'SF' + LOT_IDS[7], sf16_bldgid: '201006.0000007', hgt_median_m: '8' },
    polygon(rect(62, 8, 68, 18))
  ),
  feature(
    { mblr: 'CN0000001', sf16_bldgid: '201006.0000099', hgt_median_m: '0' },
    polygon(rect(0, -10, 10, -2))
  )
];

// ---- neighborhoods ----
const neighborhoods = [
  feature({ nhood: 'Mission' }, polygon(rect(-60, -100, 75, 100))),
  feature({ nhood: 'Noe Valley' }, polygon(rect(75, -100, 220, 100))),
  feature({ nhood: BAYVIEW }, polygon(rect(E - 50, -100, E + 50, 100)))
];

// ---- Overture ----
function ov(
  id: string,
  height: number | null,
  numFloors: number | null,
  datasets: string[],
  g: Geom,
  underground = false
) {
  return feature(
    {
      id,
      height,
      num_floors: numFloors,
      min_height: null,
      is_underground: underground,
      datasets
    },
    g
  );
}
const overture = [
  ov('b01', 12, null, ['OpenStreetMap'], polygon(rect(2, 5, 8, 25))),
  ov('b02', 15, null, ['OpenStreetMap'], polygon(rect(12, 5, 18, 25))),
  ov('b03', null, 0, ['OpenStreetMap'], polygon(rect(22, 5, 28, 25))),
  ov('b04', null, 4, ['OpenStreetMap'], polygon(rect(32, 5, 38, 25))),
  ov('b06', 9, null, ['OpenStreetMap'], polygon(rect(51, 5, 59, 25), hole(54, 12, 56, 18))),
  ov('b10', 18, null, ['OpenStreetMap'], polygon(rect(95, 5, 105, 25))),
  ov('b13', null, null, ['OpenStreetMap'], polygon(b13)),
  ov('b14', 60, null, ['USGS Lidar'], polygon(rect(132, 5, 138, 25))),
  ov('bpier', 6, null, ['Microsoft ML Buildings'], polygon(rect(20, -40, 40, -32))),
  ov('bunder', 5, null, ['OpenStreetMap'], polygon(rect(3, 6, 5, 8)), true),
  ov('bmarin', 8, null, ['OpenStreetMap'], polygon(rect(0, 400, 10, 410))),
  ov('besri', 4, null, ['Esri Community Maps'], polygon(rect(57.5, 26, 58.7, 27.2))),
  ov('bbay', 6, null, ['OpenStreetMap'], polygon(rect(E + 2, 10, E + 8, 20))),
  // Lot 22: 36 m² on 364 m², cover about 10% (under 0.25, not under 0.05).
  ov('broad', 4, null, ['OpenStreetMap'], polygon(rect(47, 43, 53, 49)))
];

// ---- Overture building parts (theme=buildings/type=building_part) ----
// b14 is drawn as parts: a 20 m podium over its footprint, a 60 m tower with a pyramidal roof,
// a part with no height (not counted) and a part outside the footprint but inside lot 14, also when
// it has moved 0.9 m east with b14.
// b10's one part covers it as far as lot 11, which it reaches once b10 has moved 0.13 m east.
function part(id: string, buildingId: string, height: number | null, g: Geom, extra: Props = {}) {
  const props: Props = {
    id,
    building_id: buildingId,
    height,
    datasets: ['OpenStreetMap'],
    ...extra
  };
  for (const k of Object.keys(props)) if (props[k] === null) delete props[k];
  return feature(props, g);
}
const overtureParts = [
  part('p10', 'b10', 18, polygon(rect(95, 5, 99.87, 25))),
  part('p14a', 'b14', 20, polygon(rect(132, 5, 138, 25))),
  part('p14b', 'b14', 60, polygon(rect(133, 15, 137, 24)), {
    roof_shape: 'pyramidal',
    roof_height: 8,
    min_height: 20
  }),
  part('p14c', 'b14', null, polygon(rect(132, 5, 134, 7))),
  part('p14leg', 'b14', 10, polygon(rect(138.1, 26, 139.1, 27))),
  // bpier is Salesforce in small: the part draws a 20 m skillion over the whole footprint (top 15
  // at the eave side), under the LiDAR's stepped tower (median 36 m), so the part is drawn too low,
  // disputed and rejected.
  part('ppier', 'bpier', 20, polygon(rect(20, -40, 40, -32)), {
    roof_shape: 'skillion',
    roof_height: 10
  })
];

// ---- street centerlines (3psu-pn9h; sim data layers) ----
// Mission St runs along y = -8 in two segments, Fixture Ave up x = 148 and stops below lot 18,
// a paper street lies off the shoreline lots and I-80 crosses above the lots at y = 75.
const streets = (
  [
    [1000, 'MISSION ST', 3, 'STREETS', [-60, -8], [95, -8]],
    [1001, 'MISSION ST', 3, 'STREETS', [95, -8], [148, -8]],
    [2000, 'FIXTURE AVE', 5, 'STREETS', [148, -60], [148, 28]],
    [3000, 'PAPER ST', 0, 'PAPER_WATER', [E - 60, -8], [E + 60, -8]],
    [4000, 'I-80', 1, 'FREEWAYS', [0, 75], [140, 75]]
  ] as const
).map(([cnn, streetname, classcode, layer, a, b]) =>
  feature(
    { cnn: s(cnn), streetname, classcode: s(classcode), layer, active: true },
    multiLine([[...a], [...b]])
  )
);

// ---- city lands (gtnh-hgvs; sim data layers) ----
// Lots 23 and 24 are outlined by the last two; the median strip and the undedicated
// street are City Lands only.
const cityLands = (
  [
    [
      'L0001',
      'MEDIAN STRIP AT MISSION ST',
      'DPW',
      'Public Works',
      'Street Right of Way',
      rect(0, -3, 10, 3)
    ],
    [
      'L0002',
      'UNDEDICATED STREET',
      'DPW',
      'Public Works',
      'Street Right of Way',
      rect(-58, -100, -50, -90)
    ],
    [
      'L0003',
      'SLOPE PROTECTION AT FIXTURE AVE',
      'DPW',
      'Public Works',
      'Street Right of Way',
      rect(-59, 60, -47, 80)
    ],
    [
      'L0004',
      'FIXTURE CORPORATION YARD',
      'DPW',
      'Public Works',
      'Corporation Yard',
      rect(-58, 84, -40, 100)
    ]
  ] as const
).map(([land_id, land_name, dept_id, department_name, category, ring]) =>
  feature({ land_id, land_name, dept_id, department_name, category }, polygon(ring as Ring))
);

// ---- historic resource status (3tsw-4idn CSV; sim data layers) ----
// Every lot but 18 has a row (lot 19's is C): lot 2 by its condo blklots (one A among two C), lot 13 A*, and the
// retired 3512099 too.
const HISTORIC_HEADER = ['apn', 'ceqacode', 'ceqacodea10a11'];
const HISTORIC_CODE: Record<string, [string, string]> = {
  '3512001': ['A', 'A'],
  '3512101': ['C', 'C'],
  '3512102': ['A', 'A'],
  '3512103': ['C', 'C'],
  '8711023C': ['B', 'B'],
  '0026T001A': ['C', 'C'],
  '3512013': ['A', 'A*'],
  '3512099': ['A', 'A']
};
const historicApns = [
  LOT_IDS[1],
  '3512101',
  '3512102',
  '3512103',
  ...Array.from({ length: 15 }, (_, k) => LOT_IDS[k + 3]),
  LOT_IDS[19],
  '3512099'
];
const historic = historicApns.map((apn) => [apn, ...(HISTORIC_CODE[apn] ?? ['C', 'C'])]);

// ---- SB 79 exemption tables (Board File 260132; path 2, vendored transcription) ----
// Stand-ins for the two Excel-printed PDFs (text, not PDFs): the fixture's transcription
// (`enrichment/sb79-exemptions.csv`) names their sha256, as the live one names the originals'.
const EXEMPT_STANDINS: Record<'permanent' | 'temporary', string> = {
  permanent:
    'Mini fixture stand-in for the Board File 260132 Table of Permanent Exclusions (not a PDF)\n' +
    'Block  Lot  Use District  Industrial Employment Hub\n' +
    '3512   012  P             Fixture Hub\n' +
    '3512   999  P             Fixture Hub\n',
  temporary:
    'Mini fixture stand-in for the Board File 260132 Table of Temporary Exemptions (not a PDF)\n' +
    'Block  Lot\n' +
    '3512   015\n'
};
const EXEMPT_ROWS: [string, 'permanent' | 'temporary'][] = [
  [LOT_IDS[12], 'permanent'],
  // No parcel: an unmatched row (a pseudo-lot, as VACST and ROWA are live), sd.exempt.unmatched.
  ['3512999', 'permanent'],
  [LOT_IDS[15], 'temporary']
];

// ---- GTFS (transit spec §4.4) ----
// Local metres from O like the lots. Expected: 8 kept stops (m1 m2 m3 m4 m5 FX-1 70011 70012);
// mx, FAR and far_ct lie > 1 km outside the neighborhoods and are clipped. Muni's 2026-10-13 is
// removed by calendar_dates, so Muni counts 2026-10-20 while BART and Caltrain count 2026-10-13.
// m4 ("Metro Fixture Station") and FX-1 (station "Fixture Station") share a place.
interface FxStop {
  id: string;
  name: string;
  at: [number, number];
  station?: boolean;
  parent?: string;
}
const CAL =
  'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
  'WKDY,1,1,1,1,1,0,0,20260901,20261231\n';
function gtfs(f: { routes: string; stops: FxStop[]; trips: TripSpec[]; dates?: string }) {
  const stops = ['stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station'];
  for (const s of f.stops) {
    const [lng, lat] = ll(s.at);
    stops.push(`${s.id},"${s.name}",${lat},${lng},${s.station ? 1 : 0},${s.parent ?? ''}`);
  }
  return {
    'calendar.txt': CAL,
    'calendar_dates.txt': f.dates ?? 'service_id,date,exception_type\n',
    'routes.txt': f.routes,
    'stops.txt': stops.join('\n') + '\n',
    ...tripTables(f.trips, 'WKDY')
  };
}
const GTFS: Record<string, Record<string, string>> = {
  'gtfs-muni': gtfs({
    routes:
      'route_id,route_short_name,route_long_name,route_type\n22,22,FILLMORE,3\n14,14,MISSION,3\nN,N,JUDAH,0\n',
    stops: [
      { id: 'm1', name: 'Mission St & 20th St', at: [0, -50] },
      { id: 'm2', name: 'Mission St & 22nd St', at: [0, -250] },
      { id: 'm3', name: 'Valencia St & 20th St', at: [170, -50] },
      { id: 'm4', name: 'Metro Fixture Station/Downtown', at: [100, 100] },
      { id: 'm5', name: 'Church St & 24th St', at: [300, 300] },
      { id: 'mx', name: 'Far Away St & Nowhere Ave', at: [3000, 0] }
    ],
    trips: [
      { route: '22', dir: 0, stops: ['m1', 'm2'], starts: [...every(7, 0, 10, 12), 12 * 3600] },
      { route: '22', dir: 1, stops: ['m2', 'm1'], starts: [...every(7, 0, 10, 12), 12 * 3600] },
      { route: '14', dir: 0, stops: ['m3', 'm1', 'mx'], starts: every(7, 0, 15, 8) },
      { route: 'N', dir: 0, stops: ['m4', 'm5'], starts: every(7, 0, 12, 10) }
    ],
    dates: 'service_id,date,exception_type\nWKDY,20261013,2\n'
  }),
  'gtfs-bart': gtfs({
    routes:
      'route_id,route_short_name,route_long_name,route_type\n7,Red-S,Richmond to SFO,1\nBB-A,BridgeA,Bus Bridge,3\n',
    stops: [
      { id: 'FXST', name: 'Fixture Station', at: [120, 110], station: true },
      { id: 'FX-1', name: 'Fixture Station', at: [120, 110], parent: 'FXST' },
      { id: 'FAR', name: 'Far Station', at: [6000, 0] }
    ],
    trips: [{ route: '7', dir: 0, stops: ['FX-1', 'FAR'], starts: every(7, 0, 15, 8) }]
  }),
  'gtfs-caltrain': gtfs({
    routes: 'route_id,route_short_name,route_long_name,route_type\n77119,Local Weekday,,2\n',
    stops: [
      { id: 'fixture_ct', name: 'Fixture Caltrain Station', at: [-40, -80], station: true },
      { id: '70011', name: 'Fixture Caltrain Northbound', at: [-40, -78], parent: 'fixture_ct' },
      { id: '70012', name: 'Fixture Caltrain Southbound', at: [-40, -82], parent: 'fixture_ct' },
      { id: 'far_ct', name: 'Far Caltrain', at: [0, -8000] },
      { id: 'far_ct_n', name: 'Far North Caltrain', at: [0, 8000] }
    ],
    // 40 trains each way (80/day at the station: SB 79 tier 1), 5 in the peak window -> 2.5 tph.
    trips: [
      { route: '77119', dir: 0, stops: ['70012', 'far_ct'], starts: every(5, 0, 25, 40) },
      {
        route: '77119',
        dir: 1,
        stops: ['far_ct', '70011', 'far_ct_n'],
        starts: every(5, 0, 25, 40)
      }
    ]
  })
};

// ---- write ----
const here = path.dirname(fileURLToPath(import.meta.url));
const rawDir = path.join(here, 'raw');
fs.mkdirSync(rawDir, { recursive: true });
for (const [id, files] of Object.entries(GTFS)) {
  fs.mkdirSync(path.join(rawDir, id), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(rawDir, id, name), body);
  }
}

const SOURCES = [
  {
    id: 'datasf-parcels',
    features: parcels,
    license: 'PDDL-1.0',
    homepage: 'https://data.sf.gov/d/acdm-wktn',
    label: 'DataSF Parcels (Active and Retired)'
  },
  {
    id: 'datasf-landuse-2023',
    features: landuse,
    license: 'public-domain',
    homepage: 'https://data.sf.gov/d/fdfd-xptc',
    label: 'DataSF Land Use 2023'
  },
  {
    id: 'datasf-footprints',
    features: footprints,
    license: 'PDDL-1.0',
    homepage: 'https://data.sf.gov/d/ynuv-fyni',
    label: 'DataSF Building Footprints'
  },
  {
    id: 'datasf-neighborhoods',
    features: neighborhoods,
    license: 'PDDL-1.0',
    homepage: 'https://data.sf.gov/d/j2bu-swwd',
    label: 'DataSF Analysis Neighborhoods'
  },
  {
    id: 'overture-buildings',
    features: overture,
    license: 'ODbL-1.0',
    homepage: 'https://overturemaps.org',
    label: 'Overture Maps Buildings'
  },
  {
    id: 'overture-building-parts',
    features: overtureParts,
    license: 'ODbL-1.0',
    homepage: 'https://overturemaps.org',
    label: 'Overture Maps Building Parts'
  },
  {
    id: 'datasf-height-bulk',
    features: heightBulk,
    license: 'public-domain',
    homepage: 'https://data.sf.gov/d/h9wh-cg3m',
    label: 'DataSF Zoning Map – Height and Bulk Districts'
  },
  {
    id: 'datasf-streets',
    features: streets,
    license: DATASF['datasf-streets'].license,
    homepage: DATASF['datasf-streets'].homepage,
    label: DATASF['datasf-streets'].label
  },
  {
    id: 'datasf-city-lands',
    features: cityLands,
    license: DATASF['datasf-city-lands'].license,
    homepage: DATASF['datasf-city-lands'].homepage,
    label: DATASF['datasf-city-lands'].label
  }
];
const CSV_SOURCES = [
  {
    id: 'datasf-parcel-attrs',
    header: ATTR_HEADER,
    rows: parcelAttrs,
    license: 'PDDL-1.0',
    homepage: 'https://data.sf.gov/d/acdm-wktn',
    label: 'DataSF Parcels (attributes, active and retired)'
  },
  {
    id: 'datasf-assessor-roll',
    header: ROLL_HEADER,
    rows: roll,
    license: 'PDDL-1.0',
    homepage: 'https://data.sf.gov/d/wv5m-vpq2',
    label: 'DataSF Assessor Historical Secured Property Tax Rolls'
  },
  {
    id: 'datasf-addresses',
    header: ADDRESS_HEADER,
    rows: addresses,
    license: DATASF['datasf-addresses'].license,
    homepage: DATASF['datasf-addresses'].homepage,
    label: DATASF['datasf-addresses'].label
  },
  {
    id: 'datasf-historic-status',
    header: HISTORIC_HEADER,
    rows: historic,
    license: DATASF['datasf-historic-status'].license,
    homepage: DATASF['datasf-historic-status'].homepage,
    label: DATASF['datasf-historic-status'].label
  }
];

// Project-records spec §4.9 Fixture: the seven project sources as SODA JSON row arrays.
const JSON_SOURCES = [
  ...PROJECT_SOURCE_IDS.map((id) => ({
    id,
    rows: PROJECT_RAW[id],
    license: DATASF[id].license,
    homepage: DATASF[id].homepage,
    label: DATASF[id].label
  })),
  // Finance data and D1's records: the MOHCD affordable pipeline page (not a project source),
  // MOHCD_RAW then the four D1 rows (affordable-raw.ts).
  {
    id: 'datasf-mohcd-pipeline',
    rows: [...MOHCD_RAW, ...AFFORDABLE_ROWS],
    license: DATASF['datasf-mohcd-pipeline'].license,
    homepage: DATASF['datasf-mohcd-pipeline'].homepage,
    label: DATASF['datasf-mohcd-pipeline'].label
  },
  // D1's records: the MOHCD affordable portfolio page.
  {
    id: 'datasf-mohcd-portfolio',
    rows: PORTFOLIO_RAW,
    license: DATASF['datasf-mohcd-portfolio'].license,
    homepage: DATASF['datasf-mohcd-portfolio'].homepage,
    label: DATASF['datasf-mohcd-portfolio'].label
  }
];

const pages = [
  ...SOURCES.map((src) => ({
    ...src,
    name: `${src.id}.page-000.geojson`,
    body: JSON.stringify({ type: 'FeatureCollection', features: src.features }) + '\n',
    rowCount: src.features.length
  })),
  ...CSV_SOURCES.map((src) => ({
    ...src,
    name: `${src.id}.page-000.csv`,
    body: sodaCsv(src.header, src.rows),
    rowCount: src.rows.length
  })),
  ...JSON_SOURCES.map((src) => ({
    ...src,
    name: `${src.id}.page-000.json`,
    body: JSON.stringify(src.rows) + '\n',
    rowCount: src.rows.length
  }))
];

const entries: LockEntry[] = [];
for (const src of pages) {
  const name = src.name;
  const file = path.join(rawDir, name);
  fs.writeFileSync(file, src.body);
  const sha256 = await sha256File(file);
  entries.push({
    id: src.id,
    files: [
      {
        url: `https://fixture.invalid/${name}`,
        sha256,
        bytes: fs.statSync(file).size,
        archiveKey: archiveKeyFor(sha256, name),
        name
      }
    ],
    retrievedAt: '2026-10-10T00:00:00.000Z',
    upstreamVersion: 'fixture',
    rowCount: src.rowCount,
    license: src.license,
    label: src.label,
    homepage: src.homepage
  });
}

// The mini city's Census population (car-ownership plan Task 7; census-raw.ts): invented test data
// in the census fetchers' layouts, so the build runs the car step.
for (const page of await censusPages()) {
  const spec = CENSUS_SOURCES[page.id];
  const file = path.join(rawDir, page.name);
  fs.writeFileSync(file, page.body);
  const sha256 = await sha256File(file);
  entries.push({
    id: page.id,
    files: [
      {
        url: `https://fixture.invalid/${page.name}`,
        sha256,
        bytes: page.body.length,
        archiveKey: archiveKeyFor(sha256, page.name),
        name: page.name
      }
    ],
    retrievedAt: '2026-10-10T00:00:00.000Z',
    upstreamVersion: 'fixture',
    rowCount: page.rowCount,
    license: spec.license,
    label: spec.label,
    homepage: spec.homepage
  });
}

// The mini city's cost index (dgs-ccci; ccci-raw.ts): invented values in the fetcher's CSV layout.
{
  const name = `${DGS_CCCI_ID}.csv`;
  const file = path.join(rawDir, name);
  fs.writeFileSync(file, CCCI_CSV);
  const sha256 = await sha256File(file);
  entries.push({
    id: DGS_CCCI_ID,
    files: [
      {
        url: `https://fixture.invalid/${name}`,
        sha256,
        bytes: Buffer.byteLength(CCCI_CSV),
        archiveKey: archiveKeyFor(sha256, name),
        name
      }
    ],
    retrievedAt: '2026-10-10T00:00:00.000Z',
    upstreamVersion: 'fixture',
    rowCount: CCCI_CSV.trim().split('\n').length - 1,
    license: DGS_CCCI_LICENSE,
    label: DGS_CCCI_LABEL,
    homepage: DGS_CCCI_URL
  });
}

// Non-vector sources: the committed basemap extract and glyph PBFs (downloaded once, see README).
async function binaryEntry(
  id: string,
  names: string[],
  meta: Pick<LockEntry, 'license' | 'homepage' | 'label' | 'upstreamVersion'>,
  url: (name: string) => string
): Promise<LockEntry> {
  const files = [];
  for (const name of names) {
    const file = path.join(rawDir, name);
    const sha256 = await sha256File(file);
    files.push({
      url: url(name),
      sha256,
      bytes: fs.statSync(file).size,
      archiveKey: archiveKeyFor(sha256, name),
      name
    });
  }
  return { id, files, retrievedAt: '2026-10-10T00:00:00.000Z', rowCount: files.length, ...meta };
}
entries.push(
  await binaryEntry(
    'protomaps-basemap',
    ['protomaps-basemap.pmtiles'],
    {
      upstreamVersion: BASEMAP_BUILD,
      license: 'ODbL-1.0',
      homepage: 'https://protomaps.com',
      label: 'Protomaps basemap (OpenStreetMap)'
    },
    () => `https://build.protomaps.com/${BASEMAP_BUILD}.pmtiles`
  )
);
const fontFiles = [
  'protomaps-fonts/OFL.txt',
  ...Object.keys(FONT_STACKS).map((s) => `protomaps-fonts/${s}/0-255.pbf`)
];
entries.push(
  await binaryEntry(
    'protomaps-fonts',
    fontFiles,
    {
      upstreamVersion: FONTS_COMMIT,
      license: 'OFL-1.1',
      homepage: 'https://github.com/protomaps/basemaps-assets',
      label: 'Noto Sans glyphs'
    },
    (name) =>
      `https://raw.githubusercontent.com/protomaps/basemaps-assets/${FONTS_COMMIT}/${name.replace('protomaps-fonts/', 'fonts/').replaceAll(' ', '%20')}`
  )
);
for (const spec of Object.values(GTFS_FEEDS)) {
  entries.push(
    await binaryEntry(
      spec.lockId,
      Object.keys(GTFS[spec.lockId])
        .sort()
        .map((n) => `${spec.lockId}/${n}`),
      {
        upstreamVersion: 'fixture',
        license: spec.license,
        homepage: spec.homepage,
        label: spec.label
      },
      (name) => `https://fixture.invalid/${name}`
    )
  );
}
// SB 79 exemption tables: the stand-in originals are the lock's files; the transcription names
// their sha256 in its header (pipeline/enrichment/sb79-exemptions.csv layout).
const exemptNames = (['permanent', 'temporary'] as const).map((t) => {
  const name = `${SFBOS_EXEMPTIONS_ID}.${t}.txt`;
  fs.writeFileSync(path.join(rawDir, name), EXEMPT_STANDINS[t]);
  return name;
});
const exemptEntry = await binaryEntry(
  SFBOS_EXEMPTIONS_ID,
  exemptNames,
  {
    upstreamVersion: 'fixture',
    license: EXEMPTION_LICENSE,
    homepage: EXEMPTION_HOMEPAGE,
    label: SFBOS_EXEMPTIONS_LABEL
  },
  (name) => `https://fixture.invalid/${name}`
);
entries.push(exemptEntry);
fs.writeFileSync(
  path.join(here, 'enrichment', 'sb79-exemptions.csv'),
  [
    '# Mini fixture transcription of the SB 79 exemption tables (generated by make-fixture.ts).',
    '# Same layout as pipeline/enrichment/sb79-exemptions.csv; the originals are text stand-ins.',
    ...exemptEntry.files.map(
      (f, k) => `# original ${['permanent', 'temporary'][k]} sha256=${f.sha256} ${f.url}`
    ),
    'apn,table',
    ...EXEMPT_ROWS.map(([apn, t]) => `${apn},${t}`)
  ].join('\n') + '\n'
);
// Synthetic LiDAR: sfhl/1 tiles over x[-70, 300] y[-110, 120] around O (one 500 m tile, 101_50),
// locked in lidar.lock.json (never in sources.lock.json). The tile holding the shoreline lots is
// not in that window (E is about 866 m east), so bbay has no LiDAR and takes the no_lidar fallback.
// The scene is drawn in absolute EPSG:7131 metres and the LiDAR sits at footprint + (1.0, -0.3).
{
  const A = (x: number, y: number): [number, number] => [OX + x, OY + y];
  const R = (x0: number, y0: number, x1: number, y1: number): Ring =>
    rect(x0, y0, x1, y1).map(([x, y]) => A(x, y));
  const scene: SynthScene = {
    ground: (ax, ay) => miniGround(ax - OX, ay - OY),
    shift: [1.0, -0.3],
    boxes: [
      { ring: R(2, 5, 8, 25), top: 12 },
      // Mission-St face (y = 5): a 1.2 m band standing 1.5 m higher.
      { ring: R(12, 5, 18, 25), top: (_x, y) => (y - OY < 6.2 ? 16.5 : 15) },
      // b03 (newer than the flight) has hag 0: no box. b04: 4 floors, 12 m.
      { ring: R(32, 5, 38, 25), top: 12 },
      // b06 courtyard 9 m: four rectangles around the hole x[54,56] y[12,18].
      { ring: R(51, 5, 54, 25), top: 9 },
      { ring: R(56, 5, 59, 25), top: 9 },
      { ring: R(54, 5, 56, 12), top: 9 },
      { ring: R(54, 18, 56, 25), top: 9 },
      // The building only the City has, on lot 7.
      { ring: R(62, 8, 68, 18), top: 8 },
      // b10 18 m with a 4 x 9 m region (36 m2) at 26 m inside the uncovered half. It is mapped
      // right from west to east (its boxes are 0.95 m further west than the others'), so that it
      // stays half on lot 10 and half on lot 11.
      { ring: R(94.05, 5, 104.05, 25), top: 18 },
      { ring: R(99.55, 10, 103.55, 19), top: 26 },
      // b13 gable: eave 6, ridge 10, ridge along y.
      { ring: R(122, 5, 128, 25), top: (x) => 6 + 4 * (1 - Math.abs(x - OX - 125) / 3) },
      // b14 as its parts: 20 m podium, 52 m tower body under an 8 m pyramidal roof.
      { ring: R(132, 5, 138, 25), top: 20 },
      {
        ring: R(133, 15, 137, 24),
        top: (x, y) => {
          const u = Math.max(Math.abs(x - OX - 135) / 2, Math.abs(y - OY - 19.5) / 4.5);
          return 52 + 8 * (1 - u);
        }
      },
      { ring: R(47, 43, 53, 49), top: 4 },
      // bpier, Salesforce in small: a 12 m base and four terraces 24, 36, 48 and 60 m high, each
      // set back 2 m per side (in x) from the one below, over the whole depth of the footprint.
      { ring: R(20, -40, 40, -32), top: 12 },
      { ring: R(22, -40, 38, -32), top: 24 },
      { ring: R(24, -40, 36, -32), top: 36 },
      { ring: R(26, -40, 34, -32), top: 48 },
      { ring: R(28, -40, 32, -32), top: 60 }
    ],
    // A 3 m tree beside b04 whose crown overhangs its roof by 2 m at +5 m (17 m above ground).
    veg: [{ ring: R(36, 12, 40, 16), top: 17 }]
  };
  const BOX = { x0: OX - 70, y0: OY - 110, x1: OX + 300, y1: OY + 120 };
  const names: string[] = [];
  for (const [tx, ty] of tilesForBbox(BOX)) {
    const name = lidarTileName(tx, ty);
    fs.mkdirSync(path.dirname(path.join(rawDir, name)), { recursive: true });
    fs.writeFileSync(path.join(rawDir, name), encodeLidarTile(synthTile(tx, ty, scene)));
    names.push(name);
  }
  const lidarEntry = await binaryEntry(
    LIDAR_ID,
    names,
    {
      upstreamVersion: lidarUpstreamVersion(),
      license: 'public-domain',
      homepage: 'https://www.usgs.gov/3d-elevation-program',
      label: 'USGS 3DEP LiDAR, San Francisco 2023'
    },
    (name) => `https://fixture.invalid/${name}`
  );
  writeLock(path.join(here, 'lidar.lock.json'), { sources: [lidarEntry] });
  console.log(`${LIDAR_ID}: ${names.length}`);
}
// The same ground as a grid: `ground --fixture` locks it.
fs.writeFileSync(
  path.join(here, 'ground.bin'),
  deflateRawSync(encodeGround(miniGroundGrid()), { level: 9 })
);
// The overpass's lines: `decks --fixture` locks them.
const decksFile = path.join(here, 'decks.json');
fs.writeFileSync(
  decksFile,
  await prettier.format(JSON.stringify(miniDeckLines()), {
    ...(await prettier.resolveConfig(decksFile)),
    parser: 'json'
  })
);
const lock: Lock = { sources: entries };
const lockFile = path.join(here, 'sources.lock.json');
const derived = [
  'bridge-decks',
  'building-boxes',
  'building-fronts',
  'building-outlines',
  'building-roof-fits',
  'building-solids',
  'ground-surface'
];
const dropped = fs.existsSync(lockFile)
  ? readLock(lockFile).sources.filter((e) => derived.includes(e.id))
  : [];
if (dropped.length > 0) {
  console.log(
    `dropped ${dropped.map((e) => e.id).join(', ')}: run npm run pipeline -- outlines --fixture, ` +
      'boxes --fixture, roofs --fixture, npx tsx pipeline/test/fixtures/mini/make-towers.ts, ' +
      'decks --fixture, ground --fixture, fronts --fixture, solids --fixture, ' +
      'then fixture --update-golden'
  );
}
writeLock(lockFile, lock);
console.log(entries.map((e) => `${e.id}: ${e.rowCount}`).join('\n'));
