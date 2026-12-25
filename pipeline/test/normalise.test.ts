import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDuck, type Duck } from '../lib/duck';
import { readLock } from '../lib/lock';
import { EXEMPTION_TABLES } from '../sb79-config';
import {
  ATTRS_CAST_BITS,
  CSV_IDS,
  ROLL_CAST_BITS,
  SOURCE_IDS,
  loadNormalised,
  normalise,
  normaliseAll
} from '../sources/normalise';
import { loadAddresses, normaliseAddresses } from '../sources/normalise-addresses';
import { loadSimulationSources, normaliseSimulationSources } from '../sources/normalise-simulation';
import {
  SB79_EXEMPTIONS_CSV,
  normaliseSfbosExemptions,
  readExemptionHeader
} from '../sources/sfbos';
import { DATASF } from '../sources/datasf';
import { MINI, miniDuck } from './helpers';

const tmp = () => mkdtempSync(join(tmpdir(), 'sfh-norm-'));

describe('normalise mini fixture', () => {
  it('loads every src_ table with the expected row counts and types', async () => {
    const db = await miniDuck();
    const counts = Object.fromEntries(
      (
        await db.all<{ t: string; n: number }>(
          `SELECT 'p' t, count(*) n FROM src_parcels UNION ALL SELECT 'l', count(*) FROM src_landuse
         UNION ALL SELECT 'f', count(*) FROM src_footprints UNION ALL SELECT 'n', count(*) FROM src_neighborhoods
         UNION ALL SELECT 'o', count(*) FROM src_overture
         UNION ALL SELECT 'h', count(*) FROM src_height_bulk
         UNION ALL SELECT 'a', count(*) FROM src_parcel_attrs
         UNION ALL SELECT 'r', count(*) FROM src_roll`
        )
      ).map((r) => [r.t, r.n])
    );
    // parcels: 25 lots, lot 2 has 3 rows → 27, + 3 retired + 1 null-id = 31 (attrs likewise);
    // land use: 26 (lots 19-25's VACANT rows included); height: 8 districts; overture: 14 (lot
    // 22's broad); roll: 19 rows in 2025 + 20 in 2024 (lot 13 and 3512099 only in 2024, lot 3 not
    // in 2024; lots 19 and 21 in both) + 2 in 2023 (lots 3 and 4)
    expect(counts).toEqual({ p: 31, l: 26, f: 3, n: 3, o: 14, h: 8, a: 31, r: 41 });
    const [ids] = await db.all<{ ok: boolean }>(
      `SELECT bool_and(mapblklot IS NULL OR typeof(mapblklot) = 'VARCHAR') ok FROM src_parcels`
    );
    expect(ids.ok).toBe(true);
    const odd = await db.all<{ mapblklot: string }>(
      `SELECT mapblklot FROM src_parcels WHERE mapblklot IN ('0026T001A','8711023C') ORDER BY 1`
    );
    expect(odd.map((r) => r.mapblklot)).toEqual(['0026T001A', '8711023C']);
  });

  it('the three new tables have the documented column types', async () => {
    const db = await miniDuck();
    const types = async (t: string) =>
      (await db.all<{ column_name: string; column_type: string }>(`DESCRIBE ${t}`)).map(
        (r) => `${r.column_name} ${r.column_type}`
      );
    // ST_Read types geometry with its CRS (`GEOMETRY('EPSG:4326')`), like every other src_ table.
    const geom = (await types('src_neighborhoods')).find((c) => c.startsWith('geom '));
    expect(geom).toMatch(/^geom GEOMETRY/);
    expect(await types('src_height_bulk')).toEqual(['height VARCHAR', 'gen_hght VARCHAR', geom]);
    expect(await types('src_parcel_attrs')).toEqual([
      'mapblklot VARCHAR',
      'blklot VARCHAR',
      'active BOOLEAN',
      'zoning_code VARCHAR',
      'date_rec_add DATE',
      'date_rec_drop DATE',
      'centroid_latitude DOUBLE',
      'centroid_longitude DOUBLE',
      'cast_flags UTINYINT'
    ]);
    expect(await types('src_roll')).toEqual([
      'closed_roll_year INTEGER',
      'parcel_number VARCHAR',
      'use_code VARCHAR',
      'property_class_code VARCHAR',
      'year_property_built INTEGER',
      'number_of_stories INTEGER',
      'number_of_units INTEGER',
      'property_area DOUBLE',
      'assessed_land_value DOUBLE',
      'assessed_improvement_value DOUBLE',
      'status_code VARCHAR',
      'cast_flags UTINYINT'
    ]);
    const [h] = await db.all<{ height: string; gen_hght: string }>(
      `SELECT height, gen_hght FROM src_height_bulk WHERE gen_hght = '520'`
    );
    expect(h.height).toBe('120/400-R-2  //  140/520-R-2');
    const retired = await db.all<{ mapblklot: string; active: boolean; drop: string }>(
      `SELECT mapblklot, active, strftime(date_rec_drop, '%Y-%m-%d') AS drop
       FROM src_parcel_attrs WHERE NOT active ORDER BY 1`
    );
    expect(retired).toEqual([
      { mapblklot: '3512096', active: false, drop: '2024-06-30' },
      { mapblklot: '3512098', active: false, drop: '2019-03-01' },
      { mapblklot: '3512099', active: false, drop: '2024-06-30' }
    ]);
    const [condo] = await db.all<{ n: number; z: string }>(
      `SELECT count(*) n, min(zoning_code) z FROM src_parcel_attrs WHERE mapblklot = '3512002'`
    );
    expect(condo).toEqual({ n: 3, z: 'RH-2' });
  });

  it('streets: five centrelines, cnn as string, geometry in EPSG:7131', async () => {
    const db = await miniDuck();
    const rows = await db.all<Record<string, unknown>>(
      `SELECT cnn, streetname, classcode, layer FROM src_streets ORDER BY cnn`
    );
    expect(rows).toHaveLength(5);
    expect(rows.map((r) => r.cnn)).toEqual(['1000', '1001', '2000', '3000', '4000']);
    expect(rows[0]).toEqual({
      cnn: '1000',
      streetname: 'MISSION ST',
      classcode: '3',
      layer: 'STREETS'
    });
    const cols = await db.all<{ column_name: string; column_type: string }>(`DESCRIBE src_streets`);
    expect(cols.map((c) => `${c.column_name} ${c.column_type}`.replace(/\(.*/, ''))).toEqual([
      'cnn VARCHAR',
      'streetname VARCHAR',
      'classcode VARCHAR',
      'layer VARCHAR',
      'f_st VARCHAR',
      't_st VARCHAR',
      'geom GEOMETRY'
    ]);
    const [g] = await db.all<{ t: string; x: number }>(
      `SELECT ST_GeometryType(geom)::VARCHAR t, ST_XMin(geom) x FROM src_streets WHERE cnn = '2000'`
    );
    expect(g.t).toBe('MULTILINESTRING');
    // Local metres (the mini grid), not degrees.
    expect(Math.abs(g.x)).toBeGreaterThan(1000);
  });

  it('src_streets carries f_st and t_st, NULL when the raw file lacks them', async () => {
    const db = await miniDuck();
    const columns = (await db.all<{ column_name: string }>(`DESCRIBE src_streets`)).map(
      (c) => c.column_name
    );
    expect(columns).toEqual(expect.arrayContaining(['f_st', 't_st']));
    const [n] = await db.all<{ n: number }>(
      `SELECT count(*) n FROM src_streets WHERE f_st IS NOT NULL OR t_st IS NOT NULL`
    );
    expect(n.n).toBe(0);
  });

  it('src_streets keeps f_st and t_st from a raw file that has them', async () => {
    const dir = tmp();
    const raw = join(dir, 'streets.geojson');
    writeFileSync(
      raw,
      JSON.stringify({
        type: 'FeatureCollection',
        features: [
          {
            type: 'Feature',
            properties: {
              cnn: '7710106',
              streetname: 'JUNIPERO SERRA BLVD',
              classcode: '2',
              layer: 'STREETS',
              f_st: 'BROTHERHOOD WAY',
              t_st: ' COUNTY LINE '
            },
            geometry: {
              type: 'MultiLineString',
              coordinates: [
                [
                  [-122.47, 37.71],
                  [-122.47, 37.709]
                ]
              ]
            }
          }
        ]
      })
    );
    const db = await openDuck();
    const out = join(dir, 'streets.parquet');
    expect(await normalise(db, 'datasf-streets', [raw], out)).toBe(1);
    const [r] = await db.all<{ f_st: string; t_st: string }>(
      `SELECT f_st, t_st FROM read_parquet('${out}')`
    );
    expect(r).toEqual({ f_st: 'BROTHERHOOD WAY', t_st: 'COUNTY LINE' });
  });

  it('a lock without datasf-streets gives an empty src_streets', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    lock.sources = lock.sources.filter((s) => s.id !== 'datasf-streets');
    const dir = tmp();
    const db = await openDuck();
    const counts = await normaliseAll(db, lock, join(MINI, 'raw'), dir, {
      byName: true,
      ids: SOURCE_IDS
    });
    await loadNormalised(db, dir, SOURCE_IDS);
    expect(counts['datasf-streets']).toBe(0);
    const [n] = await db.all<{ n: number }>(`SELECT count(*) n FROM src_streets`);
    expect(n.n).toBe(0);
    const cols = (await db.all<{ column_name: string }>(`DESCRIBE src_streets`)).map(
      (c) => c.column_name
    );
    expect(cols).toEqual(['cnn', 'streetname', 'classcode', 'layer', 'f_st', 't_st', 'geom']);
  });

  it('addresses: two units of one base address give one row, without the unit', async () => {
    const dir = tmp();
    const raw = join(dir, 'addresses.csv');
    writeFileSync(
      raw,
      [
        '"eas_baseid","parcel_number","address_number","address_number_suffix","street_full_street_name","cnn","longitude","latitude"',
        '"314258",,"1234",,"47TH AVE","2043000","-122.5","37.76"',
        '"314258","1801b","1234",,"47TH AVE","2043000","-122.5","37.76"',
        '"314258","1801a","1234",,"47TH AVE","2043000","-122.5","37.76"',
        '"400001",,"896","½","STEINER ST","11939000","-122.43","37.77"'
      ].join('\n') + '\n'
    );
    const db = await openDuck();
    const out = join(dir, 'addresses.parquet');
    expect(await normaliseAddresses(db, [raw], out)).toBe(2);
    expect(
      await db.all(`SELECT * REPLACE (cnn::VARCHAR AS cnn) FROM read_parquet('${out}')`)
    ).toEqual([
      {
        eas_baseid: '314258',
        parcel_number: '1801A',
        address: '1234 47TH AVE',
        cnn: '2043000',
        lng: -122.5,
        lat: 37.76
      },
      {
        eas_baseid: '400001',
        parcel_number: null,
        address: '896 ½ STEINER ST',
        cnn: '11939000',
        lng: -122.43,
        lat: 37.77
      }
    ]);
  });

  it('a lock without datasf-addresses gives an empty src_addresses with the same columns', async () => {
    const columns = async (db: Awaited<ReturnType<typeof openDuck>>) =>
      (await db.all<{ column_name: string; column_type: string }>('DESCRIBE src_addresses')).map(
        (c) => `${c.column_name} ${c.column_type}`
      );
    const lock = readLock(join(MINI, 'sources.lock.json'));
    lock.sources = lock.sources.filter((s) => s.id !== 'datasf-addresses');
    const dir = tmp();
    const db = await openDuck();
    expect(await loadAddresses(db, lock, join(MINI, 'raw'), dir, true)).toBe(0);
    expect(await db.all('SELECT * FROM src_addresses')).toEqual([]);
    expect(await columns(db)).toEqual([
      'eas_baseid VARCHAR',
      'parcel_number VARCHAR',
      'address VARCHAR',
      'cnn BIGINT',
      'lng DOUBLE',
      'lat DOUBLE'
    ]);
    expect(await columns(await miniDuck())).toEqual(await columns(db));
  });

  it('the mini has one address on Mission St for each of lots 1 to 14 with a building', async () => {
    const db = await miniDuck();
    expect(
      await db.all('SELECT parcel_number AS lot, address FROM src_addresses ORDER BY eas_baseid')
    ).toEqual([
      { lot: '3512001', address: '1 MISSION ST' },
      { lot: '3512101', address: '3 MISSION ST' },
      { lot: '8711023C', address: '5 MISSION ST' },
      { lot: null, address: '7 MISSION ST' },
      { lot: '3512006', address: '11 MISSION ST' },
      { lot: '3512010', address: '19 MISSION ST' },
      { lot: '3512011', address: '21 MISSION ST' },
      { lot: '3512013', address: '25 MISSION ST' },
      { lot: '3512014', address: '27 MISSION ST' }
    ]);
  });

  it('loads only the sources asked for', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const dir = tmp();
    const db = await openDuck();
    try {
      const ids = ['datasf-neighborhoods', 'datasf-city-lands'] as const;
      const counts = await normaliseAll(db, lock, join(MINI, 'raw'), dir, { byName: true, ids });
      expect(counts).toEqual({ 'datasf-neighborhoods': 3, 'datasf-city-lands': 4 });
      expect(readdirSync(dir).sort()).toEqual([
        'datasf-city-lands.parquet',
        'datasf-neighborhoods.parquet'
      ]);
      await loadNormalised(db, dir, ids);
      const tables = await db.all<{ t: string }>(
        'SELECT table_name t FROM duckdb_tables() ORDER BY t'
      );
      expect(tables.map((r) => r.t)).toEqual(['src_city_lands', 'src_neighborhoods']);
      await expect(db.all('SELECT * FROM src_parcels')).rejects.toThrow(/src_parcels/);
    } finally {
      db.close();
    }
  });

  it('the exemptions are read from the work folder', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    const dir = tmp();
    const db = await openDuck();
    const sent: string[] = [];
    const recorded: Duck = {
      run: (sql) => (sent.push(sql), db.run(sql)),
      all: (sql) => (sent.push(sql), db.all(sql)),
      close: () => db.close()
    };
    try {
      const counts = await normaliseSimulationSources(recorded, lock, join(MINI, 'raw'), dir, {
        byName: true,
        exemptionsCsv: SB79_EXEMPTIONS_CSV.fixture
      });
      expect(counts).toEqual({
        'datasf-height-bulk': 8,
        'datasf-historic-status': 21,
        'sfbos-sb79-exemptions': 3
      });
      expect(sent.filter((sql) => sql.includes('/enrichment/'))).toEqual([]);
      const reads = sent.filter((sql) => sql.includes("read_csv('"));
      expect(reads.length).toBeGreaterThan(0);
      for (const sql of reads) expect(sql).toContain(`read_csv('${dir}/`);
      await loadSimulationSources(db, dir);
      expect(await db.all('SELECT count(*) n FROM src_sb79_exempt')).toEqual([{ n: 3 }]);
    } finally {
      db.close();
    }
  });

  it('reads as CSV exactly the sources the fetch gets as CSV', () => {
    const datasf = SOURCE_IDS.filter((id): id is keyof typeof DATASF & typeof id => id in DATASF);
    expect(datasf.filter((id) => DATASF[id].format === 'csv')).toEqual([...CSV_IDS]);
  });

  it('normalise reads the mini parts', async () => {
    const db = await miniDuck();
    const rows = await db.all<{
      id: string;
      building_id: string;
      roof_shape: string | null;
      roof_height: number | null;
      height: number | null;
    }>(
      `SELECT id, building_id, roof_shape, roof_height, height FROM src_overture_parts ORDER BY id`
    );
    expect(rows.map((r) => r.id)).toEqual(['p10', 'p14a', 'p14b', 'p14c', 'p14leg', 'ppier']);
    const b = rows.find((r) => r.id === 'p14b')!;
    expect(b.roof_shape).toBe('pyramidal');
    expect(b.roof_height).toBe(8);
    expect(b.building_id).toBe('b14');
    expect(rows.find((r) => r.id === 'p14c')!.height).toBeNull();
  });

  it('a lock without parts gives an empty src_overture_parts', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    lock.sources = lock.sources.filter((s) => s.id !== 'overture-building-parts');
    const dir = tmp();
    const db = await openDuck();
    const counts = await normaliseAll(db, lock, join(MINI, 'raw'), dir, {
      byName: true,
      ids: SOURCE_IDS
    });
    await loadNormalised(db, dir, SOURCE_IDS);
    expect(counts['overture-building-parts']).toBe(0);
    const [n] = await db.all<{ n: number }>(`SELECT count(*) n FROM src_overture_parts`);
    expect(n.n).toBe(0);
    // The empty table's NULL::GEOMETRY reads back as BLOB (like src_streets'), so geom is by name.
    const cols = (
      await db.all<{ column_name: string; column_type: string }>(`DESCRIBE src_overture_parts`)
    ).map((c) => (c.column_name === 'geom' ? 'geom' : `${c.column_name} ${c.column_type}`));
    expect(cols).toEqual([
      'id VARCHAR',
      'building_id VARCHAR',
      'height DOUBLE',
      'min_height DOUBLE',
      'roof_shape VARCHAR',
      'roof_height DOUBLE',
      'num_floors INTEGER',
      'min_floor INTEGER',
      'datasets VARCHAR[]',
      'geom'
    ]);
  });

  it('city lands: four mini rows in EPSG:7131, names verbatim', async () => {
    const db = await miniDuck();
    const rows = await db.all<{ land_name: string }>(
      'SELECT land_name FROM src_city_lands ORDER BY land_id'
    );
    expect(rows.map((r) => r.land_name)).toEqual([
      'MEDIAN STRIP AT MISSION ST',
      'UNDEDICATED STREET',
      'SLOPE PROTECTION AT FIXTURE AVE',
      'FIXTURE CORPORATION YARD'
    ]);
    const cols = (await db.all<{ column_name: string }>('DESCRIBE src_city_lands')).map(
      (c) => c.column_name
    );
    expect(cols).toEqual([
      'land_id',
      'land_name',
      'dept_id',
      'department_name',
      'category',
      'geom'
    ]);
    const [g] = await db.all<{ x: number }>('SELECT min(ST_XMin(geom)) x FROM src_city_lands');
    // Projected metres (EPSG:7131), not degrees.
    expect(Math.abs(g.x)).toBeGreaterThan(1000);
    const [h] = await db.all<{ n: number }>(
      'SELECT count(*) n FROM src_city_lands WHERE NOT ST_IsValid(geom)'
    );
    expect(h.n).toBe(0);
  });

  it('a lock without datasf-city-lands fails normaliseAll', async () => {
    const lock = readLock(join(MINI, 'sources.lock.json'));
    lock.sources = lock.sources.filter((s) => s.id !== 'datasf-city-lands');
    const db = await openDuck();
    await expect(
      normaliseAll(db, lock, join(MINI, 'raw'), tmp(), {
        byName: true,
        ids: SOURCE_IDS
      })
    ).rejects.toThrow(/datasf-city-lands/);
  });

  it("mini lots 20 to 25: parcels, VACANT land use, zoning, and lot 21's VPUB roll rows", async () => {
    const db = await miniDuck();
    const ids = ['3512020', '3512021', '3512022', '3512023', '3512024', '3513001'];
    const list = ids.map((id) => `'${id}'`).join(', ');
    expect(
      await db.all(`SELECT mapblklot FROM src_parcels WHERE mapblklot IN (${list}) ORDER BY 1`)
    ).toHaveLength(6);
    expect(
      await db.all(
        `SELECT DISTINCT landuse, resunits FROM src_landuse WHERE mapblklot IN (${list})`
      )
    ).toEqual([{ landuse: 'VACANT', resunits: 0 }]);
    expect(
      await db.all(
        `SELECT DISTINCT property_class_code c FROM src_roll WHERE parcel_number = '3512021'`
      )
    ).toEqual([{ c: 'VPUB' }]);
    expect(
      await db.all(
        `SELECT mapblklot, zoning_code FROM src_parcel_attrs
         WHERE mapblklot IN ('3512021', '3512023') ORDER BY 1`
      )
    ).toEqual([
      { mapblklot: '3512021', zoning_code: 'RH-2' },
      { mapblklot: '3512023', zoning_code: 'RH-1' }
    ]);
  });

  it('historic status: one row per listed apn, 0026T001A verbatim, lot 18 absent', async () => {
    // Every mini lot but 18 has a row (lot 2 by its three condo blklots; lot 19 too), plus retired
    // 3512099.
    const db = await miniDuck();
    const rows = await db.all<{ apn: string; ceqacode: string; ceqacodea10a11: string }>(
      `SELECT apn, ceqacode, ceqacodea10a11 FROM src_historic`
    );
    expect(rows).toHaveLength(21);
    expect(rows).toContainEqual({ apn: '3512019', ceqacode: 'C', ceqacodea10a11: 'C' });
    expect(rows).toContainEqual({ apn: '0026T001A', ceqacode: 'C', ceqacodea10a11: 'C' });
    expect(rows).toContainEqual({ apn: '3512013', ceqacode: 'A', ceqacodea10a11: 'A*' });
    expect(rows.some((r) => r.apn === '3512018')).toBe(false);
  });

  it('SB 79 exemptions: the transcribed rows of both tables', async () => {
    const db = await miniDuck();
    expect(await db.all(`SELECT apn, tbl FROM src_sb79_exempt`)).toEqual([
      { apn: '3512012', tbl: 'permanent' },
      { apn: '3512015', tbl: 'temporary' },
      { apn: '3512999', tbl: 'permanent' }
    ]);
  });

  it('"3.0" units cast to 3', async () => {
    const db = await miniDuck();
    const [r] = await db.all<{ u: number; s: number; a: number; land: number }>(
      `SELECT number_of_units u, number_of_stories s, property_area a, assessed_land_value land
       FROM src_roll WHERE parcel_number = '0026T001A' AND closed_roll_year = 2025`
    );
    expect(r).toEqual({ u: 3, s: 3, a: 3000, land: 300000 });
  });

  it('keeps year 0 and years outside [1850, roll year] unchanged (sd.roll.year-built-range)', async () => {
    // Spec §4.1: normalise rewrites no value; the range check is a registered T14 rule.
    const db = await miniDuck();
    const rows = await db.all<{ y: number; b: number | null }>(
      `SELECT closed_roll_year y, year_property_built b FROM src_roll
       WHERE parcel_number = '3512005' ORDER BY 1`
    );
    expect(rows).toEqual([
      { y: 2024, b: 0 },
      { y: 2025, b: 1950 }
    ]);
    const csv = join(tmp(), 'roll'); // extensionless, like a live raw file
    writeFileSync(
      csv,
      '"closed_roll_year","parcel_number","year_property_built","number_of_units"\n' +
        '"2024","3512001","2025","1.0"\n"2024","3512002","1849","2.0"\n' +
        '"2024","3512003","1850","3.0"\n"2024","3512004","2024.0",\n'
    );
    const own = await openDuck();
    try {
      const out = join(tmp(), 'roll.parquet');
      expect(await normalise(own, 'datasf-assessor-roll', [csv], out)).toBe(4);
      const got = await own.all<{ p: string; b: number | null; u: number | null; c: string }>(
        `SELECT parcel_number p, year_property_built b, number_of_units u, use_code c
         FROM read_parquet('${out}') ORDER BY p`
      );
      expect(got).toEqual([
        { p: '3512001', b: 2025, u: 1, c: null },
        { p: '3512002', b: 1849, u: 2, c: null },
        { p: '3512003', b: 1850, u: 3, c: null },
        { p: '3512004', b: 2024, u: null, c: null }
      ]);
    } finally {
      own.close();
    }
  });

  it('parcel_number is upper-cased and trimmed', async () => {
    const dir = tmp();
    const roll = join(dir, 'roll.page-000.csv');
    writeFileSync(
      roll,
      '"closed_roll_year","parcel_number","use_code","property_class_code","status_code"\n' +
        '"2025"," 0026t001a ","  MRES ","A "," NA"\n'
    );
    const attrs = join(dir, 'attrs');
    writeFileSync(
      attrs,
      '"mapblklot","blklot","active","zoning_code"\n" 8711023c","8711023c ","true"," NCT "\n'
    );
    const db = await openDuck();
    try {
      await normalise(db, 'datasf-assessor-roll', [roll], join(dir, 'r.parquet'));
      await normalise(db, 'datasf-parcel-attrs', [attrs], join(dir, 'a.parquet'));
      const [r] = await db.all(
        `SELECT parcel_number, use_code, property_class_code, status_code
         FROM read_parquet('${join(dir, 'r.parquet')}')`
      );
      expect(r).toEqual({
        parcel_number: '0026T001A',
        use_code: 'MRES',
        property_class_code: 'A',
        status_code: 'NA'
      });
      const [a] = await db.all(
        `SELECT mapblklot, blklot, active, zoning_code, date_rec_drop
         FROM read_parquet('${join(dir, 'a.parquet')}')`
      );
      expect(a).toEqual({
        mapblklot: '8711023C',
        blklot: '8711023C',
        active: true,
        zoning_code: 'NCT',
        date_rec_drop: null
      });
    } finally {
      db.close();
    }
  });
});

