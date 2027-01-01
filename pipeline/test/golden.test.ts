import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync, inflateRawSync } from 'node:zlib';
import { PMTiles } from 'pmtiles';
import { beforeAll, describe, expect, it } from 'vitest';
import proj4 from 'proj4';
import { groundAt } from '../../src/lib/data/ground-codec';
import { decodeParcelChunk } from '../../src/lib/data/parcel-chunk';
import { parseManifest } from '../../src/lib/data/manifest';
import { optionsOfRow, topHomesAt } from '../../src/lib/data/envelope-row';
import type { OptionTable } from '../../src/lib/data/option-table';
import type { ScenarioParcels } from '../../src/lib/data/scenario-codec';
import { PATHWAYS, STAGE_ORDER } from '../../src/lib/timelapse/types';
import { GOLDEN_DERIVED, fixture } from '../steps/fixture';
import { CALIBRATION_JSON } from '../steps/calibration';
import { HISTORIES_JSON, PERMITS_PARQUET, PROJECTS_JSON, dumpPermits } from '../steps/projects';
import { POLICY_BIN, POLICY_DUMP, formatPolicyDump, readPolicyBin } from '../steps/policy';
import { OPTIONS_BIN, OPTIONS_DUMP, formatOptionsDump, readOptionsBin } from '../steps/options';
import { CARS_DUMP, formatCarsDump, readCarsBin } from '../steps/cars';
import { MESH_TILES_DUMP, MESH_TILES_PMTILES, formatMeshTilesDump } from '../steps/mesh-tiles';
import { DECKS_BIN, DECKS_DUMP, formatDecksDump, readDecksBin } from '../steps/deck-files';
import {
  GROUND_BIN,
  GROUND_DUMP,
  TERRAIN_PMTILES,
  formatGroundDump,
  readGroundBin
} from '../steps/ground-files';
import { CARS_BIN, CAR_ZONES_JSON } from '../lib/scenario-files';
import { PARCELS_BIN, SCENARIO_DUMP, formatScenarioDump, readParcelsBin } from '../steps/scenario';
import { gridBounds } from '../lib/ground/terrain';
import { which } from '../lib/exec';
import { NodeFileSource } from '../lib/pmtiles-file';
import { writePmtiles } from '../lib/pmtiles-write';
import { QUALITY_RULES } from '../lib/quality';
import { openDuck } from '../lib/duck';
import { OVERPASS, lngLatAt } from './fixtures/mini/mini-decks';
import { OX, OY } from './fixtures/mini/mini-ground';
import { MINI_PARCELS, miniProjectInput } from './fixtures/mini/projects-raw';
import { MADE_WITH } from './helpers/fake-groups';
import { MINI, SUPERSEDED_SCENARIO_COUNTS } from './helpers';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runMap } from '../groups/map';
import { HANDED_TABLES } from '../groups/declare';
import { mergeParts } from '../groups/part';
import { CHECK_FILES_OF, saveGroup, type GroupList } from '../groups/saved';
import { runShared } from '../groups/shared';
import { addressFiles } from '../lib/content-address';
import { runSimulation } from '../groups/simulation';
import { readLock } from '../lib/lock';

const skipTiles = !(await which('tippecanoe'));
const files = (d: string) =>
  readdirSync(d, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name).slice(d.length + 1))
    .sort();
const golden = join(MINI, 'golden');
// parcels.bin is compared through its decoded dump: deflate bytes may differ across zlib builds
// (scenario-data spec §4.8).
const COMPARED = (f: string) =>
  f.startsWith('parcels/') ||
  f === 'neighborhoods.geojson' ||
  f === 'transit.json' ||
  f === 'manifest.json' ||
  f === 'report.json' ||
  f === PROJECTS_JSON ||
  f === CALIBRATION_JSON ||
  f === CAR_ZONES_JSON;
const stripBuiltAt = (s: string) => s.replace(/"builtAt":"[^"]*"/, '"builtAt":""');
const decodeBin = (dir: string) => readParcelsBin(join(dir, PARCELS_BIN));
const dumpOf = (dir: string) => formatScenarioDump(decodeBin(dir));
const policyDumpOf = (dir: string) =>
  formatPolicyDump(readPolicyBin(join(dir, POLICY_BIN), decodeBin(dir)));
const optionsDumpOf = (dir: string) => formatOptionsDump(readOptionsBin(join(dir, OPTIONS_BIN)));
const carsDumpOf = (dir: string) =>
  formatCarsDump(readCarsBin(join(dir, CARS_BIN), decodeBin(dir).count));
/** The file's bytes, and after them what they inflate to, if they inflate: some text does too. */
const readInflated = (file: string): Buffer => {
  const bytes = readFileSync(file);
  try {
    return Buffer.concat([bytes, inflateRawSync(bytes)]);
  } catch {
    return bytes;
  }
};
/** The files under `dir` whose bytes, inflated bytes or tile archive metadata hold `text`. */
const holding = async (dir: string, text: string): Promise<string[]> => {
  const found: string[] = [];
  for (const name of files(dir)) {
    const file = join(dir, name);
    const metadata = name.endsWith('.pmtiles')
      ? JSON.stringify(await new PMTiles(new NodeFileSource(file)).getMetadata())
      : '';
    if (readInflated(file).includes(text) || metadata.includes(text)) found.push(name);
  }
  return found;
};
const meshTilesDumpOf = (dir: string) => formatMeshTilesDump(join(dir, MESH_TILES_PMTILES));

