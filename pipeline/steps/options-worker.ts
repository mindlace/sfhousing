// An options worker (options.ts `candidateRows` with `workers > 0`): decodes the chunk records,
// then takes `batch` jobs (default OPTIONS_BATCH) at a time from the shared cursor and posts
// `{ start, rows, district }` until the cursor passes the last job. Last it posts `{ read }`, the
// repository's files it read, with the `error` it failed on, if it did: the build sees only the
// reads of its own thread, and must see those of a worker that failed too.
import { existsSync } from 'node:fs';
import { parentPort, workerData } from 'node:worker_threads';
import { recordReads, type ReadFolders } from '../lib/file-reads';
import { candidatesForJob, loadChunkRecords, type CandidateJob } from './options';

const { root, folders, outDir, jobs, cursor, batch, index, failWorker, alsoRead } = workerData as {
  root: string;
  folders: ReadFolders;
  outDir: string;
  jobs: CandidateJob[];
  cursor: Int32Array;
  batch: number;
  index: number;
  /** Test only (OptionsWorkerOpts' `failWorker`). */
  failWorker?: number;
  /** Test only (OptionsWorkerOpts' `alsoRead`). */
  alsoRead?: string;
};
if (failWorker !== undefined) {
  if (index === failWorker) throw new Error(`options worker ${index}: test failure`);
  // Block (without taking jobs) until the main thread terminates this worker.
  Atomics.wait(cursor, 0, Atomics.load(cursor, 0), 60_000);
}

function runJobs(): void {
  if (alsoRead !== undefined) existsSync(alsoRead);
  const records = loadChunkRecords(outDir);
  for (;;) {
    const start = Atomics.add(cursor, 0, batch);
    if (start >= jobs.length) break;
    const end = Math.min(jobs.length, start + batch);
    const rows: Uint32Array[] = [];
    const district = new Uint8Array(end - start);
    for (let i = start; i < end; i++) {
      const r = candidatesForJob(records, jobs[i]);
      rows.push(r.packed);
      district[i - start] = r.district ? 1 : 0;
    }
    parentPort!.postMessage({ start, rows, district });
  }
}

const ignore = [outDir, ...folders.ignore];
const { value: failure, read } = await recordReads({ root, ...folders, ignore }, async () => {
  try {
    runJobs();
    return null;
  } catch (error) {
    return { error };
  }
});
parentPort!.postMessage({ read, ...failure });
