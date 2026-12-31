// `npm run pipeline -- decks [--fixture]`: find the runs of bridge in the locked roads and basemap,
// read their heights and widths from the point cloud (pipeline/lidar-raster, sfh_decks.heights), and
// lock their lines as the `bridge-decks` artifact. `build` only reads the artifact.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DECKS } from '../decks-config.js';
import {
  DECKS_FILES,
  DECKS_GATED,
  DECKS_HOMEPAGE,
  DECKS_ID,
  DECKS_LABEL,
  DECKS_LICENSE,
  decksInputsOf,
  decksUpstreamVersion,
  parseDeckLines,
  type DeckLine,
  type DecksInputs
} from '../lib/decks/artifact.js';
import { basemapBridges } from '../lib/decks/basemap-bridges.js';
import { deckLines, requestRuns, type RunHeights } from '../lib/decks/lines.js';
import {
  bridgeRuns,
  missingGapWarnings,
  twoRoadProblems,
  type BridgeRun
} from '../lib/decks/runs.js';
import { openDuck } from '../lib/duck.js';
import { uvRun } from '../lib/lidar/python.js';
import {
  canonicalJson,
  rawPath,
  readLock,
  verifyRaw,
  writeLock,
  type LockFile
} from '../lib/lock.js';
import { storeDerivedFile } from '../lib/raw.js';
import { decksCodeHash } from '../lib/version.js';
import { EPT_URL, LIDAR_LOCK, readLidarLock } from '../sources/lidar.js';
import { readRoadSegments } from '../sources/overture-roads.js';
import { lidarSyncHint } from './doctor.js';

const REPO_ROOT = resolve(import.meta.dirname, '../..');
/** The mini fixture's fixed retrieval date (make-fixture.ts); `decks --fixture` stamps it. */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';
/** The files the command reads: the USGS elevation is the ground where the cloud has no point. */
const SOURCES = [...DECKS_GATED, 'usgs-3dep-13'] as const;

export interface DecksCommandOpts {
  lockPath: string;
  lidarLockPath: string;
  rawDir: string;
  /** Raw files are `<rawDir>/<name>`, and the artifact is stored by name. */
  byName: boolean;
  /** The point cloud's download cache. */
  eptDir: string;
  /** Processes the heights are read with. */
  jobs: number;
  /** The lock entry's retrievedAt. */
  now: string;
  /** Runs the Python; tests swap it. */
  run?: typeof uvRun;
}

/** What the decks would be derived from now: the locks as they are, this tree's code. */
export async function decksInputsNow(
  o: Pick<DecksCommandOpts, 'lockPath' | 'lidarLockPath'>
): Promise<DecksInputs> {
  const code = await decksCodeHash(REPO_ROOT);
  return decksInputsOf(readLock(o.lockPath), readLidarLock(o.lidarLockPath), code);
}

/**
 * Why the command cannot start, with its exit code, or null: no lock (1), a source that is not
 * locked (2), a raw file that is missing or not the locked one (1).
 */
export async function decksSourcesProblem(
  o: DecksCommandOpts
): Promise<{ code: number; message: string } | null> {
  if (!existsSync(o.lockPath))
    return { code: 1, message: `no ${o.lockPath}: run npm run pipeline -- fetch first` };
  const { sources } = readLock(o.lockPath);
  const missing = SOURCES.filter((id) => !sources.some((s) => s.id === id));
  if (missing.length > 0) {
    const lines = missing.map(
      (id) => `${id} is not locked: run npm run pipeline -- fetch --only ${id}`
    );
    return { code: 2, message: lines.join('\n') };
  }
  const read = sources.filter((s) => (SOURCES as readonly string[]).includes(s.id));
  const bad = await verifyRaw({ sources: read }, o.rawDir, { byName: o.byName });
  if (bad.length === 0) return null;
  return {
    code: 1,
    message: `raw files do not match the lock:\n  ${bad.join('\n  ')}\nrun npm run pipeline -- fetch --restore`
  };
}

/** The locked file of a source. */
function sourceFile(o: DecksCommandOpts, id: (typeof SOURCES)[number]): string {
  const entry = readLock(o.lockPath).sources.find((s) => s.id === id)!;
  return rawPath(o.rawDir, entry.files[0], o.byName);
}

async function readRuns(o: DecksCommandOpts): Promise<BridgeRun[]> {
  const db = await openDuck();
  try {
    const segments = await readRoadSegments(sourceFile(o, 'overture-roads'), db);
    return bridgeRuns(segments, await basemapBridges(sourceFile(o, 'protomaps-basemap')));
  } finally {
    await db.close();
  }
}

/** A row a line, so a diff names what moved. */
const rowsJson = (rows: readonly object[]): string =>
  rows.length === 0 ? '[]\n' : `[\n${rows.map((row) => canonicalJson(row)).join(',\n')}\n]\n`;

