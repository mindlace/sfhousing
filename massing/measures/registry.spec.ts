import { describe, expect, it } from 'vitest';
import { MEASURES, measureVector, type Measures } from './registry';

describe('the measure registry', () => {
  it('gives every measure an id, a kind and words, and tags court, roof and street measures', () => {
    for (const k of ['court', 'roof', 'street'])
      expect(MEASURES.some((m) => m.damage === k)).toBe(true);
    expect(MEASURES.find((m) => m.id === 'coverage')!.words(0.8)).toBe('covers 80% of the lot');
    expect(new Set(MEASURES.map((m) => m.id)).size).toBe(MEASURES.length);
    for (const m of MEASURES) {
      expect(['lot', 'part', 'in-place']).toContain(m.kind);
      expect(m.words(0.5).length).toBeGreaterThan(3);
    }
  });

  it('reads how full the outline is as a plain lot measure', () => {
    const fill = MEASURES.find((m) => m.id === 'hullFill')!;
    expect(fill).toMatchObject({ kind: 'lot', size: false, damage: undefined });
    expect(fill.words(0.62)).toBe('fills 62% of the simplest outline around it');
    expect(MEASURES.some((m) => (m.id as string) === 'cornersPerArea')).toBe(false);
  });

  it('marks floor area, height and density as size', () => {
    const size = MEASURES.filter((m) => m.size).map((m) => m.id);
    expect(size.sort()).toEqual([
      'floorAreaRatio',
      'heightOverNeighbours',
      'meanStories',
      'topStories',
      'towerPlate'
    ]);
  });

  it('turns measures into a vector in the registry order, or in the order asked', () => {
    const x = Object.fromEntries(MEASURES.map((m, k) => [m.id, k])) as Measures;
    expect(Array.from(measureVector(x))).toEqual(MEASURES.map((_, k) => k));
    expect(Array.from(measureVector(x, ['topStories', 'coverage']))).toEqual([2, 0]);
  });
});
