// `npm run pipeline -- outlines [--fixture]`: one outline for every building, the City's or
// Overture's, where the 2023 LiDAR has the building, locked as the `building-outlines` artifact.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { withKeptDay } from '../lib/derived-entry.js';
import { openDuck } from '../lib/duck.js';
import { keptCodeHash } from '../lib/kept-code.js';
import { keeperFor } from '../lib/kept.js';
import { namedLidar } from '../lib/lidar-named.js';
import { canonicalJson, readLock, verifyRaw, writeLock, type Lock } from '../lib/lock.js';
import { ANSWERS_TSV, answersHash, parseAnswers } from '../lib/outlines/answers.js';
import {
  OUTLINES_FILES,
  OUTLINES_HOMEPAGE,
  OUTLINES_ID,
  OUTLINES_LABEL,
  OUTLINES_LICENSE,
  outlinesInputsOf,
  outlinesUpstreamVersion
} from '../lib/outlines/artifact.js';
import { deriveOutlines } from '../lib/outlines/derive.js';
import { OUTLINES_WORK_CODE } from '../lib/outlines/kept.js';
import { MOVES_TSV, parseMoves } from '../lib/outlines/moves.js';
import { outlinesReport } from '../lib/outlines/report.js';
import { outlinesParquet, outlinesProblem, writeOutlines } from '../lib/outlines/table.js';
import { storeDerivedFile } from '../lib/raw.js';
import { runSql } from '../lib/sql.js';
import { outlinesCodeHash } from '../lib/version.js';
import { OUTLINES } from '../outlines-config.js';
import { lidarFilesOf, readLidarLock } from '../sources/lidar.js';
import { SOURCE_IDS, loadNormalised, normaliseAll } from '../sources/normalise.js';
import { overtureReleaseProblem } from '../sources/overture.js';

/** The mini fixture's fixed retrieval date (make-fixture.ts); `outlines --fixture` stamps it. */
const FIXTURE_RETRIEVED_AT = '2026-10-10T00:00:00.000Z';

export interface OutlinesCommandOpts {
  lockPath: string;
  lidarLockPath: string;
  rawDir: string;
  /** Raw files are `<rawDir>/<name>` (the mini fixture), and the artifact is stored by name. */
  byName: boolean;
  repoRoot: string;
  /** Where the run's report goes; it is not part of the artifact. */
  reportPath: string;
  /** The table of answers (default the live one; with `fixture`, the mini fixture's). */
  answersPath?: string;
  /** The table of moves (default as for the answers). */
  movesPath?: string;
  /** The lock entry's retrievedAt (default now; with `fixture`, the mini fixture's date). */
  now?: Date;
  /** The mini fixture: it may have too few sure buildings, and has a fixed retrievedAt. */
  fixture?: boolean;
  /** Where the work on each group is kept (`sharedCache().kept`); null: nothing outlives the run. */
  keptDir: string | null;
  /** Make all of that work again, and write over what was kept. */
  force?: boolean;
  /** `keptCodeHash` of OUTLINES_WORK_CODE, from a caller that reads or waits before this starts. */
  code?: string;
  out?: (line: string) => void;
  err?: (line: string) => void;
}

/** The locked sources the command reads. */
export const sourcesRead = (lock: Lock): Lock => ({
  sources: lock.sources.filter((s) => (SOURCE_IDS as readonly string[]).includes(s.id))
});

/** What readers said, as the two tables have it now. */
export function tablesOf(o: OutlinesCommandOpts): { answers: string; moves: string } {
  const of = o.fixture ? 'fixture' : 'live';
  return {
    answers: readFileSync(o.answersPath ?? ANSWERS_TSV[of], 'utf8'),
    moves: readFileSync(o.movesPath ?? MOVES_TSV[of], 'utf8')
  };
}

/**
 * Verify the raw cache, normalise, run the SQL through 50_clip with the mapped outlines, derive the
 * outlines, with what is kept of earlier runs, write outlines.parquet and inputs.json, store them
 * and replace the lock's building-outlines entry. Prints one line a count and writes the report. Exit 1, with nothing
 * locked: too few sure buildings (not for the fixture), or an outline that is empty, twice there,
 * missing, or on the ground of another. Returns the exit code.
 */