describe('normalise flags every TRY_CAST rewrite (cast_flags; the sd.roll / sd.attrs cast rules)', () => {
  it('roll: non-numeric text becomes NULL and a fraction is rounded, each flagged by field', async () => {
    expect(ROLL_CAST_BITS).toEqual({
      closed_roll_year: 1,
      year_property_built: 2,
      number_of_stories: 4,
      number_of_units: 8,
      property_area: 16,
      assessed_land_value: 32,
      assessed_improvement_value: 64
    });
    const csv = join(tmp(), 'roll');
    writeFileSync(
      csv,
      '"closed_roll_year","parcel_number","year_property_built","number_of_stories",' +
        '"number_of_units","property_area","assessed_land_value","assessed_improvement_value"\n' +
        '"2024","3512001","1950.0","3","abc","1000","x1","5"\n' +
        '"2024","3512002","19x0","2.4","3.5","n/a","10","20"\n' +
        '"2024.0","3512003","1950","3","2.0","1000","10","20.5"\n' +
        '"2024.5","3512004","","","","","",""\n'
    );
    const own = await openDuck();
    try {
      const out = join(tmp(), 'roll.parquet');
      await normalise(own, 'datasf-assessor-roll', [csv], out);
      const got = await own.all(
        `SELECT parcel_number p, closed_roll_year y, year_property_built b, number_of_stories s,
                number_of_units u, property_area a, assessed_land_value l,
                assessed_improvement_value i, cast_flags f
         FROM read_parquet('${out}') ORDER BY p`
      );
      expect(got).toEqual([
        { p: '3512001', y: 2024, b: 1950, s: 3, u: null, a: 1000, l: null, i: 5, f: 8 | 32 },
        { p: '3512002', y: 2024, b: null, s: 2, u: 4, a: null, l: 10, i: 20, f: 2 | 4 | 8 | 16 },
        { p: '3512003', y: 2024, b: 1950, s: 3, u: 2, a: 1000, l: 10, i: 20.5, f: 0 },
        // Blank text is a source NULL, not a rewrite; DuckDB casts half to even, so "2024.5" is
        // 2024 (and "3.5" above is 4): either way a fraction is flagged.
        { p: '3512004', y: 2024, b: null, s: null, u: null, a: null, l: null, i: null, f: 1 }
      ]);
    } finally {
      own.close();
    }
  });

  it('attrs: casts flagged by field; an unrecognised active is NULL (sd.attrs.active-unknown)', async () => {
    expect(ATTRS_CAST_BITS).toEqual({
      centroid_latitude: 1,
      centroid_longitude: 2,
      date_rec_add: 4,
      date_rec_drop: 8
    });
    const csv = join(tmp(), 'attrs');
    writeFileSync(
      csv,
      '"mapblklot","blklot","active","date_rec_add","date_rec_drop","centroid_latitude",' +
        '"centroid_longitude"\n' +
        '"3512001","3512001","TRUE ","","","37.7","-122.4"\n' +
        '"3512002","3512002","maybe","not a date","2019-03-01T05:30:00.000","x","-122.4"\n' +
        '"3512003","3512003","0","2009-10-14T00:00:00.000","","37.7","west"\n' +
        '"3512004","3512004","","","","",""\n'
    );
    const own = await openDuck();
    try {
      const out = join(tmp(), 'attrs.parquet');
      await normalise(own, 'datasf-parcel-attrs', [csv], out);
      const got = await own.all<Record<string, unknown>>(
        `SELECT blklot b, active a, strftime(date_rec_add, '%Y-%m-%d') ad,
                strftime(date_rec_drop, '%Y-%m-%d') dd, centroid_latitude lat,
                centroid_longitude lon, cast_flags f
         FROM read_parquet('${out}') ORDER BY b`
      );
      expect(got).toEqual([
        { b: '3512001', a: true, ad: null, dd: null, lat: 37.7, lon: -122.4, f: 0 },
        { b: '3512002', a: null, ad: null, dd: '2019-03-01', lat: null, lon: -122.4, f: 1 | 4 | 8 },
        { b: '3512003', a: false, ad: '2009-10-14', dd: null, lat: 37.7, lon: null, f: 2 },
        { b: '3512004', a: null, ad: null, dd: null, lat: null, lon: null, f: 0 }
      ]);
    } finally {
      own.close();
    }
  });
});

