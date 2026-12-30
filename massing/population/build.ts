import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createTableFromRows, openDuck, type Duck } from '../../pipeline/lib/duck';
import { readLock, verifyRaw, type Lock } from '../../pipeline/lib/lock';
import { outlinesRefusal } from '../../pipeline/lib/outlines/gate';
import { fnv1a32 } from '../../src/lib/generator/seed';
import { fromFrame, frameFromFront, toFrame, type Frame, type Pt, type Ring } from '../geom/frame';
import { rasterize } from '../geom/grid';
import { plainForm } from '../geom/clean';
import { DETAIL, floorAreaM2, type Massing } from '../geom/massing';
import { region } from '../geom/rings';
import { CannotRun } from '../lib/cannot-run';
import { readJsonGz, writeJsonGz } from '../lib/gz';
import { besideLot, boxesAdapter, type AdapterLot } from './adapters';
import {
  applyLotRules,
  neighbourPairs,
  removalOf,
  sameGroundGroups,
  staleNotSameGround,
  type LotRulesCounts
} from './lots';
import { drawSample, groupOf } from './sample';
import { entryOf, loadSources, polygonsOfGeoJson, POPULATION_SOURCES } from './sources';
import { frameLot, ParcelIndex } from './street';
import {
  bandOf,
  BANDS,
  eraOf,
  ERAS,
  REMOVAL_REASONS,
  type BandEraTable,
  type BandIndex,
  type Era,
  type Lot,
  type Population,
  type PopulationCounts,
  type RealBuilding,
  type RemovalReason
} from './types';

/** Raised when a rule of the population changes, so the cache key changes with it. */
export const POPULATION_RULES_VERSION = 8;
/** The spec's tall row: 42 m, about 13 stories. */
export const TALL_M = 42;
/** Buildings per band in the committed test sample, each from another group. */
export const TEST_SAMPLE_PER_BAND = 3;

const RESTORE = 'run npm run pipeline -- fetch --restore';

/**
 * sha256 of the six sources' file sha256s (in id and lock order), the rules version and the detail
 * level. The geometry code is not hashed: a spec pins it (build.spec.ts, GEOMETRY_PIN) and asks for
 * a new rules version when it moves.
 */
export function populationKey(
  lock: Lock,
  rulesVersion: number,
  detailId: string = DETAIL.id
): string {
  const lines = POPULATION_SOURCES.map(
    (id) =>
      `${id}:${entryOf(lock, id)
        .files.map((f) => f.sha256)
        .join(',')}`
  );
  lines.push(`rules:${rulesVersion}`);
  lines.push(`detail:${detailId}`);
  return createHash('sha256').update(lines.join('\n')).digest('hex');
}

export const populationDir = (cacheDir: string, key: string): string =>
  join(cacheDir, 'population', key);

export function loadPopulation(cacheDir: string, key: string): Population {
  const file = join(populationDir(cacheDir, key), 'population.json.gz');
  if (!existsSync(file))
    throw new CannotRun(`no population for ${key}: run npx tsx massing/cli.ts build`);
  const pop = readJsonGz<Population>(file);
  if (pop.detail !== DETAIL.id)
    throw new CannotRun(
      `the population for ${key} is drawn at ${pop.detail}, not ${DETAIL.id}: ` +
        'run npx tsx massing/cli.ts build --force'
    );
  return pop;
}

export interface PopulationLot {
  id: string;
  band: BandIndex;
  era: Era;
  outer7131: Ring;
}

/** Every lot of the whole filtered population, outline in EPSG:7131. */
export function loadAllLots(cacheDir: string, key: string): PopulationLot[] {
  const file = join(populationDir(cacheDir, key), 'lots.json.gz');
  if (!existsSync(file))
    throw new CannotRun(`no population lots for ${key}: run npx tsx massing/cli.ts build`);
  return readJsonGz<PopulationLot[]>(file);
}

