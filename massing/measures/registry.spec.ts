import { describe, expect, it } from 'vitest';
import { MEASURES, measureVector, OUTLINE_MEASURE_IDS, type Measures } from './registry';

describe('the measure registry', () => {
  it('gives every measure an id, a kind and words, and tags court, roof and street measures', () => {
    for (const k of ['court', 'roof', 'street'])
      expect(MEASURES.some((m) => m.damage === k)).toBe(true);
    expect(MEASURES.find((m) => m.id === 'coverage')!.words(0.8)).toBe('covers 80% of the lot');
    expect(new Set(MEASURES.map((m) => m.id)).size).toBe(MEASURES.length);
    for (const m of MEASURES) {
      expect(['lot', 'part', 'in-place', 'outline']).toContain(m.kind);
      expect(m.words(0.5).length).toBeGreaterThan(3);
    }
  });

  it('reads how full the outline is as a plain lot measure', () => {
    const fill = MEASURES.find((m) => m.id === 'hullFill')!;
    expect(fill).toMatchObject({ kind: 'lot', size: false, damage: undefined });
    expect(fill.words(0.62)).toBe('fills 62% of the simplest outline around it');
    expect(MEASURES.some((m) => (m.id as string) === 'cornersPerArea')).toBe(false);
  });

  it('tags the outline measures with the damage that removes them', () => {
    const kindOf = (id: string) => MEASURES.find((m) => m.id === id)!.damage;
    expect([...OUTLINE_MEASURE_IDS].map(kindOf)).toEqual(['face', 'face', 'roof-part', 'symmetry']);
    expect(MEASURES.filter((m) => m.kind === 'outline').every((m) => !m.size)).toBe(true);
  });

  it('words the outline measures', () => {
    const words = (id: string, v: number) => MEASURES.find((m) => m.id === id)!.words(v);
    expect(words('streetFeatures', 0.27)).toBe('has 0.27 bays or notches per 10 m of street face');
    expect(words('edgeJogs', 0.96)).toBe('steps its walls 0.96 times per 10 m');
    expect(words('smallRoofParts', 1)).toBe('carries 1 small roof part');
    expect(words('smallRoofParts', 0)).toBe('carries none');
    expect(words('mirrorFit', 0.82)).toBe('mirrors 82% of its ground');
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
