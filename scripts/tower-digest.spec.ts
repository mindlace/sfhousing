import { describe, expect, it } from 'vitest';
import type { ShapeFile, ShapeSolid } from '../pipeline/lib/towers/shape';
import { differences, digestOf, towerDigest } from './tower-digest';

const full = { shape: 's', solids: 'o', mesh: 'm', pieces: 'p' };

describe('digestOf', () => {
  it('tells two lists apart that join to the same bytes', () => {
    expect(digestOf(['ab', 'c'])).not.toBe(digestOf(['a', 'bc']));
    expect(digestOf(['ab', 'c'])).toBe(digestOf(['ab', new TextEncoder().encode('c')]));
  });
});

describe('differences', () => {
  it('names a file whose pieces differ, one that is new and one that is gone', () => {
    const old = { 'c.json': full, 'a.json': full };
    const now = { 'b.json': full, 'a.json': { ...full, pieces: 'q' } };
    expect(differences(old, now)).toEqual(['a.json: pieces', 'b.json: new', 'c.json: gone']);
    expect(differences(old, structuredClone(old))).toEqual([]);
  });

  it('compares only what both have', () => {
    const quick = { shape: 's', solids: 'o' };
    expect(differences({ 'a.json': full }, { 'a.json': quick })).toEqual([]);
    expect(differences({ 'a.json': quick }, { 'a.json': full })).toEqual([]);
    expect(differences({ 'a.json': full }, { 'a.json': { shape: 't', solids: 'u' } })).toEqual([
      'a.json: shape, solids'
    ]);
  });
});

describe('the hash of the solids', () => {
  const wall: ShapeSolid = { name: 'wall', box: [0, 0, 0, 10, 1, 10] };
  const slot = (x: number): ShapeSolid => ({ name: 'slot', box: [x, -0.1, 2, x + 2, 1.1, 5] });
  const hashOf = async (shape: ShapeFile['shape']) =>
    (await towerDigest({ format: 'sfh-shape/3', shape } as ShapeFile, null)).solids;
  const cutBy = (away: ShapeSolid) => ({
    solids: [wall],
    cuts: [{ name: 'wall / slot', first: 0, count: 1, away: { solids: [away] } }]
  });

  it('takes in what is cut away', async () => {
    const hashes = await Promise.all([
      hashOf({ solids: [wall] }),
      hashOf(cutBy(slot(4))),
      hashOf(cutBy(slot(5)))
    ]);
    expect(new Set(hashes).size).toBe(3);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
  });
});