describe('pipeline fixture', () => {
  const a = mkdtempSync(join(tmpdir(), 'sfh-fx-a-'));
  const b = mkdtempSync(join(tmpdir(), 'sfh-fx-b-'));
  const da = mkdtempSync(join(tmpdir(), 'sfh-fx-da-'));
  const db = mkdtempSync(join(tmpdir(), 'sfh-fx-db-'));
  let built: [number, number];
  beforeAll(async () => {
    built = [
      await fixture({ outDir: a, skipTiles, derivedRoot: da }),
      await fixture({ outDir: b, skipTiles, derivedRoot: db })
    ];
  });

  it('matches the golden byte for byte and is identical across two builds (V12)', async () => {
    expect(built).toEqual([0, 0]);
    const fa = files(a).filter(COMPARED);
    expect(fa).toEqual(files(golden).filter(COMPARED));
    for (const f of fa) {
      const ga = stripBuiltAt(readFileSync(join(a, f), 'utf8'));
      expect(ga, f).toBe(stripBuiltAt(readFileSync(join(golden, f), 'utf8')));
      expect(ga, f).toBe(stripBuiltAt(readFileSync(join(b, f), 'utf8')));
    }
    // T11: the decoded payload, not the deflate bytes.
    const dump = dumpOf(a);
    expect(dump).toBe(readFileSync(join(golden, SCENARIO_DUMP), 'utf8'));
    expect(dump).toBe(dumpOf(b));
    // policy.bin: the decoded payload too.
    const policy = policyDumpOf(a);
    expect(policy).toBe(readFileSync(join(golden, POLICY_DUMP), 'utf8'));
    expect(policy).toBe(policyDumpOf(b));
    // options.bin: the decoded payload too.
    expect(optionsDumpOf(a)).toBe(readFileSync(join(golden, OPTIONS_DUMP), 'utf8'));
    expect(optionsDumpOf(b)).toBe(readFileSync(join(golden, OPTIONS_DUMP), 'utf8'));
    // cars.bin: the decoded payload too.
    expect(carsDumpOf(a)).toBe(readFileSync(join(golden, CARS_DUMP), 'utf8'));
    expect(carsDumpOf(b)).toBe(readFileSync(join(golden, CARS_DUMP), 'utf8'));
    // mesh-tiles.pmtiles: its tiles decoded, since gzip bytes may differ across zlib builds.
    if (!skipTiles) {
      const meshTiles = await meshTilesDumpOf(a);
      expect(meshTiles).toBe(readFileSync(join(golden, MESH_TILES_DUMP), 'utf8'));
      expect(await meshTilesDumpOf(b)).toBe(meshTiles);
      // terrain.pmtiles: its tiles' samples, since WebP bytes may differ by platform.
      const ground = await formatGroundDump(a);
      expect(ground).toBe(readFileSync(join(golden, GROUND_DUMP), 'utf8'));
      expect(await formatGroundDump(b)).toBe(ground);
      // decks.bin: its decks, since deflate bytes may differ across zlib builds.
      const decks = await formatDecksDump(a);
      expect(decks).toBe(readFileSync(join(golden, DECKS_DUMP), 'utf8'));
      expect(await formatDecksDump(b)).toBe(decks);
    }
    // Project-records spec §4.9: the histories byte for byte, permits.parquet by row values.
    const histories = (root: string) =>
      readFileSync(join(root, 'fixture-0', HISTORIES_JSON), 'utf8');
    expect(histories(da)).toBe(
      readFileSync(join(golden, 'derived', GOLDEN_DERIVED.histories), 'utf8')
    );
    expect(histories(da)).toBe(histories(db));
    // Stage-calibration spec §4.10: the calibration report byte for byte, and across two builds.
    const report = (root: string) =>
      readFileSync(join(root, 'fixture-0', GOLDEN_DERIVED.calibrationReport), 'utf8');
    expect(report(da)).toBe(
      readFileSync(join(golden, 'derived', GOLDEN_DERIVED.calibrationReport), 'utf8')
    );
    expect(report(da)).toBe(report(db));
    const permits = async (root: string) =>
      JSON.parse(await dumpPermits(join(root, 'fixture-0', PERMITS_PARQUET))) as Record<
        string,
        unknown
      >[];
    const pa = await permits(da);
    expect(pa).toEqual(
      JSON.parse(readFileSync(join(golden, 'derived', GOLDEN_DERIVED.permits), 'utf8'))
    );
    expect(pa).toEqual(await permits(db));
    expect(pa.find((r) => r.permit_number === '201501150014')).toMatchObject({
      prx_case_no: '2010.0002PRX',
      project_id: 'PRJ:2010.0002'
    });
    const rawManifest = JSON.parse(readFileSync(join(a, 'manifest.json'), 'utf8')) as object;
    // Built from the committed mini lock, never a scratch one.
    expect('scratch' in rawManifest).toBe(false);
    const m = parseManifest(rawManifest);
    const ids = m.chunks.flatMap((c) =>
      decodeParcelChunk(readFileSync(join(a, c.url.replace('/data/fixture-0/', '')), 'utf8')).map(
        (r) => r.id
      )
    );
    // Spec §4.12: the report states the ODbL offer for the derived artifacts.
    expect(JSON.parse(readFileSync(join(a, 'report.json'), 'utf8')).license).toEqual({
      artifacts: [
        'basemap.pmtiles',
        'buildings.pmtiles',
        'decks.bin',
        'ground.bin',
        'mesh-tiles.pmtiles',
        'parcels/*',
        'terrain.pmtiles'
      ],
      derivedData: 'ODbL-1.0',
      notice:
        'Derived data files under /data/ that incorporate OpenStreetMap or Overture data are made available under the ODbL 1.0.'
    });
    expect(ids).toContain('0026T001A');
    expect(ids).toContain('8711023C');
    // besri's piece is a dropped sliver but the building is kept, so Esri contributes too.
    expect(m.sources.map((s) => s.id)).toEqual(
      expect.arrayContaining([
        'overture:OpenStreetMap',
        'overture:USGS Lidar',
        'overture:Microsoft ML Buildings',
        'overture:Esri Community Maps'
      ])
    );
  });

  it('a group sees the same data whatever the other one did', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sfh-fx-groups-'));
    const input = {
      lock: readLock(join(MINI, 'sources.lock.json')),
      rawDir: join(MINI, 'raw'),
      byName: true,
      mode: 'fixture',
      tablesFile: join(root, 'shared.duckdb'),
      skipTiles
    } as const;
    // Folders of its own for each group, so that one that reads the other's files fails.
    const of = (group: string) => ({
      ...input,
      outDir: join(root, group, 'out'),
      workingDir: join(root, group, 'working'),
      scratch: join(root, group, 'scratch')
    });
    const shared = await runShared({
      ...input,
      scratch: join(root, 'shared'),
      tables: HANDED_TABLES
    });
    const map = await runMap(of('map'), shared);
    const simulation = await runSimulation(of('simulation'), shared);

    const { outDir, workingDir } = of('simulation');
    const written = files(outDir).filter(COMPARED);
    const pinned = files(golden).filter(COMPARED);
    expect(written).toEqual(pinned.filter((f) => f !== 'manifest.json' && f !== 'report.json'));
    for (const f of written)
      expect(readFileSync(join(outDir, f), 'utf8'), f).toBe(readFileSync(join(golden, f), 'utf8'));
    expect(dumpOf(outDir)).toBe(readFileSync(join(golden, SCENARIO_DUMP), 'utf8'));
    expect(policyDumpOf(outDir)).toBe(readFileSync(join(golden, POLICY_DUMP), 'utf8'));
    expect(optionsDumpOf(outDir)).toBe(readFileSync(join(golden, OPTIONS_DUMP), 'utf8'));
    expect(carsDumpOf(outDir)).toBe(readFileSync(join(golden, CARS_DUMP), 'utf8'));
    for (const f of [GOLDEN_DERIVED.histories, GOLDEN_DERIVED.calibrationReport])
      expect(readFileSync(join(workingDir, f), 'utf8'), f).toBe(
        readFileSync(join(golden, 'derived', f), 'utf8')
      );
    // Both come back from the shared cache as they were, the parts of the report included.
    for (const [group, part] of [
      ['simulation', simulation],
      ['map', map]
    ] as const) {
      const from = of(group);
      const list: GroupList = {
        schema: 1,
        group,
        key: '0'.repeat(16),
        files: await addressFiles(from.outDir, files(from.outDir)),
        checkFiles: await addressFiles(from.workingDir, [...CHECK_FILES_OF[group]]),
        part,
        packages: MADE_WITH
      };
      expect(JSON.stringify((await saveGroup(list, from)).list), group).toBe(JSON.stringify(list));
    }

    const mapDir = of('map').outDir;
    expect(files(mapDir)).toContain('basemap.pmtiles');
    if (!skipTiles) {
      expect(await meshTilesDumpOf(mapDir)).toBe(
        readFileSync(join(golden, MESH_TILES_DUMP), 'utf8')
      );
      expect(await formatGroundDump(mapDir)).toBe(readFileSync(join(golden, GROUND_DUMP), 'utf8'));
      const report = JSON.parse(readFileSync(join(golden, 'report.json'), 'utf8')) as {
        counts: Record<string, number>;
        warnings: string[];
      };
      const merged = mergeParts(simulation, map);
      // The build writes the manifest, and counts it, after the groups.
      const { 'manifest.bytes': _, ...counts } = report.counts;
      expect(merged.counts).toEqual(counts);
      expect(merged.warnings).toEqual(report.warnings);
    }
    for (const part of [shared, simulation, map])
      expect(JSON.parse(JSON.stringify(part))).toEqual(part);
  });

  it('the search for a version name reads the metadata of a tile archive', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-fx-named-'));
    writePmtiles(
      join(dir, 'named.pmtiles'),
      [{ z: 14, x: 2620, y: 6331, data: new Uint8Array(gzipSync('tile')) }],
      {
        metadata: { generator_options: 'tippecanoe -o out/fixture-0/named.pmtiles' },
        bounds: [-122.52, 37.7, -122.35, 37.84],
        center: [-122.44, 37.77, 14]
      }
    );
    expect(await holding(dir, 'fixture-0')).toEqual(['named.pmtiles']);
  });

  it('no built file holds the version name', async () => {
    expect(built).toEqual([0, 0]);
    expect(await holding(a, 'fixture-0')).toEqual(['manifest.json', 'report.json']);
    // The working files the build keeps for itself.
    const working = join(da, 'fixture-0');
    expect(files(working)).toContain(GOLDEN_DERIVED.calibrationReport);
    expect(await holding(working, 'fixture-0')).toEqual([]);
  });

  it('the panel holds roll years 2023–2025 and the RA1 rows of lots 3 and 4 (spec §4.11)', async () => {
    expect(built).toEqual([0, 0]);
    const duck = await openDuck();
    try {
      const file = join(da, 'fixture-0', 'parcel-panel.parquet');
      const rows = await duck.all<{
        id: string;
        y: number;
        u: number;
        m: number;
        b: number | null;
        l: number;
      }>(
        `SELECT mapblklot AS id, roll_year AS y, existing_units AS u, imputed AS m,
           year_built AS b, lien_day AS l
         FROM read_parquet('${file}') ORDER BY 1, 2`
      );
      expect([...new Set(rows.map((r) => r.y))].sort()).toEqual([2023, 2024, 2025]);
      const of = (id: string) => rows.filter((r) => r.id === id).map((r) => [r.y, r.u, r.m & 40]);
      // Lot 3: 5,000 in 2023 and 2025 on 300 m² × 3 stories (capacity 90); no year passes, LUDB 4
      // does (bit 3). 2024 is carried from 2023 (bits 3 and 5).
      expect(of('8711023C')).toEqual([
        [2023, 4, 8],
        [2024, 4, 40],
        [2025, 4, 8]
      ]);
      // Lot 4: 3, 900, 3; 2024 takes 2023's 3 (the tie goes to the earlier year), bit 3 only.
      expect(of('0026T001A')).toEqual([
        [2023, 3, 0],
        [2024, 3, 8],
        [2025, 3, 0]
      ]);
      // Roll year 2023 has rows for lots 3 and 4 only.
      expect(rows.filter((r) => r.y === 2023).map((r) => r.id)).toEqual(['0026T001A', '8711023C']);
      // project-records' stub roll (projects-raw.ts) mirrors the built panel ("PR goldens follow
      // SD"): the same units on every parcel-year, and null where the panel has no row.
      const stub = miniProjectInput();
      const panelUnits = new Map(rows.map((r) => [`${r.id}|${r.y}`, r.u]));
      const panelBuilt = new Map(rows.map((r) => [`${r.id}|${r.y}`, r.b]));
      const panelMask = new Map(rows.map((r) => [`${r.id}|${r.y}`, r.m]));
      for (const id of MINI_PARCELS) {
        for (const y of [2023, 2024, 2025]) {
          expect(stub.assessorUnits(id, y), `${id} ${y}`).toBe(
            panelUnits.get(`${id}|${y}`) ?? null
          );
          expect(stub.yearBuilt(id, y), `${id} ${y} year_built`).toBe(
            panelBuilt.get(`${id}|${y}`) ?? null
          );
          expect(stub.panelImputed(id, y), `${id} ${y} imputed`).toBe(
            panelMask.get(`${id}|${y}`) ?? null
          );
        }
      }
      for (const r of rows) expect(stub.lienDay(r.y), `lien_day ${r.y}`).toBe(r.l);
    } finally {
      duck.close();
    }
  });

  it('e2e/fixtures/data/fixture-0 is the committed output of `pipeline fixture`', async () => {
    const e2e = 'e2e/fixtures/data/fixture-0';
    for (const f of files(golden).filter(COMPARED)) {
      expect(readFileSync(join(e2e, f), 'utf8'), f).toBe(readFileSync(join(golden, f), 'utf8'));
    }
    expect(dumpOf(e2e)).toBe(readFileSync(join(golden, SCENARIO_DUMP), 'utf8'));
    expect(optionsDumpOf(e2e)).toBe(readFileSync(join(golden, OPTIONS_DUMP), 'utf8'));
    expect(carsDumpOf(e2e)).toBe(readFileSync(join(golden, CARS_DUMP), 'utf8'));
    expect(await formatGroundDump(e2e)).toBe(readFileSync(join(golden, GROUND_DUMP), 'utf8'));
    expect(await formatDecksDump(e2e)).toBe(readFileSync(join(golden, DECKS_DUMP), 'utf8'));
  });
});

