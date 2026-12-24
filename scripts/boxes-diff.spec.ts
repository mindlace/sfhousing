import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { openDuck } from '../pipeline/lib/duck';
import { boxesDiff, formatBoxesDiff, main } from './boxes-diff';

const dir = mkdtempSync(join(tmpdir(), 'boxes-diff-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

type Box = [bid: string, k: number, src: string, base: number, height: number, geom: string | null];
type Roof = [bid: string, sliced: boolean];

let written = 0;
/** An artifact with the columns that matter; geom is a WKB blob or NULL. */
async function artifact(boxes: Box[], roofs: Roof[]): Promise<{ boxes: string; roofs: string }> {
  const n = written++;
  const paths = { boxes: join(dir, `boxes-${n}.parquet`), roofs: join(dir, `roofs-${n}.parquet`) };
  const db = await openDuck();
  try {
    await db.run(`CREATE TABLE b (bid VARCHAR, k INTEGER, src VARCHAR, base_m DOUBLE,
      height_m DOUBLE, geom BLOB)`);
    for (const [bid, k, src, base, height, geom] of boxes)
      await db.run(`INSERT INTO b VALUES ('${bid}', ${k}, '${src}', ${base}, ${height},
        ${geom ? `ST_AsWKB(ST_GeomFromText('${geom}'))::BLOB` : 'NULL'})`);
    await db.run('CREATE TABLE r (bid VARCHAR, sliced BOOLEAN)');
    for (const [bid, sliced] of roofs) await db.run(`INSERT INTO r VALUES ('${bid}', ${sliced})`);
    await db.run(`COPY b TO '${paths.boxes}' (FORMAT parquet)`);
    await db.run(`COPY r TO '${paths.roofs}' (FORMAT parquet)`);
  } finally {
    db.close();
  }
  return paths;
}

const SQUARE = 'POLYGON((0 0, 1 0, 1 1, 0 0))';
const MOVED = 'POLYGON((0 0, 2 0, 2 2, 0 0))';

describe('boxesDiff', () => {
  it('names the buildings whose rows differ in either file, and how', async () => {
    const a = await artifact(
      [
        ['same', 0, 'base', 0, 10, null],
        ['same', 1, 'step', 10, 20, SQUARE],
        ['lower', 0, 'base', 0, 10, null],
        ['lower', 1, 'step', 10, 90, SQUARE],
        ['moved', 0, 'base', 0, 10, null],
        ['moved', 1, 'step', 10, 20, SQUARE],
        ['roof', 0, 'base', 0, 10, null],
        ['gone', 0, 'base', 0, 10, null]
      ],
      [
        ['same', false],
        ['lower', true],
        ['moved', false],
        ['roof', true],
        ['gone', false]
      ]
    );
    const b = await artifact(
      [
        ['same', 0, 'base', 0, 10, null],
        ['same', 1, 'step', 10, 20, SQUARE],
        ['lower', 0, 'base', 0, 10, null],
        ['moved', 0, 'base', 0, 10, null],
        ['moved', 1, 'step', 10, 20, MOVED],
        ['roof', 0, 'base', 0, 10, null]
      ],
      [
        ['same', false],
        ['lower', false],
        ['moved', false],
        ['roof', false],
        ['gone', false]
      ]
    );
    const rows = await boxesDiff(a, b);
    expect(rows).toEqual([
      { bid: 'gone', boxes: true, roofs: false, topA: 10, topB: null },
      { bid: 'lower', boxes: true, roofs: true, topA: 90, topB: 10 },
      { bid: 'moved', boxes: true, roofs: false, topA: 20, topB: 20 },
      { bid: 'roof', boxes: false, roofs: true, topA: 10, topB: 10 }
    ]);
    expect(formatBoxesDiff(rows)).toBe(
      [
        'gone  boxes  10 m -> no boxes',
        'lower  boxes, roofs  90 m -> 10 m',
        'moved  boxes  20 m',
        'roof  roofs  10 m',
        '4 buildings differ'
      ].join('\n')
    );
    expect(await boxesDiff(a, a)).toEqual([]);
  });
});

describe('main', () => {
  it('exits 2 when it cannot run', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await main([])).toBe(2);
    expect(await main([join(dir, 'none.json'), join(dir, 'none.json')])).toBe(2);
    const empty = join(dir, 'empty.lock.json');
    writeFileSync(empty, JSON.stringify({ sources: [] }));
    expect(await main([empty, empty])).toBe(2);
    expect(error).toHaveBeenCalledTimes(3);
  });
});
