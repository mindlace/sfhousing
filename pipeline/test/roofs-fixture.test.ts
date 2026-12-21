import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { openDuck } from '../lib/duck';
import { readLock } from '../lib/lock';
import { ROOF_FITS_ID, roofFitsConfigHash } from '../lib/roofs/artifact';
import { roofFitsCodeHash } from '../lib/version';
import { roofsFixtureCommand, type RoofsFixtureOpts } from '../steps/roofs';
import { MINI } from './helpers';

const REPO = resolve(import.meta.dirname, '../..');
const MINI_RAW = join(MINI, 'raw');

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function parquetRows(file: string, columns: string): Promise<Record<string, unknown>[]> {
  const db = await openDuck();
  try {
    return await db.all(`SELECT ${columns} FROM read_parquet('${file}') ORDER BY bid`);
  } finally {
    db.close();
  }
}

/** A copy of the mini fixture's lock, raw files and hand fits, as roofs --fixture reads them. */
function miniCopy(): RoofsFixtureOpts & { errs: string[] } {
  const dir = mkdtempSync(join(tmpdir(), 'sfh-roofs-fixture-'));
  dirs.push(dir);
  cpSync(join(MINI, 'sources.lock.json'), join(dir, 'sources.lock.json'));
  cpSync(MINI_RAW, join(dir, 'raw'), { recursive: true });
  cpSync(join(MINI, 'roof-fits.json'), join(dir, 'roof-fits.json'));
  const errs: string[] = [];
  return {
    lockPath: join(dir, 'sources.lock.json'),
    rawDir: join(dir, 'raw'),
    repoRoot: REPO,
    fitsJson: join(dir, 'roof-fits.json'),
    lidarLockPath: join(MINI, 'lidar.lock.json'),
    out: () => {},
    err: (l) => errs.push(l),
    errs
  };
}

describe('the committed mini building-roof-fits artifact', () => {
  it('is current: the committed mini building-roof-fits artifact was derived by this tree', async () => {
    const inputs = JSON.parse(
      readFileSync(join(MINI_RAW, 'building-roof-fits/inputs.json'), 'utf8')
    );
    expect(inputs.code).toBe(await roofFitsCodeHash(REPO));
    expect(inputs.config).toBe(roofFitsConfigHash());
  });

  // b04's gable (12 to 16 m over a flat 12 m roof) is 2.45 m RMSE from the LiDAR with 17% of its
  // cells within 1 m: the roof-error test refuses it (roof_error) before the boxes are compared.
  it('fits b01, b02, b06 and b13, and gives b04 and broad their reasons', async () => {
    const rows = await parquetRows(
      join(MINI_RAW, 'building-roof-fits/fits.parquet'),
      'bid, status, rung, reason'
    );
    expect(rows).toEqual([
      { bid: 'b01', status: 'fitted', rung: 'detailed', reason: null },
      { bid: 'b02', status: 'fitted', rung: 'simpler', reason: null },
      { bid: 'b04', status: 'fallback', rung: null, reason: 'roof_error' },
      { bid: 'b06', status: 'fitted', rung: 'detailed', reason: null },
      { bid: 'b13', status: 'fitted', rung: 'detailed', reason: null },
      { bid: 'broad', status: 'fallback', rung: null, reason: 'no_output' }
    ]);
  });
});

describe('roofs --fixture on a copy of the mini fixture', () => {
  it("writes the committed artifact's bytes and lock entry", async () => {
    const o = miniCopy();
    expect(await roofsFixtureCommand(o)).toBe(0);
    expect(o.errs).toEqual([]);
    const entry = (lock: string) => readLock(lock).sources.find((s) => s.id === ROOF_FITS_ID);
    expect(entry(o.lockPath)).toEqual(entry(join(MINI, 'sources.lock.json')));
    expect(readFileSync(join(o.rawDir, 'building-roof-fits/fits.parquet'))).toEqual(
      readFileSync(join(MINI_RAW, 'building-roof-fits/fits.parquet'))
    );
  });

  it('exits 2 naming an entry that is not a candidate, and locks nothing', async () => {
    const o = miniCopy();
    const fits = JSON.parse(readFileSync(o.fitsJson, 'utf8'));
    writeFileSync(o.fitsJson, JSON.stringify({ ...fits, b14: fits.b01 }));
    const before = readFileSync(o.lockPath, 'utf8');
    expect(await roofsFixtureCommand(o)).toBe(2);
    expect(o.errs).toEqual([`${o.fitsJson}: b14 is not a roof-fit candidate`]);
    expect(readFileSync(o.lockPath, 'utf8')).toBe(before);
  });
});