interface CandidateRow {
  id: string;
  outline_id: string;
  geom: string;
  x0: number;
  y0: number;
  label_lng: number;
  label_lat: number;
  centre_x: number;
  centre_y: number;
  neighborhood: string | null;
  block: string;
  homes: number;
  year: number;
  homes_from: 'roll' | 'completions';
  use_class: 'residential' | 'residential-hotel';
  twin_ids: string;
}

const EMPTY: Massing = { columns: [] };

const topOf = (m: Massing): number => m.columns.reduce((t, c) => Math.max(t, c.topM), 0);

function emptyTable(): BandEraTable {
  return {
    byBandEra: BANDS.map(() => ERAS.map(() => 0)),
    tall42ByEra: ERAS.map(() => 0),
    total: 0,
    frameFallbacks: 0,
    residentialHotels: 0,
    completionsAdded: 0,
    twinGroups: 0
  };
}

/** The spec's table for a set of buildings. */
export function tableOf(buildings: RealBuilding[]): BandEraTable {
  const table = emptyTable();
  for (const b of buildings) {
    const era = ERAS.indexOf(b.era);
    table.byBandEra[b.band][era]++;
    if (topOf(b.massing) >= TALL_M) table.tall42ByEra[era]++;
    table.total++;
    if (b.lot.frameFallback) table.frameFallbacks++;
    if (b.useClass === 'residential-hotel') table.residentialHotels++;
    if (b.homesFrom === 'completions') table.completionsAdded++;
    if (b.twinIds.length) table.twinGroups++;
  }
  return table;
}

/** A massing moved from one lot's frame to another's. */
function reframe(m: Massing, from: Frame, to: Frame): Massing {
  const move = (p: Pt): Pt => toFrame(to, fromFrame(from, p));
  return {
    columns: m.columns.map((c) => ({ topM: c.topM, rings: c.rings.map((r) => r.map(move)) }))
  };
}

async function candidateRows(db: Duck): Promise<CandidateRow[]> {
  return db.all<CandidateRow>(`SELECT l.id, l.outline_id, ST_AsGeoJSON(p.geom) AS geom, p.x0, p.y0,
      p.label_lng, p.label_lat, ST_X(ST_Centroid(p.geom)) AS centre_x,
      ST_Y(ST_Centroid(p.geom)) AS centre_y, p.neighborhood, a.block, l.homes, l.year,
      l.homes_from, l.use_class, l.twin_ids
    FROM population_lots l JOIN parcels p ON p.id = l.outline_id
      JOIN lot_areas a ON a.id = l.outline_id
    ORDER BY l.id`);
}

async function parcelIndex(db: Duck, faults: Record<string, number>): Promise<ParcelIndex> {
  const rows = await db.all<{ id: string; geom: string }>(
    'SELECT id, ST_AsGeoJSON(geom) AS geom FROM parcels ORDER BY id'
  );
  return new ParcelIndex(
    rows.map((r) => ({ id: r.id, polygons: polygonsOfGeoJson(r.geom, faults) }))
  );
}

/**
 * The neighbours of each sample building, in its lot's frame, at DETAIL: the buildings of every
 * map lot within 0.5 m (`neighbourPairs`), never its own group or a lot on the same ground, with
 * the map lot each column stands on.
 */