describe('fixture-0 scenario known answers (spec §4.11, with rulings)', () => {
  const e2e = 'e2e/fixtures/data/fixture-0';
  let p: ScenarioParcels;
  let t: OptionTable;
  let counts: Record<string, number>;
  beforeAll(() => {
    p = decodeBin(e2e);
    t = readOptionsBin(join(e2e, OPTIONS_BIN));
    counts = JSON.parse(readFileSync(join(e2e, 'report.json'), 'utf8')).counts;
  });
  const NULL_CAP = 0xffff;
  /** Row i's most homes within `stories` after `cap` (rule A, options.bin). */
  const topOf = (i: number, stories: number, cap: number) =>
    stories === 0
      ? 0
      : topHomesAt(optionsOfRow(t, i), stories, cap === NULL_CAP ? null : cap, p.existingUnits[i]);
  const row = (id: string) => {
    const i = p.index.get(id);
    if (i === undefined) throw new Error(`no row ${id}`);
    return {
      district: p.districts[p.district[i]],
      localProgram: p.localProgram[i],
      hostable: p.hostable[i],
      split: p.split[i],
      imputed: p.imputed[i],
      baseStories: p.baseStories[i],
      envelopeStories: p.envelopeStories[i],
      baseCap: p.baseCap[i],
      existingUnits: p.existingUnits[i],
      rentControlLikely: p.rentControlLikely[i],
      fzpCap: p.fzpCap[i],
      baseTop: topOf(i, p.baseStories[i], p.baseCap[i]),
      top: topOf(i, p.envelopeStories[i], p.fzpCap[i])
    };
  };
  // Mini lot ids (make-fixture.ts LOT_IDS): 35120NN, except lots 3 and 4.
  const lotId = (n: number) =>
    n === 3 ? '8711023C' : n === 4 ? '0026T001A' : `35120${String(n).padStart(2, '0')}`;
  const L = (n: number) => row(lotId(n));

  it('holds every parcel, 25 rows (lot 19, the freeway land, and lots 20-25 included)', () => {
    expect(p.count).toBe(25);
    expect(counts['scenario.parcels']).toBe(25);
  });

  it('lot 19 is freeway land: ineligible and unhostable in every run, its removal counted', () => {
    const i = p.index.get(lotId(19))!;
    expect([p.eligible[i], p.hostable[i], p.hostableBase[i]]).toEqual([0, 0, 0]);
    expect(L(19)).toMatchObject({ district: '40//65-R-4', existingUnits: 0 });
    expect([L(19).top, L(19).baseTop]).toEqual([0, 0]);
    expect(counts['scenario.freeway_land.lots']).toBe(1);
    expect(counts['scenario.freeway_land.net_removed']).toBeGreaterThan(0);
    expect(counts['scenario.freeway_land.net_removed.i-80']).toBe(
      counts['scenario.freeway_land.net_removed']
    );
  });

  it('lot 17 lies in the 30-X district (envelope 3); lot 18 behind lot 13 has its 2 homes', () => {
    expect(L(17)).toMatchObject({ district: '30-X', envelopeStories: 3, baseStories: 3 });
    expect(L(18)).toMatchObject({
      district: '120/400-R-2 // 140/520-R-2',
      existingUnits: 2,
      hostable: 1
    });
  });

  it('lot 1: Local Program, base 4, envelope 6, rent control likely, capped base homes', () => {
    const r = L(1);
    expect(r).toMatchObject({
      localProgram: 1,
      baseStories: 4,
      envelopeStories: 6,
      rentControlLikely: 1,
      baseCap: 4
    });
    expect(r.fzpCap).toBe(NULL_CAP);
    expect(r.baseTop).not.toBe(r.top);
    expect(r.baseTop).toBeLessThanOrEqual(4);
  });

  it('lot 2: three condo units, Local Program', () => {
    expect(L(2)).toMatchObject({ existingUnits: 3, localProgram: 1 });
  });

  it('lot 3: hotel, not Local Program, envelope = base 4, no cap', () => {
    expect(L(3)).toMatchObject({
      localProgram: 0,
      baseStories: 4,
      envelopeStories: 4,
      baseCap: NULL_CAP
    });
    expect(counts['scenario.excluded.hotel']).toBe(1);
  });

  it('lot 3 (RA1): 5,000 roll units in every year become the LUDB 4, bit 3 in T11', () => {
    // 4 non-condo units built 1920: rent control likely too (spec §4.4).
    expect(L(3)).toMatchObject({ existingUnits: 4, imputed: 8, rentControlLikely: 1 });
    expect(counts['quality.sd.roll.units-capacity.fired']).toBe(3);
    expect(counts['quality.sd.roll.year-gap.fired']).toBe(1);
  });

  it('lot 4 (RA1): T11 keeps the 2025 value 3; the spike rule never sees the 900', () => {
    expect(L(4)).toMatchObject({ existingUnits: 3, imputed: 0 });
    expect(counts['quality.sd.roll.units-spike.fired']).toBe(0);
  });

  it('lot 4: rent-control excluded, envelope 4, pre-FZP NC-1 cap 4, FZP cap none (C2)', () => {
    const r = L(4);
    expect(r).toMatchObject({ localProgram: 0, envelopeStories: 4, baseStories: 4, baseCap: 4 });
    expect(r.baseTop).toBeLessThanOrEqual(4);
    // The FZP cap is none: the most homes differ from the base ones where an option exceeds 4.
    expect(r.fzpCap).toBe(NULL_CAP);
    expect(r.top).toBeGreaterThan(4);
    expect(Math.min(r.top, 4)).toBe(r.baseTop);
    // Lots 4 and 3: lot 3 is a hotel AND, after sd.roll.units-capacity, has 4 non-condo units
    // built 1920, so it meets both exclusions, which are counted separately (spec §4.10;
    // controller ruling, F1 Task 5: the §4.11 "all" row's 1 predates RA1).
    expect(counts['scenario.excluded.rent_control']).toBe(2);
    expect(counts['scenario.density_cap.fzp_differs']).toBe(1);
  });

  it('lot 5: 65-X by largest overlap, not Local Program, cap 4, base homes = FZP homes', () => {
    const r = L(5);
    expect(r).toMatchObject({ district: '65-X', localProgram: 0, baseCap: 4, split: 1, fzpCap: 4 });
    expect(r.baseTop).toBe(r.top);
    // RH-1 in 65-X: dwellings stop at 35 ft (Planning Code Sec. 261(b)(1)), so 3 stories, not 6.
    expect(r).toMatchObject({ baseStories: 3, envelopeStories: 3 });
    // Lot 23 (RH-1, 40//65-R-4, road-like): base 3; the Local Program height is not capped.
    expect(L(23)).toMatchObject({ baseStories: 3, envelopeStories: 6 });
  });

  it('lot 6: cap 3 (260 m² with the courtyard hole = 2,798 sf, / 800)', () => {
    expect(L(6).baseCap).toBe(3);
  });

  it('lots 7 and 9 are not hostable (ineligible)', () => {
    expect(L(7).hostable).toBe(0);
    expect(L(9).hostable).toBe(0);
  });

  it('lot 10: 65-X, split', () => {
    expect(L(10)).toMatchObject({ district: '65-X', split: 1 });
  });

  it('lot 11: 0 units from the roll, government parcel counted, envelope 12', () => {
    expect(L(11)).toMatchObject({ existingUnits: 0, envelopeStories: 12, localProgram: 1 });
    expect(counts['scenario.roll.gov_zero_units']).toBe(1);
    expect(counts['scenario.roll.gov_zero_units_ludb_units']).toBe(3);
  });

  it('lot 12: Special Height District, envelope 0, not hostable', () => {
    expect(L(12)).toMatchObject({
      district: 'Special Height District',
      envelopeStories: 0,
      hostable: 0
    });
    expect(L(12).top).toBe(0);
  });

  it('lots 3, 13 and 14 have no density cap', () => {
    for (const n of [3, 13, 14]) expect(L(n).baseCap, `lot ${n}`).toBe(NULL_CAP);
  });

  it('lot 13: not Local Program (non-R-4 //), base 40, envelope 40, no roll row', () => {
    const r = L(13);
    expect(r).toMatchObject({ localProgram: 0, baseStories: 40, envelopeStories: 40 });
    // Lots 13 and 18 share the non-R-4 double district.
    expect(counts['scenario.height.dbl_non_r4']).toBe(2);
  });

  it('the RA1 mask: no-row lots 9, 12 and 13 are 95, lots 7 and 19 have no roll floor area', () => {
    for (const n of [9, 12, 13]) expect(L(n).imputed, `lot ${n}`).toBe(95);
    for (const id of ['3512020', '3512022', '3512023', '3512024', '3513001'])
      expect(row(id).imputed, id).toBe(95);
    expect(row('3512021').imputed, 'lot 21').toBe(64);
    expect(L(7).imputed, 'lot 7').toBe(66);
    expect(L(19).imputed, 'lot 19').toBe(64);
    expect(L(11).imputed).toBe(4);
    expect(L(3).imputed).toBe(8);
    for (const n of [1, 2, 4, 5, 6, 8, 10, 14]) expect(L(n).imputed, `lot ${n}`).toBe(0);
    expect({
      year_built: counts['scenario.imputed.year_built'],
      existing_stories: counts['scenario.imputed.existing_stories'],
      improvement_share: counts['scenario.imputed.improvement_share'],
      existing_units: counts['scenario.imputed.existing_units'],
      no_roll: counts['scenario.imputed.no_roll'],
      carried: counts['scenario.imputed.carried'],
      floor_area: counts['scenario.imputed.floor_area']
    }).toEqual({
      // The no-row counts each gain lots 20 and 22-25 (no roll row).
      year_built: 8,
      // + lot 15, whose only building (bbay, h=6, in its water part) gives 2 stories (bit 1), and
      // lot 7, whose building only the City has.
      existing_stories: 10,
      improvement_share: 9,
      existing_units: 9,
      no_roll: 8,
      carried: 0,
      // + vacant lots 15, 17, 19 and 21 (no roll floor area).
      floor_area: 13
    });
  });

  it('report.json carries fired/of for every registered sd.* rule, with the golden values', () => {
    // [fired, of] and, for a unit-weighted rule, [units, unitsOf] (spec §6, AC 3 and 14).
    const want: Record<string, [number, number] | [number, number, number, number]> = {
      // 31 parcel rows, lots 19-25's included (mini dates only its 3 retired rows and leaves
      // date_rec_add empty). Lot 19 (3512019) adds a T11 parcel and two roll years throughout;
      // lots 20-25 add six T11 parcels (only lot 25 hostable: lots 20-24 are road-like), lot 21
      // (3512021) two roll years, and lot 25 (P) one named-no-cap fire.
      'sd.attrs.active-unknown': [0, 31],
      'sd.attrs.added-date-cast': [0, 0],
      'sd.attrs.dropped-date-cast': [0, 3],
      'sd.attrs.latitude-cast': [0, 31],
      'sd.attrs.longitude-cast': [0, 31],
      'sd.attrs.no-blklot': [0, 31],
      // Lots 12 and 15 match; the stand-in pseudo-lot 3512999 does not.
      'sd.exempt.unmatched': [1, 3],
      'sd.features.median-fallback': [2, 3],
      'sd.features.no-building': [0, 37],
      'sd.features.share-median': [2, 28],
      // Lot 15 (0 stories on the roll) takes 2 stories from bbay in both roll years.
      'sd.features.stories-height': [4, 37],
      'sd.features.vacant-share': [0, 38],
      'sd.features.vacant-year-built': [0, 38],
      'sd.features.year-built-median': [0, 28],
      'sd.height.blank': [0, 8],
      // Lots 18 and 20-25 have no historic status row.
      'sd.historic.no-row': [7, 25],
      // Lot 9, mini's one parcel with no land-use row, has no roll row, so it stays ineligible.
      'sd.landuse.none-with-units': [0, 25],
      // No clipped lot keeps over 95% of its area (lot 15 keeps 80%).
      'sd.parcels.clip-yield-loss': [0, 0],
      // Lot 15 crosses the shoreline, lot 16 lies in the water (45_land.sql).
      'sd.parcels.land-clip': [1, 25],
      // Lots 15 to 17 reach beyond the two tile columns of the mini basemap, by design.
      'sd.parcels.outside-tiles': [3, 25],
      // Lots 20-24, one per reason (55_road_lots.sql); lot 25 is kept, lot 19 is catalog land.
      'sd.parcels.road-like': [5, 25],
      'sd.parcels.underwater': [1, 25],
      'sd.roll.floor-area-cast': [0, 41],
      'sd.roll.floor-area-missing': [18, 46],
      'sd.roll.improvement-value-cast': [0, 41],
      'sd.roll.land-value-cast': [0, 41],
      'sd.roll.no-row': [8, 25],
      'sd.roll.no-year': [0, 41],
      'sd.roll.roll-year-cast': [0, 41],
      'sd.roll.stories-cast': [0, 41],
      'sd.roll.stories-max': [0, 41],
      'sd.roll.units-capacity': [3, 37, 5000 + 5000 + 900, 11_052],
      'sd.roll.units-cast': [0, 41],
      'sd.roll.units-large': [0, 38],
      'sd.roll.units-latest-jump': [0, 17],
      'sd.roll.units-missing': [0, 37],
      'sd.roll.units-spike': [0, 37, 0, 163],
      'sd.roll.unmatched': [0, 41, 0, 11_052],
      'sd.roll.year-built-cast': [0, 31],
      'sd.roll.year-built-range': [1, 31],
      'sd.roll.year-gap': [1, 38],
      // Every mini lot is within ½ mile of a TOD stop, and every zoning code has a zone class.
      // No MUNI_TIER2_STOP_IDS id is a mini stop: all 438 list ids go unmatched.
      'sd.sb79.tier2-unmatched': [438, 438],
      'sd.sb79.zone-unlisted': [0, 25],
      // Of the 13 hostable parcels: lot 8 hosts on its options (the fill levels gave it none).
      'sd.zoning.c2-floor-approx': [0, 13],
      'sd.zoning.generic-nc': [1, 13],
      'sd.zoning.m1-floor-approx': [0, 13],
      'sd.zoning.missing': [0, 13],
      // Lot 12's P and lot 25's P (kept by its block row); the road-like P lots 20, 22 and 24 are
      // no longer hostable.
      'sd.zoning.named-no-cap': [2, 13],
      'sd.zoning.rc4-vanness-approx': [0, 13],
      'sd.zoning.split-code': [0, 13],
      'sd.zoning.unlisted': [0, 13]
    };
    const sd = QUALITY_RULES.filter((r) => r.owner === 'scenario-data');
    expect(sd.map((r) => r.id)).toEqual(Object.keys(want));
    for (const r of sd) {
      const keys = r.unitsWeighted ? ['fired', 'of', 'units', 'unitsOf'] : ['fired', 'of'];
      expect(
        keys.map((k) => counts[`quality.${r.id}.${k}`]),
        r.id
      ).toEqual(want[r.id]);
    }
  });

  it('report.json has none of the superseded scenario.* counts (spec §4.10)', () => {
    for (const k of SUPERSEDED_SCENARIO_COUNTS) expect(counts, k).not.toHaveProperty(k);
    // + lot 19 (3512019), zoned P like lots 7, 9 and 12; + the P lots 20, 22, 24 and 25.
    expect(counts['scenario.density_cap.rule.unlisted']).toBe(10);
  });

  it('lot 14: R4 normalised to -R-4, Local Program, envelope 65', () => {
    expect(L(14)).toMatchObject({
      district: '120/400//120/650-R-4',
      localProgram: 1,
      envelopeStories: 65
    });
  });

  it('report totals', () => {
    // 66 as built plus lot 3's 4 (RA1), underwater lot 16's 2 and lot 18's 2: FIXTURE_PROFILE
    // .scenarioUnitsRange [74, 74].
    expect(counts['scenario.units.total']).toBe(74);
    expect(counts['scenario.roll.years']).toBe(3);
    expect(counts['scenario.panel.years']).toBe(3);
    expect(counts['scenario.height.parse_fail']).toBe(0);
    expect(counts['scenario.panel.feature_mismatch']).toBe(0);
    expect(counts['scenario.v18.cap_period_differs']).toBe(0);
    expect(counts['scenario.v18.basecap_mismatch']).toBe(0);
  });
});