export async function outlinesCommand(o: OutlinesCommandOpts): Promise<number> {
  const out = o.out ?? ((l: string) => console.log(l));
  const err = o.err ?? ((l: string) => console.error(l));
  const t0 = Date.now();
  const code = o.code ?? keptCodeHash(o.repoRoot, OUTLINES_WORK_CODE);
  if (!existsSync(o.lockPath)) {
    err(`no ${o.lockPath}: run npm run pipeline -- fetch first`);
    return 1;
  }
  const lock = readLock(o.lockPath);
  const lidarLock = readLidarLock(o.lidarLockPath);
  const main = sourcesRead(lock);
  const bad = await verifyRaw(main, o.rawDir, { byName: o.byName });
  const badLidar = lidarLock ? await verifyRaw(lidarLock, o.rawDir, { byName: o.byName }) : [];
  if (bad.length + badLidar.length > 0) {
    err(`raw files do not match the locks:\n  ${[...bad, ...badLidar].join('\n  ')}`);
    const missing = (m: string) => m.includes(': missing raw file ');
    if (bad.some(missing)) err('run npm run pipeline -- fetch --restore');
    if (badLidar.some(missing)) err('run npm run pipeline -- fetch --restore --lidar');
    return 1;
  }
  const release = overtureReleaseProblem(lock);
  if (release) {
    err(release);
    return 1;
  }
  const tables = tablesOf(o);
  const answers = parseAnswers(tables.answers);
  const moves = parseMoves(tables.moves);
  // now, not at the end: the code may be edited while this runs
  const inputs = outlinesInputsOf(
    lock,
    lidarLock,
    answersHash(tables.answers, tables.moves),
    await outlinesCodeHash(o.repoRoot)
  );

  const work = mkdtempSync(join(tmpdir(), 'sfh-outlines-'));
  const db = await openDuck();
  const keeper = keeperFor({ keptDir: o.keptDir, force: o.force, out });
  try {
    const norm = join(work, 'norm');
    await normaliseAll(db, main, o.rawDir, norm, { byName: o.byName, ids: SOURCE_IDS });
    await loadNormalised(db, norm, SOURCE_IDS);
    await runSql(db, '50_clip.sql', 'mapped');
    const tiles = lidarFilesOf(lidarLock, o.rawDir, o.byName);
    const lidar = tiles.size > 0 ? namedLidar(tiles) : null;
    const survey = { lidar, keeper, code };
    const derived = await deriveOutlines(db, survey, answers, moves, (sure) => {
      if (o.fixture || sure >= OUTLINES.nearest) return true;
      err(
        `only ${sure} sure buildings, ${OUTLINES.nearest} are needed: ${OUTLINES_ID} not written`
      );
      return false;
    });
    if (!derived) return 1;
    await writeOutlines(db, derived);
    const problem = await outlinesProblem(db);

    // written also for a run that fails: it helps to find out why
    const report = await outlinesReport(db, lidar, derived);
    mkdirSync(dirname(o.reportPath), { recursive: true });
    writeFileSync(o.reportPath, JSON.stringify(report, null, 1) + '\n');
    for (const [name, n] of Object.entries(report.counts)) out(`outlines.${name} ${n}`);
    const counted = await db.all<{ key: string; value: number }>(
      "SELECT key, value FROM report_counts WHERE key LIKE 'outlines.%' ORDER BY key"
    );
    for (const { key, value } of counted) out(`${key} ${value}`);
    const { applied, stale, unused } = report.moves;
    out(`outlines.moves ${applied} applied, ${stale} stale, ${unused} unused`);
    const metres = (values: number[]): string => values.map((m) => m.toFixed(3)).join(', ');
    out(`offsets east, 1st, 50th and 99th percentile: ${metres(report.offsets.east)} m`);
    out(`offsets north: ${metres(report.offsets.north)} m`);
    out(`wrote ${o.reportPath}`);
    if (problem) {
      err(`${problem}: ${OUTLINES_ID} not written`);
      return 1;
    }

    const local = {
      outlines: join(work, 'outlines.parquet'),
      inputs: join(work, 'inputs.json')
    };
    await outlinesParquet(db, local.outlines);
    writeFileSync(local.inputs, canonicalJson(inputs) + '\n');
    const bytes = statSync(local.outlines).size;
    const [{ n }] = await db.all<{ n: number }>('SELECT count(*)::INTEGER AS n FROM src_outlines');
    const files = [];
    for (const key of ['outlines', 'inputs'] as const)
      files.push(await storeDerivedFile(o.rawDir, o.byName, OUTLINES_FILES[key], local[key]));
    const retrievedAt = o.now ?? new Date(o.fixture ? FIXTURE_RETRIEVED_AT : Date.now());
    // the lock may have changed while this ran: keep its other entries
    const now = readLock(o.lockPath);
    writeLock(o.lockPath, {
      sources: [
        ...now.sources.filter((s) => s.id !== OUTLINES_ID),
        withKeptDay(now, {
          id: OUTLINES_ID,
          files,
          retrievedAt: retrievedAt.toISOString(),
          upstreamVersion: outlinesUpstreamVersion(inputs),
          rowCount: n,
          license: OUTLINES_LICENSE,
          label: OUTLINES_LABEL,
          homepage: OUTLINES_HOMEPAGE
        })
      ]
    });
    out(`${OUTLINES_ID} ${n} rows, ${bytes} B, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    out(`wrote the ${OUTLINES_ID} entry of ${o.lockPath}`);
    return 0;
  } finally {
    keeper.close();
    db.close();
    rmSync(work, { recursive: true, force: true });
  }
}