async function neighboursOf(
  db: Duck,
  sample: RealBuilding[],
  faults: Record<string, number>
): Promise<{ neighbours: Map<string, { massing: Massing; lots: string[] }>; sameGround: number }> {
  const { pairs, sameGround } = await neighbourPairs(
    db,
    sample.map((b) => b.id)
  );
  const ids = [...new Set(pairs.map((p) => p.neighbour))].sort();
  await createTableFromRows(
    db,
    'neighbour_lots',
    [['id', 'VARCHAR']],
    ids.map((id) => [id])
  );
  const geoms = await db.all<{
    id: string;
    geom: string;
  }>(`SELECT p.id, ST_AsGeoJSON(p.geom) AS geom
    FROM neighbour_lots n JOIN parcels p ON p.id = n.id ORDER BY p.id`);
  const lots = new Map<string, AdapterLot>();
  for (const { id, geom } of geoms) {
    const polygons = polygonsOfGeoJson(geom, faults);
    const frame = frameFromFront(polygons[0][0], 0);
    lots.set(id, {
      frame,
      rings: region(polygons.flat().map((r) => r.map((p) => toFrame(frame, p))))
    });
  }
  const adapter = await boxesAdapter(db, lots, faults);
  const own = new Map<string, Massing>();
  for (const id of ids) {
    const m = adapter.massingOf(id);
    own.set(id, m ? plainForm(m, lots.get(id)!.rings) : EMPTY);
  }
  const byId = new Map(sample.map((b) => [b.id, b]));
  const out = new Map(
    sample.map((b) => [b.id, { massing: { columns: [] } as Massing, lots: [] as string[] }])
  );
  for (const { id, neighbour } of pairs) {
    const lot = byId.get(id)!.lot;
    const moved = besideLot(
      reframe(own.get(neighbour)!, lots.get(neighbour)!.frame, lot.frame),
      lot.rings
    );
    const beside = out.get(id)!;
    beside.massing.columns.push(...moved.columns);
    beside.lots.push(...moved.columns.map(() => neighbour));
  }
  return { neighbours: out, sameGround };
}

function reportOf(pop: Population, rules: LotRulesCounts, seconds: number): string {
  const n = (v: number) => v.toLocaleString('en-US');
  const table = (t: BandEraTable): string[] => {
    const lines = [
      '| Size band (floor area) | 1901 to 1945 | 1946 to 1989 | 1990 to 2022 | All |',
      '| --- | ---: | ---: | ---: | ---: |'
    ];
    BANDS.forEach((band, i) => {
      const row = t.byBandEra[i];
      lines.push(
        `| ${band.id} m² | ${row.map(n).join(' | ')} | ${n(row.reduce((s, v) => s + v))} |`
      );
    });
    lines.push(
      `| 42 m or taller | ${t.tall42ByEra.map(n).join(' | ')} | ${n(t.tall42ByEra.reduce((s, v) => s + v))} |`
    );
    lines.push(
      `| All | ${ERAS.map((_, e) => n(t.byBandEra.reduce((s, r) => s + r[e], 0))).join(' | ')} | ${n(t.total)} |`
    );
    lines.push('');
    lines.push(
      `Frame fallbacks ${n(t.frameFallbacks)}; residential hotels ${n(t.residentialHotels)}; from the completion record ${n(t.completionsAdded)}; twin lots counted once ${n(t.twinGroups)}.`
    );
    return lines;
  };
  const c = pop.counts;
  return [
    `# The real buildings`,
    '',
    `Key \`${pop.key}\`, shape \`${pop.source}\`, detail \`${pop.detail}\`, built in ${seconds.toFixed(0)} s.`,
    '',
    `## The whole filtered population`,
    '',
    ...table(c.population),
    '',
    `## The sample`,
    '',
    ...table(c.sample),
    '',
    `## Removals and joins`,
    '',
    `Candidates (roll ${n(rules.fromRoll)}, completion record ${n(rules.completionsAdded)}): ${n(c.candidates)}.`,
    '',
    '| Count | Lots or rows |',
    '| --- | ---: |',
    ...REMOVAL_REASONS.map((r) => `| removed: ${r} | ${n(c.removals[r])} |`),
    ...Object.entries(c.sourceCounts)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `| ${k} | ${n(v)} |`),
    ''
  ].join('\n');
}

/**
 * The real buildings: the map's lots, the roll's homes and years, the LiDAR boxes' shapes, framed
 * to their streets, with the removals counted; the sample with its neighbours. Reused from
 * `<cacheDir>/population/<key>/` unless `force`.
 */
