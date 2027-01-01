import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Duck } from '../lib/duck';
import { roofCandidates, writeCandidatesNdjson } from '../lib/roofs/candidates';
import { loadSolidsDb } from '../steps/solids';
import { MINI } from './helpers';

let db: Duck;

beforeEach(async () => {
  db = await loadSolidsDb({
    lockPath: join(MINI, 'sources.lock.json'),
    rawDir: join(MINI, 'raw'),
    byName: true,
    repoRoot: resolve('.'),
    fixture: true
  });
}, 60_000);

afterEach(() => db.close());

describe('roof-fit candidates on the mini fixture', () => {
  it("fits the mini's seven buildings with no parts, slicing or boxes fallback", async () => {
    const bids = (await roofCandidates(db, { sample: false })).map((c) => c.bid);
    expect(bids).toEqual(['b01', 'b02', 'b04', 'b06', 'b13', 'broad', 'city-0000007']);
  });

  it('skips a footprint at or over maxFootprintM2', async () => {
    const bids = (await roofCandidates(db, { sample: false, maxFootprintM2: 130 })).map(
      (c) => c.bid
    );
    expect(bids).toEqual(['b01', 'b02', 'b04', 'b13', 'broad', 'city-0000007']);
  });

  it('keeps a parts building whose parts were rejected', async () => {
    await db.run("UPDATE bx_roofs SET sliced = false WHERE bid = 'bpier'");
    expect(
      (await roofCandidates(db, { sample: false, maxFootprintM2: 1e6 })).map((c) => c.bid)
    ).toContain('bpier');
  });

  it('assigns the tile holding the centroid and keeps the shift and ground from bx_roofs', async () => {
    const b01 = (await roofCandidates(db, { sample: false })).find((c) => c.bid === 'b01')!;
    expect([b01.tx, b01.ty]).toEqual([101, 50]);
    expect([b01.shiftDx, b01.shiftDy, b01.groundM]).toEqual([0, 0, 20]);
    expect(b01.areaM2).toBeCloseTo(120.02, 1);
    expect(b01.polygons7131).toHaveLength(1);
  });

  it('lists the footprints within 1 m as neighbours', async () => {
    const all = await roofCandidates(db, { sample: false });
    expect(all.map((c) => [c.bid, c.neighbours7131.length])).toEqual([
      ['b01', 0],
      ['b02', 0],
      ['b04', 0],
      ['b06', 1],
      ['b13', 0],
      ['broad', 0],
      ['city-0000007', 0]
    ]);
  });

  it('keeps only the candidates inside a sample area with sample: true', async () => {
    // The mini stands in the Mission sample area.
    expect((await roofCandidates(db, { sample: true })).map((c) => c.bid)).toEqual(
      (await roofCandidates(db, { sample: false })).map((c) => c.bid)
    );
    await db.run('UPDATE bx_roofs SET lat = 37.7, lng = -122.5');
    expect(await roofCandidates(db, { sample: true })).toEqual([]);
  });

  it('writes one NDJSON line per candidate', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sfh-roof-cand-'));
    try {
      const cands = await roofCandidates(db, { sample: false });
      writeCandidatesNdjson(join(dir, 'c.ndjson'), cands);
      const lines = readFileSync(join(dir, 'c.ndjson'), 'utf8').trim().split('\n');
      expect(lines.map((l) => JSON.parse(l).bid)).toEqual(cands.map((c) => c.bid));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