describe('fixture-0 project records report (project-records spec §4.9)', () => {
  const e2e = 'e2e/fixtures/data/fixture-0';
  const report = () =>
    JSON.parse(readFileSync(join(e2e, 'report.json'), 'utf8')) as {
      counts: Record<string, number>;
      warnings: string[];
      invariants: { id: string; ok: boolean }[];
    };

  it('carries every project-records count key (plan Task 10)', () => {
    const keys = Object.keys(report().counts);
    const want = [
      'projects.inFlight',
      'projects.inFlightUnits',
      ...PATHWAYS.map((p) => `projects.byPathway.${p}`),
      ...STAGE_ORDER.map((s) => `projects.byStage.${s}`),
      'projects.staleOpen',
      'projects.staleOpenUnits',
      'projects.pathwayDefaulted',
      'projects.excludedAlterationUnits',
      'projects.excludedNoUnits',
      'projects.netDropped',
      'projects.stories.tier0',
      'projects.stories.tier3',
      'projects.stories.null',
      'projects.parcels.mapped',
      'projects.parcels.unmapped',
      'histories.total',
      'histories.ppaLagDays',
      'histories.ppaLagN',
      'rhna.units',
      'rhna.crossCheck.2023',
      'rhna.crossCheck.2024',
      'rhna.crossCheck.2025',
      'rhna.xdhtLagDays',
      'params.ppaUmbrellaDays',
      'params.ppaUmbrellaDays.tier',
      'params.referralToleranceDays',
      'params.referralToleranceDays.tier',
      'multiphase.enriched',
      'multiphase.fallback',
      'multiphase.lastResort',
      'multiphase.merged',
      'multiphase.scoreOnly',
      'multiphase.nettedOut',
      'multiphase.netted.2007.0001PRX',
      'multiphase.netted.2010.0002PRX',
      'multiphase.netted.2012-000020PRX',
      'multiphase.phases.enriched',
      'multiphase.phases.fallback',
      'multiphase.scale.2007.0001PRX',
      'multiphase.u.2010.0002PRX',
      'multiphase.u.2010.0002PRX.n',
      'pipeline.cutoffDay',
      'projects.asOf'
    ];
    for (const k of want) expect(keys, k).toContain(k);
    expect(keys.some((k) => k.startsWith('link.'))).toBe(true);
    expect(report().counts['projects.asOf']).toBe(Date.parse('2026-10-10') / 86_400_000);
  });

  it('reports the pr.* tallies the fixture pins (spec §6 Golden)', () => {
    const c = report().counts;
    // M1 (permit filed before its approval) and M10 (permit B filed before its approval).
    expect(c['quality.pr.stages.forward-clamp.fired']).toBeGreaterThanOrEqual(2);
    expect(c['quality.pr.stages.forward-clamp.of']).toBe(c['histories.total']);
    // M1's completed_date 1909-06-02.
    expect(c['quality.pr.date.valid-range.fired']).toBeGreaterThanOrEqual(1);
    expect(c['quality.pr.stories.parse-range.fired']).toBe(0);
    // M15's 5,540-unit permit on 3 stories of a 300 m² lot.
    expect(c['quality.pr.units.capacity.fired']).toBe(1);
    expect(c['quality.pr.units.capacity.units']).toBe(5540);
    // M16 and M17 link; M18 is dropped.
    expect(c['quality.pr.pipeline.status-date-linked.fired']).toBe(2);
    expect(c['quality.pr.pipeline.no-status-date.fired']).toBe(1);
    expect(c['quality.pr.pipeline.no-status-date.units']).toBe(20);
    // M10 and M19 on lot 1; M1 and M35 on lot 10.
    expect(c['quality.pr.parcels.shared-existing.fired']).toBe(4);
    // M20, netted by M11 and score-only.
    // And 2007.0001PRX, netted by D1's affordable phase and the sponsor's own project.
    expect(c['quality.pr.multiphase.da-netting.fired']).toBe(2);
    expect(c['quality.pr.multiphase.score-only.fired']).toBe(1);
    // As computed: M23's two split rows list projects whose records show them complete.
    expect(c['quality.pr.pipeline.records-win.fired']).toBe(2);
    // M27 and M28 (Ruling I4) match their pipeline rows too; records-win reads the §4.6 end. So
    // do M35 and M36 (Rulings IL1, SE1), and M41 (Ruling C3c).
    expect(c['quality.pr.pipeline.records-win.of']).toBe(15);
    // M23's two split rows omit unitsAt.filed (Ruling S2).
    expect(c['quality.pr.units.split-filed.fired']).toBe(2);
    expect(c['projects.excludedNoUnits']).toBe(900);
    expect(c['multiphase.netted.2012-000020PRX']).toBe(3);
    expect(c['multiphase.lastResort']).toBe(1);
    expect(c['multiphase.scoreOnly']).toBe(1);
  });

  it('names the DQ-2 and score-only rows in the build warnings (spec 4.2 step 10, 4.10.2)', () => {
    const w = report().warnings;
    for (const line of [
      '2024-000016PRX: linked to 2024-000016PRJ; multiphase entry unused',
      '2025-000017PRX: linked to 2025-000017PRJ with no units; excluded',
      '2026-000018PRJ: no status date and no open Planning record on its lot; dropped',
      '2012-000020PRX: no free DA parcel; score-only'
    ]) {
      expect(w).toContain(line);
    }
  });

  it('M1 and M10 carry the fixture table quality ids (M35 shared lot; M10 placeholder)', () => {
    const f = JSON.parse(readFileSync(join(e2e, PROJECTS_JSON), 'utf8')) as {
      projects: { id: string; quality: string[] }[];
    };
    const m1 = f.projects.find((p) => p.id === 'PRJ:2019-000001PRJ');
    expect(m1?.quality).toEqual([
      'pr.date.valid-range',
      'pr.parcels.shared-existing',
      'pr.stages.forward-clamp'
    ]);
    const m10 = f.projects.find((p) => p.id === 'PRJ:2020-000010PRJ');
    // Ruling PV1: M10's permit A held a placeholder valuation, filled from permit B.
    expect(m10?.quality).toEqual([
      'pr.parcels.shared-existing',
      'pr.permits.placeholder-valuation',
      'pr.stages.forward-clamp'
    ]);
  });

  it('warns that the fixture xdht-4php completions are stale (633 days)', () => {
    expect(report().warnings).toContain(
      'rhna.xdhtLagDays 633 > 120: xdht-4php completions look stale'
    );
  });

  it('names the three scenario files, policy.bin, options.bin and the car files in the manifest', () => {
    const raw = JSON.parse(readFileSync(join(e2e, 'manifest.json'), 'utf8')) as {
      scenarios?: unknown;
    };
    for (const f of [
      'parcels.bin',
      'projects.json',
      'calibration.json',
      'policy.bin',
      'options.bin',
      'cars.bin',
      'car-zones.json'
    ]) {
      expect(existsSync(join(e2e, 'scenarios/fzp', f)), f).toBe(true);
    }
    for (const f of ['frontage.bin', 'gross.bin'])
      expect(existsSync(join(e2e, 'scenarios/fzp', f)), f).toBe(false);
    expect(raw.scenarios).toEqual({
      fzp: {
        parcels: '/data/fixture-0/scenarios/fzp/parcels.bin',
        projects: '/data/fixture-0/scenarios/fzp/projects.json',
        calibration: '/data/fixture-0/scenarios/fzp/calibration.json',
        policy: '/data/fixture-0/scenarios/fzp/policy.bin',
        options: '/data/fixture-0/scenarios/fzp/options.bin',
        cars: '/data/fixture-0/scenarios/fzp/cars.bin',
        carZones: '/data/fixture-0/scenarios/fzp/car-zones.json'
      }
    });
    expect(raw.scenarios).not.toHaveProperty('lesscars');
  });

  it('basemap.pmtiles is the locked basemap, byte for byte, and the report has no split count', () => {
    expect(
      readFileSync(join(e2e, 'basemap.pmtiles')).equals(
        readFileSync(join(MINI, 'raw/protomaps-basemap.pmtiles'))
      )
    ).toBe(true);
    expect(report().counts).not.toHaveProperty('tiles.basemap_split_changed');
  });

  it('names terrain.pmtiles and ground.bin, the locked grid byte for byte, in the manifest', () => {
    const m = parseManifest(JSON.parse(readFileSync(join(e2e, 'manifest.json'), 'utf8')));
    expect([m.terrain, m.ground]).toEqual([
      '/data/fixture-0/terrain.pmtiles',
      '/data/fixture-0/ground.bin'
    ]);
    expect(existsSync(join(e2e, TERRAIN_PMTILES))).toBe(true);
    expect(
      readFileSync(join(e2e, GROUND_BIN)).equals(
        readFileSync(join(MINI, 'raw/ground-surface/ground.bin'))
      )
    ).toBe(true);
    expect(report().invariants.find((r) => r.id === 'V44')?.ok).toBe(true);
    expect(report().invariants.find((r) => r.id === 'V47')).toMatchObject({
      ok: true,
      detail: expect.stringMatching(/^houses with a front 7 /)
    });
    expect(report().warnings.filter((w) => w.includes('ground-surface'))).toEqual([]);
  });

  it('names decks.bin with the ground’s bounds, and lands the overpass on the hill', async () => {
    const m = parseManifest(JSON.parse(readFileSync(join(e2e, 'manifest.json'), 'utf8')));
    const ground = await readGroundBin(join(e2e, GROUND_BIN));
    expect(m.decks).toEqual({ file: '/data/fixture-0/decks.bin', bounds: gridBounds(ground) });
    const decks = await readDecksBin(join(e2e, DECKS_BIN));
    expect(decks.map((d) => d.id)).toEqual(['w1']);
    const [overpass] = decks;
    expect(overpass.ends).toEqual(['solid', 'landed']);
    const places = Array.from(overpass.lng, (lng, k) => {
      const [x, y] = proj4('EPSG:4326', 'EPSG:7131', [lng, overpass.lat[k]]);
      return [x - OX, y - OY];
    });
    expect(places[0][0]).toBeCloseTo(-80, 1);
    expect(places.at(-1)![0]).toBeCloseTo(94, 1);
    for (const [, y] of places) expect(y).toBeCloseTo(OVERPASS.y, 1);
    for (const top of overpass.topM) expect(top).toBeCloseTo(29.2, 4);
    expect(groundAt(ground, ...lngLatAt(16, OVERPASS.y))).toBeCloseTo(23, 2); // Mission Street
    expect(report().invariants.find((r) => r.id === 'V46')).toEqual({
      id: 'V46',
      ok: true,
      detail:
        'decks 1; bridges 1, 140 m; no deck measured; ' +
        'not judged one by one, with under 5 measured places: decks 1, 174 m'
    });
  });

  it('fixture-0 parcels.bin is pinned by sha256', () => {
    expect(
      createHash('sha256')
        .update(readFileSync(join(e2e, 'scenarios/fzp/parcels.bin')))
        .digest('hex')
    ).toBe('fc448f28cbdb14058afab83132355188258ffbe8ba1dddcbcd0b0b767c0ffe12');
  });

  it('fixture-0 has no less-cars output', () => {
    expect(existsSync(join(e2e, 'scenarios/lesscars'))).toBe(false);
    expect(Object.keys(report().counts).filter((k) => k.startsWith('lesscars.'))).toEqual([]);
  });
});
