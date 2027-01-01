import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatShapeFile, shapeFileName, type ShapeFile } from '../pipeline/lib/towers/shape';
import { newOrGrown, overlapsIn, type Overlap } from './shape-overlaps';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sfh-overlaps-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A box of 6 by 6 m whose west side is at `x`. */
function write(bid: string, x: number): void {
  const file: ShapeFile = {
    format: 'sfh-shape/2',
    bid,
    lots: [bid.toUpperCase()],
    sources: ['made up'],
    guesses: [],
    frame: { crs: 'EPSG:7131', origin: [50_000 + x, 25_000], angle: 0 },
    shape: { solids: [{ name: 'box', box: [0, 0, 0, 6, 6, 9] }] }
  };
  writeFileSync(join(dir, shapeFileName(file)), formatShapeFile(file));
}

describe('overlapsIn', () => {
  it('gives each pair that shares ground once, the widest first', () => {
    write('c', 0);
    write('b', 5);
    write('a', 9);
    write('far', 60);
    return expect(overlapsIn(dir)).resolves.toEqual([
      { bids: ['a', 'b'], files: ['A_a.json', 'B_b.json'], m2: 12, widthM: 2 },
      { bids: ['b', 'c'], files: ['B_b.json', 'C_c.json'], m2: 6, widthM: 1 }
    ]);
  });

  it('passes over a strip of under 0.3 m and a place of under 4 m²', async () => {
    write('a', 0);
    write('b', 5.8);
    write('c', 11.2);
    expect(await overlapsIn(dir)).toEqual([]);
  });

  it('stops on a file that cannot be read, naming it', async () => {
    write('a', 0);
    writeFileSync(join(dir, 'B_b.json'), '{');
    await expect(overlapsIn(dir)).rejects.toThrow('B_b.json');
  });
});

describe('newOrGrown', () => {
  const pair = (a: string, b: string, m2: number): Overlap => ({
    bids: [a, b],
    files: [`1_${a}.json`, `1_${b}.json`],
    m2,
    widthM: 1
  });

  it('keeps the pairs that are new or grew by over 2 m²', () => {
    const before = [pair('a', 'b', 10), pair('c', 'd', 10), pair('e', 'f', 10)];
    const now = [pair('a', 'b', 12.1), pair('c', 'd', 12), pair('g', 'h', 5)];
    expect(newOrGrown(now, before)).toEqual([pair('a', 'b', 12.1), pair('g', 'h', 5)]);
  });
});