describe('SB 79 exemption transcription (path 2: vendored CSV, checked against the originals)', () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const csv = (dir: string, originals: [string, string][], rows: string) => {
    const file = join(dir, 'sb79-exemptions.csv');
    const head = originals.map(
      ([t, h]) => `# original ${t} sha256=${h} https://example.invalid/${t}`
    );
    writeFileSync(file, ['# test transcription', ...head, 'apn,table', rows].join('\n'));
    return file;
  };

  it('reads the CSV when every raw original matches its header', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'p'), 'permanent original');
    writeFileSync(join(dir, 't'), 'temporary original');
    const file = csv(
      dir,
      [
        ['permanent', sha('permanent original')],
        ['temporary', sha('temporary original')]
      ],
      ' 3512012 ,permanent\nvacst art1,temporary\n'
    );
    const db = await openDuck();
    try {
      const out = join(dir, 'x.parquet');
      const raw = [join(dir, 't'), join(dir, 'p')];
      const n = await normaliseSfbosExemptions(db, raw, out, file);
      expect(n).toBe(2);
      expect(await db.all(`SELECT apn, tbl FROM read_parquet('${out}')`)).toEqual([
        { apn: '3512012', tbl: 'permanent' },
        { apn: 'VACST ART1', tbl: 'temporary' }
      ]);
    } finally {
      db.close();
    }
  });

  it('throws when a raw original differs from the sha256 the CSV header names', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'p'), 'a newer permanent table');
    const file = csv(dir, [['permanent', sha('permanent original')]], '3512012,permanent\n');
    const db = await openDuck();
    try {
      await expect(
        normaliseSfbosExemptions(db, [join(dir, 'p')], join(dir, 'x.parquet'), file)
      ).rejects.toThrow(/exemption transcription is stale/);
    } finally {
      db.close();
    }
  });

  it('rejects a table name other than permanent or temporary', async () => {
    const dir = tmp();
    writeFileSync(join(dir, 'p'), 'permanent original');
    const file = csv(dir, [['permanent', sha('permanent original')]], '3512012,forever\n');
    const db = await openDuck();
    try {
      await expect(
        normaliseSfbosExemptions(db, [join(dir, 'p')], join(dir, 'x.parquet'), file)
      ).rejects.toThrow(/table 'forever'/);
    } finally {
      db.close();
    }
  });

  it('the vendored CSV names the originals of EXEMPTION_TABLES', () => {
    expect(readExemptionHeader(SB79_EXEMPTIONS_CSV.live)).toEqual(
      EXEMPTION_TABLES.map((t) => ({ table: t.table, sha256: t.sha256, url: t.url }))
    );
  });
});