export async function buildPopulation(opts: {
  rawDir: string;
  lockPath: string;
  cacheDir: string;
  force?: boolean;
  out?: (l: string) => void;
}): Promise<Population> {
  const out = opts.out ?? (() => {});
  const started = Date.now();
  if (!existsSync(opts.lockPath)) throw new CannotRun(`no lock at ${opts.lockPath}`);
  const lock = readLock(opts.lockPath);
  // The boxes stand on the chosen outlines: never measure them against others.
  const refused = outlinesRefusal(lock, false);
  if (refused) throw new CannotRun(refused);
  const used: Lock = { sources: POPULATION_SOURCES.map((id) => entryOf(lock, id)) };
  const bad = await verifyRaw(used, opts.rawDir);
  if (bad.length) throw new CannotRun(`${bad.join('\n')}\n${RESTORE}`);
  const key = populationKey(lock, POPULATION_RULES_VERSION);
  const dir = populationDir(opts.cacheDir, key);
  if (!opts.force && existsSync(join(dir, 'population.json.gz'))) {
    out(`population: reused ${key}`);
    return loadPopulation(opts.cacheDir, key);
  }

  const workDir = join(dir, 'work');
  mkdirSync(workDir, { recursive: true });
  const duckFile = join(workDir, 'population.duckdb');
  rmSync(duckFile, { force: true });
  rmSync(`${duckFile}.wal`, { force: true });
  const db = await openDuck({ path: duckFile });
  const lap = (what: string) => out(`${what} (${((Date.now() - started) / 1000).toFixed(0)} s)`);
  try {
    const sourceCounts: Record<string, number> = {};
    await loadSources(db, lock, opts.rawDir, workDir, sourceCounts, out, opts.force);
    lap('sources loaded');
    for (const p of await staleNotSameGround(db))
      out(`warning: ${p.a} and ${p.b} are in NOT_SAME_GROUND but the rule no longer joins them`);
    const groups = await sameGroundGroups(db);
    const membersOf = new Map<string, string[]>();
    for (const [id, group] of groups) membersOf.set(group, [...(membersOf.get(group) ?? []), id]);
    sourceCounts['twins.groups'] = new Set(groups.map(([, g]) => g)).size;
    sourceCounts['twins.lots'] = groups.length;
    const rules = await applyLotRules(db);
    sourceCounts['roll.parcel-not-active'] = rules.rollRowsWithoutLot;
    sourceCounts['roll.year-built-out-of-range'] = rules.rollYearsOutOfRange;
    sourceCounts['completions.no-active-lot'] = rules.completionRowsWithoutLot;
    const rows = await candidateRows(db);
    const index = await parcelIndex(db, sourceCounts);
    lap(`${rows.length} candidate lots`);

    const lots = new Map<string, Lot>();
    const outer7131Of = new Map<string, Ring>();
    for (const row of rows) {
      const framed = frameLot(
        row.id,
        polygonsOfGeoJson(row.geom, sourceCounts),
        index,
        membersOf.get(row.id) ?? []
      );
      outer7131Of.set(row.id, framed.outer7131);
      lots.set(row.id, {
        id: row.id,
        outlineId: row.outline_id,
        block: row.block,
        outer: framed.outer,
        rings: framed.rings,
        areaM2: framed.areaM2,
        streetSides: framed.streetSides,
        frameFallback: framed.frameFallback,
        frame: framed.frame,
        label7131: [row.x0, row.y0],
        labelLngLat: [row.label_lng, row.label_lat],
        centre7131: [row.centre_x, row.centre_y],
        neighbourhood: row.neighborhood ?? '',
        neighbours: EMPTY,
        neighbourLots: []
      });
    }
    lap('lots framed');
    const adapter = await boxesAdapter(db, lots, sourceCounts);
    lap('buildings read');

    const removals = Object.fromEntries(REMOVAL_REASONS.map((r) => [r, 0])) as Record<
      RemovalReason,
      number
    >;
    const staying: RealBuilding[] = [];
    for (const row of rows) {
      const lot = lots.get(row.id)!;
      const raw = adapter.massingOf(row.id);
      let massing = EMPTY;
      let builtShare = 0;
      if (raw) {
        massing = plainForm(raw, lot.rings);
        let grid;
        try {
          grid = rasterize(massing, lot.outer, lot.streetSides);
        } catch (e) {
          throw new Error(`${row.id}: ${(e as Error).message}`, { cause: e });
        }
        let inLot = 0;
        let built = 0;
        for (let k = 0; k < grid.inLot.length; k++) {
          inLot += grid.inLot[k];
          if (grid.inLot[k] && grid.stories[k] > 0) built++;
        }
        builtShare = inLot ? built / inLot : 0;
      }
      const floor = floorAreaM2(massing);
      const reason = removalOf({
        lotId: row.id,
        hasShape: raw !== null,
        builtShare,
        floorAreaM2: floor,
        homes: row.homes
      });
      if (reason) {
        removals[reason]++;
        continue;
      }
      staying.push({
        id: row.id,
        lot,
        homesRoll: row.homes,
        year: row.year,
        era: eraOf(row.year),
        floorAreaM2: floor,
        band: bandOf(floor),
        group: groupOf(row.block),
        homesFrom: row.homes_from,
        useClass: row.use_class,
        source: adapter.source,
        detail: DETAIL.id,
        massing,
        lidarIds: adapter.shapeIdsOf(row.id),
        twinIds: row.twin_ids ? row.twin_ids.split(',') : []
      });
    }
    lap(`${staying.length} buildings stay`);

    const sample = drawSample(staying);
    const { neighbours, sameGround } = await neighboursOf(db, sample, sourceCounts);
    sourceCounts['neighbours.same-ground-lot'] = sameGround;
    const buildings = sample.map((b) => ({
      ...b,
      lot: {
        ...b.lot,
        neighbours: neighbours.get(b.id)!.massing,
        neighbourLots: neighbours.get(b.id)!.lots
      }
    }));
    lap(`${buildings.length} in the sample, with neighbours`);

    const counts: PopulationCounts = {
      population: tableOf(staying),
      sample: tableOf(buildings),
      candidates: rows.length,
      completionsAdded: rules.completionsAdded,
      removals,
      sourceCounts
    };
    const pop: Population = { key, source: adapter.source, detail: DETAIL.id, buildings, counts };
    const allLots: PopulationLot[] = staying.map((b) => ({
      id: b.id,
      band: b.band,
      era: b.era,
      outer7131: outer7131Of.get(b.id)!
    }));
    writeJsonGz(join(dir, 'lots.json.gz'), allLots);
    writeJsonGz(join(dir, 'population.json.gz'), pop);
    const seconds = (Date.now() - started) / 1000;
    writeFileSync(join(dir, 'report.md'), reportOf(pop, rules, seconds));
    lap(`written to ${dir}`);
    return pop;
  } finally {
    db.close();
  }
}

