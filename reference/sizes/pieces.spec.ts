import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShapePiece } from './form';
import { box } from './mesh-fixture';
import { readPieces } from './pieces';
import { buildingsOf, parquet, piecesOf, type PieceMade } from './pieces-fixture';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sizes-pieces-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const ROOFS =
  "SELECT * FROM (VALUES ('a', NULL), ('flown', 'new_building'), ('gone', 'new_building')) " +
  't(bid, fallback)';
const made = (lot: string, bid = 'a', more: Partial<PieceMade> = {}): PieceMade => ({
  ...{ lot, bid, triangles: box(0, 0, 0, 10, 20, 6) },
  ...more
});

/** What is read of the pieces, with those before them, their shapes and how many are drawn. */
async function read(
  pieces: PieceMade[],
  before: { pieces: PieceMade[]; shapes: ShapePiece[] } | null = null,
  sample = 0
) {
  const at = (name: string) => join(root, name);
  await parquet(at('pieces.parquet'), piecesOf(pieces));
  await parquet(at('roofs.parquet'), ROOFS);
  await parquet(at('buildings.parquet'), buildingsOf({ a: 'prisms', model: 'modelled' }));
  if (before) await parquet(at('before.parquet'), piecesOf(before.pieces));
  return readPieces({
    pieces: at('pieces.parquet'),
    roofs: at('roofs.parquet'),
    buildings: at('buildings.parquet'),
    before: before && { pieces: at('before.parquet'), shapes: before.shapes },
    sample
  });
}

describe('the pieces of the building solids', () => {
  it('are all measured where there are none from before', async () => {
    const { shapes, measured, kept } = await read([made('1'), made('2', 'b')]);
    expect([measured, kept]).toEqual([2, 0]);
    expect(shapes.map((p) => [p.lot, p.top])).toEqual([
      ['1', 6],
      ['2', 6]
    ]);
  });

  it('are measured again where the same mesh stands at another middle', async () => {
    const was = [made('1'), made('2')];
    const { shapes } = await read(was);
    const now = [made('1'), made('2', 'a', { south: 100_000 })];
    const moved = await read(now, { pieces: was, shapes });
    expect([moved.measured, moved.kept]).toEqual([1, 1]);
    expect(moved.shapes).toEqual((await read(now)).shapes);
  });

  it('are measured where the committed shapes lack one', async () => {
    const was = [made('1'), made('2')];
    const { shapes } = await read(was);
    const again = await read(was, { pieces: was, shapes: shapes.slice(1) });
    expect([again.measured, again.kept]).toEqual([1, 1]);
    expect(again.shapes).toEqual(shapes);
  });

  it('are checked as many as the sample asks, any of them', async () => {
    const was = [made('1'), made('2'), made('3')];
    const { shapes } = await read(was);
    const wrong = shapes.map((p) => (p.lot === '3' ? { ...p, volume: p.volume + 1 } : p));
    const before = { pieces: was, shapes: wrong };
    expect(await read(was, before)).toMatchObject({ shapes: wrong, checked: 0 });
    // each in its turn takes the place of the one drawn before it
    vi.spyOn(Math, 'random').mockReturnValue(0);
    await expect(read(was, before, 1)).rejects.toThrow(
      '3 a: the committed shape is not what its mesh gives: run it again with --force'
    );
    // none does
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const { kept, checked } = await read(was, before, 1);
    expect([kept, checked]).toEqual([3, 1]);
  });

  it('are after the flight by the boxes, but not where they hold a part of a model', async () => {
    const pieces = [
      made('1', 'flown'),
      made('2', 'flown', { method: 'modelled' }),
      made('3', 'gone', { method: 'modelled' }),
      made('4', 'a')
    ];
    const buildings = { flown: 'modelled', gone: 'fitted', a: 'prisms' };
    await parquet(join(root, 'pieces.parquet'), piecesOf(pieces));
    await parquet(join(root, 'roofs.parquet'), ROOFS);
    await parquet(join(root, 'buildings.parquet'), buildingsOf(buildings));
    const { shapes } = await readPieces({
      pieces: join(root, 'pieces.parquet'),
      roofs: join(root, 'roofs.parquet'),
      buildings: join(root, 'buildings.parquet'),
      before: null,
      sample: 0
    });
    expect(shapes.map((p) => [p.lot, p.afterFlight])).toEqual([
      ['1', true],
      ['2', true],
      ['3', false],
      ['4', false]
    ]);
  });
});