/** Store the artifact's files, those of `readDir` moved, and replace the lock's entry. */
async function lockDecks(
  o: { lockPath: string; rawDir: string; byName: boolean; now: string },
  work: string,
  lines: readonly DeckLine[],
  readDir: string,
  inputs: DecksInputs
): Promise<void> {
  const local = {
    decks: join(work, 'decks.json'),
    measured: join(readDir, 'measured.json'),
    unseen: join(readDir, 'unseen.json'),
    inputs: join(work, 'inputs.json')
  };
  writeFileSync(local.decks, rowsJson(lines));
  writeFileSync(local.inputs, `${canonicalJson(inputs)}\n`);
  const files: LockFile[] = [];
  for (const key of ['decks', 'measured', 'unseen', 'inputs'] as const)
    files.push(await storeDerivedFile(o.rawDir, o.byName, DECKS_FILES[key], local[key]));
  // Read again: the lock may have changed during the run, and its other entries stay.
  const others = readLock(o.lockPath).sources.filter((s) => s.id !== DECKS_ID);
  writeLock(o.lockPath, {
    sources: [
      ...others,
      {
        id: DECKS_ID,
        files,
        retrievedAt: o.now,
        upstreamVersion: decksUpstreamVersion(inputs),
        rowCount: lines.length,
        license: DECKS_LICENSE,
        label: DECKS_LABEL,
        homepage: DECKS_HOMEPAGE
      }
    ]
  });
  console.log(`${DECKS_ID} ${files.map((f) => `${f.name} ${f.bytes} B`).join(', ')}`);
  console.log(`wrote the ${DECKS_ID} entry of ${o.lockPath}`);
}

/**
 * Refuse without the sources locked and in raw (`decksSourcesProblem`); find the runs, stopping
 * where a structure's two roads are not two (`twoRoadProblems`); read their heights in a temporary
 * folder and lock their lines. A failed run locks nothing. Nothing is fetched twice: `eptDir` keeps
 * the points. Returns the exit code.
 */
export async function decksCommand(o: DecksCommandOpts): Promise<number> {
  const t0 = Date.now();
  const problem = await decksSourcesProblem(o);
  if (problem) {
    console.error(problem.message);
    return problem.code;
  }
  const inputs = await decksInputsNow(o);
  const runs = await readRuns(o);
  const twoRoads = twoRoadProblems(runs);
  if (twoRoads.length > 0) {
    console.error(twoRoads.join('\n'));
    return 1;
  }
  for (const warning of missingGapWarnings(runs)) console.log(warning);
  const gaps = runs.filter((run) => !run.flagged).length;
  console.log(`decks: ${runs.length - gaps} runs of bridge, ${gaps} gaps between two`);
  mkdirSync(o.eptDir, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'sfh-decks-'));
  try {
    const out = join(work, 'out');
    const request = join(work, 'request.json');
    const asked = {
      ...DECKS,
      runs: requestRuns(runs),
      usgs: sourceFile(o, 'usgs-3dep-13'),
      ept: { url: EPT_URL, cache: o.eptDir },
      jobs: o.jobs,
      out
    };
    writeFileSync(request, JSON.stringify(asked));
    const run = o.run ?? uvRun;
    const r = await run(['python', '-m', 'sfh_decks.heights', '--request', request]);
    if (r.stdout.trim()) console.log(r.stdout.trim());
    if (r.code !== 0) {
      console.error(`sfh_decks.heights failed (exit ${r.code}): ${r.stderr.trim()}`);
      if (r.code === 127) console.error(lidarSyncHint());
      return 1;
    }
    const heights = JSON.parse(readFileSync(join(out, 'heights.json'), 'utf8')) as RunHeights[];
    const lines = parseDeckLines(deckLines(runs, heights));
    await lockDecks(o, work, lines, out, inputs);
    console.log(`decks: ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Lock the mini fixture's decks, by name, from `linesFile` (a list of DeckLine), with nothing
 * measured. Runs no Python.
 */
export async function decksFixtureCommand(o: {
  lockPath: string;
  rawDir: string;
  linesFile: string;
}): Promise<number> {
  const lines = parseDeckLines(JSON.parse(readFileSync(o.linesFile, 'utf8')));
  const inputs = await decksInputsNow({
    lockPath: o.lockPath,
    lidarLockPath: LIDAR_LOCK.fixture
  });
  const work = mkdtempSync(join(tmpdir(), 'sfh-decks-fixture-'));
  try {
    for (const name of ['measured.json', 'unseen.json'])
      writeFileSync(join(work, name), rowsJson([]));
    const at = { lockPath: o.lockPath, rawDir: o.rawDir, byName: true, now: FIXTURE_RETRIEVED_AT };
    await lockDecks(at, work, lines, work, inputs);
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