const round = (v: number): number => Math.round(v * 1000) / 1000;
const roundRing = (r: Ring): Ring => r.map(([x, y]) => [round(x), round(y)]);
const roundMassing = (m: Massing): Massing => ({
  columns: m.columns.map((c) => ({ topM: c.topM, rings: c.rings.map(roundRing) }))
});

/**
 * The committed test sample: 3 buildings a band, each from another group, by
 * `fnv1a32('massing-test-sample:' + id)`, with their lots and neighbours, rings to the millimetre.
 */
export function writeSample(pop: Population, path: string): void {
  const hash = (id: string) => fnv1a32('massing-test-sample:' + id);
  const chosen: RealBuilding[] = [];
  BANDS.forEach((_, band) => {
    const groups = new Set<number>();
    const inBand = pop.buildings
      .filter((b) => b.band === band)
      .sort((a, b) => hash(a.id) - hash(b.id) || (a.id < b.id ? -1 : 1));
    for (const b of inBand) {
      if (groups.size === TEST_SAMPLE_PER_BAND) break;
      if (groups.has(b.group)) continue;
      groups.add(b.group);
      chosen.push(b);
    }
  });
  const buildings = chosen.map((b) => ({
    ...b,
    massing: roundMassing(b.massing),
    lot: {
      ...b.lot,
      outer: roundRing(b.lot.outer),
      rings: b.lot.rings.map(roundRing),
      neighbours: roundMassing(b.lot.neighbours)
    }
  }));
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(
    path,
    JSON.stringify({ key: pop.key, source: pop.source, detail: pop.detail, buildings }) + '\n'
  );
}
